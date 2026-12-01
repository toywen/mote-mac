#!/usr/bin/env node
// Clicks through website/index.html in Chromium the way a visitor would and checks each result.
//   node tools/verify-landing.mjs [page.html]
// Runs offline: the GitHub releases API and the .dmg downloads are answered locally.
// Covers the release API answering, failing and hanging; the download for each kind of visitor;
// the install steps after a download; copy, theme and every control in the two demos; phone layout.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = resolve(process.argv[2] ?? join(ROOT, 'website/index.html'))
const html = readFileSync(file)
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(html)
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const URL = `http://127.0.0.1:${server.address().port}/`

const asset = (name, size) => ({
  name,
  size,
  browser_download_url: `https://github.com/toywen/mote-mac/releases/download/v9.9.9/${name}`
})
const RELEASE = JSON.stringify({
  tag_name: 'v9.9.9',
  published_at: '2026-12-01T08:00:00Z',
  assets: [
    asset('mote-9.9.9-arm64.dmg', 184816613),
    asset('mote-9.9.9-arm64-mac.zip', 178468730),
    asset('mote-9.9.9.dmg', 188335510),
    asset('mote-9.9.9-mac.zip', 181990080),
    asset('mote-9.9.9-universal.dmg', 284706635),
    asset('latest-mac.yml', 1106)
  ]
})
const DMG = (arch) =>
  `https://github.com/toywen/mote-mac/releases/download/v9.9.9/mote-9.9.9${arch === 'x64' ? '' : `-${arch}`}.dmg`
const LATEST = 'https://github.com/toywen/mote-mac/releases/latest'

const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
const MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const brands = [{ brand: 'Google Chrome', version: '142' }]

let failures = 0
let passes = 0
function check(name, ok, detail = '') {
  if (ok) passes++
  else failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`)
}

const browser = await chromium.launch()

// api: 'ok' | 'fail' | 'hang'. arch: 'arm' | 'x86' | null (Safari, no client hints).
async function visit({
  api = 'ok',
  arch = 'x86',
  ua = MAC_CHROME,
  phone = false,
  dark = false
} = {}) {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: phone,
    hasTouch: phone,
    colorScheme: dark ? 'dark' : 'light',
    userAgent: ua,
    permissions: ['clipboard-read', 'clipboard-write']
  })
  await context.route('https://api.github.com/**', (route) => {
    if (api === 'ok')
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: RELEASE
      })
    if (api === 'fail') return route.fulfill({ status: 403, body: '{"message":"rate limited"}' })
    return new Promise(() => {}) // hang
  })
  // A .dmg answers as a download, so the page stays put like it does in a real browser.
  await context.route('https://github.com/**', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' },
      body: 'dmg'
    })
  )
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  if (arch) {
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: ua,
      userAgentMetadata: {
        brands,
        fullVersionList: brands,
        platform: 'macOS',
        platformVersion: '15.0.0',
        architecture: arch,
        bitness: '64',
        model: '',
        mobile: false
      }
    })
  } else {
    await page.addInitScript(() => {
      delete Navigator.prototype.userAgentData
      const get = WebGLRenderingContext.prototype.getParameter
      WebGLRenderingContext.prototype.getParameter = function (p) {
        return p === 0x9246 || p === 0x1f01 ? 'Apple GPU' : get.call(this, p)
      }
    })
  }
  await page.goto(URL)
  await page.waitForTimeout(700)
  return { context, page, errors }
}
const href = (page, sel) => page.$eval(sel, (a) => a.href)
const visible = (page, sel) => page.isVisible(sel)
const attr = (page, sel, name) => page.getAttribute(sel, name)

// 1. Downloads for each visitor, with the API answering.
for (const [label, arch, ua, build] of [
  ['Apple-chip Mac in Chrome', 'arm', MAC_CHROME, 'arm64'],
  ['Intel Mac in Chrome', 'x86', MAC_CHROME, 'x64'],
  ['Mac in Safari', null, MAC_SAFARI, 'universal']
]) {
  const { context, page, errors } = await visit({ arch, ua })
  check(
    `${label}: hero downloads the ${build} .dmg`,
    (await href(page, '#dl-primary')) === DMG(build),
    await href(page, '#dl-primary')
  )
  check(`${label}: its card is marked`, await visible(page, `[data-build="${build}"] .dl-badge`))
  check(`${label}: only one card is marked`, (await page.$$('.dl-card.is-yours')).length === 1)
  check(
    `${label}: version shows`,
    (await page.textContent('.va-nav [data-release-version]')) === 'v9.9.9'
  )
  for (const b of ['arm64', 'x64', 'universal'])
    check(
      `${label}: ${b} card links its .dmg`,
      (await href(page, `[data-build-link="${b}"]`)) === DMG(b)
    )
  check(`${label}: no errors`, errors.length === 0, errors.join('; '))
  await context.close()
}

// 2. The API fails or hangs: every download still goes somewhere that works.
for (const api of ['fail', 'hang']) {
  const { context, page, errors } = await visit({ api })
  check(
    `API ${api}: hero points at the releases page`,
    (await href(page, '#dl-primary')) === LATEST
  )
  check(
    `API ${api}: cards point at the releases page`,
    await page.$$eval('[data-build-link]', (as) =>
      as.every((a) => a.href === 'https://github.com/toywen/mote-mac/releases/latest')
    )
  )
  check(
    `API ${api}: no empty version pill`,
    !(await visible(page, '.va-nav [data-release-version]'))
  )
  check(`API ${api}: hero still names the build`, /Intel/.test(await page.textContent('#dl-meta')))
  check(
    `API ${api}: no page errors`,
    errors.filter((e) => !/403|Failed to load/.test(e)).length === 0,
    errors.join('; ')
  )
  await context.close()
}

// 3. Phone and Windows visitors get a link to send to their Mac, not a .dmg.
{
  const { context, page, errors } = await visit({ ua: IPHONE, arch: null, phone: true })
  const tag = await page.$eval('#dl-primary', (el) => el.tagName)
  check('iPhone: hero is a button, not a .dmg link', tag === 'BUTTON')
  check('iPhone: says mote is Mac only', /只有 Mac 版/.test(await page.textContent('#dl-meta')))
  await page.click('#dl-primary')
  await page.waitForTimeout(200)
  const clip = await page.evaluate(() => navigator.clipboard.readText())
  check('iPhone: button copies the page link', clip === URL, clip)
  check('iPhone: no errors', errors.length === 0, errors.join('; '))
  await context.close()
}

// 4. After a download starts, the install steps show up under the button.
{
  const { context, page } = await visit({ arch: 'arm' })
  check('install panel hidden before download', !(await visible(page, '#after-dl')))
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#dl-primary')])
  check(
    'hero click starts a download',
    !!download && /arm64\.dmg$/.test(download.url()),
    download?.url()
  )
  check('install panel shows after download', await visible(page, '#after-dl'))
  check('install panel has the three steps', (await page.$$('#after-dl .steps > li')).length === 3)
  await page.click('#after-dl [data-copy]')
  await page.waitForTimeout(200)
  const clip = await page.evaluate(() => navigator.clipboard.readText())
  check('copy button copies the xattr command', clip === 'xattr -cr /Applications/mote.app', clip)
  check(
    'copy button says it copied',
    (await page.textContent('#after-dl [data-copy]')) === '已复制'
  )
  await page.click('#after-dl-close')
  check('install panel closes', !(await visible(page, '#after-dl')))
  check(
    'focus returns to the download button',
    await page.evaluate(() => document.activeElement.id === 'dl-primary')
  )
  await context.close()
}

// 5. Theme: follows the system, toggles, and is remembered.
{
  const { context, page } = await visit({ dark: true })
  check('dark system gives dark page', (await attr(page, 'html', 'data-theme')) === 'dark')
  check('theme button says pressed', (await attr(page, '#btn-theme', 'aria-pressed')) === 'true')
  await page.click('#btn-theme')
  check('toggle gives light', (await attr(page, 'html', 'data-theme')) === 'light')
  await page.reload()
  await page.waitForTimeout(300)
  check('choice survives a reload', (await attr(page, 'html', 'data-theme')) === 'light')
  await context.close()
}

// 6. The Mac window demo.
{
  const { context, page, errors } = await visit()
  const shown = () =>
    page.$$eval('.mac-panel', (ps) => ps.filter((p) => !p.hidden).map((p) => p.dataset.note))
  await page.click('.sb-file[data-open-note="nodes"]')
  check('file tree opens a note', JSON.stringify(await shown()) === '["nodes"]')
  check(
    'its tab turns active',
    await page.$eval('.mac-tab[data-tab="nodes"]', (t) => t.classList.contains('active'))
  )
  check('backlink count hides on other notes', !(await visible(page, '#btn-ref-pop')))
  await page.click('.mac-tab[data-tab="journal"] .mac-tab-main')
  check('tab opens its note', JSON.stringify(await shown()) === '["journal"]')
  await page.click('.mac-panel[data-note="journal"] .wlink')
  check('wiki link opens its target', JSON.stringify(await shown()) === '["plants"]')
  await page.click('.tab-x[data-close-note="plants"]')
  check(
    'closing the open tab shows the next one',
    (await shown()).length === 1 && !(await shown()).includes('plants')
  )
  check('closed tab is gone', !(await visible(page, '.mac-tab[data-tab="plants"]')))
  for (const k of ['yuanzhi', 'nodes', 'journal'])
    await page.click(`.tab-x[data-close-note="${k}"]`)
  check('closing every tab shows the empty panel', await visible(page, '#empty-panel'))
  await page.click('.sb-file[data-open-note="plants"]')
  check('file tree brings a closed tab back', await visible(page, '.mac-tab[data-tab="plants"]'))

  await page.click('#btn-ref-pop')
  check('backlinks open', await visible(page, '#backlink-pop'))
  check(
    'focus moves into backlinks',
    await page.evaluate(() => document.activeElement.classList.contains('bl-item'))
  )
  await page.keyboard.press('Escape')
  check('Escape closes backlinks', !(await visible(page, '#backlink-pop')))
  check(
    'focus returns to the count',
    await page.evaluate(() => document.activeElement.id === 'btn-ref-pop')
  )
  await page.click('#btn-ref-pop')
  await page.click('.bl-item[data-open-note="yuanzhi"]')
  check('a backlink opens its note', JSON.stringify(await shown()) === '["yuanzhi"]')
  await page.click('.sb-file[data-open-note="plants"]')

  const task = '.mac-panel [data-task="2"]'
  await page.click(task)
  check('ticking a task checks it', (await attr(page, task, 'aria-checked')) === 'true')
  await page.click('#btn-toggle-mode')
  check('reading mode shows its label', await visible(page, '#mode-chip'))
  await page.click(task, { force: true })
  check('reading mode does not tick tasks', (await attr(page, task, 'aria-checked')) === 'true')
  await page.click('#btn-toggle-mode')
  await page.click(task)
  check('editing again ticks tasks', (await attr(page, task, 'aria-checked')) === 'false')

  await page.click('[data-sb-folder]')
  check('folder collapses', !(await visible(page, '.sb-file[data-open-note="nodes"]')))
  check(
    'folder says collapsed',
    (await attr(page, '[data-sb-folder]', 'aria-expanded')) === 'false'
  )
  await page.click('#btn-toggle-sb')
  check('sidebar hides', (await attr(page, '#btn-toggle-sb', 'aria-pressed')) === 'false')

  // Assistant
  const bubbles = () => page.$$eval('#ai-chat .ai-msg-bot', (b) => b.length)
  const before = await bubbles()
  await page.click('[data-ai-preset="todo"]')
  check('preset question gets an answer', (await bubbles()) === before + 1)
  check(
    'answer lists what is left',
    /铺装收边/.test(await page.textContent('#ai-chat .ai-msg-bot:last-child'))
  )
  await page.fill('#ai-input', '苔藓什么时候补？')
  await page.press('#ai-input', 'Enter')
  check('typed question gets an answer', (await bubbles()) === before + 2)
  check(
    'typed question shows as asked',
    (await page.$$eval('#ai-chat .ai-msg-user', (u) => u.at(-1).textContent)) === '苔藓什么时候补？'
  )
  await page.click('#ai-chat .ai-msg-bot:last-child .ai-mini-btn')
  check(
    'insert puts the answer in the note',
    /补植苔藓/.test(await page.textContent('#mac-inserted-slot'))
  )
  await page.click('#btn-at-trigger')
  check('@ opens the scope menu', await visible(page, '#ai-at-menu'))
  check(
    'focus moves into the menu',
    await page.evaluate(() => document.activeElement.classList.contains('ai-at-opt'))
  )
  await page.click('[data-add-pin="整个笔记库"]')
  check('picking a scope adds a pin', await visible(page, '.ai-pin[data-pin="整个笔记库"]'))
  check('menu closes after picking', !(await visible(page, '#ai-at-menu')))
  await page.click('.ai-pin[data-pin="整个笔记库"]')
  check('clicking a pin removes it', !(await visible(page, '.ai-pin[data-pin="整个笔记库"]')))
  await page.fill('#ai-input', '看看 @')
  check('typing @ opens the menu', await visible(page, '#ai-at-menu'))
  await page.keyboard.press('Escape')
  check('Escape closes the menu', !(await visible(page, '#ai-at-menu')))
  await page.click('#btn-ai-clear')
  check('new chat clears the log', (await bubbles()) === 0)
  await page.click('#btn-ai-close')
  check('assistant closes', !(await visible(page, '#mac-ai-pane')))
  await page.click('#btn-toggle-ai')
  check('assistant reopens', await visible(page, '#mac-ai-pane'))

  // iPhone preview shares the task list with the Mac window.
  await page.click('[data-ios-open]')
  const phoneTask = '#ios-screen [data-task="0"]'
  const was = await attr(page, phoneTask, 'aria-checked')
  await page.click(phoneTask)
  check('iPhone tick flips the task', (await attr(page, phoneTask, 'aria-checked')) !== was)
  check(
    'Mac window shows the same task',
    (await attr(page, '.mac-panel [data-task="0"]', 'aria-checked')) !== was
  )
  await page.click('[data-ios-back]')
  check('back returns to the list', await visible(page, '[data-ios-open]'))
  await page.click('[data-ios-tab="files"]')
  check('files tab shows folders', /3 篇笔记/.test(await page.textContent('#ios-screen')))
  check(
    'files tab is pressed',
    (await attr(page, '[data-ios-tab="files"]', 'aria-pressed')) === 'true'
  )
  await page.click('#ios-new-btn')
  check('new note button opens a blank note', /未命名/.test(await page.textContent('#ios-screen')))
  check('no errors in the demos', errors.length === 0, errors.join('; '))
  await context.close()
}

// 7. Phone layout: the demo note is readable, the assistant opens on top and closes.
{
  const { context, page, errors } = await visit({ ua: IPHONE, arch: null, phone: true })
  check('phone: assistant starts closed', !(await visible(page, '#mac-ai-pane')))
  check(
    'phone: assistant button not pressed',
    (await attr(page, '#btn-toggle-ai', 'aria-pressed')) === 'false'
  )
  await page.click('#btn-toggle-ai')
  check('phone: assistant opens', await visible(page, '#mac-ai-pane'))
  await page.click('#btn-ai-close')
  check('phone: assistant closes', !(await visible(page, '#mac-ai-pane')))
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  check('phone: nothing wider than the screen', width <= 390, String(width))
  check('phone: no errors', errors.length === 0, errors.join('; '))
  await context.close()
}

// 8. Keyboard: the hero download is a few Tabs from the top, after the skip link.
{
  const { context, page } = await visit()
  await page.keyboard.press('Tab')
  check(
    'first Tab lands on the skip link',
    await page.evaluate(() => document.activeElement.classList.contains('skip'))
  )
  let tabs = 1
  while (tabs < 20 && !(await page.evaluate(() => document.activeElement.id === 'dl-primary'))) {
    await page.keyboard.press('Tab')
    tabs++
  }
  check('hero download within 10 Tabs', tabs <= 10, `${tabs} Tabs`)
  await context.close()
}

await browser.close()
server.close()
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
