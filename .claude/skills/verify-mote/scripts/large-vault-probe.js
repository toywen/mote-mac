;(() => {
  // Read-only probes: event times, the first time each state shows, and a heartbeat to main.
  const now = () => performance.now()
  const p = (window.__perf = { marks: {}, beats: [], events: [] })
  addEventListener(
    'click',
    (e) => {
      const t = e.target.closest('button, [role=treeitem], [role=menuitem]')
      p.events.push([
        'click',
        t ? t.getAttribute('aria-label') || t.textContent.trim().slice(0, 20) : '',
        now()
      ])
    },
    true
  )
  addEventListener('keydown', (e) => p.events.push(['key', e.key, now()]), true)
  addEventListener(
    'input',
    (e) => p.events.push(['input', e.target.value?.slice(0, 20) ?? '', now()]),
    true
  )
  const item = (name) => document.querySelector(`[role="treeitem"][aria-label="${name}"]`)
  const dialog = () =>
    document.querySelector('[role="dialog"][aria-label="更新内部链接"]')?.textContent ?? ''
  const checks = {
    tree: () => item('00_Inbox'),
    backlinks: () => document.querySelector('[aria-label="反向链接数"]')?.textContent === '100',
    results: () => document.querySelector('[data-query="原子观点"]'),
    noteDialog: () => dialog().includes('笔记'),
    noteRenamed: () => item('Hub-Note-Renamed'),
    folderDialog: () => dialog().includes('文件夹'),
    folderRenamed: () => item('Daily-renamed')
  }
  const look = () => {
    for (const [name, check] of Object.entries(checks))
      if (p.marks[name] === undefined && check()) p.marks[name] = now()
  }
  new MutationObserver(look).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true
  })
  ;(async () => {
    while (!p.stop) {
      const start = now()
      await window.mote.getAppVersion()
      p.beats.push([start, now() - start])
      await new Promise((done) => setTimeout(done, 20))
    }
  })()
  return 'installed'
})()
