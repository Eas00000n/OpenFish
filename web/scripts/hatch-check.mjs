// Hatch check: one pet is already there, and the owner makes more through the UI, click by click, to the end
// (「去跟她说话」). After each one the app must still be on screen (nav, conversation list, chat), the new pet's chat
// open, the page still ours (not navigated away), and no page error thrown. Once this left an empty window: the
// 新建 menu closing and the hatch screen opening in the same click mixed up the page's history, and closing the
// hatch screen then went back out of the app (see src/back.ts).
//   1. desktop, one pet: 新建 (bottom left) → 再养一条 → every question answered → 先用默认的
//   2. desktop, list folded to the rail: + → 再养一条 → 自己写 a species → an emoji avatar (third pet)
//   3. phone: the egg in the list → back gesture on the first question (cancels, stays in the app) → back to the list
//      → the egg again → 后面的都随她 → a ready-made picture → then back from her chat to the list
//   4. a render error shows the crash card (zh-CN, zh-TW, en) with 重新加载, and reloading brings the app back
//
// Runs a real OpenFish server (throwaway data folder, the mock model from test/mock-llm.ts) and the web UI from
// source through Vite; BUILT=1 uses the server's own built page (web/dist, build it first) instead, without step 4.
// Usage: node web/scripts/hatch-check.mjs        (also run at the end of layout-check.mjs)
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch, loadPlaywright, root, startVite } from './browser.mjs'

const pw = loadPlaywright()
const { tFor } = await import(join(root, 'src/i18n/index.ts'))
const { startMock } = await import(join(root, 'test/mock-llm.ts'))
const { startOpenFish } = await import(join(root, 'src/main.ts'))

const base = mkdtempSync(join(tmpdir(), 'openfish-hatch-'))
const home = join(base, 'home')
mkdirSync(home, { recursive: true })
const mock = await startMock({ port: 0, quiet: true })
writeFileSync(join(home, 'config.json'), JSON.stringify({
  server: { lan: false },
  provider: { id: 'custom', baseUrl: mock.url, apiKey: 'mock', model: 'deepseek-flash' },
  tools: { workspace: join(base, 'files') },
  ui: { language: 'zh-CN' },
  human: { proactive: 'off' },
}))
const srv = await startOpenFish({ home, port: 0, quiet: true })
const api = async (m, p, b) => {
  const r = await fetch(srv.url + p, { method: m, headers: { 'content-type': 'application/json', origin: srv.url }, body: b === undefined ? undefined : JSON.stringify(b) })
  if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${await r.text()}`)
  return r.json()
}
await api('POST', '/api/onboarding', { answers: { name: '大肥鱼', userName: 'Sam' } })

const built = !!process.env.BUILT
let vite = null
if (!built) { process.env.OPENFISH_API = srv.url; vite = await startVite() }
const url = built ? srv.url + '/' : vite.url
const browser = await launch(pw.chromium)
let fails = 0, last = null // the page in use, for a screenshot when a step gets stuck (SHOTS=<folder>)
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++; return ok }

/** A fresh page in the given language (the shared setting, as the owner would set it); collects page errors,
 * console errors and any navigation away from the app. */
async function open(o) {
  await api('PATCH', '/api/settings', { ui: { language: o.lang } })
  const ctx = await browser.newContext({ viewport: o.viewport, colorScheme: o.dark ? 'dark' : 'light', locale: o.lang === 'en' ? 'en-US' : o.lang })
  const page = last = await ctx.newPage()
  page.errors = []
  page.on('pageerror', e => page.errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()) })
  page.on('framenavigated', f => { if (f === page.mainFrame() && !f.url().startsWith(url)) page.errors.push('离开了这个页面，到了 ' + f.url()) })
  await page.addInitScript(([lang, theme, list]) => {
    try {
      if (sessionStorage.getItem('hatch-check')) return // a reload keeps what the page set itself
      sessionStorage.setItem('hatch-check', '1')
      localStorage.setItem('openfish:lang', lang)
      localStorage.setItem('openfish:theme', theme)
      localStorage.removeItem('openfish:view')
      localStorage.setItem('openfish:list', list ? '1' : '0')
    } catch { /* about:blank, after the page left the app */ }
  }, [o.lang, o.theme ?? (o.dark ? 'dark' : 'light'), o.list !== false])
  await page.goto(url)
  await page.waitForSelector('.app .nav', { timeout: 20000 })
  // her messages pop up as toasts over the buttons; they stay visible but let clicks through
  await page.addStyleTag({ content: '.toasts { pointer-events: none !important } .toasts * { pointer-events: none !important }' })
  await page.waitForTimeout(300)
  return page
}

/** Answers the questions one by one: the default where there is one, else something; `species` picks 自己写 when given. */
async function answer(page, o = {}) {
  const L = page.locator('.hatch-layer')
  await L.locator('.question').waitFor({ timeout: 15000 })
  for (let i = 0; i < 40; i++) {
    if (await L.locator('#hatch-av').count()) return
    // 自己写 is always the species question's last choice
    if (o.species && await L.locator('input[name="species"]').count()) {
      await L.locator('label.choice:has(input[name="species"])').last().click()
      await L.locator('.custom-species input').fill(o.species)
    }
    const next = L.locator('.q-actions button[type="submit"]')
    if (await next.isDisabled()) {
      const text = L.locator('.question input.q-text')
      if (await text.count()) await text.first().fill('小' + (i + 1))
      else await L.locator('.question label.choice:not(.off)').first().click()
    }
    await next.click()
    await page.waitForTimeout(60)
  }
  throw new Error('问题答不完')
}

/** The avatar step, the egg, and 去跟她说话; returns her name. */
async function hatchIt(page, pick) {
  const L = page.locator('.hatch-layer')
  await L.locator('#hatch-av').waitFor()
  if (pick) { await pick(L); await L.locator('.setup-actions .btn.primary').click() }
  else await L.locator('.setup-actions .btn.ghost').click() // 先用默认的
  const go = page.locator('.born .btn.primary')
  await go.waitFor({ timeout: 30000 })
  const name = (await page.locator('.born-name').textContent())?.trim()
  await go.click()
  await page.waitForTimeout(1500) // the history step that used to leave the page comes a moment later
  return name
}

/** Everything that must be on screen after she hatched. */
async function landed(page, label, name, o) {
  const s = await page.evaluate(() => ({
    href: location.href,
    nav: !!document.querySelector('.app > .nav')?.getClientRects().length || !!document.querySelector('.app.in-chat > .nav'), // a phone's open chat covers the nav on purpose
    main: !!document.querySelector('.app > .main')?.getClientRects().length,
    list: !!document.querySelector('.convos')?.getClientRects().length,
    hatch: !!document.querySelector('.hatch-layer'),
    current: document.querySelector('.convo-main[aria-current="true"]')?.getAttribute('aria-label') ?? '',
    composer: !!document.querySelector('.main .composer textarea'),
  })).catch(e => ({ gone: e.message }))
  const why = []
  if (s.gone || !s.href?.startsWith(url)) why.push('页面没了：' + (s.gone ?? s.href))
  else {
    if (!s.nav) why.push('没有导航栏')
    if (!s.main) why.push('没有聊天区')
    if (o.list && !s.list) why.push('没有聊天列表')
    if (s.hatch) why.push('孵化的那一层还在')
    if (!s.composer) why.push('没有输入框')
    if (o.list && !s.current.startsWith(name)) why.push(`列表里选中的不是她：「${s.current}」`)
  }
  if (page.errors.length) why.push('页面出错：' + page.errors.join(' | '))
  check(!why.length, `${label}：孵出了「${name}」，回到她的聊天${why.length ? '\n    ' + why.join('\n    ') : ''}`)
  return !why.length
}

const pets = async () => (await api('GET', '/api/pets')).length

try {
  // 1. desktop, one pet, the 新建 button at the bottom of the nav
  {
    const page = await open({ viewport: { width: 1440, height: 900 }, dark: true, lang: 'zh-CN' })
    check(await pets() === 1 && await page.locator('.nav-new').isVisible(), '只有一条鱼：左下角有「新建」')
    await page.locator('.nav-new').click()
    await page.locator('.new-menu .go-item').first().click()
    await answer(page)
    const name = await hatchIt(page)
    await landed(page, '电脑，第二条（新建 → 再养一条，全部默认）', name, { list: true })
    check(await pets() === 2, '现在有两条')
    await page.context().close()
  }
  // 2. desktop, the list folded to the rail: + → 再养一条, 自己写 a species, an emoji avatar
  {
    const page = await open({ viewport: { width: 1120, height: 780 }, theme: 'navy', dark: true, lang: 'zh-CN', list: false })
    await page.locator('.convos.rail [data-act="new"]').click()
    await page.locator('.new-menu .go-item').first().click()
    await answer(page, { species: '企鹅' })
    const name = await hatchIt(page, L => L.locator('.emoji-btn:not(input)').nth(5).click())
    await landed(page, '电脑，第三条（收起的列表 → +，自己写「企鹅」，emoji 头像）', name, { list: false })
    check(await pets() === 3, '现在有三条')
    await page.context().close()
  }
  // 3. phone: the egg in the list; back on the first question; then hatch with a ready-made picture; back to the list
  {
    const page = await open({ viewport: { width: 390, height: 844 }, lang: 'en' })
    await page.locator('[data-act="new-pet"]').click()
    await page.locator('.hatch-layer .question').waitFor({ timeout: 15000 })
    await page.goBack()
    await page.waitForTimeout(600)
    const after = await page.evaluate(() => ({ hatch: !!document.querySelector('.hatch-layer'), nav: !!document.querySelector('.app > .nav'), href: location.href }))
    check(!after.hatch && after.nav && after.href.startsWith(url) && !page.errors.length, '手机：问题页按返回，蛋先不孵，还在 OpenFish 里' + (page.errors.length ? '：' + page.errors.join(' | ') : ''))
    // cancelling opens another pet's chat; back once more is the list, where the egg waits
    if (!await page.locator('.convos .convo-main').count()) { await page.goBack(); await page.waitForTimeout(400) }
    await page.locator('.convo-main').filter({ hasText: tFor('en', '还在蛋里的新朋友') }).first().click()
    await page.locator('.hatch-layer .question').waitFor({ timeout: 15000 })
    await page.locator('.hatch-layer .q-actions .btn.ghost', { hasText: tFor('en', '后面的都随她') }).click()
    const name = await hatchIt(page, L => L.locator('.av-opt').nth(1).click())
    await landed(page, '手机，再一条（蛋 → 返回 → 蛋 → 后面的都随她 → 现成的头像）', name, { list: false })
    await page.goBack()
    await page.waitForTimeout(600)
    const list = await page.evaluate(() => ({ list: !!document.querySelector('.convos .convo-main'), href: location.href }))
    check(list.list && list.href.startsWith(url) && !page.errors.length, '手机：在她的聊天里按返回，回到聊天列表，没离开 OpenFish')
    check(await pets() === 4, '现在有四条（先不孵的那颗蛋后来孵出来了，没多出一颗）')
    await page.context().close()
  }
  // 4. a render error: the crash card, in every language, and 重新加载 brings the app back
  if (!built) {
    for (const lang of (process.env.LANGS || 'zh-CN,zh-TW,en').split(',')) {
      const page = await open({ viewport: { width: 1120, height: 780 }, dark: lang !== 'en', lang })
      const boom = route => route.fulfill({ contentType: 'text/javascript', body: 'export function Avatar() { throw new Error("hatch-check: render error on purpose") }' })
      await page.route(/\/src\/ui\/Avatar\.tsx/, boom)
      page.errors.length = 0
      await page.reload()
      const card = page.locator('.crash')
      const shown = await card.waitFor({ timeout: 10000 }).then(() => true, () => false)
      const h1 = shown ? (await card.locator('h1').textContent())?.trim() : ''
      const btn = card.locator('button', { hasText: tFor(lang, '重新加载') })
      const details = shown ? await card.locator('details pre').textContent() : ''
      check(shown && h1 === tFor(lang, '这一页出了点问题') && await btn.isVisible() && !await card.locator('details').getAttribute('open') && details.includes('render error on purpose'),
        `${lang}：画页面出错时显示出错卡片「${h1}」，有「${tFor(lang, '重新加载')}」，错误信息折起来了`)
      if (process.env.SHOTS && shown) {
        await card.locator('summary').click()
        await page.screenshot({ path: join(process.env.SHOTS, `crash-${lang}.png`) })
        await card.locator('summary').click()
      }
      await page.unroute(/\/src\/ui\/Avatar\.tsx/, boom)
      await btn.click()
      const back = await page.waitForSelector('.app > .nav', { timeout: 15000 }).then(() => true, () => false)
      check(back && !await page.locator('.crash').count(), `${lang}：点「${tFor(lang, '重新加载')}」以后又好了`)
      await page.context().close()
    }
  }
} catch (e) {
  check(false, '没走完：' + (e?.stack || e))
  if (process.env.SHOTS && last) await last.screenshot({ path: join(process.env.SHOTS, 'hatch-check-stuck.png') }).catch(() => {})
} finally {
  await browser.close()
  await vite?.close()
  await srv.stop()
  await mock.close()
  rmSync(base, { recursive: true, force: true })
}
console.log(fails ? `✗ 孵化检查：${fails} 处不对` : '✓ 孵化检查都对')
process.exit(fails ? 1 : 0)
