// 注入到 Huly 页面里的工具条与 Dopame actions 桥接。
export function toolbarScript (): string {
  return `(() => {
  if (window.__hulyAcdeToolbar) return
  window.__hulyAcdeToolbar = true

  const css = document.createElement('style')
  css.textContent = \`
    #acde-huly-bar { position: fixed; right: 14px; bottom: 14px; z-index: 2147483000; display: flex; gap: 2px; align-items: center;
      background: rgba(24,22,33,.92); color: #fff; border: 1px solid rgba(255,255,255,.16); border-radius: 999px;
      padding: 5px 7px 5px 12px; font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.28);
      backdrop-filter: blur(8px); }
    #acde-huly-bar b { font-weight: 700; letter-spacing: .04em; margin-right: 4px; color: #cfc8ff; }
    #acde-huly-bar a, #acde-huly-bar span.link { color: #fff; opacity: .82; text-decoration: none; padding: 3px 8px; border-radius: 999px; cursor: pointer; }
    #acde-huly-bar a:hover, #acde-huly-bar span.link:hover { opacity: 1; background: rgba(255,255,255,.12); }
    #acde-huly-bar .phase { opacity: .55; font-size: 11px; margin-right: 2px; }
  \`
  document.head.appendChild(css)

  const bar = document.createElement('div')
  bar.id = 'acde-huly-bar'
  bar.innerHTML = '<b>HULY</b><span class="phase" data-phase>·</span>' +
    '<a href="/__status" target="_blank" rel="noopener">状态</a>' +
    '<a href="/__logs" target="_blank" rel="noopener">日志</a>' +
    '<a href="/__settings" target="_blank" rel="noopener">设置</a>' +
    '<a href="/__test" target="_blank" rel="noopener">自检</a>'
  document.body.appendChild(bar)

  const phase = bar.querySelector('[data-phase]')
  const refresh = async () => {
    try {
      const data = await fetch('/__health', { cache: 'no-store' }).then(r => r.json())
      if (phase) phase.textContent = data.phase === 'ready' ? '就绪' : (data.phase || '')
    } catch {}
  }
  void refresh()
  setInterval(refresh, 30000)

  ;(async () => {
    try {
      const mod = await import('acde:actions')
      const m = mod.default || mod
      if (!m || typeof m.handle !== 'function') return
      m.handle('get_status', async () => {
        const data = await fetch('/__health', { cache: 'no-store' }).then(r => r.json())
        return { ok: true, output: data }
      })
      m.handle('get_logs', async (args) => {
        const data = await fetch('/__health', { cache: 'no-store' }).then(r => r.json())
        const limit = Math.min(Math.max(Number(args && args.lines) || 120, 1), 400)
        return { ok: true, output: { lines: (data.log || []).slice(-limit) } }
      })
      m.handle('open_settings', async () => {
        window.open('/__settings', '_blank')
        return { ok: true, output: { path: '/__settings' } }
      })
      m.handle('open_status', async () => {
        window.open('/__status', '_blank')
        return { ok: true, output: { path: '/__status' } }
      })
      m.handle('search', async (args) => {
        const q = String(args?.q ?? '').trim()
        if (!q) return { ok: false, error: { code: 'INVALID_ARGS', message: 'missing q' } }
        const res = await fetch('/__api/search?q=' + encodeURIComponent(q), { cache: 'no-store' })
        if (!res.ok) return { ok: false, error: { code: 'SEARCH_FAILED', message: 'HTTP ' + res.status } }
        const data = await res.json()
        return { ok: true, output: data }
      })
    } catch (err) {
      // 在普通浏览器里打开时没有 acde:actions，忽略即可。
    }
  })()
})()
`
}
