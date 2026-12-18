// Page check of 「聊天软件」 (package I), click by click as the owner would:
//   mock (vite, web/mock/channels.ts, demo state): every installed platform has a card; Telegram connected, paired with 阿明,
//   a group notice; the proactive switch; 「断开并删除」 asks first, then the empty form with the BotFather steps; a bad
//   token says why; a good one connects; 「配对」 shows a 6-digit code with a countdown and a t.me link; the owner appears.
//   real server (throwaway data folder, mock model, a fake Telegram Bot API; NO_REAL=1 skips it): paste a token in the page,
//   it connects, pair, the code sent from "Telegram" makes the owner appear on the open page, a message from Telegram
//   shows in the chat marked 「来自 Telegram」 and her answer goes back.
// After every step nothing may scroll the window or the app shell, and nothing may be wider than its box.
// Widths 1440×900 and 390×844, themes light / dark / navy, languages zh-CN / zh-TW / en. Screenshots: SHOTS=<folder>.
// Usage: node web/scripts/channels-check.mjs     (QUICK=1: one theme; LANGS=en,...)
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
  for (const sel of ['#s-chatapps', '.ch-card', '.ch-form', '.ch-steps', '.ch-pair', '.ch-owner', '.ch-qr', '.main .scroller', '.msg', '.via-mark']) {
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
  await page.waitForSelector('.settings-layout #s-chatapps')
}
/** Scroll the settings pane (never the window) to a node, as the table of contents does. */
async function goTo(page, sel) {
  await page.evaluate(sel => {
    const el = document.querySelector(sel)
    let pane = el.parentElement
    while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
    pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 8
  }, sel)
  await page.waitForTimeout(150)
}
const card = (page, title) => page.locator('#s-chatapps .ch-card', { has: page.locator('h3', { hasText: title }) })

async function mockSteps(page, L, lang, label) {
  const tl = (s, v) => tFor(lang, s, v)
  await page.evaluate(() => fetch('/api/mock/channels', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"kind":"telegram","reset":true}' }))
  await settings(page, lang)
  await goTo(page, '#s-chatapps')
  await page.locator('#s-chatapps .ch-card').first().waitFor()
  const n = await page.locator('#s-chatapps .ch-card').count()
  check(n >= 1, `${label}：有 ${n} 个聊天软件的卡片`)
  const tg = card(page, 'Telegram')
  await tg.locator('.ch-owner-name').waitFor({ timeout: 5000 }).catch(() => {})
  const head = await text(tg.locator('.ch-status'))
  check(head.includes('@xiaolan_bot') && head.includes(tl('已连接')), `${label}：Telegram 写着已连接和机器人名字（「${head}」）`)
  check((await text(tg.locator('.ch-owner-name'))) === tl('已配对：{who}', { who: '阿明' }), `${label}：写着跟谁配对了`)
  check((await text(tg.locator('.ch-note'))).includes('鱼塘'), `${label}：说她被拉进了群「鱼塘」、在群里不说话`)
  await shot(page, `${L}-1-paired`)
  await layout(page, label + ' 配对好的样子')
  // the proactive switch answers at once
  const sw = tg.locator('input[role="switch"]').first()
  const was = await sw.isChecked()
  await tg.locator('.toggle-row').first().click()
  await page.waitForTimeout(300)
  check((await sw.isChecked()) === !was, `${label}：「她可以主动找你」点一下就变`)
  await tg.locator('.toggle-row').first().click()
  // other platforms: either a form with steps or a plain sentence why not
  for (const other of await page.locator('#s-chatapps .ch-card').all()) {
    const title = await text(other.locator('h3'))
    if (title === 'Telegram') continue
    const off = (await other.getAttribute('class')).includes('off')
    const ok = off ? (await text(other.locator('.ch-status'))).length > 4 : (await other.locator('.ch-steps, .ch-owner, .ch-qr').count()) > 0
    check(ok, `${label}：「${title}」要么有步骤，要么写清楚为什么用不了`)
  }
  // disconnect asks first
  await tg.locator('button', { hasText: tl('断开并删除') }).click()
  const dlg = page.locator('dialog[open], [role="dialog"], [role="alertdialog"]').first()
  await dlg.waitFor()
  check((await text(dlg)).includes(tl('解除配对')) || (await text(dlg)).includes('Telegram'), `${label}：断开之前先问`)
  await shot(page, `${L}-2-ask-remove`)
  await dlg.locator('button.danger').click()
  await tg.locator('.ch-form').waitFor()
  const steps = tg.locator('.ch-steps')
  check(await steps.evaluate(d => d.open), `${label}：还没设置时「怎么连」是打开的`)
  check((await tg.locator('.ch-steps a').first().getAttribute('href')) === 'https://t.me/BotFather', `${label}：第一步有打开 BotFather 的链接`)
  const save = tg.locator('button[type="submit"]')
  check(await save.isDisabled(), `${label}：token 没填时「保存并连接」按不了`)
  await tg.locator('input[type="password"]').fill('hello')
  await save.click()
  await tg.locator('.state.error').waitFor()
  check((await text(tg.locator('.state.error'))).includes('123456789:AA'), `${label}：token 不对时说应该长什么样（「${await text(tg.locator('.state.error'))}」）`)
  await goTo(page, '#s-chatapps')
  await shot(page, `${L}-3-form`)
  await layout(page, label + ' 设置表单')
  await tg.locator('input[type="password"]').fill('123456789:AAHelloThisIsOnlyAMockTokenForThePage')
  await save.click()
  await tg.locator('button', { hasText: tl('配对') }).first().waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('#s-chatapps .ch-card')].some(c => c.textContent.includes('@xiaolan_bot')), null, { timeout: 5000 })
  await tg.locator('.ch-owner button.primary').click()
  await tg.locator('.ch-code').waitFor()
  const code = await text(tg.locator('.ch-code'))
  check(/^\d{6}$/.test(code), `${label}：配对码是 6 位数字（${code}）`)
  check((await tg.locator('.ch-pair a').getAttribute('href')) === `https://t.me/xiaolan_bot?start=${code}`, `${label}：有在 Telegram 里打开的链接`)
  check(/\d+:\d\d/.test(await text(tg.locator('.ch-pair .hint'))), `${label}：写着多久后失效`)
  await goTo(page, '#s-chatapps')
  await shot(page, `${L}-4-code`)
  await layout(page, label + ' 配对码')
  await tg.locator('.ch-owner-name').waitFor({ timeout: 8000 })
  check(true, `${label}：配对码用掉以后马上显示配对好了`)
  // WeChat: scan the code, then the phone shows digits to type in here; wrong digits say so, right ones log in
  const wx = card(page, tl('微信'))
  if (await wx.count()) {
    await wx.locator('button', { hasText: tl('扫码登录') }).first().click()
    await wx.locator('.ch-qr img').waitFor({ timeout: 5000 })
    await wx.locator('.ch-code-form').waitFor({ timeout: 8000 })
    check((await text(wx.locator('.ch-qr-state'))).includes(tl('手机微信上出现了几位数字，把它填进来。')), `${label}：微信扫好以后要填手机上的数字`)
    await goTo(page, '#s-chatapps')
    await shot(page, `${L}-5-wechat-digits`)
    await layout(page, label + ' 微信填数字')
    const box = wx.locator('.ch-code-form input')
    await box.fill('000000')
    await wx.locator('.ch-code-form button[type="submit"]').click()
    await page.waitForFunction(w => document.querySelector('#s-chatapps')?.textContent.includes(w), tl('数字不对，再看一眼手机上的数字，填一次。'), { timeout: 4000 })
    check(true, `${label}：数字不对时说再填一次`)
    await box.fill('123456')
    await wx.locator('.ch-code-form button[type="submit"]').click()
    await wx.locator('.ch-qr').waitFor({ state: 'detached', timeout: 6000 })
    check((await text(wx.locator('.ch-status'))).includes(tl('已连接')), `${label}：数字对了就连上微信`)
  }
}

const browser = await launch(pw.chromium)
try {
  if (!process.env.ONLY_REAL) {
    const vite = await startVite()
    try {
      for (const lang of LANGS) for (const [w, h] of SIZES) for (const theme of THEMES) {
        const L = `${lang}-${w}-${theme}`, label = `${lang} ${w}×${h} ${theme}`
        const page = await open(browser, vite.url, { w, h, theme, lang })
        try { await mockSteps(page, L, lang, label) } catch (e) { check(false, `${label}：没走完：${e?.stack || e}`); await shot(page, `${L}-fail`) }
        await page.context().close()
      }
    } finally { await vite.close().catch(() => {}) }
  }

  if (!process.env.NO_REAL) {
    const { mkdtempSync, rmSync, writeFileSync, mkdirSync: mk } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { startMock } = await import(join(root, 'test/mock-llm.ts'))
    const { startFakeTelegram } = await import(join(root, 'test/channels/fake-telegram.ts'))
    const fake = await startFakeTelegram()
    process.env.OPENFISH_TELEGRAM_API = fake.url
    const { startOpenFish } = await import(join(root, 'src/main.ts'))
    const base = mkdtempSync(join(tmpdir(), 'openfish-channels-')), home = join(base, 'home')
    mk(home, { recursive: true })
    const mock = await startMock({ port: 0, quiet: true })
    writeFileSync(join(home, 'config.json'), JSON.stringify({ server: { lan: false }, provider: { id: 'custom', baseUrl: mock.url, apiKey: 'mock', model: 'deepseek-flash' },
      tools: { workspace: join(base, 'files') }, ui: { language: 'zh-CN' }, human: { proactive: 'off', typingSpeed: 60 } }))
    const srv = await startOpenFish({ home, port: 0, quiet: true })
    const call = async (m, p, body) => { const r = await fetch(srv.url + p, { method: m, headers: { 'content-type': 'application/json', origin: srv.url }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${await r.text()}`); return r.json() }
    await call('POST', '/api/onboarding', { answers: { name: '大肥鱼', userName: 'Sam' } })
    process.env.OPENFISH_API = srv.url
    const vite = await startVite()
    const ME = { id: 9001, first_name: 'Sam' }
    let failPage = null
    try {
      for (const [w, h] of SIZES) {
        const label = `真服务器 ${w}×${h}`
        const token = `${700000 + w}:AA${'x'.repeat(30)}${w}`
        fake.bot(token, w > 900 ? 'dafeiyu_bot' : 'dafeiyu_phone_bot')
        await call('DELETE', '/api/channels/telegram').catch(() => {})
        const page = await open(browser, vite.url, { w, h, theme: 'light', lang: 'zh-CN' })
        failPage = page
        await settings(page, 'zh-CN')
        await goTo(page, '#s-chatapps')
        const tg = card(page, 'Telegram')
        await tg.locator('input[type="password"]').fill(token)
        await tg.locator('button[type="submit"]').click()
        await page.waitForFunction(() => [...document.querySelectorAll('#s-chatapps .ch-card')].some(c => /@dafeiyu/.test(c.textContent)), null, { timeout: 10000 })
        check(true, `${label}：贴进 token 就连上了，显示机器人名字`)
        await tg.locator('.ch-owner button.primary').click()
        await tg.locator('.ch-code').waitFor()
        const code = await text(tg.locator('.ch-code'))
        await goTo(page, '#s-chatapps')
        await shot(page, `real-${w}-code`)
        fake.send(token, ME, { text: `/start ${code}` })
        const paired = await tg.locator('.ch-owner-name').waitFor({ timeout: 10000 }).then(() => true, () => false)
        check(paired, `${label}：在 Telegram 里发了配对码，开着的设置页马上显示配对好了`)
        check(!(await page.content()).includes(token), `${label}：页面上没有 token`)
        await shot(page, `real-${w}-paired`)
        await layout(page, label + ' 设置')
        // a message from Telegram shows in the chat, marked; her answer goes back
        await page.locator('.app .nav-btn', { hasText: tFor('zh-CN', '聊天') }).first().click().catch(() => {})
        fake.send(token, ME, { text: '在 Telegram 上找你啦' })
        const marked = await page.waitForSelector('.msg.user .via-mark', { timeout: 15000 }).then(() => true, () => false)
        check(marked, `${label}：Telegram 来的那条在聊天里写着「来自 Telegram」`)
        const back = await fake.waitCall(token, 'sendMessage', c => c.params.chat_id == ME.id && !/配对|招呼/.test(c.params.text), 20000).then(() => true, () => false)
        check(back, `${label}：她的回话也发回了 Telegram`)
        await page.waitForTimeout(1500)
        await shot(page, `real-${w}-chat`)
        await layout(page, label + ' 聊天')
        await page.context().close()
      }
    } catch (e) { check(false, `真服务器：没走完：${e?.stack || e}`); if (failPage) await shot(failPage, 'real-fail').catch(() => {}); console.log('server says:', JSON.stringify(await call('GET', '/api/channels/telegram').then(j => ({ ...j, setup: 0 })).catch(e => String(e))), 'fake requests', fake.requests, fake.paths.slice(-5).map(p => p.replace(/bot[^/]+/, 'bot…'))) }
    await vite.close().catch(() => {})
    delete process.env.OPENFISH_API
    await srv.stop(); await mock.close(); await fake.close()
    rmSync(base, { recursive: true, force: true })
  }
} finally {
  await browser.close()
}
console.log(fails ? `✗ 聊天软件页面检查：${fails} 处不对` : '✓ 聊天软件页面检查都对')
process.exit(fails ? 1 : 0)
