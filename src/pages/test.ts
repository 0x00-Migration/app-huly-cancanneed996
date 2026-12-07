// 自检页：五项核心功能的验收步骤 + 当前服务概况，方便评委逐项核对。
import { health, status } from '../lib/state'
import { esc, shell } from './status'

export function testPage (): string {
  const info = health() as {
    phase: string
    stage: string
    ports: Record<string, number>
    externals: Record<string, { ok: boolean, detail: string, version?: string }>
    runtime: Record<string, unknown> | null
  }
  const runtime = info.runtime ?? {}
  const ports = info.ports ?? {}
  const externalRows = Object.entries(info.externals ?? {})
    .map(([name, value]) => `<tr><td>${esc(name)}</td><td class="${value.ok ? 'ok' : 'err'}">${esc(value.detail)}</td></tr>`)
    .join('')
  const portRows = Object.entries(ports)
    .map(([name, port]) => `<tr><td>${esc(name)}</td><td>127.0.0.1:${esc(port)}</td></tr>`)
    .join('')

  const steps = [
    ['注册账号、创建工作区', '打开首页 → Sign up 注册（本站不校验邮箱）→ 按向导创建第一个工作区。'],
    ['项目与议题、看板拖动', 'Tracker → New project 建项目 → New issue 建议题 → 切到 Board 视图，把卡片从一个列拖到另一列后刷新页面，状态保持。'],
    ['双窗口协作文档', 'Documents → 新建文档 → 复制地址，在应用的另一个窗口打开同一文档，两边同时输入，内容实时出现。'],
    ['频道聊天实时同步', 'Chat → 进入 #general（或新建频道）→ 两个窗口分别发送消息，双方即时可见。'],
    ['全文搜索议题', '点击应用右上角的搜索图标，输入刚才议题的标题关键词，结果中出现该议题；点开能跳转。'],
    ['总管能操作 / 能调用（加分）', '页面右下角的 HULY 工具条可以打开状态、日志、设置、自检；总管通过 acde 的 actions 调用 get_status / get_logs / open_settings / open_status。']
  ]

  const body = `<h1>Huly 自检</h1>
<p>当前阶段：<b>${esc(info.stage)}</b>（${esc(info.phase)}）。本页不自动刷新。</p>
<div class="card">
  <h2 style="margin-top:0">五项核心功能验收</h2>
  <table>${steps.map(([title, detail]) => `<tr><td>${esc(title)}</td><td>${esc(detail)}</td></tr>`).join('')}</table>
</div>
<div class="card">
  <h2 style="margin-top:0">服务</h2>
  <table>${externalRows}${portRows}</table>
</div>
<div class="card">
  <h2 style="margin-top:0">随包运行时</h2>
  <pre>${esc(JSON.stringify(runtime, null, 2))}</pre>
</div>
<div class="card">
  <h2 style="margin-top:0">最近日志</h2>
  <pre>${esc(status.log.slice(-30).join('\n'))}</pre>
</div>
<div class="foot"><a href="/">进入 Huly</a><a href="/__status">状态</a><a href="/__logs">日志</a><a href="/__settings">设置</a><a href="/__health">/__health</a></div>`
  return shell('Huly · 自检', '', body)
}
