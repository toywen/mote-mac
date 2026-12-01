#!/usr/bin/env node
// Measures what a visitor gets from a landing page, in Chromium, for each page given.
//   node tools/landing-audit.mjs <page.html> [<page.html> ...] [--json <out.json>]
// axe-core is not a dependency. Install it once next to the script or point AXE_CORE at axe.min.js:
//   npm i --no-save axe-core
// Checks, per page:
//   - downloads: the first .btn-ink in <main> for five visitors (Apple-chip Mac, Intel Mac, Safari
//     with an unknown chip, iPhone, Windows). A Mac visitor needs a .dmg that answers 200 and runs on
//     that chip. Other visitors need a primary button that is not a .dmg. Every release link in the
//     page is fetched too. The GitHub releases API is fetched once for real and replayed to each load.
//   - axe: WCAG 2.2 AA and best-practice violations, light and dark at 1440 px, light at 390 px.
//   - layout at 320 to 1440 px: text pushed past the viewport, targets under 24 px, text under 12 px.
//   - keyboard: controls a mouse can click but Tab cannot reach, tab stops with no focus ring.
//   - dead clicks: clickable-looking elements whose click changes nothing.
//   - first screen: which visitor questions the first 1440x900 and 390x844 screens answer.
//   - LCP and CLS on a 390 px phone with 4x CPU slowdown.
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const args = process.argv.slice(2)
const jsonAt = args.indexOf('--json')
const jsonOut = jsonAt === -1 ? null : args[jsonAt + 1]
const valueAt = new Set(
  [jsonAt, args.indexOf('--release')].filter((i) => i !== -1).map((i) => i + 1)
)
const pages = args.filter((a, i) => !a.startsWith('--') && !valueAt.has(i))
if (pages.length === 0) {
  console.error('usage: node tools/landing-audit.mjs <page.html> [...] [--json out.json]')
  process.exit(2)
}

function axeSource() {
  if (process.env.AXE_CORE) return readFileSync(process.env.AXE_CORE, 'utf8')
  for (const base of [process.cwd() + '/', import.meta.url]) {
    try {
      return readFileSync(createRequire(base).resolve('axe-core/axe.min.js'), 'utf8')
    } catch {
      // try the next place
    }
  }
  console.error('axe-core not found. Run `npm i --no-save axe-core` or set AXE_CORE=<axe.min.js>.')
  process.exit(2)
}
const AXE = axeSource()

// GitHub is often unreachable from China, where this runs. --release <file> replays a saved
// response of the releases API instead, and a link that never answers reports status 0.
const RELEASES_API = 'https://api.github.com/repos/toywen/mote-mac/releases/latest'
const releaseAt = args.indexOf('--release')
const releaseJson =
  releaseAt !== -1
    ? readFileSync(args[releaseAt + 1], 'utf8')
    : await fetch(RELEASES_API, {
        headers: { accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(20000)
      })
        .then((r) => (r.ok ? r.text() : null))
        .catch(() => null)
if (!releaseJson) console.error('releases API unreachable; pages see it fail')

const statusCache = new Map()
async function headStatus(url) {
  for (let i = 0; i < 3; i++) {
    const status = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(20000)
    })
      .then((r) => r.status)
      .catch(() => 0)
    if (status !== 0) return status
  }
  return 0
}
function httpStatus(url) {
  if (!statusCache.has(url)) statusCache.set(url, headStatus(url))
  return statusCache.get(url)
}

const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
const MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
const brands = [{ brand: 'Google Chrome', version: '142' }]
const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

// runs: the builds that start on this visitor's machine. Safari hides the chip, so only universal is safe.
const VISITORS = [
  {
    id: 'Mac, Apple chip, Chrome',
    ua: MAC_CHROME,
    ch: { platform: 'macOS', architecture: 'arm', bitness: '64' },
    runs: ['arm64', 'universal']
  },
  {
    id: 'Mac, Intel, Chrome',
    ua: MAC_CHROME,
    ch: { platform: 'macOS', architecture: 'x86', bitness: '64' },
    runs: ['x64', 'universal']
  },
  { id: 'Mac, Safari', ua: MAC_SAFARI, runs: ['universal'] },
  { id: 'iPhone, Safari', ua: IPHONE, phone: true, runs: null },
  {
    id: 'Windows, Chrome',
    ua: WINDOWS,
    ch: { platform: 'Windows', architecture: 'x86', bitness: '64' },
    runs: null
  }
]

function serve(file) {
  const html = readFileSync(file)
  const server = createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?') || req.url.startsWith('/#')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)))
}

async function open(browser, url, { ua, ch, phone, viewport, dark, slow } = {}) {
  const context = await browser.newContext({
    viewport: viewport ?? (phone ? PHONE : DESKTOP),
    deviceScaleFactor: 1,
    isMobile: !!phone,
    hasTouch: !!phone,
    colorScheme: dark ? 'dark' : 'light',
    userAgent: ua ?? MAC_CHROME
  })
  await context.route('https://api.github.com/**', (route) =>
    releaseJson && route.request().url().startsWith(RELEASES_API)
      ? route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: releaseJson
        })
      : route.fulfill({ status: 503, body: '' })
  )
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  if (ch) {
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: ua,
      userAgentMetadata: {
        brands,
        fullVersionList: brands,
        platform: ch.platform,
        platformVersion: '15.0.0',
        architecture: ch.architecture,
        bitness: ch.bitness,
        model: '',
        mobile: false
      }
    })
  } else {
    // Safari has no navigator.userAgentData and reports a generic GPU name.
    await page.addInitScript(() => {
      delete Navigator.prototype.userAgentData
      const get = WebGLRenderingContext.prototype.getParameter
      WebGLRenderingContext.prototype.getParameter = function (p) {
        return p === 0x9246 || p === 0x1f01 ? 'Apple GPU' : get.call(this, p)
      }
    })
  }
  if (slow) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await page.addInitScript(() => {
    window.__lcp = 0
    window.__cls = 0
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__lcp = e.startTime
    }).observe({ type: 'largest-contentful-paint', buffered: true })
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value
    }).observe({ type: 'layout-shift', buffered: true })
  })
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForTimeout(1200)
  return { context, page }
}

function archOf(href) {
  if (!href) return null
  if (/-arm64\.dmg$/.test(href)) return 'arm64'
  if (/-universal\.dmg$/.test(href)) return 'universal'
  if (/\.dmg$/.test(href)) return 'x64'
  return null
}

async function downloads(browser, url) {
  const rows = []
  for (const v of VISITORS) {
    const { context, page } = await open(browser, url, v)
    const cta = await page.evaluate(() => {
      const visible = (el) => {
        const r = el.getBoundingClientRect()
        const s = getComputedStyle(el)
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
      }
      const el = [...document.querySelectorAll('main .btn-ink')].find(visible)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return {
        text: el.innerText.replace(/\s+/g, ' ').trim(),
        href: el.href || null,
        onFirstScreen: r.top >= 0 && r.bottom <= innerHeight
      }
    })
    await context.close()
    const arch = archOf(cta?.href)
    const status = cta?.href && /^https?:/.test(cta.href) ? await httpStatus(cta.href) : null
    let outcome
    if (!cta) outcome = 'no button'
    else if (v.runs) {
      if (arch && status !== 200) outcome = `broken (${status})`
      else if (arch && !v.runs.includes(arch)) outcome = `wrong build (${arch})`
      else if (arch) outcome = 'works'
      else outcome = 'no direct download'
    } else outcome = arch ? 'pushes a .dmg this device cannot open' : 'works'
    rows.push({
      visitor: v.id,
      button: cta?.text ?? null,
      href: cta?.href ?? null,
      status,
      outcome
    })
  }
  return rows
}

async function releaseLinks(browser, url) {
  const { context, page } = await open(browser, url)
  const hrefs = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll('a[href]')]
        .map((a) => a.href)
        .filter((h) => /github\.com\/toywen\/mote-mac\/releases/.test(h))
    )
  ])
  await context.close()
  const links = []
  for (const href of hrefs) links.push({ href, status: await httpStatus(href) })
  return { total: links.length, broken: links.filter((l) => l.status !== 200), links }
}

async function axe(browser, url, opts) {
  const { context, page } = await open(browser, url, opts)
  await page.addScriptTag({ content: AXE })
  const result = await page.evaluate(() =>
    window.axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']
      }
    })
  )
  await context.close()
  const byImpact = { critical: 0, serious: 0, moderate: 0, minor: 0 }
  const rules = []
  for (const v of result.violations) {
    byImpact[v.impact] += v.nodes.length
    rules.push({ id: v.id, impact: v.impact, nodes: v.nodes.length })
  }
  const nodes = Object.values(byImpact).reduce((a, b) => a + b, 0)
  return { nodes, byImpact, rules }
}

// Runs in the page. Shared helpers for the layout, keyboard and first-screen checks.
const PAGE_HELPERS = () => {
  window.__visible = (el) => {
    const s = getComputedStyle(el)
    if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return false
    for (let p = el.parentElement; p; p = p.parentElement) {
      const ps = getComputedStyle(p)
      if (ps.display === 'none' || +ps.opacity === 0 || ps.visibility === 'hidden') return false
    }
    return true
  }
  window.__textLeaves = () =>
    [...document.body.querySelectorAll('*')].filter(
      (el) =>
        ![...el.childNodes].every((n) => n.nodeType !== 3 || !n.textContent.trim()) &&
        !['SCRIPT', 'STYLE'].includes(el.tagName) &&
        window.__visible(el)
    )
  window.__isNativeFocusable = (el) =>
    el.matches(
      'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'
    )
  // Topmost elements that look clickable: the cursor turns into a hand there and not on the parent.
  window.__clickables = () =>
    [...document.body.querySelectorAll('*')].filter((el) => {
      if (!window.__visible(el)) return false
      const pointer = getComputedStyle(el).cursor === 'pointer'
      if (!pointer && !window.__isNativeFocusable(el)) return false
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (window.__isNativeFocusable(p)) return false
        if (getComputedStyle(p).cursor === 'pointer' && pointer) return false
      }
      return true
    })
}

async function layout(browser, url, width) {
  const viewport = { width, height: 800 }
  const { context, page } = await open(browser, url, {
    viewport,
    phone: width <= 430,
    ua: width <= 430 ? IPHONE : MAC_CHROME
  })
  await page.evaluate(PAGE_HELPERS)
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth
    let offscreen = 0
    const offscreenSamples = []
    let tinyText = 0
    let tinyMockText = 0
    for (const el of window.__textLeaves()) {
      let rect = el.getBoundingClientRect()
      let left = rect.left
      let right = rect.right
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX
        if (ox !== 'visible') {
          const pr = p.getBoundingClientRect()
          left = Math.max(left, pr.left)
          right = Math.min(right, pr.right)
        }
      }
      if (right - left > 0 && (right > vw + 1 || left < -1)) {
        offscreen++
        if (offscreenSamples.length < 5) offscreenSamples.push(el.textContent.trim().slice(0, 24))
      }
      // Text inside the Mac and iPhone mock-ups copies the app's own sizes, so it counts apart.
      if (parseFloat(getComputedStyle(el).fontSize) < 12) {
        if (el.closest('.mac-shell, .iphone-chassis')) tinyMockText++
        else tinyText++
      }
    }
    let smallTargets = 0
    const smallSamples = []
    for (const el of window.__clickables()) {
      const rect = el.getBoundingClientRect()
      if (rect.width >= 24 && rect.height >= 24) continue
      // WCAG 2.5.8 exempts a link inside a sentence.
      const parentText = el.parentElement?.textContent.length ?? 0
      if (getComputedStyle(el).display === 'inline' && parentText > el.textContent.length + 10)
        continue
      smallTargets++
      if (smallSamples.length < 5)
        smallSamples.push((el.getAttribute('aria-label') || el.textContent).trim().slice(0, 20))
    }
    const html = document.documentElement
    const saved = [html.style.overflowX, document.body.style.overflowX]
    html.style.overflowX = 'visible'
    document.body.style.overflowX = 'visible'
    const overflowPx = Math.max(0, html.scrollWidth - vw)
    ;[html.style.overflowX, document.body.style.overflowX] = saved
    // Can a phone visitor read the demo note? The center of its first paragraph must not be covered.
    const prose = [...document.querySelectorAll('.mac-canvas .note-prose')].find(window.__visible)
    let demoReadable = null
    if (prose) {
      prose.scrollIntoView({ block: 'center' })
      const pr = prose.getBoundingClientRect()
      const hit = document.elementFromPoint(
        pr.left + pr.width / 2,
        pr.top + Math.min(pr.height / 2, 12)
      )
      demoReadable = !!hit && prose.contains(hit)
    }
    return {
      offscreen,
      offscreenSamples,
      smallTargets,
      smallSamples,
      tinyText,
      tinyMockText,
      overflowPx,
      demoReadable,
      pageHeight: html.scrollHeight
    }
  })
  await context.close()
  return { width, ...r }
}

async function keyboard(browser, url) {
  const { context, page } = await open(browser, url)
  await page.evaluate(PAGE_HELPERS)
  const mouseOnly = await page.evaluate(() =>
    window
      .__clickables()
      .filter((el) => !window.__isNativeFocusable(el))
      .map((el) => el.textContent.trim().replace(/\s+/g, ' ').slice(0, 20) || el.className)
  )
  let stops = 0
  let noRing = 0
  let invisible = 0
  const noRingSamples = []
  const seen = new Set()
  for (let i = 0; i < 160; i++) {
    await page.keyboard.press('Tab')
    const s = await page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body) return null
      if (!el.dataset.auditTab) el.dataset.auditTab = String(Math.random())
      const cs = getComputedStyle(el)
      const ring =
        (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none'
      // Not the viewport: with smooth scrolling the page is still moving when Tab returns.
      const shown = window.__visible(el)
      return {
        id: el.dataset.auditTab,
        ring,
        shown,
        label: (el.getAttribute('aria-label') || el.textContent).trim().slice(0, 20)
      }
    })
    if (!s) continue
    if (seen.has(s.id)) break
    seen.add(s.id)
    stops++
    if (!s.shown) invisible++
    else if (!s.ring) {
      noRing++
      if (noRingSamples.length < 6) noRingSamples.push(s.label)
    }
  }
  await context.close()
  return {
    mouseOnly: mouseOnly.length,
    mouseOnlySamples: mouseOnly.slice(0, 8),
    tabStops: stops,
    noRing,
    noRingSamples,
    invisibleStops: invisible
  }
}

// Each click gets a fresh load, so an open popover cannot hide a dead control behind it.
async function deadClicks(browser, url) {
  const { context, page } = await open(browser, url)
  context.on('page', (p) => p.close())
  const count = async () => {
    await page.evaluate(PAGE_HELPERS)
    return page.evaluate(() => window.__clickables().length)
  }
  const total = await count()
  const dead = []
  let tried = 0
  for (let i = 0; i < total; i++) {
    if (i > 0) {
      await page.goto(url, { waitUntil: 'load' })
      await page.waitForTimeout(500)
      await count()
    }
    const r = await page.evaluate(async (i) => {
      const el = window.__clickables()[i]
      if (!el) return 'gone'
      // A click on a text field or a scrollable log only moves focus. That is not a dead control.
      if (
        el.matches('input, textarea, select') ||
        (getComputedStyle(el).cursor !== 'pointer' && !el.matches('a, button, summary'))
      )
        return 'field'
      const a = el.closest('a[href]')
      if (a && !a.getAttribute('href').startsWith('#')) return 'link'
      let changes = 0
      // classList.remove of a missing class still records a mutation, so compare old and new values.
      const mo = new MutationObserver((m) => {
        changes += m.filter(
          (x) => x.type !== 'attributes' || x.oldValue !== x.target.getAttribute(x.attributeName)
        ).length
      })
      mo.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeOldValue: true,
        characterData: true
      })
      const y = scrollY
      const hash = location.hash
      el.click()
      await new Promise((ok) => setTimeout(ok, 350))
      mo.disconnect()
      const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent)
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 24)
      return changes > 0 || scrollY !== y || location.hash !== hash ? 'live' : `dead:${label}`
    }, i)
    if (r === 'gone' || r === 'link' || r === 'field') continue
    tried++
    if (r.startsWith('dead:')) dead.push(r.slice(5))
  }
  await context.close()
  return { tried, dead: dead.length, samples: dead.slice(0, 12) }
}

const QUESTIONS = {
  'what it is': /Markdown|笔记应用|笔记软件/,
  'works with Obsidian': /Obsidian/,
  'Mac only': /Mac/,
  price: /免费|free/i,
  'vault safety': /不改|不会改|不动|不碰|字节不变|一个字节/,
  'macOS version': /macOS\s*1[2-9]/,
  'download button': null
}
async function firstScreen(browser, url, phone) {
  const { context, page } = await open(browser, url, phone ? { phone: true, ua: IPHONE } : {})
  await page.evaluate(PAGE_HELPERS)
  const r = await page.evaluate(() => {
    const leaves = window.__textLeaves().filter((el) => {
      const r = el.getBoundingClientRect()
      return r.bottom > 0 && r.top < innerHeight && !el.closest('.mac-shell, .iphone-chassis')
    })
    const text = leaves.map((el) => el.textContent).join(' ')
    const cta = [...document.querySelectorAll('main .btn-ink')].find(window.__visible)
    const cr = cta?.getBoundingClientRect()
    return { text, cta: !!cr && cr.bottom <= innerHeight && cr.top >= 0 }
  })
  await context.close()
  const answered = Object.entries(QUESTIONS)
    .filter(([, re]) => (re === null ? r.cta : re.test(r.text)))
    .map(([q]) => q)
  return {
    answered: answered.length,
    of: Object.keys(QUESTIONS).length,
    missing: Object.keys(QUESTIONS).filter((q) => !answered.includes(q))
  }
}

async function vitals(browser, url) {
  const { context, page } = await open(browser, url, { phone: true, ua: IPHONE, slow: true })
  await page.waitForTimeout(2500)
  const r = await page.evaluate(() => ({
    lcp: Math.round(window.__lcp),
    cls: +window.__cls.toFixed(3)
  }))
  await context.close()
  return r
}

const browser = await chromium.launch()
const report = {}
for (const file of pages) {
  const server = await serve(resolve(file))
  const url = `http://127.0.0.1:${server.address().port}/`
  const r = { file }
  r.downloads = await downloads(browser, url)
  r.releaseLinks = await releaseLinks(browser, url)
  r.axe = {
    desktopLight: await axe(browser, url, {}),
    desktopDark: await axe(browser, url, { dark: true }),
    phone: await axe(browser, url, { phone: true, ua: IPHONE })
  }
  r.layout = []
  for (const w of [320, 375, 390, 414, 768, 1024, 1280, 1440])
    r.layout.push(await layout(browser, url, w))
  r.keyboard = await keyboard(browser, url)
  r.deadClicks = await deadClicks(browser, url)
  r.firstScreen = {
    desktop: await firstScreen(browser, url, false),
    phone: await firstScreen(browser, url, true)
  }
  r.vitals = await vitals(browser, url)
  r.bytes = readFileSync(resolve(file)).length
  server.close()
  report[file] = r
}
await browser.close()

const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0)
const rows = [
  [
    'visitors whose download works (of 5)',
    (r) => r.downloads.filter((d) => d.outcome === 'works').length
  ],
  ['broken release links', (r) => `${r.releaseLinks.broken.length} / ${r.releaseLinks.total}`],
  ['axe violations, 1440 light', (r) => r.axe.desktopLight.nodes],
  ['axe violations, 1440 dark', (r) => r.axe.desktopDark.nodes],
  ['axe violations, 390 phone', (r) => r.axe.phone.nodes],
  [
    '  of which critical + serious',
    (r) => sum(Object.values(r.axe), (a) => a.byImpact.critical + a.byImpact.serious)
  ],
  ['text cut off by the screen edge (8 widths)', (r) => sum(r.layout, (l) => l.offscreen)],
  ['page wider than the screen, px (max)', (r) => Math.max(...r.layout.map((l) => l.overflowPx))],
  [
    'targets under 24 px at 320-414 px',
    (r) =>
      sum(
        r.layout.filter((l) => l.width <= 414),
        (l) => l.smallTargets
      )
  ],
  [
    'text under 12 px at 320-414 px, page copy',
    (r) =>
      sum(
        r.layout.filter((l) => l.width <= 414),
        (l) => l.tinyText
      )
  ],
  [
    'text under 12 px at 320-414 px, mock-ups',
    (r) =>
      sum(
        r.layout.filter((l) => l.width <= 414),
        (l) => l.tinyMockText
      )
  ],
  ['demo note readable at 390 px', (r) => r.layout.find((l) => l.width === 390).demoReadable],
  ['mouse-only controls', (r) => r.keyboard.mouseOnly],
  ['tab stops without a focus ring', (r) => r.keyboard.noRing],
  ['tab stops on hidden elements', (r) => r.keyboard.invisibleStops],
  ['dead clicks', (r) => `${r.deadClicks.dead} / ${r.deadClicks.tried}`],
  [
    'first-screen questions answered, desktop',
    (r) => `${r.firstScreen.desktop.answered} / ${r.firstScreen.desktop.of}`
  ],
  [
    'first-screen questions answered, phone',
    (r) => `${r.firstScreen.phone.answered} / ${r.firstScreen.phone.of}`
  ],
  ['LCP on phone, 4x slow CPU, ms', (r) => r.vitals.lcp],
  ['CLS on phone', (r) => r.vitals.cls],
  ['page height at 390 px', (r) => r.layout.find((l) => l.width === 390).pageHeight],
  ['HTML bytes', (r) => r.bytes]
]
const files = Object.keys(report)
const pad = (s, n) => String(s).padEnd(n)
console.log(pad('', 44) + files.map((f) => pad(f.split('/').pop(), 22)).join(''))
for (const [label, f] of rows)
  console.log(pad(label, 44) + files.map((x) => pad(f(report[x]), 22)).join(''))
for (const x of files) {
  console.log(`\n${x} downloads:`)
  for (const d of report[x].downloads)
    console.log(`  ${pad(d.visitor, 26)} ${pad(d.outcome, 40)} ${d.button ?? ''}`)
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2))
