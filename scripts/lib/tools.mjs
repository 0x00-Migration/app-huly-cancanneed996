// 下载/解包小工具：只用 Node 自带能力 + 系统 tar，Windows 与 Linux 构建机都能跑。
// 思路与 Langfuse 迁移参考实现（app-langfuse）相同，按本项目的需要做了精简。
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'

export const exists = (path) => existsSync(path)
export const size = (path) => (existsSync(path) ? statSync(path).size : 0)

export function ensureDir (path) {
  mkdirSync(path, { recursive: true })
  return path
}

export function run (command, args, opts = {}) {
  const result = spawnSync(command, args, {
    stdio: opts.quiet ? 'pipe' : 'inherit',
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    encoding: 'utf8',
    shell: false
  })
  if (result.status !== 0) {
    const detail = opts.quiet ? `\n${result.stdout || ''}\n${result.stderr || ''}` : ''
    throw new Error(`${command} ${args.join(' ')} 失败（退出码 ${result.status}）${detail}`)
  }
  return result.stdout ?? ''
}

export function hasCurl () {
  return spawnSync('curl', ['--version'], { stdio: 'ignore' }).status === 0
}

/**
 * 下载到 dest，已存在且够大就跳过。curl 优先（走系统代理、支持断点续传）。
 */
export async function download (url, dest, { headers = {}, retries = 4, minBytes = 0 } = {}) {
  if (existsSync(dest) && size(dest) >= minBytes && size(dest) > 0) return dest
  ensureDir(dirname(dest))
  const tmp = `${dest}.part`
  const curl = hasCurl()
  let lastError
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const before = size(tmp)
    try {
      if (curl) {
        const args = [
          '-fsSL',
          '--retry',
          '6',
          '--retry-delay',
          '3',
          '--retry-all-errors',
          '--connect-timeout',
          '30',
          '-o',
          tmp,
          url
        ]
        if (before > 0) args.push('-C', '-')
        for (const [key, value] of Object.entries(headers)) args.push('-H', `${key}: ${value}`)
        run('curl', args, { quiet: true })
      } else {
        const res = await fetch(url, { headers })
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        await pipeline(res.body, createWriteStream(tmp))
      }
      if (minBytes > 0 && size(tmp) < minBytes) {
        throw new Error(`只下到 ${size(tmp)} 字节（至少要 ${minBytes}）`)
      }
      renameSync(tmp, dest)
      return dest
    } catch (error) {
      lastError = error
      if (size(tmp) <= before && size(tmp) > 0) rmSync(tmp, { force: true })
      if (attempt === retries) break
      const message = error && error.message ? error.message.split('\n')[0] : String(error)
      console.log(`   下载中断（第 ${attempt}/${retries} 次）：${message}`)
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt))
    }
  }
  throw new Error(`下载 ${url} 失败：${lastError && lastError.message}`)
}

export function tarBin () {
  if (process.platform === 'win32' && existsSync('C:\\Windows\\System32\\tar.exe')) {
    return 'C:\\Windows\\System32\\tar.exe'
  }
  return 'tar'
}

/**
 * 用系统 tar 解包；strip 去掉几层目录。
 * Windows 的 bsdtar 创建不了软链接（Node 包里的 npm/npx/corepack），会以退出码 1 结束；
 * 这种情况下文件已经解出来了，只缺用不到的软链接，构建继续。其他非零退出码照常报错。
 */
export function untar (archive, into, { strip = 0, flags = '-xf', extra = [] } = {}) {
  ensureDir(into)
  const args = [flags, archive]
  if (strip > 0) args.push(`--strip-components=${strip}`)
  args.push('-C', into, ...extra)
  try {
    run(tarBin(), args, { quiet: true })
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    const code = /退出码 (\d+)/.exec(message)
    if (process.platform === 'win32' && code !== null && Number(code[1]) === 1) {
      console.log('   解包警告（退出码 1，Windows 建不了软链接；不影响要用的文件）')
      return
    }
    throw error
  }
}

/**
 * 列出 tar 包里的文件（用于按内容自动找层、做检查）。
 * Windows 的 bsdtar 遇到个别长文件名会警告并返回 1，但清单本身可用；
 * Linux 的 GNU tar 没有这个问题。stderr 里有少量跳过提示不算失败。
 */
export function listTar (archive) {
  const result = spawnSync(tarBin(), ['-tzf', archive], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  })
  const stdout = result.stdout ?? ''
  if (result.status !== 0) {
    const tolerated =
      process.platform === 'win32' &&
      result.status === 1 &&
      stdout.trim().length > 0 &&
      !/No such file|not found|Error opening/i.test(result.stderr ?? '')
    if (!tolerated) {
      throw new Error(`tar -tzf ${archive} 失败（退出码 ${result.status}）\n${stdout}\n${result.stderr ?? ''}`)
    }
  }
  return stdout
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter(Boolean)
}

export function makeExecutable (path) {
  try {
    chmodSync(path, 0o755)
  } catch {
    /* Windows 上忽略 */
  }
}

export function clearDir (path) {
  if (!existsSync(path)) return
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 1 })
  } catch {
    const parked = `${path}.old-${Date.now()}`
    try {
      renameSync(path, parked)
      console.log(`   （删不掉 ${path}，先改名为 ${parked}）`)
    } catch (error) {
      throw new Error(`既删不掉也挪不开 ${path}：${error && error.message ? error.message : error}`)
    }
  }
}

export function writeIfChanged (path, content) {
  ensureDir(dirname(path))
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return
  writeFileSync(path, content)
}

export function findFile (dir, name) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      const hit = findFile(path, name)
      if (hit) return hit
    } else if (entry.name === name) return path
  }
  return null
}

export function copyFile (src, dest) {
  ensureDir(dirname(dest))
  writeFileSync(dest, readFileSync(src))
}

