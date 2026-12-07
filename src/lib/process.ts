// 进程与端口的小工具：随包的服务都是前台进程，统一从这里拉起来、统一收尾。
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, connect } from 'node:net'
import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

export type Child = {
  name: string
  proc: ChildProcess
  logFile: string
  exited: Promise<number | null>
  lines: string[]
  waitFor: (re: RegExp, timeoutMs?: number) => Promise<string>
}

const children: Child[] = []

export function logDir (dir: string): string {
  mkdirSync(dir, { recursive: true })
  return dir
}

export function start (
  name: string,
  command: string,
  args: string[],
  opts: {
    cwd: string
    env?: Record<string, string | undefined>
    logFile: string
    onLine?: (line: string) => void
  }
): Child {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...process.env, ...opts.env })) {
    if (value !== undefined) env[key] = value
  }
  mkdirSync(dirname(opts.logFile), { recursive: true })

  const proc = spawn(command, args, {
    cwd: opts.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })

  const lines: string[] = []
  const waiters: Array<{ re: RegExp; resolve: (line: string) => void }> = []
  const push = (line: string) => {
    lines.push(line)
    if (lines.length > 600) lines.shift()
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i]
      if (waiter.re.test(line)) {
        waiters.splice(i, 1)
        waiter.resolve(line)
      }
    }
  }

  const write = (chunk: Buffer) => {
    try {
      appendFileSync(opts.logFile, chunk)
    } catch {
      /* 日志写不进去不影响服务 */
    }
  }
  const pipe = (stream: NodeJS.ReadableStream | null, stderr: boolean) => {
    if (!stream) return
    let buffer = ''
    stream.on('data', (chunk: Buffer) => {
      write(chunk)
      buffer += chunk.toString('utf8')
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '')
        buffer = buffer.slice(index + 1)
        if (line.trim()) {
          push(line)
          opts.onLine?.(`[${name}${stderr ? '!' : ''}] ${line}`)
        }
        index = buffer.indexOf('\n')
      }
    })
  }
  pipe(proc.stdout, false)
  pipe(proc.stderr, true)

  const exited = new Promise<number | null>((resolve) => {
    proc.on('exit', (code, signal) => {
      const how = signal ? `signal ${signal}` : `code ${code}`
      opts.onLine?.(`[${name}] 退出：${how}`)
      resolve(code)
    })
    proc.on('error', (err) => {
      opts.onLine?.(`[${name}] 启动失败：${err.message}`)
      resolve(null)
    })
  })

  const child: Child = {
    name,
    proc,
    logFile: opts.logFile,
    exited,
    lines,
    waitFor: (re, timeoutMs = 60_000) =>
      new Promise((resolve, reject) => {
        const hit = [...lines].reverse().find((line) => re.test(line))
        if (hit !== undefined) return resolve(hit)
        const timer = setTimeout(() => {
          const index = waiters.findIndex((w) => w.resolve === wrapped)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error(`${name} 在 ${timeoutMs}ms 内没有出现 ${re}`))
        }, timeoutMs)
        const wrapped = (line: string) => {
          clearTimeout(timer)
          resolve(line)
        }
        waiters.push({ re, resolve: wrapped })
      })
  }
  children.push(child)
  return child
}

export function allChildren (): Child[] {
  return [...children]
}

export async function stopAll (graceMs = 6000): Promise<void> {
  const list = [...children].reverse()
  for (const child of list) {
    if (child.proc.exitCode !== null || child.proc.signalCode !== null) continue
    try {
      if (child.proc.pid) process.kill(-child.proc.pid, 'SIGTERM')
    } catch {
      try {
        child.proc.kill('SIGTERM')
      } catch {
        /* 已经没了 */
      }
    }
  }
  const deadline = Date.now() + graceMs
  for (const child of list) {
    if (child.proc.exitCode !== null) continue
    const left = Math.max(0, deadline - Date.now())
    await Promise.race([child.exited, new Promise((resolve) => setTimeout(resolve, left))])
    if (child.proc.exitCode === null && child.proc.pid) {
      try {
        process.kill(-child.proc.pid, 'SIGKILL')
      } catch {
        try {
          child.proc.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }
    }
  }
  children.length = 0
}

/** 问系统要一个空闲的回环端口：先绑 0 拿到端口再还给系统。 */
export async function freePort (): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address === 'object') {
        const { port } = address
        server.close(() => resolve(port))
      } else {
        server.close(() => reject(new Error('no port')))
      }
    })
  })
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function waitPort (port: number, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = connect({ host: '127.0.0.1', port })
        const timer = setTimeout(() => {
          socket.destroy()
          reject(new Error('timeout'))
        }, 1000)
        socket.once('connect', () => {
          clearTimeout(timer)
          socket.destroy()
          resolve()
        })
        socket.once('error', (err) => {
          clearTimeout(timer)
          socket.destroy()
          reject(err)
        })
      })
      return
    } catch (error) {
      lastError = error
      await sleep(250)
    }
  }
  throw new Error(`端口 ${port} 在 ${timeoutMs}ms 内没有就绪：${String(lastError)}`)
}

export async function waitHttp (
  url: string,
  opts: { timeoutMs?: number; accept?: (res: Response) => boolean | Promise<boolean> } = {}
): Promise<Response> {
  const deadline = Date.now() + (opts.timeoutMs ?? 60_000)
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) })
      if (opts.accept === undefined || (await opts.accept(res))) return res
      lastError = new Error(`HTTP ${res.status}`)
    } catch (error) {
      lastError = error
    }
    await sleep(300)
  }
  throw new Error(`${url} 在 ${opts.timeoutMs ?? 60_000}ms 内没有就绪：${String(lastError)}`)
}

/** 跑一个命令把输出收回来（initdb 这类要等结果的短命令）。 */
export function runCapture (
  command: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined>; limit?: number } = {}
): Promise<{ code: number | null; out: string }> {
  const limit = opts.limit ?? 200_000
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...process.env, ...opts.env })) {
    if (value !== undefined) env[key] = value
  }
  return new Promise((resolve) => {
    const proc = spawn(command, args, { cwd: opts.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const collect = (chunk: Buffer) => {
      out += chunk.toString('utf8')
      if (out.length > limit) out = out.slice(-limit / 2)
    }
    proc.stdout?.on('data', collect)
    proc.stderr?.on('data', collect)
    proc.on('error', (err) => resolve({ code: null, out: out + `\n${err.message}` }))
    proc.on('exit', (code) => resolve({ code, out }))
  })
}

export function fileSize (path: string): number {
  return existsSync(path) ? statSync(path).size : 0
}
