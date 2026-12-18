// 联系作者 page check (round 4, package L) against the mock API.
//   - the page opens from the main navigation: the foot of the rail on desktop, the foot of 设置 on the phone
//     (where the bottom bar keeps 设置 lit, and back — the arrow or the phone's own back — returns to 设置)
//   - the three links are exactly the author's X page, GitHub page and the repository's issues, open in a new tab with
//     rel="noopener noreferrer" (no window.opener there), and the app's own tab stays where it was
//   - 「复制版本信息」 puts exactly three lines on the clipboard: version, where it runs, interface language
//     (also without the clipboard API, as on a phone over http://; also inside the desktop shell)
//   - keyboard: Tab reaches the three links and the copy button, Enter copies
//   - nothing scrolls the shell or is wider than its box; the rail still fits a short window; in English no Chinese
// Widths 1440×900 and 390×844, themes light / dark / navy, languages zh-CN / zh-TW / en. Screenshots: SHOTS=<folder>.
// No real network: x.com and github.com are answered by the test itself.
// Usage: node web/scripts/contact-check.mjs     (QUICK=1: one theme; LANGS=en,...)
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launch, loadPlaywright, root, startVite, web } from './browser.mjs'

const pw = loadPlaywright()
const { tFor } = await import(join(root, 'src/i18n/index.ts'))
const LANGS = (process.env.LANGS || 'zh-CN,zh-TW,en').split(',')
const SIZES = [[1440, 900], [390, 844]]
const THEMES = process.env.QUICK ? ['dark'] : ['light', 'dark', 'navy']
const SHOTS = process.env.SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const VERSION = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8')).version
const LINKS = ['https://x.com/Remake___', 'https://github.com/Eas00000n', 'https://github.com/Eas00000n/OpenFish/issues']
const LANG_NAMES = { 'zh-CN': '简体中文', 'zh-TW': '繁體中文', en: 'English' }
const UA = {
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  phone: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
}

let fails = 0
const check = (ok, what) => { if (!ok || process.env.VERBOSE) console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++; return ok }

const probe = () => {
  const bad = []
  for (const [n, el] of [['document', document.scrollingElement], ['body', document.body], ['#root', document.getElementById('root')], ['.app', document.querySelector('.app')]])
    if (el && (el.scrollTop || el.scrollLeft)) bad.push(`${n} 被滚动了 (${el.scrollLeft}, ${el.scrollTop})`)
  if (scrollX || scrollY) bad.push(`window 被滚动了 (${scrollX}, ${scrollY})`)
  const app = document.querySelector('.app')
  if (app && app.scrollWidth > app.clientWidth + 1) bad.push(`.app 比窗口宽 (${app.scrollWidth} > ${app.clientWidth})`)
  for (const sel of ['.contact', '.ct-hello', '.ct-links', '.ct-link', '.ct-text', '.ct-version', '.ct-facts', '.ct-entry', '.page-head', '.nav']) {
    for (const el of document.querySelectorAll(sel)) {
      if (el.getClientRects().length && el.scrollWidth > el.clientWidth + 1) bad.push(`${sel} 里的东西比它宽 (${el.scrollWidth} > ${el.clientWidth})`)
      const r = el.getBoundingClientRect()
      if (r.width && (r.right > innerWidth + 0.5 || r.left < -0.5)) bad.push(`${sel} 出了窗口 (${Math.round(r.left)}..${Math.round(r.right)} / ${innerWidth})`)
    }
  }
  const nav = document.querySelector('.nav')
  if (nav && nav.scrollHeight > nav.clientHeight + 1) bad.push(`导航栏放不下 (${nav.scrollHeight} > ${nav.clientHeight})`)
  return bad
}

async function open(browser, url, { w, h, theme, lang, init }) {
  const phone = w < 600
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme === 'light' ? 'light' : 'dark', locale: lang === 'en' ? 'en-US' : lang, hasTouch: phone, userAgent: phone ? UA.phone : UA.desktop })
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin })
  // the outside pages, answered here: nothing leaves this machine
  await ctx.route(/^https:\/\/(x\.com|github\.com)\//, r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>outside</title><p>outside</p>' }))
  const page = await ctx.newPage()
  page.errors = []
  page.on('pageerror', e => page.errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()) })
  await page.addInitScript(([lang, theme]) => {
    localStorage.setItem('openfish:lang', lang)
    localStorage.setItem('openfish:theme', theme)
    localStorage.removeItem('openfish:view')
  }, [lang, theme])
  if (init) await page.addInitScript(init)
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
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: false }) }
const text = async (loc) => ((await loc.textContent()) ?? '').replace(/\s+/g, ' ').trim()

async function goContact(page, lang, phone) {
  const L = (s) => tFor(lang, s)
  if (phone) {
    await page.locator('.app .nav-btn', { hasText: L('设置') }).click()
    const entry = page.locator('.ct-entry')
    await entry.scrollIntoViewIfNeeded()
    check(await entry.isVisible(), `${lang} 手机：设置最下面有「${L('联系作者')}」`)
    await entry.click()
  } else {
    const btn = page.locator('.app .nav .nav-contact')
    check(await btn.isVisible() && (await text(btn)) === L('联系作者'), `${lang} 电脑：导航栏上有「${L('联系作者')}」`)
    // at the foot of the rail, under the page buttons
    const [b, last] = await Promise.all([btn.boundingBox(), page.locator('.app .nav .nav-btn:not(.nav-contact):not(.nav-new)').last().boundingBox()])
    check(b.y > last.y + last.height + 40, `${lang} 电脑：「${L('联系作者')}」在导航栏最下面（${Math.round(b.y)} > ${Math.round(last.y + last.height)}）`)
    await btn.click()
  }
  await page.waitForSelector('.contact .ct-links', { timeout: 10000 })
}

const expected = (lang, where) => [`OpenFish ${where.version ?? VERSION}`, tFor(lang, '运行在：{where}', { where: where.text }), tFor(lang, '界面语言：{lang}', { lang: LANG_NAMES[lang] })].join('\n')

const own = await startVite()
const browser = await launch(pw.chromium)
try {
  for (const lang of LANGS) {
    const L = (s, v) => tFor(lang, s, v)
    for (const [w, h] of SIZES) {
      const phone = w < 600
      const kind = phone ? 'phone' : 'desktop'
      for (const theme of THEMES) {
        const label = `${lang} ${w}×${h} ${theme}`
        const page = await open(browser, own.url, { w, h, theme, lang })
        await goContact(page, lang, phone)
        check((await text(page.locator('.contact h1'))) === L('联系作者'), `${label}：标题是「${L('联系作者')}」`)
        const on = await page.locator('.app .nav .nav-btn.on').allTextContents()
        check(on.length === 1 && on[0].trim() === (phone ? L('设置') : L('联系作者')), `${label}：导航上亮着「${on.join('|')}」`)

        // the three links, exactly
        const links = await page.locator('.ct-links a').evaluateAll(as => as.map(a => ({ href: a.getAttribute('href'), target: a.target, rel: a.rel, text: a.textContent })))
        check(JSON.stringify(links.map(l => l.href)) === JSON.stringify(LINKS), `${label}：三个链接正好是 X、GitHub、问题反馈（${links.map(l => l.href).join(' ')}）`)
        check(links.every(l => l.target === '_blank' && /\bnoopener\b/.test(l.rel) && /\bnoreferrer\b/.test(l.rel)), `${label}：链接都在新标签页打开，rel="noopener noreferrer"`)
        const titles = [L('X 主页'), L('GitHub 主页'), L('问题反馈')]
        check(links.every((l, i) => l.text.includes(titles[i]) && l.text.includes(LINKS[i].replace('https://', ''))), `${label}：每个链接写着是什么、会打开哪个地址`)
        const facts = await text(page.locator('.ct-facts'))
        check(facts.includes(`OpenFish ${VERSION}`) && facts.includes(LANG_NAMES[lang]), `${label}：写着版本 ${VERSION} 和界面语言（${facts}）`)
        await layout(page, label)
        await shot(page, `${lang}-${kind}-${theme}`)

        if (theme === THEMES[0]) {
          // copy
          await page.evaluate(() => navigator.clipboard.writeText('-'))
          await page.locator('.ct-version button').click()
          const clip = await page.evaluate(() => navigator.clipboard.readText())
          const want = expected(lang, { text: phone ? L('浏览器（{os}）', { os: 'Android' }) : L('浏览器（{os}）', { os: 'Windows' }) })
          check(clip === want, `${label}：复制的正好是三行版本信息\n    ${JSON.stringify(clip)}\n    ${JSON.stringify(want)}`)
          check(!/大肥鱼|key|sk-/i.test(clip.replace(/OpenFish/g, '')), `${label}：复制的东西里没有鱼的名字和 key`)
          check((await text(page.locator('.ct-version button'))) === L('复制好了'), `${label}：按钮变成「${L('复制好了')}」`)
          await shot(page, `${lang}-${kind}-${theme}-copied`)

          // a link: a new tab with the address, no opener; the app stays put
          const before = page.url()
          const [tab] = await Promise.all([page.context().waitForEvent('page'), page.locator('.ct-links a').nth(2).click()])
          await tab.waitForLoadState('domcontentloaded')
          check(tab.url() === LINKS[2], `${label}：点「${L('问题反馈')}」新开一个标签页到 ${tab.url()}`)
          check(await tab.evaluate(() => window.opener === null), `${label}：新标签页拿不到 OpenFish 的窗口（noopener）`)
          await tab.close()
          check(page.url() === before && await page.locator('.contact').isVisible(), `${label}：OpenFish 自己的页面没被带走`)

          // keyboard: Tab through the page reaches the three links and the copy button; Enter copies
          await page.evaluate(() => { document.activeElement?.blur(); navigator.clipboard.writeText('-') })
          await page.locator('.contact h1').click()
          const seen = []
          for (let i = 0; i < 12; i++) {
            await page.keyboard.press('Tab')
            seen.push(await page.evaluate(() => { const a = document.activeElement; return a?.getAttribute('href') || (a?.closest('.ct-version') ? 'copy' : a?.className || a?.tagName) }))
            if (seen.at(-1) === 'copy') break
          }
          check(LINKS.every(l => seen.includes(l)) && seen.at(-1) === 'copy', `${label}：Tab 能走到三个链接和复制按钮（${seen.join(' → ')}）`)
          await page.keyboard.press('Enter')
          check((await page.evaluate(() => navigator.clipboard.readText())) === expected(lang, { text: phone ? L('浏览器（{os}）', { os: 'Android' }) : L('浏览器（{os}）', { os: 'Windows' }) }), `${label}：键盘按 Enter 也能复制`)

          if (phone) {
            // back: the arrow, and the phone's own back
            await page.locator('.contact .page-head .icon-btn').click()
            await page.waitForSelector('.ct-entry')
            check(!(await page.locator('.contact').count()), `${label}：左上角的返回回到设置`)
            await page.locator('.ct-entry').click()
            await page.waitForSelector('.contact')
            await page.goBack()
            await page.waitForTimeout(300)
            check(!(await page.locator('.contact').count()) && await page.locator('.ct-entry').count() === 1, `${label}：手机的返回键回到设置，不离开 OpenFish`)
            await page.locator('.ct-entry').scrollIntoViewIfNeeded()
            await shot(page, `${lang}-${kind}-${theme}-settings-foot`)
          }
          if (lang === 'en') {
            await page.locator(phone ? '.ct-entry' : '.app .nav .nav-contact').click()
            await page.waitForSelector('.contact')
            const cjk = (await page.locator('.contact').textContent()).match(/[一-鿿]+/g)
            check(!cjk, `${label}：英文页面上没有中文（${cjk?.slice(0, 5)}）`)
          }
        }
        await page.context().close()
      }
    }

    // no clipboard API (a phone over http://): the fallback still copies
    {
      const init = () => {
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
        const orig = document.execCommand.bind(document)
        document.execCommand = (cmd, ...a) => { if (cmd === 'copy') window.__copied = document.querySelector('body > textarea[readonly]')?.value ?? null; return orig(cmd, ...a) }
      }
      const page = await open(browser, own.url, { w: 390, h: 844, theme: 'light', lang, init })
      await goContact(page, lang, true)
      await page.locator('.ct-version button').click()
      await page.waitForTimeout(100)
      const copied = await page.evaluate(() => window.__copied)
      const ok = (await text(page.locator('.ct-version button'))) === L('复制好了')
      check(ok && copied === expected(lang, { text: L('浏览器（{os}）', { os: 'Android' }) }), `${lang}：没有剪贴板接口时也能复制（${ok} ${JSON.stringify(copied)}）`)
      check(!(await page.locator('body > textarea').count()), `${lang}：复制用的临时输入框用完就拿掉了`)
      await layout(page, `${lang} 没有剪贴板接口`)
      await page.context().close()
    }

    // inside the desktop shell: its version and platform
    {
      const page = await open(browser, own.url, { w: 1004, h: 707, theme: 'light', lang, init: () => { window.openfishShell = { platform: 'darwin', version: '9.8.7', openExternal: () => true } } })
      await goContact(page, lang, false)
      await page.locator('.ct-version button').click()
      const clip = await page.evaluate(() => navigator.clipboard.readText())
      const want = expected(lang, { version: '9.8.7', text: L('桌面应用（{os}）', { os: 'macOS' }) })
      check(clip === want, `${lang} 桌面应用：版本和系统来自桌面应用（${JSON.stringify(clip)}）`)
      await layout(page, `${lang} 1004×707 桌面应用（导航栏放得下）`)
      await shot(page, `${lang}-desktop-app-1004`)
      await page.context().close()
    }
  }
} finally {
  await browser.close()
  await own.close()
}
console.log(fails ? `\n✗ 联系作者页检查：${fails} 处不对` : '\n✓ 联系作者页检查都通过')
process.exit(fails ? 1 : 0)
