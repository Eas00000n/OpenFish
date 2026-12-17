// Layout check: the app shell must never scroll, only the panes inside it.
// Clicks and tabs through every settings control in a desktop-shell page (data-shell="desktop") at several
// window sizes, in every theme and at text sizes 80/100/160 %, and after each step checks that
// document.scrollingElement, body, #root and the shell containers sit at scroll 0 and the nav is fully in view.
// Then walks the chat screens the same way: the conversation list (and its collapsed rail), every pet and group
// chat, the @ picker, the group's members panel or sheet, the pet sheet, the new-group dialog and the hatch layer,
// and also checks that no list, timeline, panel or sheet is wider than its box.
//
// Usage (from the repo root or web/):
//   node web/scripts/layout-check.mjs              starts its own Vite dev server with the mock API
//   node web/scripts/layout-check.mjs http://localhost:5273/   checks a page that is already running
//   QUICK=1 ...    one theme and one text size per window size; MAX_FAIL=n stops after n problems (default 40)
//   LANGS=en,zh-TW ...   page languages to check (default: zh-CN, zh-TW and en, one after the other)
//   ONLY=chats | ONLY=settings   run one of the two walks (default both)
// With its own server the mock runs with MOCK_PETS=many (several pets with long names and a group) unless set.
// Playwright is not a dependency of the web UI: playwright-core is taken from the desktop app's devDependencies
// (npm --prefix desktop install), or from anywhere Node can find it. The browser is Playwright's Chromium, the
// installed Google Chrome, or the one in CHROME_PATH.
import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(web, '..')

function loadPlaywright() {
  for (const from of [join(web, 'package.json'), join(root, 'package.json'), join(root, 'desktop/package.json')]) {
    for (const name of ['playwright-core', 'playwright']) {
      try { return createRequire(from)(name) } catch { /* next */ }
    }
  }
  return null
}

async function launch(chromium) {
  const tries = []
  if (process.env.CHROME_PATH) tries.push({ executablePath: process.env.CHROME_PATH })
  tries.push({}, { channel: 'chrome' })
  const cache = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright')
  if (existsSync(cache)) {
    for (const d of readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const exe of [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-win/chrome.exe', 'chrome-win64/chrome.exe',
      ]) if (existsSync(join(cache, d, exe))) tries.push({ executablePath: join(cache, d, exe) })
    }
  }
  let last
  for (const t of tries) {
    try { return await chromium.launch(t) } catch (e) { last = e }
  }
  throw last
}

async function startServer() {
  process.env.MOCK_PETS ??= 'many'
  const { createServer } = await import(createRequire(join(web, 'package.json')).resolve('vite'))
  const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', server: { port: 0, host: '127.0.0.1', strictPort: false, watch: null, hmr: false } })
  // no file watching: an edit anywhere in the repo while the check runs (src/life, the mock, …) would restart Vite and
  // reload the page mid-step, which showed up as a made-up failure such as 「没有导航栏」
  await server.listen()
  const addr = server.httpServer.address()
  return { url: `http://127.0.0.1:${addr.port}/`, close: () => server.close() }
}

const pw = loadPlaywright()
if (!pw) {
  console.error('没找到 playwright-core。先运行 npm --prefix desktop install，或者 npm i -g playwright-core。')
  process.exit(2)
}

const { tFor } = await import(join(root, 'src/i18n/index.ts'))
const LANGS = (process.env.LANGS || 'zh-CN,zh-TW,en').split(',').map(s => s.trim()).filter(Boolean)
const VIEWPORTS = [[1120, 780], [1440, 900], [480, 800], [390, 844]]
const THEMES = process.env.QUICK ? ['dark'] : ['light', 'dark', 'navy']
const SIZES = process.env.QUICK ? [1] : [0.8, 1, 1.6]

const own = process.argv[2] ? null : await startServer()
const url = process.argv[2] || own.url
const browser = await launch(pw.chromium)
let failures = 0, steps = 0

// Everything that must not move. Returns a list of problems (empty = fine).
const probe = () => {
  const bad = []
  const check = (name, el) => {
    if (!el) return
    if (el.scrollTop !== 0 || el.scrollLeft !== 0) bad.push(`${name} 被滚动了 (${el.scrollLeft}, ${el.scrollTop})`)
  }
  check('document.scrollingElement', document.scrollingElement)
  check('body', document.body)
  check('#root', document.getElementById('root'))
  const app = document.querySelector('.app')
  check('.app', app)
  check('.nav', document.querySelector('.app > .nav'))
  // panes may scroll, but only up and down
  for (const sel of ['.convos ul', '.main .scroller', '.room-side', '.live', '.pet-sheet', '.room-sheet', '.dialog', '.hatch-layer', '.composer']) {
    for (const el of document.querySelectorAll(sel)) {
      if (el.getClientRects().length && el.scrollWidth > el.clientWidth + 1) bad.push(`${sel} 里的东西比它宽 (${el.scrollWidth} > ${el.clientWidth})`)
    }
  }
  if (window.scrollX || window.scrollY) bad.push(`window 被滚动了 (${window.scrollX}, ${window.scrollY})`)
  if (app && app.scrollHeight > app.clientHeight + 1) bad.push(`.app 里的东西比窗口高 (${app.scrollHeight} > ${app.clientHeight})`)
  if (app && app.scrollWidth > app.clientWidth + 1) bad.push(`.app 里的东西比窗口宽 (${app.scrollWidth} > ${app.clientWidth})`)
  const nav = document.querySelector('.app > .nav')
  if (!nav) bad.push('没有导航栏')
  else if (app?.classList.contains('in-chat') && !nav.getClientRects().length) { /* phone: an open chat covers the nav on purpose */ }
  else {
    const r = nav.getBoundingClientRect(), W = innerWidth, H = innerHeight
    if (r.top < -0.5 || r.left < -0.5 || r.bottom > H + 0.5 || r.right > W + 0.5 || r.height < 20)
      bad.push(`导航栏不完全在窗口里 (${Math.round(r.left)},${Math.round(r.top)})-(${Math.round(r.right)},${Math.round(r.bottom)}) 窗口 ${W}x${H}`)
  }
  return bad
}

// Every visible control in the settings page, in document order.
// (language buttons are left alone: one click would switch the language of every page the mock serves)
const CONTROLS = '.settings-layout :is(a[href^="#"], button:not([lang]):not([aria-labelledby$="lang-h"] button), summary, label.choice, label.toggle-row, input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea, select)'

async function settle(page) {
  // wait until the settings pane stops moving (smooth scrolling), at most ~1.5 s
  await page.evaluate(() => new Promise(done => {
    const pane = document.querySelector('.main')
    let last = -1, still = 0, n = 0
    const tick = () => {
      const y = pane ? pane.scrollTop : 0
      still = y === last ? still + 1 : 0
      last = y
      if (still >= 3 || ++n > 90) done(); else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
}

async function run(page, label, what) {
  steps++
  const bad = await page.evaluate(probe)
  // a page that reloaded itself (a dev server restarted by a file edit) is half drawn: say so, don't blame the layout
  if (page.reloaded) { page.reloaded = false; if (bad.length) bad.push('（这一步中间页面被重新加载过，多半是有文件改了、开发服务器重启；再跑一次看看）') }
  if (bad.length) {
    failures++
    console.log(`✗ ${label} · ${what}\n    ${bad.join('\n    ')}`)
    if (failures > (Number(process.env.MAX_FAIL) || 40)) { console.log('太多错误，停下。'); process.exit(1) }
  }
}

async function closeDialogs(page, label) {
  for (let i = 0; i < 3 && await page.locator('.dialog-veil, .viewer').count(); i++) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(60)
    if (await page.locator('.dialog-veil, .viewer').count()) {
      const cancel = page.locator('.dialog-actions button').last()
      if (await cancel.count()) await cancel.click({ timeout: 2000 }).catch(() => {})
      await page.waitForTimeout(60)
    }
    await run(page, label, '关掉对话框以后')
  }
}

async function openSettings(page, lang) {
  page.loadedOnce = false
  await page.goto(url)
  await page.waitForSelector('.app .nav', { timeout: 15000 })
  page.loadedOnce = true; page.reloaded = false
  await page.locator('.app .nav-btn', { hasText: tFor(lang, '设置') }).click()
  await page.waitForSelector('.settings-layout #s-ctx')
  await page.waitForTimeout(300)
}

async function combo(ctx, [w, h], theme, size, lang) {
  const label = `${lang} ${w}x${h} ${theme} ${Math.round(size * 100)}%`
  const page = await ctx.newPage()
  page.on('popup', p => p.close().catch(() => {}))
  page.on('load', () => { if (page.loadedOnce) page.reloaded = true }) // full loads only, not #anchors
  page.on('dialog', d => d.dismiss().catch(() => {}))
  await page.addInitScript(([theme, size, lang]) => {
    localStorage.setItem('openfish:lang', lang)
    localStorage.setItem('openfish:theme', theme)
    localStorage.setItem('openfish:fs', String(size))
    let on = false
    window.openfishShell = { platform: 'darwin', getOpenAtLogin: () => on, setOpenAtLogin: v => { on = v }, openPrivacySettings() {}, revealWorkspace() {}, showHerBrowser() {} }
    const mark = () => { const html = document.documentElement; html.dataset.shell = 'desktop'; html.style.setProperty('--titlebar-inset', '32px') }
    if (document.documentElement) mark(); else document.addEventListener('DOMContentLoaded', mark)
  }, [theme, size, lang])
  await openSettings(page, lang)
  await run(page, label, '打开设置')

  // 1. section links (desktop width only; hidden below 1100 px)
  const toc = await page.locator('.set-toc a:visible').count()
  for (let i = 0; i < toc; i++) {
    const a = page.locator('.set-toc a:visible').nth(i)
    const name = await a.textContent()
    await a.click()
    await settle(page)
    await run(page, label, `目录「${name}」`)
  }

  // 2. click every control
  for (let i = 0; ; i++) {
    const all = page.locator(CONTROLS)
    if (i >= await all.count()) break
    const el = all.nth(i)
    const info = await el.evaluate(e => ({
      ok: !!e.getClientRects().length && !e.closest('[disabled]') && !e.matches(':disabled') && getComputedStyle(e).visibility !== 'hidden',
      name: (e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || e.tagName).trim().slice(0, 24),
    })).catch(() => ({ ok: false }))
    if (!info.ok) continue
    await el.click({ timeout: 3000 }).catch(() => {})
    await page.waitForTimeout(40)
    await settle(page)
    await run(page, label, `点「${info.name}」`)
    await page.keyboard.press('Escape').catch(() => {}) // close native pickers / combo lists
    await closeDialogs(page, label)
  }

  // 3. keyboard: back to the chosen theme and size, then Tab through the whole page and back again
  await openSettings(page, lang)
  await page.locator('body').click({ position: { x: 1, y: 1 } }).catch(() => {})
  let seen = 0
  for (let i = 0; i < 400; i++) {
    await page.keyboard.press('Tab')
    const where = await page.evaluate(() => {
      const a = document.activeElement
      return { inside: !!a?.closest('.settings-layout'), name: (a?.getAttribute('aria-label') || a?.textContent || a?.tagName || '').trim().slice(0, 24) }
    })
    await run(page, label, `Tab 到「${where.name}」`)
    if (where.inside) seen++
    else if (seen) break
  }
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Shift+Tab')
    await run(page, label, 'Shift+Tab')
  }
  await page.close()
  console.log(`· ${label}：好了`)
}

// The chat screens: list, each conversation, its panels and sheets, and the dialogs for new pets and groups.
async function chats(ctx, [w, h], theme, size, lang) {
  const label = `${lang} ${w}x${h} ${theme} ${Math.round(size * 100)}% 聊天`
  const page = await ctx.newPage()
  page.on('dialog', d => d.dismiss().catch(() => {}))
  page.on('load', () => { if (page.loadedOnce) page.reloaded = true }) // full loads only, not #anchors
  await page.addInitScript(([theme, size, lang]) => {
    localStorage.setItem('openfish:lang', lang)
    localStorage.setItem('openfish:theme', theme)
    localStorage.setItem('openfish:fs', String(size))
    localStorage.removeItem('openfish:view')
    localStorage.removeItem('openfish:list')
    const mark = () => { const html = document.documentElement; html.dataset.shell = 'desktop'; html.style.setProperty('--titlebar-inset', '32px') }
    if (document.documentElement) mark(); else document.addEventListener('DOMContentLoaded', mark)
  }, [theme, size, lang])
  page.loadedOnce = false
  await page.goto(url)
  await page.waitForSelector('.app .nav', { timeout: 15000 })
  page.loadedOnce = true; page.reloaded = false
  await page.waitForTimeout(300)
  await run(page, label, '打开')
  const click = async (loc, what) => {
    if (!await loc.count() || !await loc.first().isVisible()) return false
    await loc.first().click({ timeout: 3000 }).catch(() => {})
    await page.waitForTimeout(120)
    await run(page, label, what)
    return true
  }
  const back = async () => {
    for (let i = 0; i < 3 && await page.locator('.dialog-veil, .room-sheet, .sheet-veil').count(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(80) }
    await closeDialogs(page, label)
    if (await page.locator('.hatch-layer').count()) await click(page.locator('[data-act="cancel-hatch"]'), '先不孵了')
    if (await page.locator('.convo-main:visible, .rail-item:visible').count() === 0) await click(page.locator('.back-btn'), '回到列表')
  }
  const rows = () => page.locator('.convo-main:visible, .rail-item:visible')
  const n = Math.min(await rows().count(), 8)
  if (!n) console.log(`  ${label}：只有一条，没有聊天列表`)
  for (let i = 0; i < n; i++) {
    const row = rows().nth(i)
    const name = ((await row.getAttribute('aria-label')) || (await row.getAttribute('title')) || '').slice(0, 20)
    if (!await click(row, `打开「${name}」`)) continue
    await page.waitForTimeout(200)
    if (await page.locator('.hatch-layer').count()) { await run(page, label, `「${name}」孵化`); await back(); continue }
    const room = await page.locator('.room-chat, .room-head, .run-name').count()
    if (room) {
      const box = page.locator('.composer textarea')
      if (await box.count()) {
        await box.fill('@'); await page.waitForTimeout(120); await run(page, label, `「${name}」@ 选人`)
        await page.keyboard.press('Escape'); await box.fill('')
      }
      if (await click(page.locator('.chat-head-btn'), `「${name}」成员和设置`)) await page.waitForTimeout(100)
      await back()
    } else {
      await click(page.locator('[data-act="manage"]'), `「${name}」管理她`)
      await back()
    }
    await back()
  }
  // new group dialog and the new-pet menu (the egg itself only when there is none yet, so the mock does not fill up)
  if (await click(page.locator('[data-act="new-group"]:visible, [data-act="new"]:visible'), '新建')) await back()
  // collapse the list to the rail and open it again (desktop width only)
  if (await click(page.locator('[data-act="collapse"]'), '收起聊天列表')) {
    await click(page.locator('.rail-item').nth(1), '头像栏里点第二个')
    await click(page.locator('[data-act="expand"]'), '展开聊天列表')
  }
  await page.close()
  console.log(`· ${label}：好了`)
}

const t0 = Date.now()
try {
  // one browser context per window size, run side by side
  for (const lang of LANGS) {
    await Promise.all(VIEWPORTS.map(async vp => {
      const ctx = await browser.newContext({ viewport: { width: vp[0], height: vp[1] }, colorScheme: 'dark', reducedMotion: 'no-preference', locale: lang })
      for (const theme of THEMES) for (const size of SIZES) {
        if (process.env.ONLY !== 'settings') await chats(ctx, vp, theme, size, lang)
        if (process.env.ONLY !== 'chats') await combo(ctx, vp, theme, size, lang)
      }
      await ctx.close()
    }))
  }
} finally {
  await browser.close()
  await own?.close()
}
console.log(`${failures ? '✗' : '✓'} ${steps} 步检查，${failures} 处不对，用了 ${Math.round((Date.now() - t0) / 1000)} 秒`)
process.exit(failures ? 1 : 0)
