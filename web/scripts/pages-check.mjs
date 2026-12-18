// Round-4 page check (package E) against the mock API: the owner's own steps, click by click.
//   1. settings → 作息: the sentence for the times shown, bed 1:00 / up 9:30 → 「每天 1:00 睡，9:30 起，睡 8 个半小时」, saved and
//      still there after a reload; a day-sleeper (9:00 → 17:00) is fine; a 1-hour night says why and can't be saved
//   2. settings → 天气: the place and today's weather, what she wears; search a city → pick it → its weather;
//      the sentence about what 「定位我」 sends is on screen BEFORE pressing it; pressing it finds a place
//   3. offline (MOCK_OFFLINE=1): a plain sentence instead of the weather
//   6. the real server with the mock model (NO_REAL=1 skips it): a bedtime set in the chat shows up in the open settings
//      page at once; 喂她 from the chat box makes a card and she answers
//   5. first run (MOCK_FRESH=1): the food question of the very first egg, 16 foods and 「自己写」
//   4. a one-to-one chat: 喂她 in the chat box → the tray → 大白饭 → a card bubble 「给她：大白饭」 and her answer under it;
//      a gift the same way; no 喂她 in a group chat
// After every step nothing may scroll the window or the app shell, and nothing may be wider than its box.
// Widths 1440×900 and 390×844, themes light / dark / navy, languages zh-CN / zh-TW / en. Screenshots: SHOTS=<folder>.
// Usage: node web/scripts/pages-check.mjs     (QUICK=1: one theme per width; LANGS=en,...)
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launch, loadPlaywright, root, startVite } from './browser.mjs'

const pw = loadPlaywright()
const { tFor } = await import(join(root, 'src/i18n/index.ts'))
const LANGS = (process.env.LANGS || 'zh-CN,zh-TW,en').split(',')
const SIZES = [[1440, 900], [390, 844]]
const THEMES = process.env.QUICK ? ['dark'] : ['light', 'dark', 'navy']
const SHOTS = process.env.SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

let fails = 0
const check = (ok, what) => { if (!ok || process.env.VERBOSE) console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++; return ok }

const probe = () => {
  const bad = []
  for (const [n, el] of [['document', document.scrollingElement], ['body', document.body], ['#root', document.getElementById('root')], ['.app', document.querySelector('.app')]])
    if (el && (el.scrollTop || el.scrollLeft)) bad.push(`${n} 被滚动了 (${el.scrollLeft}, ${el.scrollTop})`)
  if (scrollX || scrollY) bad.push(`window 被滚动了 (${scrollX}, ${scrollY})`)
  const app = document.querySelector('.app')
  if (app && app.scrollWidth > app.clientWidth + 1) bad.push(`.app 比窗口宽 (${app.scrollWidth} > ${app.clientWidth})`)
  for (const sel of ['#s-sleep', '#s-weather', '.wx-now', '.wx-results', '.sleep-times', '.sleep-night', '.main .scroller', '.composer', '.composer-wrap', '.care-card', '.tray', '.popover']) {
    for (const el of document.querySelectorAll(sel)) {
      if (el.getClientRects().length && el.scrollWidth > el.clientWidth + 1) bad.push(`${sel} 里的东西比它宽 (${el.scrollWidth} > ${el.clientWidth})`)
      const r = el.getBoundingClientRect()
      if (r.width && (r.right > innerWidth + 0.5 || r.left < -0.5)) bad.push(`${sel} 出了窗口 (${Math.round(r.left)}..${Math.round(r.right)} / ${innerWidth})`)
    }
  }
  return bad
}

async function open(browser, url, { w, h, theme, lang }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme === 'light' ? 'light' : 'dark', locale: lang === 'en' ? 'en-US' : lang })
  const page = await ctx.newPage()
  page.errors = []
  page.on('pageerror', e => page.errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()) })
  await page.addInitScript(([lang, theme]) => {
    localStorage.setItem('openfish:lang', lang)
    localStorage.setItem('openfish:theme', theme)
    localStorage.removeItem('openfish:view')
    const mark = () => { document.documentElement.dataset.shell = 'desktop'; document.documentElement.style.setProperty('--titlebar-inset', '32px') }
    if (document.documentElement) mark(); else document.addEventListener('DOMContentLoaded', mark)
  }, [lang, theme])
  await page.goto(url)
  await page.waitForSelector('.app .nav', { timeout: 20000 })
  await page.addStyleTag({ content: '.toasts, .toasts * { pointer-events: none !important }' })
  return page
}
const layout = async (page, label) => {
  const bad = await page.evaluate(probe)
  if (page.errors.length) bad.push('页面出错：' + page.errors.splice(0).join(' | '))
  return check(!bad.length, `${label}：没有东西跑出框、窗口没被滚动${bad.length ? '\n    ' + bad.join('\n    ') : ''}`)
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, name + '.png') }) }
const text = async (loc) => ((await loc.textContent()) ?? '').replace(/\s+/g, ' ').trim()

async function settings(page, lang) {
  await page.locator('.app .nav-btn', { hasText: tFor(lang, '设置') }).click()
  await page.waitForSelector('.settings-layout #s-sleep')
}
/** Scroll the settings pane (never the window) to a section, as the table of contents does. */
async function goSection(page, id) {
  await page.evaluate(id => {
    const el = document.getElementById(id)
    let pane = el.parentElement
    while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
    pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 8
  }, id)
  await page.waitForTimeout(150)
}

async function sleepSteps(page, L, lang, label) {
  const S = page.locator('#s-sleep')
  // every run starts from the hatch times (the mock keeps what the run before saved)
  await page.evaluate(() => fetch('/api/life/sleep', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"reset":true}' }))
  await page.reload(); await page.waitForSelector('.app .nav'); await settings(page, lang)
  await goSection(page, 's-sleep')
  await S.locator('.sleep-night').waitFor()
  check(/\d:\d\d/.test(await text(S.locator('.sleep-night'))), `${label}：作息一打开就有一句话说她几点睡几点起`)
  const [bed, wake] = [S.locator('input[type="time"]').nth(0), S.locator('input[type="time"]').nth(1)]
  await bed.fill('01:00'); await wake.fill('09:30')
  const want = tFor(lang, '每天 {bed} 睡，{wake} 起，睡 {len}', { bed: '1:00', wake: '9:30', len: tFor(lang, '{n} 个半小时', { n: 8 }) })
  check(await text(S.locator('.sleep-night')) === want, `${label}：1:00 睡 9:30 起 →「${want}」（看到的是「${await text(S.locator('.sleep-night'))}」）`)
  await shot(page, `${L}-sleep-edit`)
  await layout(page, label + ' 改作息')
  await S.locator('.row-actions .btn.primary').click()
  await page.waitForTimeout(300)
  check(!await S.locator('.row-actions .btn.primary').count(), `${label}：保存以后按钮收起来了`)
  // still there after a reload
  await page.reload(); await page.waitForSelector('.app .nav'); await settings(page, lang); await goSection(page, 's-sleep')
  await S.locator('.sleep-night').waitFor()
  check(await S.locator('input[type="time"]').nth(0).inputValue() === '01:00' && await text(S.locator('.sleep-night')) === want, `${label}：重新打开还是 1:00 / 9:30`)
  // a day-sleeper
  await bed.fill('09:00'); await wake.fill('17:00')
  const day = tFor(lang, '每天 {bed} 睡，{wake} 起，睡 {len}', { bed: '9:00', wake: '17:00', len: tFor(lang, '{n} 个小时', { n: 8 }) })
  check(await text(S.locator('.sleep-night')) === day && await S.locator('.row-actions .btn.primary').isEnabled(), `${label}：白天睡（9:00 → 17:00）也行`)
  // a one-hour night
  await wake.fill('10:00')
  const bad = S.locator('.sleep-night.bad')
  check(await bad.count() === 1 && await S.locator('.row-actions .btn.primary').isDisabled(), `${label}：只睡 1 小时说明原因、不能保存：「${await text(S.locator('.sleep-night'))}」`)
  await shot(page, `${L}-sleep-bad`)
  await layout(page, label + ' 作息不对')
  await S.locator('.row-actions .btn:not(.primary)').click() // 撤销修改
  check(await S.locator('input[type="time"]').nth(0).inputValue() === '01:00', `${label}：撤销回到保存的时间`)
}

async function weatherSteps(page, L, lang, label) {
  const W = page.locator('#s-weather')
  await goSection(page, 's-weather')
  await W.locator('.wx-now').waitFor()
  check(/°C/.test(await text(W.locator('.wx-now'))), `${label}：天气一栏有今天的温度`)
  await W.locator('.wx-wear').waitFor({ timeout: 5000 }).catch(() => {})
  check(await W.locator('.wx-wear').count() === 1, `${label}：写着她今天穿什么`)
  // the disclosure is visible before 定位我 is pressed
  const disc = tFor(lang, '会把这台电脑的网络地址（IP）发给 ipwho.is 估计城市，只在你点的时候发一次')
  check(await W.locator('.wx-locate p', { hasText: disc }).isVisible(), `${label}：「定位我」旁边先写清楚会发什么`)
  await W.locator('#wx-q').fill(lang === 'en' ? 'Hang' : '杭')
  await W.locator('.wx-search button').click()
  await W.locator('.wx-results button').first().waitFor()
  await shot(page, `${L}-weather-search`)
  await layout(page, label + ' 搜城市')
  const first = await text(W.locator('.wx-results button b').first())
  await W.locator('.wx-results button').first().click()
  await page.waitForTimeout(400)
  const place = await text(W.locator('.wx-place'))
  check(place.startsWith(first) && !await W.locator('.wx-results').count(), `${label}：选「${first}」以后天气是那里的（${place}）`)
  await goSection(page, 's-weather')
  await shot(page, `${L}-weather-picked`)
  await W.locator('.wx-locate .btn').click()
  await page.waitForTimeout(1200)
  check(/上海|Shanghai/.test(await text(W.locator('.wx-place'))), `${label}：点「定位我」找到了地方`)
  await layout(page, label + ' 定位')
}

async function feedSteps(page, L, lang, label, narrow) {
  // back to the chat with the first pet
  await page.locator('.app .nav-btn').first().click()
  if (narrow && await page.locator('.convos .convo-main').count()) await page.locator('.convos .convo-main').first().click()
  await page.locator('.main .composer textarea').waitFor()
  const feedLabel = tFor(lang, '喂她')
  if (narrow) await page.locator('.composer .icon-btn.plus').click()
  const btn = page.locator(narrow ? '.tray .tray-btn' : '.composer .feed-btn', { hasText: feedLabel })
  if (!check(await btn.count() === 1, `${label}：输入框旁边有「${feedLabel}」`)) return
  await btn.click()
  const tray = page.locator('.composer-wrap .care-pop')
  await tray.waitFor({ timeout: 5000 })
  await page.waitForTimeout(300)
  await shot(page, `${L}-feed-tray`)
  await layout(page, label + ' 打开喂她')
  const before = await page.locator('.timeline .care-card').count()
  const rice = tray.locator('button[data-care="rice"]').first()
  const riceName = await text(rice.locator('.care-name'))
  await rice.click()
  const card = page.locator('.timeline .care-card').nth(before)
  const ok = await card.waitFor({ timeout: 6000 }).then(() => true, () => false)
  const want = tFor(lang, '给她：{what}', { what: riceName })
  check(ok && (await text(card)).includes(want), `${label}：喂了大白饭，聊天里出现卡片「${want}」`)
  const reply = await page.waitForFunction(n => document.querySelectorAll('.timeline .msg.pet').length > n, await page.locator('.timeline .msg.pet').count(), { timeout: 6000 }).then(() => true, () => false)
  check(reply, `${label}：她回了一句`)
  await page.waitForTimeout(500)
  await shot(page, `${L}-feed-card`)
  await layout(page, label + ' 喂完')
}

async function groupHasNoFeed(page, lang, label, narrow) {
  const rooms = await page.evaluate(() => fetch('/api/rooms').then(r => r.json()).then(r => (Array.isArray(r) ? r : r.rooms ?? [])).catch(() => []))
  if (!check(rooms.length > 0, `${label}：模拟服务器里有群`)) return
  if (narrow && !await page.locator('.convos .convo-main').count()) { await page.goBack(); await page.waitForTimeout(400) }
  await page.locator('.convos .convo-main').nth(await page.locator('.convos .convo-main').count() - 1).waitFor()
  // the group chat is the list entry whose textarea becomes composer-r:<id>
  const n = await page.locator('.convos .convo-main').count()
  for (let i = n - 1; i >= 0; i--) {
    await page.locator('.convos .convo-main').nth(i).click()
    await page.waitForTimeout(250)
    if (await page.locator('.composer textarea[id^="composer-r"]').count()) break
    if (narrow) { await page.goBack(); await page.waitForTimeout(300) }
  }
  if (!check(await page.locator('.composer textarea[id^="composer-r"]').count() === 1, `${label}：打开了群聊`)) return
  if (narrow) await page.locator('.composer .icon-btn.plus').click()
  check(!await page.locator('.composer .feed-btn, .tray .tray-btn', { hasText: tFor(lang, '喂她') }).count(), `${label}：群聊里没有「喂她」`)
}

const browser = await launch(pw.chromium)
try {
  {
    const vite = await startVite()
    for (const lang of LANGS) for (const [w, h] of SIZES) for (const theme of THEMES) {
      const L = `${lang}-${w}-${theme}`, label = `${lang} ${w}×${h} ${theme}`, narrow = w < 900
      const page = await open(browser, vite.url, { w, h, theme, lang })
      try {
        await settings(page, lang)
        await layout(page, label + ' 设置')
        await sleepSteps(page, L, lang, label)
        await weatherSteps(page, L, lang, label)
        await feedSteps(page, L, lang, label, narrow)
        await groupHasNoFeed(page, lang, label, narrow)
      } catch (e) { check(false, `${label}：没走完：${e?.stack || e}`); await shot(page, `${L}-stuck`) }
      await page.context().close()
    }
    await vite.close()
  }
  {
    process.env.MOCK_OFFLINE = '1'
    const vite = await startVite()
    for (const lang of LANGS) {
      const page = await open(browser, vite.url, { w: 1440, h: 900, theme: 'light', lang })
      await settings(page, lang)
      await goSection(page, 's-weather')
      const W = page.locator('#s-weather')
      await W.locator('.wx-now').waitFor()
      check(await W.locator('.wx-line.bad').count() > 0, `${lang} 没网：天气一栏说连不上（${await text(W.locator('.wx-now'))}）`)
      await shot(page, `${lang}-offline`)
      await W.locator('.wx-locate .btn').click()
      await W.locator('.wx-locate .test-result.bad').waitFor({ timeout: 4000 }).catch(() => {})
      check(await W.locator('.wx-locate .test-result.bad').count() === 1, `${lang} 没网：点「定位我」说明没成功`)
      await layout(page, `${lang} 没网`)
      await page.context().close()
    }
    await vite.close()
  }
  {
    // first run: the food question in the very first egg, at both widths
    delete process.env.MOCK_OFFLINE
    process.env.MOCK_FRESH = '1'
    const vite = await startVite()
    for (const lang of LANGS) for (const [w, h] of SIZES) {
      const label = `${lang} ${w}×${h} 第一次打开`
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: lang === 'en' ? 'en-US' : lang })
      const page = await ctx.newPage()
      page.errors = []
      page.on('pageerror', e => page.errors.push(e.message))
      await page.addInitScript(lang => localStorage.setItem('openfish:lang', lang), lang)
      try {
        await page.goto(vite.url)
        await page.locator('.setup-actions .btn.primary').click() // look → model
        await page.locator('.setup-card input[type="password"]').fill('sk-test-mock')
        await page.locator('.setup-card .btn.primary').last().click()
        await page.locator('.question').waitFor({ timeout: 15000 })
        for (let i = 0; i < 12 && !await page.locator('.tile-grid').count(); i++) {
          const next = page.locator('.q-actions button[type="submit"]')
          if (await next.isDisabled()) {
            const t = page.locator('.question input.q-text')
            if (await t.count()) await t.first().fill('Bo'); else await page.locator('.question label.choice:not(.off)').first().click()
          }
          await next.click(); await page.waitForTimeout(60)
        }
        const g = await page.evaluate(() => {
          const tiles = [...document.querySelectorAll('.tile-grid .tile')]
          return { n: tiles.filter(t => !t.classList.contains('wide')).length, wide: tiles.filter(t => t.classList.contains('wide')).length, over: tiles.some(t => t.scrollWidth > t.clientWidth + 1) || document.documentElement.scrollWidth > innerWidth }
        })
        check(g.n === 16 && g.wide === 1 && !g.over, `${label}：第 7 题是 16 种吃的加「自己写」，没有东西出框`)
        await page.locator('.tile.wide').click()
        await page.locator('.custom-species input').fill(lang === 'en' ? 'Pho' : '螺蛳粉')
        check(await page.locator('.q-actions button[type="submit"]').isEnabled(), `${label}：自己写了以后能下一题`)
        await shot(page, `${lang}-${w}-first-run-food`)
        // the first-run page is a plain page that scrolls up and down by design (no app shell yet): only sideways is wrong
        const side = await page.evaluate(() => ({ x: scrollX, wide: document.documentElement.scrollWidth > innerWidth + 1 }))
        check(!side.x && !side.wide && !page.errors.length, `${label}：没有东西比页面宽${page.errors.length ? '：' + page.errors.join(' | ') : ''}`)
      } catch (e) { check(false, `${label}：没走完：${e?.stack || e}`); await shot(page, `${lang}-${w}-first-run-stuck`) }
      await ctx.close()
    }
    await vite.close()
  }
  if (!process.env.NO_REAL) {
    // the real server (throwaway data folder, the mock model): a bedtime she agrees to in the chat shows up in the open
    // settings page at once; feeding from the chat box makes a card and she answers. No weather here: that would go online.
    const { mkdtempSync, mkdirSync: mk, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { startMock } = await import(join(root, 'test/mock-llm.ts'))
    const { startOpenFish } = await import(join(root, 'src/main.ts'))
    const base = mkdtempSync(join(tmpdir(), 'openfish-pages-')), home = join(base, 'home')
    mk(home, { recursive: true })
    const mock = await startMock({ port: 0, quiet: true })
    writeFileSync(join(home, 'config.json'), JSON.stringify({ server: { lan: false }, provider: { id: 'custom', baseUrl: mock.url, apiKey: 'mock', model: 'deepseek-flash' },
      tools: { workspace: join(base, 'files') }, ui: { language: 'zh-CN' }, human: { proactive: 'off' } }))
    const srv = await startOpenFish({ home, port: 0, quiet: true })
    const call = async (m, p, body) => { const r = await fetch(srv.url + p, { method: m, headers: { 'content-type': 'application/json', origin: srv.url }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${await r.text()}`); return r.json() }
    await call('POST', '/api/onboarding', { answers: { name: '大肥鱼', userName: 'Sam', food: 'hotpot' } })
    delete process.env.MOCK_FRESH
    process.env.OPENFISH_API = srv.url
    const vite = await startVite()
    try {
      for (const [w, h] of SIZES) {
        const label = `真服务器 ${w}×${h}`, narrow = w < 900
        const page = await open(browser, vite.url, { w, h, theme: 'light', lang: 'zh-CN' })
        await settings(page, 'zh-CN')
        await goSection(page, 's-sleep')
        const S = page.locator('#s-sleep')
        await S.locator('.sleep-night').waitFor()
        const bed = w > 900 ? '00:40' : '01:10'
        await call('POST', '/api/messages', { text: `以后每天晚点睡吧 [mock:tool:set_bedtime][mock:args:{"bed":"${bed}","wake":"09:20","scope":"always"}]`, images: [] })
        const shown = await page.waitForFunction(b => document.querySelector('#s-sleep input[type="time"]')?.value === b, bed, { timeout: 20000 }).then(() => true, () => false)
        check(shown, `${label}：她在聊天里答应以后 ${bed} 睡，开着的设置页马上变成 ${bed}（「${await text(S.locator('.sleep-night'))}」）`)
        check(await S.locator('.sleep-src').count() === 1 && (await text(S.locator('.sleep-src'))) === tFor('zh-CN', '这是你在聊天里让她改的。'), `${label}：写着是在聊天里改的`)
        await shot(page, `real-${w}-sleep-from-chat`)
        await layout(page, label + ' 作息')
        await feedSteps(page, `real-${w}`, 'zh-CN', label, narrow)
        await page.context().close()
      }
    } catch (e) { check(false, `真服务器：没走完：${e?.stack || e}`) }
    await vite.close().catch(() => {})
    delete process.env.OPENFISH_API
    await srv.stop(); await mock.close()
    rmSync(base, { recursive: true, force: true })
  }
} finally {
  await browser.close()
}
console.log(fails ? `✗ 第四轮页面检查：${fails} 处不对` : '✓ 第四轮页面检查都对')
process.exit(fails ? 1 : 0)
