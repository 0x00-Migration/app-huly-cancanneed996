// 启动中 / 等待现场服务 / 出错时给页面；不依赖任何前端资源，纯 HTML。
import { status } from '../lib/state'
import { missingExternals } from '../lib/externals'

export const esc = (value: unknown): string =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

export const shell = (title: string, head: string, body: string): string => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${head}
<style>
  :root { color-scheme: light dark; --bg:#f6f5fa; --fg:#1f1d26; --muted:#6b6880; --card:#fff; --line:#e3e0ee; --accent:#6c5ce7; --warn:#b26a00; --err:#b3261e; --ok:#1e7a46; }
  @media (prefers-color-scheme: dark) { :root { --bg:#17161d; --fg:#eceaf4; --muted:#a5a1b5; --card:#211f2a; --line:#37343f; --accent:#a99bff; --warn:#ffb95e; --err:#ff8a80; --ok:#7bdcae; } }
  * { box-sizing: border-box }
  body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans SC", sans-serif; }
  main { max-width: 880px; margin: 0 auto; padding: 40px 24px 80px; }
  h1 { font-size: 24px; margin: 0 0 4px; letter-spacing: .01em }
  h2 { font-size: 16px; margin: 28px 0 10px }
  p { margin: 8px 0; color: var(--muted) }
  a { color: var(--accent) }
  .card { background: var(--card); border:1px solid var(--line); border-radius: 14px; padding: 20px 22px; margin-top: 18px; }
  .row { display:flex; gap:12px; align-items:center; flex-wrap:wrap }
  .pill { display:inline-flex; align-items:center; gap:8px; border:1px solid var(--line); border-radius:999px; padding:5px 12px; font-size:13px; color:var(--muted) }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--muted) }
  .ok .dot { background: var(--ok) } .warn .dot { background: var(--warn) } .err .dot { background: var(--err) }
  .ok { color: var(--ok) } .warn { color: var(--warn) } .err { color: var(--err) }
  table { width:100%; border-collapse: collapse; margin-top:8px }
  td { border-top: 1px solid var(--line); padding: 8px 0; vertical-align: top }
  td:first-child { width: 160px; color: var(--muted) }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px }
  pre { background: rgba(127,127,127,.08); border-radius: 10px; padding: 12px 14px; overflow:auto; max-height: 320px; white-space: pre-wrap; word-break: break-all }
  input[type=text], input[type=url] { width:100%; padding: 10px 12px; border-radius: 10px; border:1px solid var(--line); background: var(--bg); color: var(--fg); font: inherit }
  button { border:0; border-radius: 10px; padding: 10px 18px; font: inherit; font-weight: 600; background: var(--accent); color: #fff; cursor: pointer }
  button.ghost { background: transparent; color: var(--accent); border:1px solid var(--line) }
  label { display:block; font-size:13px; color:var(--muted); margin: 14px 0 6px }
  .spinner { width:18px; height:18px; border-radius:50%; border:2px solid var(--line); border-top-color: var(--accent); animation: spin 1s linear infinite; display:inline-block }
  @keyframes spin { to { transform: rotate(360deg) } }
  details { margin-top: 14px } summary { cursor:pointer; color: var(--accent) }
  .foot { margin-top: 26px; font-size: 13px; color: var(--muted) }
  .foot a { margin-right: 14px }
</style>
</head>
<body><main>
${body}
</main></body></html>`

function externalRows (): string {
  const lines: string[] = []
  for (const [name, value] of [
    ['Redpanda（Kafka）', status.externals.redpanda],
    ['Elasticsearch（7.x）', status.externals.elastic]
  ] as const) {
    lines.push(
      `<tr><td>${esc(name)}</td><td><span class="${value.ok ? 'ok' : 'err'}">${value.ok ? '●' : '●'} ${esc(value.detail)}</span></td></tr>`
    )
  }
  return lines.join('')
}

function logTail (): string {
  const text = status.log.slice(-16).join('\n')
  return text ? `<h2>启动日志（最近 16 行）</h2><pre>${esc(text)}</pre>` : ''
}

function externalHelp (): string {
  const missing = missingExternals()
  if (missing.length === 0) return ''
  return `<div class="card">
  <h2 style="margin-top:0">需要先安装并启动：${esc(missing.join('、'))}</h2>
  <p>这两项按比赛要求由现场安装，不随应用打包。默认地址是 Redpanda <code>127.0.0.1:9092</code>、Elasticsearch <code>http://127.0.0.1:9200</code>；地址不同可以在 <a href="/__settings">设置</a> 里改。</p>
  <details>
    <summary>Redpanda v24.3.6（Kafka API）启动示例</summary>
    <pre>docker run -d --name huly-redpanda -p 9092:9092 \\
  docker.redpanda.com/redpandadata/redpanda:v24.3.6 \\
  redpanda start --overprovisioned --smp 1 --memory 1G --reserve-memory 0M \\
  --node-id 0 --check=false \\
  --kafka-addr PLAINTEXT://0.0.0.0:9092 \\
  --advertise-kafka-addr PLAINTEXT://localhost:9092</pre>
  </details>
  <details>
    <summary>Elasticsearch 7.14.2 启动示例</summary>
    <pre>docker run -d --name huly-elastic -p 9200:9200 \\
  -e discovery.type=single-node -e ES_JAVA_OPTS="-Xms1g -Xmx1g" \\
  docker.elastic.co/elasticsearch/elasticsearch:7.14.2</pre>
  </details>
  <p style="margin-top:12px">装好以后不用重启应用，页面会自动继续（每 5 秒检查一次）。</p>
</div>`
}

export function statusPage (): string {
  const waiting = status.phase === 'waiting'
  const error = status.phase === 'error'
  const phase =
    status.phase === 'ready'
      ? '已就绪'
      : waiting
        ? '等待现场服务'
        : error
          ? '启动失败'
          : '正在启动'
  const head = waiting || status.phase === 'starting' ? '<meta http-equiv="refresh" content="5">' : ''
  const body = `<h1>Huly</h1>
<p>团队成员、项目议题、文档协同、聊天与全文搜索，全在这一个应用里。</p>
<div class="card">
  <div class="row">
    <span class="pill ${waiting ? 'warn' : error ? 'err' : 'ok'}"><span class="dot"></span>${phase}</span>
    ${status.phase === 'starting' ? '<span class="spinner"></span>' : ''}
    <span style="color:var(--muted)">${esc(status.stage)}</span>
  </div>
  ${error ? `<p class="err" style="margin-top:14px">${esc(status.error)}</p>` : ''}
  ${error ? `<p><a class="pill" href="/__logs">查看日志</a> <a class="pill" href="/__restart">重启应用</a></p>` : ''}
  <table>${externalRows()}</table>
</div>
${waiting ? externalHelp() : ''}
${status.phase === 'starting' ? '<p>首次启动要初始化 PostgreSQL、MinIO 和服务进程，通常需要几十秒；页面会自动刷新。</p>' : ''}
${logTail()}
<div class="foot"><a href="/__logs">日志</a><a href="/__settings">设置</a><a href="/__status">状态</a></div>`
  return shell('Huly · ' + phase, head, body)
}

export function settingsPage (
  values: { redpanda: string; elastic: string; pulse: boolean },
  message?: string,
  error?: string
): string {
  const body = `<h1>Huly 设置</h1>
<p>现场服务的地址与可选服务。保存后应用会重启内部服务（数据保留）。</p>
${message ? `<div class="card"><p class="ok">${esc(message)}</p></div>` : ''}
${error ? `<div class="card"><p class="err">${esc(error)}</p></div>` : ''}
<form class="card" method="post" action="/__settings/save">
  <label>Redpanda（Kafka）地址</label>
  <input type="text" name="redpanda" value="${esc(values.redpanda)}" placeholder="127.0.0.1:9092">
  <label>Elasticsearch 地址（需要 7.x）</label>
  <input type="url" name="elastic" value="${esc(values.elastic)}" placeholder="http://127.0.0.1:9200">
  <label style="display:flex;gap:10px;align-items:center;margin-top:18px;color:var(--fg)">
    <input type="checkbox" name="pulse" value="1" ${values.pulse ? 'checked' : ''} style="width:auto">
    启用 HulyPulse（Rust 实时通知服务，内存后端）
  </label>
  <div class="row" style="margin-top:22px"><button type="submit">保存并重启服务</button><a class="pill" href="/">返回</a></div>
</form>
<div class="card">
  <h2 style="margin-top:0">当前状态</h2>
  <table>${externalRows()}</table>
</div>
<div class="foot"><a href="/__logs">日志</a><a href="/">首页</a></div>`
  return shell('Huly · 设置', '', body)
}

export function logsPage (): string {
  const body = `<h1>Huly 日志</h1>
<p>应用与随包服务的启动日志（内存里最近 ${status.log.length} 行）。完整日志在应用数据目录的 logs/ 下。</p>
<pre>${esc(status.log.slice(-200).join('\n'))}</pre>
<div class="foot"><a href="/">返回</a><a href="/__settings">设置</a><a href="/__health">/__health</a></div>`
  return shell('Huly · 日志', '', body)
}

export function bootingPage (message: string): string {
  const body = `<h1>Huly</h1>
<p>${esc(message)}</p>
<div class="card"><div class="row"><span class="spinner"></span><span>正在重启服务，页面会自动刷新…</span></div></div>
<script>setTimeout(() => location.assign('/'), 2500)</script>`
  return shell('Huly · 重启中', '', body)
}
