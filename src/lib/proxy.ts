// 单源反向代理：把 Dopame 页面域名的请求按上游 nginx 的规则转发给各 Huly 服务。
import { request as httpRequest, type IncomingMessage, type ServerResponse, type ClientRequest } from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import { publicOrigin } from './config'

export interface ProxyTargets {
  front: number
  account: number
  transactor: number
  collaborator: number
  stats?: number
  pulse?: number
}

interface PathTarget { port: number, path: string, kind: 'front' | 'config' | 'account' | 'transactor' | 'collaborator' | 'pulse' | 'stats' }

const splitUrl = (url: string): { pathname: string, query: string } => {
  const raw = url || '/'
  const index = raw.indexOf('?')
  return index < 0
    ? { pathname: raw, query: '' }
    : { pathname: raw.slice(0, index), query: raw.slice(index) }
}

const stripPrefix = (pathname: string, prefix: string): string => {
  const rest = pathname.slice(prefix.length)
  return rest === '' ? '/' : rest.startsWith('/') ? rest : '/' + rest
}

export function matchHttp (url: string, targets: ProxyTargets): PathTarget | undefined {
  const { pathname, query } = splitUrl(url)
  const withQuery = (path: string): string => path + query
  if (pathname === '/config.json') return { port: targets.front, path: withQuery(pathname), kind: 'config' }
  if (pathname.startsWith('/_accounts')) return { port: targets.account, path: withQuery(stripPrefix(pathname, '/_accounts')), kind: 'account' }
  if (pathname.startsWith('/_transactor')) return { port: targets.transactor, path: withQuery(stripPrefix(pathname, '/_transactor')), kind: 'transactor' }
  if (pathname.startsWith('/_collaborator')) return { port: targets.collaborator, path: withQuery(stripPrefix(pathname, '/_collaborator')), kind: 'collaborator' }
  if (pathname.startsWith('/_pulse') && targets.pulse !== undefined) {
    const rest = stripPrefix(pathname, '/_pulse')
    return { port: targets.pulse, path: withQuery(rest === '/' ? '/ws' : '/ws' + rest), kind: 'pulse' }
  }
  if (pathname.startsWith('/_stats') && targets.stats !== undefined) {
    return { port: targets.stats, path: withQuery(stripPrefix(pathname, '/_stats')), kind: 'stats' }
  }
  if (/^\/eyJ[^/]*/.test(pathname)) return { port: targets.transactor, path: withQuery(pathname), kind: 'transactor' }
  return { port: targets.front, path: withQuery(pathname), kind: 'front' }
}

export function matchUpgrade (url: string, targets: ProxyTargets): PathTarget | undefined {
  const { pathname, query } = splitUrl(url)
  const withQuery = (path: string): string => path + query
  if (pathname.startsWith('/_transactor')) return { port: targets.transactor, path: withQuery(stripPrefix(pathname, '/_transactor')), kind: 'transactor' }
  if (pathname.startsWith('/_collaborator')) return { port: targets.collaborator, path: withQuery(stripPrefix(pathname, '/_collaborator')), kind: 'collaborator' }
  if (pathname.startsWith('/_pulse') && targets.pulse !== undefined) {
    const rest = stripPrefix(pathname, '/_pulse')
    return { port: targets.pulse, path: withQuery(rest === '/' ? '/ws' : '/ws' + rest), kind: 'pulse' }
  }
  if (/^\/eyJ[^/]*/.test(pathname)) return { port: targets.transactor, path: withQuery(pathname), kind: 'transactor' }
  return undefined
}

function requestHeaders (req: IncomingMessage, port: number, identityEncoding: boolean): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade'].includes(name)) continue
    if (identityEncoding && name === 'accept-encoding') continue
    headers[name] = value
  }
  headers.host = `127.0.0.1:${port}`
  const remote = req.socket.remoteAddress
  if (remote !== undefined) headers['x-forwarded-for'] = remote
  headers['x-forwarded-host'] = String(req.headers.host ?? '')
  const proto = String(req.headers['x-forwarded-proto'] ?? ((req.socket as any).encrypted === true ? 'https' : 'http'))
  headers['x-forwarded-proto'] = proto
  return headers
}

function responseHeaders (headers: Record<string, unknown>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    if (['connection', 'keep-alive', 'transfer-encoding'].includes(name)) continue
    out[name] = value as string | string[]
  }
  return out
}

export function sendText (res: ServerResponse, code: number, body: string, type = 'text/plain; charset=utf-8'): void {
  if (res.headersSent) return
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(body)
}

function gatewayPage (res: ServerResponse, port: number, detail: string): void {
  sendText(res, 502, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Huly · 服务暂不可用</title>
<style>body{font:15px/1.6 system-ui,sans-serif;background:#17161d;color:#eceaf4;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:520px;padding:32px}a{color:#a99bff}</style></head>
<body><main><h1>Huly 服务暂不可用</h1><p>${detail}</p><p>端口 <code>${port}</code> 没有响应；应用会自动重启服务，请稍后刷新。</p>
<p><a href="/__status">查看状态</a> · <a href="/__logs">查看日志</a></p><script>setTimeout(()=>location.reload(),3000)</script></main></body></html>`, 'text/html; charset=utf-8')
}

const MAX_HTML = 4 * 1024 * 1024

export function proxyHttp (req: IncomingMessage, res: ServerResponse, target: PathTarget): void {
  const method = req.method ?? 'GET'
  const acceptHtml = method === 'GET' && String(req.headers.accept ?? '').includes('text/html')
  const headers = requestHeaders(req, target.port, acceptHtml)
  const upstream: ClientRequest = httpRequest({ host: '127.0.0.1', port: target.port, method, path: target.path, headers }, (upRes) => {
    const type = String(upRes.headers['content-type'] ?? '')
    const isHtml = type.includes('text/html')
    const canInject = isHtml && method === 'GET' && upRes.statusCode === 200 && upRes.headers['content-encoding'] === undefined
    if (!canInject) {
      res.writeHead(upRes.statusCode ?? 502, responseHeaders(upRes.headers))
      upRes.pipe(res)
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let overflow = false
    upRes.on('data', (chunk: Buffer) => {
      if (overflow) return
      size += chunk.length
      if (size > MAX_HTML) {
        overflow = true
        const headers = responseHeaders(upRes.headers)
        delete headers['content-length']
        res.writeHead(upRes.statusCode ?? 200, { ...headers, 'cache-control': 'no-store' })
        for (const item of chunks) res.write(item)
        res.write(chunk)
        upRes.pipe(res)
        return
      }
      chunks.push(chunk)
    })
    upRes.on('end', () => {
      if (overflow) {
        res.end()
        return
      }
      let html = Buffer.concat(chunks).toString('utf8')
      const tag = '<script src="/__toolbar.js" defer></script>'
      html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${tag}</body>`) : html + tag
      const headers = responseHeaders(upRes.headers)
      delete headers['content-length']
      res.writeHead(upRes.statusCode ?? 200, { ...headers, 'cache-control': 'no-store' })
      res.end(html)
    })
    upRes.on('error', () => { if (!res.headersSent) sendText(res, 502, 'upstream read error') })
  })
  upstream.setTimeout(120000, () => upstream.destroy(new Error('proxy timeout')))
  upstream.on('error', () => gatewayPage(res, target.port, '上游服务连接失败。'))
  req.pipe(upstream)
}

function origin (req: IncomingMessage, secure: boolean): string {
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').trim()
  if (host === '') return publicOrigin()
  const proto = String(req.headers['x-forwarded-proto'] ?? (secure ? 'https' : 'http')).split(',')[0].trim()
  return `${proto}://${host}`
}

export async function serveConfig (req: IncomingMessage, res: ServerResponse, targets: ProxyTargets): Promise<void> {
  const base = origin(req, req.socket.encrypted === true)
  const ws = base.replace(/^http/, 'ws')
  let upstream: Record<string, unknown> = {}
  try {
    upstream = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const request = httpRequest({
        host: '127.0.0.1',
        port: targets.front,
        method: 'GET',
        path: '/config.json',
        headers: { host: `127.0.0.1:${targets.front}`, accept: 'application/json', 'accept-encoding': 'identity' },
        timeout: 5000
      }, (upRes) => {
        if ((upRes.statusCode ?? 500) >= 400) {
          reject(new Error('config status ' + String(upRes.statusCode)))
          upRes.resume()
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        upRes.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 1024 * 1024) {
            reject(new Error('config too large'))
            upRes.destroy()
            return
          }
          chunks.push(chunk)
        })
        upRes.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (err) {
            reject(err)
          }
        })
        upRes.on('error', reject)
      })
      request.on('timeout', () => request.destroy(new Error('config timeout')))
      request.on('error', reject)
      request.end()
    })
  } catch {
    upstream = {
      ACCOUNTS_URL: '/_accounts',
      MODEL_VERSION: '0.7.437',
      VERSION: '0.7.437',
      TITLE: 'Huly',
      DEFAULT_LANGUAGE: 'en'
    }
  }

  const config = {
    ...upstream,
    ACCOUNTS_URL: `${base}/_accounts`,
    COLLABORATOR_URL: `${ws}/_collaborator`,
    TRANSACTOR_OVERRIDE: `${ws}/_transactor`,
    PULSE_URL: targets.pulse !== undefined ? `${ws}/_pulse` : '',
    REKONI_URL: `${base}/__rekoni`,
    UPLOAD_URL: '/files',
    CALENDAR_URL: `${base}/__unavailable`,
    GMAIL_URL: `${base}/__unavailable`,
    TELEGRAM_URL: `${base}/__unavailable`
  }
  const body = JSON.stringify(config)
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store'
  })
  res.end(body)
}

export function proxyUpgrade (req: IncomingMessage, socket: Socket, head: Buffer, targets: ProxyTargets): void {
  const target = matchUpgrade(req.url ?? '/', targets)
  if (target === undefined) {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    return
  }
  const upstream = netConnect({ host: '127.0.0.1', port: target.port })
  const fail = (): void => {
    if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    upstream.destroy()
  }
  upstream.on('connect', () => {
    try {
      const lines = [`GET ${target.path} HTTP/1.1`, `Host: 127.0.0.1:${target.port}`]
      const raw = req.rawHeaders
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const name = raw[i]
        const lower = name.toLowerCase()
        if (['host', 'connection', 'upgrade', 'proxy-connection', 'keep-alive', 'transfer-encoding'].includes(lower)) continue
        lines.push(`${name}: ${raw[i + 1]}`)
      }
      lines.push('Connection: Upgrade', 'Upgrade: websocket', '', '')
      upstream.write(lines.join('\r\n'))
      if (head.length > 0) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
      socket.setNoDelay(true)
      upstream.setNoDelay(true)
    } catch {
      fail()
    }
  })
  upstream.on('error', fail)
  upstream.on('close', () => { if (!socket.destroyed) socket.destroy() })
  socket.on('error', () => upstream.destroy())
  socket.on('close', () => upstream.destroy())
}
