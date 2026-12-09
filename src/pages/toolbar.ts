// 注入到 Huly 页面里的工具条、无障碍增强与 Dopame actions 桥接。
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
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', 'Huly application toolbar')
  bar.innerHTML = '<b>HULY</b><span class="phase" data-phase>·</span>' +
    '<a href="/__status" target="_blank" rel="noopener" aria-label="Open status page">状态</a>' +
    '<a href="/__logs" target="_blank" rel="noopener" aria-label="Open logs page">日志</a>' +
    '<a href="/__settings" target="_blank" rel="noopener" aria-label="Open settings page">设置</a>' +
    '<a href="/__test" target="_blank" rel="noopener" aria-label="Open self-check page">自检</a>'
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

  // 无障碍增强：给 Huly UI 里缺少 aria-label 的关键控件补上名字，
  // 让总管（AI agent）能通过控件名读取和点击。MutationObserver 监听 DOM 变化，
  // 新元素出现时自动扫描并补标签。已标注的不会重复处理。
  const a11yRules = [
    { sel: 'button[class*="icon"]', label: function (el) { return el.title || el.getAttribute('aria-label') || 'Icon button' } },
    { sel: '[data-testid="search-button"], #statusbar-search', label: function () { return 'Search' } },
    { sel: 'input[placeholder*="Search"]', label: function (el) { return el.placeholder || 'Search input' } },
    { sel: 'input[placeholder*="channel" i]', label: function (el) { return el.placeholder || 'Channel name' } },
    { sel: '.ProseMirror[contenteditable="true"]', label: function () { return 'Document editor' } },
    { sel: 'button[class*="sidebar"][class*="toggle"], [data-testid="sidebar-toggle"]', label: function () { return 'Toggle sidebar' } },
    { sel: '[class*="navigator"] button:not([aria-label])', label: function (el) { return el.textContent.trim() || 'Navigation button' } },
    { sel: 'div[class*="chat"] textarea, div[class*="chat"] input[placeholder*="message" i]', label: function (el) { return el.placeholder || 'Chat message input' } },
    { sel: 'div[class*="board"] div[class*="card"]', label: function (el) { var t = el.querySelector('[class*="title"]'); return (t && t.textContent.trim()) || 'Board card' } },
    { sel: '[class*="kanban"] [class*="column"] > [class*="header"]', label: function (el) { return el.textContent.trim() || 'Board column' } }
  ]
  var labeled = new WeakSet()
  function applyA11y () {
    for (var i = 0; i < a11yRules.length; i++) {
      var rule = a11yRules[i]
      var els = document.querySelectorAll(rule.sel)
      for (var j = 0; j < els.length; j++) {
        var el = els[j]
        if (labeled.has(el)) continue
        if (el.getAttribute('aria-label')) { labeled.add(el); continue }
        var text = el.textContent.trim()
        if (text && text.length < 80) {
          el.setAttribute('aria-label', text)
        } else {
          el.setAttribute('aria-label', rule.label(el))
        }
        labeled.add(el)
      }
    }
  }
  applyA11y()
  var mo = new MutationObserver(function () { setTimeout(applyA11y, 100) })
  mo.observe(document.body || document.documentElement, { childList: true, subtree: true })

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
      m.handle('open_test', async () => {
        window.open('/__test', '_blank')
        return { ok: true, output: { path: '/__test' } }
      })
      m.handle('restart_services', async () => {
        const res = await fetch('/__restart', { method: 'POST' })
        if (!res.ok) return { ok: false, error: { code: 'RESTART_FAILED', message: 'HTTP ' + res.status } }
        return { ok: true, output: { message: 'Restart initiated' } }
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
