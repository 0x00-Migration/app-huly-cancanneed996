// 从 Docker Hub 拉取 hardcoreeng/* 的镜像层（只取需要的应用层，不碰基础镜像）。
// 镜像仓库在部分网络里直连不通，所以先走国内公共镜像；都不行再用 auth.docker.io 换 token 直连。
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { ensureDir } from './tools.mjs'
import { download, listTar } from './tools.mjs'

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json'
].join(', ')

export const MIRRORS = (process.env.HULY_OCI_MIRRORS ?? 'https://docker.1panel.live,https://docker.m.daocloud.io')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

const HUB = 'https://registry-1.docker.io'

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

function parseChallenge (header) {
  const out = {}
  const re = /(\w+)="([^"]*)"/g
  let m
  while ((m = re.exec(header ?? '')) !== null) out[m[1]] = m[2]
  return out
}

const tokens = new Map()

async function dockerHubToken (repo) {
  if (tokens.has(repo)) return tokens.get(repo)
  const url = `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repo}:pull`
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`auth.docker.io ${res.status}`)
  const body = await res.json()
  tokens.set(repo, body.token)
  return body.token
}

async function fetchJson (url, repo, headers = {}) {
  let res = await fetch(url, { headers: { Accept: ACCEPT, ...headers }, redirect: 'follow' })
  if (res.status === 401) {
    // 公共镜像站一般不需要 token；走到这里说明是直连 Docker Hub。
    const token = await dockerHubToken(repo)
    res = await fetch(url, {
      headers: { Accept: ACCEPT, ...headers, authorization: `Bearer ${token}` },
      redirect: 'follow'
    })
  }
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`)
  return { json: await res.json(), digest: res.headers.get('docker-content-digest') }
}

/** 解析 tag 的 amd64 manifest（含 index 的两层跳转）。 */
export async function getImage (repo, tag, cacheDir) {
  const cacheFile = `${cacheDir}/oci/${repo.replaceAll('/', '_')}/${tag}.json`
  if (existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(readFileSync(cacheFile, 'utf8'))
      if (cached?.manifest?.layers?.length) return cached
    } catch {
      /* 缓存坏了就重拉 */
    }
  }

  const errors = []
  const tries = [...MIRRORS.map((m) => ({ base: m, repo })), { base: HUB, repo }]
  for (const { base, repo: r } of tries) {
    try {
      const manifestUrl = `${base}/v2/${r}/manifests/${tag}`
      let { json: doc, digest } = await fetchJson(manifestUrl, r)
      if (doc.manifests) {
        const amd = doc.manifests.find(
          (m) =>
            m.platform &&
            (m.platform.architecture === 'amd64' || m.platform.architecture === 'x86_64') &&
            (!m.platform.os || m.platform.os === 'linux')
        )
        if (!amd) throw new Error('manifest 里没有 linux/amd64')
        const r2 = await fetchJson(`${base}/v2/${r}/manifests/${amd.digest}`, r)
        doc = r2.json
        digest = r2.digest ?? amd.digest
      }
      if (!doc.layers?.length) throw new Error('manifest 没有 layers')
      const cfgRes = await fetchJson(`${base}/v2/${r}/blobs/${doc.config.digest}`, r, {
        Accept: 'application/json'
      })
      const result = {
        repo: r,
        tag,
        base,
        digest: digest ?? '',
        manifest: doc,
        config: cfgRes.json
      }
      ensureDir(cacheFile.slice(0, cacheFile.lastIndexOf('/')))
      writeFileSync(cacheFile, JSON.stringify(result, null, 2))
      return result
    } catch (error) {
      errors.push(`${base}: ${error && error.message ? error.message : error}`)
    }
  }
  throw new Error(`拿不到 ${repo}:${tag} 的 manifest：\n  ${errors.join('\n  ')}`)
}

/** 下载某一层到 .cache，按 digest 校验；校验不过就删掉重来。 */
export async function getLayer (image, index, cacheDir) {
  const layer = image.manifest.layers[index]
  if (!layer) throw new Error(`层 ${index} 不存在`)
  const digest = layer.digest
  const hex = digest.replace(/^sha256:/, '')
  const dest = `${cacheDir}/oci/${image.repo.replaceAll('/', '_')}/blobs/${hex}.tar.gz`
  if (existsSync(dest) && statSync(dest).size === layer.size) {
    if (sha256(dest) === hex) return dest
    unlinkSync(dest)
  }
  ensureDir(dest.slice(0, dest.lastIndexOf('/')))

  const errors = []
  const bases = [...MIRRORS, HUB]
  for (const base of bases) {
    try {
      const url = `${base}/v2/${image.repo}/blobs/${digest}`
      const headers = {}
      if (base === HUB) headers.authorization = `Bearer ${await dockerHubToken(image.repo)}`
      await download(url, dest, { headers, retries: 3, minBytes: 1 })
      if (sha256(dest) !== hex) throw new Error('sha256 校验不通过')
      return dest
    } catch (error) {
      try {
        if (existsSync(dest)) unlinkSync(dest)
      } catch {
        /* ignore */
      }
      errors.push(`${base}: ${error && error.message ? error.message.split('\n')[0] : error}`)
    }
  }
  throw new Error(`下载 ${image.repo} 的层 ${index} 失败：\n  ${errors.join('\n  ')}`)
}

export const layerHasFile = (names, file) => names.some((name) => name === file || name.endsWith(`/${file}`))

/**
 * 从最后一层往前找包含所需文件的层。
 * 不用 config.history 推层号：上游镜像有 squash/rebuild，history 的步骤数和 manifest 的层数对不上
 * （例如 account 的 bundle.js 在最后一层，按 history 推会指到空层）。应用层都在镜像末尾，往前翻几层即可。
 */
export async function findLayer (image, cacheDir, match, { maxLayers = 6, maxBytes = 150_000_000 } = {}) {
  const total = image.manifest.layers.length
  let scanned = 0
  let skipped = 0
  for (let index = total - 1; index >= Math.max(0, total - maxLayers); index -= 1) {
    const layer = image.manifest.layers[index]
    // workspace 镜像有一层 450MB 的示例数据；找 bundle.js 时没必要把它整个下下来。
    if (layer.size > maxBytes) {
      skipped += 1
      continue
    }
    const archive = await getLayer(image, index, cacheDir)
    const names = listTar(archive)
    scanned += 1
    if (match(names)) return { index, archive, names }
  }
  throw new Error(
    `镜像 ${image.repo}:${image.tag} 的最后 ${maxLayers} 层里找不到需要的文件` +
      `（扫描 ${scanned} 层，跳过 ${skipped} 个超过 ${maxBytes} 字节的层）`
  )
}
