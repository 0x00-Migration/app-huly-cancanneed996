// 把 Huly 的 Linux x86_64 运行时装进 runtime/（先跑本脚本，再跑 acdev build）：
//   1. 官方 Node 22 运行时（Huly 服务 bundle 用它跑；应用后端自己是 Bun）；
//   2. PostgreSQL 17.12（@embedded-postgres 的 Linux 包，随包带走，首次启动在应用数据目录 initdb）；
//   3. MinIO 社区版（Homebrew bottle 的二进制）；
//   4. Huly 的 JS 服务：account / transactor / workspace / front / fulltext / collaborator / stats ——
//      全部从 hardcoreeng/* 同一版本的镜像里取 bundle.js、model.json、dist 与 node_modules；
//   5. Rust 服务 hulykvs 与 hulypulse 的二进制。
// 镜像、包都缓存在 .cache/，重复构建只补缺失部分（--force 清空 runtime 重来）。
//
// 说明：workspace 镜像里还有约 450MB 的 init-scripts（建工作区时的示例数据）。默认不打进包，
// 建工作区时服务会提示 "Init script file not found" 并继续，工作区照常可用；加 --demo 才带上。
import { cpSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  clearDir,
  download,
  ensureDir,
  exists,
  findFile,
  makeExecutable,
  run,
  size,
  untar,
  writeIfChanged
} from './lib/tools.mjs'
import { findLayer, getImage, layerHasFile } from './lib/oci.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CACHE = join(ROOT, '.cache')
const RUNTIME = join(ROOT, 'runtime')
const FORCE = process.argv.includes('--force')
const WITH_DEMO = process.argv.includes('--demo')

export const V = {
  // Huly 的所有 JS 服务必须用同一个镜像版本（前端、transactor、workspace 的协议与数据模型要对得上）。
  huly: 's0.7.437',
  node: '22.19.0',
  postgres: '17.12.0-beta.19',
  // MinIO 社区版最后一个发布（dl.min.io 的社区版二进制已 410，Docker Hub 的 minio/minio 要登录），
  // 取 GitHub 发布页上的官方 linux-amd64 二进制，按下面的 MINIO_SHA256 校验
  minio: 'RELEASE.2025-09-07T16-13-09Z',
  hulykvs: 's0.7.437',
  hulypulse: '0.4.2'
}

const matchFile = (file) => (names) => layerHasFile(names, file)
const matchNodeModules = (names) => names.some((name) => name.includes('/node_modules/'))
const matchDist = (names) => layerHasFile(names, 'dist/index.html')
const matchInitScripts = (names) => names.some((name) => name.includes('/init-scripts/'))

const HULY_SERVICES = [
  {
    name: 'account',
    repo: 'hardcoreeng/account',
    copies: [{ label: 'bundle.js', match: matchFile('bundle.js'), strip: 3, requires: ['bundle.js'] }]
  },
  {
    name: 'transactor',
    repo: 'hardcoreeng/transactor',
    copies: [
      { label: 'node_modules', match: matchNodeModules, strip: 3, requires: ['node_modules'] },
      { label: 'model.json', match: matchFile('model.json'), strip: 3, requires: ['model.json'] },
      { label: 'bundle.js', match: matchFile('bundle.js'), strip: 3, requires: ['bundle.js'] }
    ]
  },
  {
    name: 'workspace',
    repo: 'hardcoreeng/workspace',
    copies: [
      { label: 'bundle.js', match: matchFile('bundle.js'), strip: 3, requires: ['bundle.js'] },
      ...(WITH_DEMO
        ? [{ label: 'init-scripts', match: matchInitScripts, strip: 3, requires: ['init-scripts'], maxBytes: 600_000_000 }]
        : [])
    ]
  },
  {
    name: 'front',
    repo: 'hardcoreeng/front',
    copies: [
      { label: 'node_modules', match: matchNodeModules, strip: 1, requires: ['node_modules'] },
      { label: 'bundle.js', match: matchFile('bundle.js'), strip: 1, requires: ['bundle.js'] },
      { label: 'dist', match: matchDist, strip: 1, requires: ['dist'] }
    ]
  },
  {
    name: 'fulltext',
    repo: 'hardcoreeng/fulltext',
    copies: [
      { label: 'bundle.js', match: matchFile('bundle.js'), strip: 3, requires: ['bundle.js'] },
      { label: 'model.json', match: matchFile('model.json'), strip: 3, requires: ['model.json'] }
    ]
  },
  {
    name: 'collaborator',
    repo: 'hardcoreeng/collaborator',
    copies: [{ label: 'bundle.js', match: matchFile('bundle.js'), strip: 3, requires: ['bundle.js'] }]
  },
  {
    name: 'stats',
    repo: 'hardcoreeng/stats',
    copies: [{ label: 'bundle.js', match: matchFile('bundle.js'), strip: 3, requires: ['bundle.js'] }]
  }
]

const head = (text) => console.log(`\n== ${text}`)
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(0)} MB`

function totalSize (dir) {
  if (!existsSync(dir)) return 0
  let sum = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sum += totalSize(path)
    else if (entry.isFile()) sum += size(path)
  }
  return sum
}

function sha256 (file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

// ---------------------------------------------------------------- Node

async function fetchNode () {
  head(`Node ${V.node}（linux-x64）`)
  const dest = join(RUNTIME, 'node')
  if (!FORCE && existsSync(join(dest, 'bin', 'node'))) return console.log('   已有，跳过')
  const name = `node-v${V.node}-linux-x64.tar.gz`
  const urls = [
    `https://npmmirror.com/mirrors/node/v${V.node}/${name}`,
    `https://nodejs.org/dist/v${V.node}/${name}`
  ]
  const archive = join(CACHE, name)
  let lastError
  for (const url of urls) {
    try {
      await download(url, archive, { retries: 4, minBytes: 20_000_000 })
      lastError = null
      break
    } catch (error) {
      lastError = error
    }
  }
  if (lastError) throw lastError
  await verifyNodeSum(archive, name)
  clearDir(dest)
  untar(archive, dest, { strip: 1, flags: '-xzf' })
  makeExecutable(join(dest, 'bin', 'node'))
  console.log(`   ${mb(totalSize(dest))}`)
}

async function verifyNodeSum (archive, name) {
  for (const url of [
    `https://npmmirror.com/mirrors/node/v${V.node}/SHASUMS256.txt`,
    `https://nodejs.org/dist/v${V.node}/SHASUMS256.txt`
  ]) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) continue
      const line = (await res.text()).split('\n').find((l) => l.trim().endsWith(`  ${name}`))
      if (!line) continue
      const expected = line.trim().split(/\s+/)[0]
      const actual = sha256(archive)
      if (actual !== expected) throw new Error(`Node 包校验不通过：${actual}（应为 ${expected}）`)
      console.log('   sha256 校验通过')
      return
    } catch (error) {
      if (String(error && error.message).includes('校验')) throw error
    }
  }
  console.log('   （没拿到 SHASUMS256.txt，跳过校验）')
}

// ---------------------------------------------------------------- PostgreSQL

async function fetchPostgres () {
  head(`PostgreSQL ${V.postgres}（@embedded-postgres/linux-x64）`)
  const dest = join(RUNTIME, 'pg')
  if (!FORCE && existsSync(join(dest, 'bin', 'initdb'))) return console.log('   已有，跳过')
  const pkg = `linux-x64-${V.postgres}.tgz`
  const archive = join(CACHE, pkg)
  let lastError
  for (const url of [
    `https://registry.npmmirror.com/@embedded-postgres/linux-x64/-/${pkg}`,
    `https://registry.npmjs.org/@embedded-postgres/linux-x64/-/${pkg}`
  ]) {
    try {
      await download(url, archive, { retries: 4, minBytes: 10_000_000 })
      lastError = null
      break
    } catch (error) {
      lastError = error
    }
  }
  if (lastError) throw lastError
  const staging = join(CACHE, `pg-${V.postgres}`)
  clearDir(staging)
  ensureDir(staging)
  untar(archive, staging, { flags: '-xzf' })
  const native = join(staging, 'package', 'native')
  if (!existsSync(join(native, 'bin', 'initdb'))) throw new Error('PostgreSQL 包里找不到 native/bin/initdb')
  clearDir(dest)
  cpSync(native, dest, { recursive: true })
  hydrateSymlinks(dest)
  console.log(`   ${mb(totalSize(dest))}`)
}

/** npm 包里只带真实文件名（libpq.so.5.17），把 pg-symlinks.json 里的软链接补出来。 */
function hydrateSymlinks (dest) {
  const file = join(dest, 'pg-symlinks.json')
  if (!existsSync(file)) return
  for (const { source, target } of JSON.parse(readFileSync(file, 'utf8'))) {
    const from = join(dest, source.replace(/^native\//, ''))
    const to = join(dest, target.replace(/^native\//, ''))
    if (!existsSync(from) || existsSync(to)) continue
    try {
      cpSync(from, to)
      console.log(`   补软链接 ${to.replace(dest, 'pg')}`)
    } catch {
      /* 忽略 */
    }
  }
}

// ---------------------------------------------------------------- MinIO

// 与 GitHub 发布页上的 minio.linux-amd64.RELEASE.2025-09-07T16-13-09Z.sha256sum 一致
const MINIO_SHA256 = '7c5bd8512c6e966455b1d198209358b2d191c77a83ab377c4073281065fb855f'

async function fetchMinio () {
  head(`MinIO ${V.minio}（GitHub 发布页的官方二进制）`)
  const target = join(RUNTIME, 'minio', 'minio')
  if (!FORCE && existsSync(target) && size(target) > 20_000_000) return console.log('   已有，跳过')

  const name = `minio.linux-amd64.${V.minio}`
  const binary = join(CACHE, name)
  await download(`https://github.com/minio/minio/releases/download/${V.minio}/${name}`, binary, {
    retries: 4,
    minBytes: 20_000_000
  })
  const actual = sha256(binary)
  if (actual !== MINIO_SHA256) throw new Error(`MinIO 校验不通过：${actual}（应为 ${MINIO_SHA256}）`)
  console.log('   sha256 校验通过')
  ensureDir(dirname(target))
  cpSync(binary, target)
  makeExecutable(target)
  console.log(`   ${mb(size(target))}`)
}

// ---------------------------------------------------------------- Rust 服务

async function fetchRustService ({ name, repo, tag }) {
  head(`${name} ${tag}（Rust）`)
  const target = join(RUNTIME, 'rust', name, name)
  if (!FORCE && existsSync(target) && size(target) > 1_000_000) return console.log('   已有，跳过')
  const image = await getImage(repo, tag, CACHE)
  const { index, archive } = await findLayer(image, CACHE, (names) => layerHasFile(names, name))
  console.log(`   二进制在层 ${index}`)
  const staging = join(CACHE, `rust-${name}`)
  clearDir(staging)
  ensureDir(staging)
  untar(archive, staging, { flags: '-xzf' })
  const binary = findFile(staging, name)
  if (!binary) throw new Error(`${repo}:${tag} 里找不到 ${name} 可执行文件`)
  ensureDir(dirname(target))
  cpSync(binary, target)
  makeExecutable(target)
  console.log(`   ${mb(size(target))}`)
}

// ---------------------------------------------------------------- Huly JS 服务

/**
 * 从层清单里挑出真正要解的那一段（应用目录下的 node_modules / dist / 文件），
 * 否则同层里的 npm 缓存等无关文件会被 strip 到服务目录根下。
 */
function memberFor (names, rel) {
  if (rel === 'bundle.js' || rel === 'model.json') {
    const suffix = `/${rel}`
    const hits = names.filter((name) => name.endsWith(suffix))
    return hits.sort((a, b) => a.length - b.length)[0]
  }
  const marker = `/${rel}/`
  const hits = []
  for (const name of names) {
    const at = name.indexOf(marker)
    if (at >= 0) hits.push(name.slice(0, at + marker.length - 1))
  }
  return hits.sort((a, b) => a.length - b.length)[0]
}

async function fetchHulyService ({ name, repo, copies }) {
  head(`${name}（hardcoreeng/${repo.split('/')[1]}:${V.huly}）`)
  const dest = join(RUNTIME, 'services', name)
  const image = await getImage(repo, V.huly, CACHE)
  for (const copy of copies) {
    const done = copy.requires.every((rel) => existsSync(join(dest, rel)))
    if (!FORCE && done) {
      console.log(`   ${copy.label}：已有，跳过`)
      continue
    }
    const { index, archive, names } = await findLayer(image, CACHE, copy.match, {
      maxBytes: copy.maxBytes ?? 150_000_000
    })
    const member = memberFor(names, copy.requires[0])
    if (member === undefined) throw new Error(`${name} 的层 ${index} 里找不到 ${copy.requires[0]} 的路径`)
    console.log(`   ${copy.label}：层 ${index}，${mb(size(archive))}，解包 ${member}…`)
    untar(archive, dest, { strip: copy.strip, flags: '-xzf', extra: [member] })
  }
  for (const copy of copies) {
    for (const rel of copy.requires) {
      if (!existsSync(join(dest, rel))) throw new Error(`${name} 缺少 ${rel}`)
    }
  }
  // bundle.js 是 CommonJS；没有这个标记时会被上层 package.json 的 type=module 误判。
  writeIfChanged(join(dest, 'package.json'), '{"type":"commonjs"}\n')
  console.log(`   ${mb(totalSize(dest))}`)
}

// ---------------------------------------------------------------- main

async function main () {
  ensureDir(CACHE)
  ensureDir(RUNTIME)
  console.log(`Huly ${V.huly} → ${RUNTIME}`)

  await fetchNode()
  await fetchPostgres()
  await fetchMinio()
  await fetchRustService({
    name: 'hulykvs',
    repo: 'hardcoreeng/hulykvs',
    tag: V.hulykvs
  })
  await fetchRustService({
    name: 'hulypulse',
    repo: 'hardcoreeng/service_hulypulse',
    tag: V.hulypulse
  })

  for (const service of HULY_SERVICES) {
    await fetchHulyService(service)
  }

  writeIfChanged(
    join(RUNTIME, 'manifest.json'),
    JSON.stringify(
      {
        huly: V.huly,
        node: V.node,
        postgres: V.postgres,
        minio: V.minio,
        hulykvs: V.hulykvs,
        hulypulse: V.hulypulse,
        demoContent: WITH_DEMO,
        builtAt: new Date().toISOString()
      },
      null,
      2
    ) + '\n'
  )

  head('完成')
  console.log(`runtime/ 合计 ${mb(totalSize(RUNTIME))}`)
  for (const dir of readdirSync(join(RUNTIME, 'services'))) {
    console.log(`  services/${dir}: ${mb(totalSize(join(RUNTIME, 'services', dir)))}`)
  }
}

if (FORCE) {
  head('--force：清空 runtime/')
  clearDir(RUNTIME)
}

await main()
