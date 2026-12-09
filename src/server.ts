// 应用后端：唯一监听的 HTTP/WS 服务。
//   - 页面与 API 全部代理给随包拉起的 Huly 服务（按上游 nginx 的路径约定）；
//   - 随包拉起 PostgreSQL、MinIO、hulykvs，以及 account/transactor/fulltext/workspace/collaborator/front；
//   - Redpanda 与 Elasticsearch 由现场安装，连不上时页面给出提示并持续重试；
//   - /__health、/__status、/__logs、/__settings、/__test 是给页面、actions 和评委用的。
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { ensureDir } from './util'
import { DATA, LOGS, RUN } from './lib/paths'
import { loadConfig, updateSettings, type ServiceConfig } from './lib/config'
import { status, say, progress, fail, ready, health } from './lib/state'
import { startPostgres, startMinio, startHulyKvs } from './lib/services'
import { waitForExternals } from './lib/externals'
import { criticalServices, startHulyServices, type HulyServices } from './lib/huly'
import { stopAll } from './lib/process'
import { matchHttp, proxyHttp, proxyUpgrade, serveConfig, sendText, type ProxyTargets } from './lib/proxy'
import { bootingPage, logsPage, settingsPage, statusPage } from './pages/status'
import { testPage } from './pages/test'
import { toolbarScript } from './pages/toolbar'

const BACKEND_PORT = Number(process.env.PORT ?? 8090)

let targets: ProxyTargets | undefined
let currentConfig: ServiceConfig | undefined
let epoch = 0
let bootPromise: Promise<void> | null = null
let restarting = false
const crashTimes: number[] = []

const check = (ep: number): void => {
  if (ep !== epoch) throw new Error('启动已被取消')
}

// ------------------------------------------------------------------ 启动流程

async function bootInner (ep: number): Promise<void> {
  ensureDir(DATA)
  ensureDir(LOGS)
  ensureDir(RUN)
  status.phase = 'starting'
  status.stage = '读取应用配置'
  status.error = ''
  status.readyAt = undefined
  status.ports = {}

  const config = loadConfig()
  currentConfig = config
  say(`Huly s0.7.437 启动中；数据目录 ${DATA}`)
  check(ep)

  progress('启动 PostgreSQL（随包）')
  const postgres = await startPostgres()
  check(ep)
  status.ports.postgres = postgres.port

  progress('启动 MinIO（随包）')
  const minio = await startMinio(config)
  check(ep)
  status.ports.minio = minio.port

  progress('启动 hulykvs（随包）')
  const kvs = await startHulyKvs(config, postgres.port)
  check(ep)
  status.ports.hulykvs = kvs.port

  progress('等待现场安装的服务')
  status.phase = 'waiting'
  const externalsReady = await waitForExternals(config, () => ep !== epoch)
  if (!externalsReady || ep !== epoch) return

  status.phase = 'starting'
  progress('启动 Huly 服务')
  const huly = await startHulyServices(
    config,
    { pgPort: postgres.port, minioPort: minio.port },
    BACKEND_PORT,
    () => ep !== epoch
  )
  check(ep)

  Object.assign(status.ports, huly.ports)
  targets = {
    front: huly.ports.front,
    account: huly.ports.account,
    transactor: huly.ports.transactor,
    collaborator: huly.ports.collaborator,
    stats: huly.stats !== undefined ? huly.ports.stats : undefined,
    pulse: huly.pulse !== undefined ? huly.ports.pulse : undefined
  }
  ready()
  watchServices(ep, huly)
}

function runBoot (ep: number): Promise<void> {
  const promise = bootInner(ep)
    .catch((error) => {
      if (ep === epoch) fail(error)
    })
    .finally(async () => {
      if (ep !== epoch) {
        try {
          await stopAll(4000)
        } catch {
          /* 取消时的清理，尽力而为 */
        }
      }
    })
  bootPromise = promise
  return promise
}

function watchServices (ep: number, huly: HulyServices): void {
  for (const child of criticalServices(huly)) {
    void child.exited.then((code) => {
      if (ep !== epoch || status.phase !== 'ready') return
      const now = Date.now()
      crashTimes.push(now)
      while (crashTimes.length > 0 && now - crashTimes[0] > 10 * 60_000) crashTimes.shift()
      if (crashTimes.length > 5) {
        fail(`${child.name} 反复退出，已停止自动重启；请查看日志后手动重启。`, '服务异常')
        return
      }
      fail(`${child.name} 退出了（${code ?? '未知'}），2 秒后自动重启`, '服务异常')
      setTimeout(() => {
        if (ep === epoch) void restart('服务异常退出，自动重启')
      }, 2000)
    })
  }
}

async function restart (reason: string): Promise<void> {
  if (restarting) return
  restarting = true
  const old = bootPromise
  const ep = ++epoch
  targets = undefined
  status.phase = 'starting'
  status.stage = reason
  status.error = ''
  say(`重启：${reason}`)
  try {
    await stopAll(6000)
    if (old !== null) await old
  } catch (error) {
    say(`重启时清理旧进程出错：${error instanceof Error ? error.message : String(error)}`)
  }
  restarting = false
  if (ep !== epoch) return
  bootPromise = runBoot(ep)
}

// ------------------------------------------------------------------ HTTP 小工具

function json (res: ServerResponse, code: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store'
  })
  res.end(body)
}

function html (res: ServerResponse, code: number, body: string): void {
  res.writeHead(code, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store'
  })
  res.end(body)
}

function readBody (req: IncomingMessage, limit = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function wantsHtml (req: IncomingMessage, path: string): boolean {
  if (path === '/') return true
  return String(req.headers.accept ?? '').includes('text/html')
}

// ------------------------------------------------------------------ 路由

async function handle (req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? 'GET'
  const url = new URL(req.url ?? '/', 'http://placeholder')
  const path = url.pathname

  if (path === '/__health' || path === '/__healthz') return json(res, 200, health())
  if (path === '/__status' || path === '/__waiting') return html(res, 200, statusPage())
  if (path === '/__logs') return html(res, 200, logsPage())
  if (path === '/__test') return html(res, 200, testPage())
  if (path === '/__toolbar.js') {
    const body = toolbarScript()
    res.writeHead(200, {
      'content-type': 'application/javascript; charset=utf-8',
      'content-length': String(Buffer.byteLength(body)),
      'cache-control': 'no-store'
    })
    res.end(body)
    return
  }

  if (path === '/__settings') {
    const config = currentConfig ?? loadConfig()
    return html(res, 200, settingsPage({ redpanda: config.redpanda, elastic: config.elastic, pulse: config.pulse }))
  }

  if (path === '/__settings/save') {
    if (method !== 'POST') return sendText(res, 405, '请用表单提交（POST）')
    const raw = await readBody(req)
    const params = new URLSearchParams(raw)
    const entered = {
      redpanda: (params.get('redpanda') ?? '').trim(),
      elastic: (params.get('elastic') ?? '').trim(),
      pulse: params.get('pulse') === '1'
    }
    try {
      updateSettings({
        redpanda: entered.redpanda === '' ? undefined : entered.redpanda,
        elastic: entered.elastic === '' ? undefined : entered.elastic,
        pulse: entered.pulse ? '1' : '0'
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return html(res, 400, settingsPage(entered, undefined, message))
    }
    void restart('应用设置已更新，正在重启服务')
    return html(res, 200, bootingPage('设置已保存，正在重启 Huly 与随包服务…'))
  }

  if (path === '/__restart' || path === '/__reboot') {
    void restart('手动重启')
    return html(res, 200, bootingPage('正在重启 Huly 与随包服务…'))
  }

  // 全文搜索 action 的后端接口：直接查 ES 的 fulltext 索引，返回匹配的议题/文档/消息。
  if (path === '/__api/search') {
    const config = currentConfig ?? loadConfig()
    const q = url.searchParams.get('q')?.trim()
    if (!q) return json(res, 400, { error: 'missing query parameter q' })
    const elastic = config.elastic
    if (!elastic) return json(res, 503, { error: 'Elasticsearch not configured' })
    try {
      const esUrl = `${elastic}/fulltext/_search?q=${encodeURIComponent(q)}&size=10`
      const esRes = await fetch(esUrl, { signal: AbortSignal.timeout(5000) })
      if (!esRes.ok) return json(res, esRes.status, { error: `ES returned ${esRes.status}` })
      const esData = (await esRes.json()) as { hits?: { hits?: Array<{ _source?: { title?: string; content?: string; _class?: string } }> } }
      const hits = (esData.hits?.hits ?? []).map((h) => ({
        title: h._source?.title,
        content: h._source?.content?.slice(0, 200),
        class: h._source?._class
      }))
      return json(res, 200, { q, hits })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return json(res, 500, { error: `ES query failed: ${message}` })
    }
  }

  // 没有随包的 rekoni：返回 404，让前端的附件识别安静地失败。
  if (path.startsWith('/__rekoni') || path.startsWith('/_rekoni')) {
    return json(res, 404, { error: 'rekoni is not bundled in this app' })
  }
  if (path.startsWith('/__unavailable') || path.startsWith('/_unavailable')) {
    return sendText(res, 404, '该集成没有随本应用部署（Gmail / Calendar / Telegram）。')
  }

  if (path === '/favicon.ico' && status.phase !== 'ready') {
    res.writeHead(204)
    res.end()
    return
  }

  if (status.phase !== 'ready' || targets === undefined) {
    if (wantsHtml(req, path)) return html(res, 200, statusPage())
    return sendText(res, 503, `Huly 尚未就绪：${status.stage}`)
  }

  const target = matchHttp(req.url ?? '/', targets)
  if (target === undefined) return sendText(res, 404, 'not found')
  if (target.kind === 'config') {
    await serveConfig(req, res, targets)
    return
  }
  proxyHttp(req, res, target)
}

const server = createServer((req, res) => {
  void handle(req, res).catch((error) => {
    say(`请求处理失败 ${req.method ?? ''} ${req.url ?? ''}：${error instanceof Error ? error.message : String(error)}`)
    if (!res.headersSent) sendText(res, 500, 'internal error')
    else res.end()
  })
})

server.on('upgrade', (req: IncomingMessage, socket, head: Buffer) => {
  if (status.phase !== 'ready' || targets === undefined) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    return
  }
  proxyUpgrade(req, socket as unknown as Socket, head, targets)
})

server.on('error', (error) => {
  console.error(`后端监听失败：${error.message}`)
  process.exit(1)
})

let closing = false
function shutdown (signal: string): void {
  if (closing) return
  closing = true
  epoch += 1
  targets = undefined
  say(`收到 ${signal}，正在停止随包服务…`)
  try {
    server.close()
  } catch {
    /* ignore */
  }
  const timer = setTimeout(() => process.exit(0), 9000)
  if (typeof timer.unref === 'function') timer.unref()
  void stopAll(6000).finally(() => process.exit(0))
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

server.listen(BACKEND_PORT, () => {
  say(`后端已监听 127.0.0.1:${BACKEND_PORT}`)
  bootPromise = runBoot(epoch)
})
