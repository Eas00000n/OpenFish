// 统计 page check (package G) against the mock API (web/mock/stats.ts: 45 made-up days, 3 pets and one sent away).
//   - the 统计 tab is in the main navigation (desktop and phone) and opens the page
//   - 30 天: the headline number, the split bar with its legend, 30 bars, 4 pets (one 「已送走」), shares add up to ~100 %
//   - hover (desktop) / tap (phone) on a bar shows that day's numbers; arrow keys move it; the table has exact numbers
//   - picking one pet: the headline, the chart and 「用在哪儿」 are hers
//   - 今天 still draws the last 7 days; 全部 starts at the first day
//   - MOCK_STATS=nocache: the hatched 「没说命中没」 part appears; MOCK_STATS=empty: the empty state, no chart
//   - nothing scrolls the shell or is wider than its box; in English no Chinese is left on the page
// Widths 1440×900 and 390×844, themes light / dark / navy, languages zh-CN / zh-TW / en. Screenshots: SHOTS=<folder>.
// Usage: node web/scripts/stats-check.mjs     (QUICK=1: one theme; LANGS=en,...)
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
  for (const sel of ['.stats', '.st-who', '.st-split', '.st-chart', '.st-pets', '.st-pet', '.st-kinds', '.page-head', '.nav']) {
    for (const el of document.querySelectorAll(sel)) {
      if (el.getClientRects().length && el.scrollWidth > el.clientWidth + 1) bad.push(`${sel} 里的东西比它宽 (${el.scrollWidth} > ${el.clientWidth})`)
      const r = el.getBoundingClientRect()
      if (r.width && (r.right > innerWidth + 0.5 || r.left < -0.5)) bad.push(`${sel} 出了窗口 (${Math.round(r.left)}..${Math.round(r.right)} / ${innerWidth})`)
    }
  }
  const tip = document.querySelector('.st-tip')
  if (tip) { const r = tip.getBoundingClientRect(); if (r.left < -0.5 || r.right > innerWidth + 0.5) bad.push(`提示框出了窗口 (${Math.round(r.left)}..${Math.round(r.right)})`) }
  return bad
}

async function open(browser, url, { w, h, theme, lang }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme === 'light' ? 'light' : 'dark', locale: lang === 'en' ? 'en-US' : lang, hasTouch: w < 600 })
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
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: false }) }
/** Screenshot of the whole page pane, scrolled through (the pane scrolls, not the window). */
const shotFull = async (page, name) => {
  if (!SHOTS) return
  const vp = page.viewportSize()
  const tall = await page.evaluate(() => { const m = document.querySelector('.main'); return m.scrollHeight + (innerHeight - m.clientHeight) })
  await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, Math.min(4000, tall)) })
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(SHOTS, name + '.png') })
  await page.setViewportSize(vp)
  await page.waitForTimeout(150)
}
const text = async (loc) => ((await loc.textContent()) ?? '').replace(/\s+/g, ' ').trim()
async function goStats(page, lang) {
  await page.locator('.app .nav-btn', { hasText: tFor(lang, '统计') }).click()
  await page.waitForSelector('.stats .st-hero, .stats .st-empty', { timeout: 10000 })
}
async function range(page, lang, label) {
  await page.locator('.stats .page-head .seg button', { hasText: tFor(lang, label) }).click()
  await page.waitForTimeout(450)
}

const own = await startVite()
const browser = await launch(pw.chromium)
try {
  for (const lang of LANGS) {
    const L = (s, v) => tFor(lang, s, v)
    for (const [w, h] of SIZES) {
      const phone = w < 600
      for (const theme of THEMES) {
        process.env.MOCK_STATS = ''
        const label = `${lang} ${w}×${h} ${theme}`
        const page = await open(browser, own.url, { w, h, theme, lang })
        await goStats(page, lang)
        await range(page, lang, '30 天')
        check(await page.locator('.st-hero-num').isVisible(), `${label}：大数字在`)
        check((await page.locator('.st-svg .st-bar').count()) === 30, `${label}：30 天是 30 根柱子`)
        check((await page.locator('.st-split .st-legend li').count()) === 3, `${label}：分成命中、没命中、输出三块，图例三项`)
        const pets = page.locator('.st-pets .st-pet')
        check((await pets.count()) === 4, `${label}：4 条鱼（${await pets.count()}）`)
        check((await page.locator('.st-pet .tag', { hasText: L('已送走') }).count()) === 1, `${label}：送走的那条标着「已送走」`)
        const shares = await page.locator('.st-pet-num .hint').allTextContents()
        const sum = shares.map(s => Number((s.match(/(\d+)%/) || [0, 0])[1])).reduce((a, b) => a + b, 0)
        check(sum >= 97 && sum <= 103, `${label}：每条的占比加起来约 100%（${sum}）`)
        check((await text(page.locator('.st-explain'))).length > 10, `${label}：有一句解释什么是命中缓存`)
        await layout(page, `${label} 30 天`)
        await shot(page, `${lang}-${phone ? 'phone' : 'desktop'}-${theme}-30d`)
        if (theme === THEMES[0]) await shotFull(page, `${lang}-${phone ? 'phone' : 'desktop'}-${theme}-30d-full`)

        // a day's numbers: hover on desktop, tap on the phone
        const bar = page.locator('.st-svg .st-bar').nth(27)
        const box = await bar.boundingBox()
        const svg = await page.locator('.st-svg').boundingBox()
        if (phone) await page.touchscreen.tap(box.x + box.width / 2, svg.y + svg.height / 2)
        else await page.mouse.move(box.x + box.width / 2, svg.y + svg.height / 2)
        await page.waitForTimeout(150)
        const tip = page.locator('.st-tip')
        check(await tip.isVisible(), `${label}：${phone ? '点' : '指着'}一根柱子出那天的数字`)
        const tipText = await text(tip)
        check(tipText.includes(L('命中缓存')) && tipText.includes(L('合计')) && /\d{1,3}([,，]\d{3})+|\d{4,}/.test(tipText), `${label}：提示里有命中缓存、合计和带千分位的数（${tipText.slice(0, 80)}）`)
        await layout(page, `${label} 提示框`)
        if (theme === THEMES[0]) await shot(page, `${lang}-${phone ? 'phone' : 'desktop'}-${theme}-tip`)
        if (phone) { await page.touchscreen.tap(box.x + box.width / 2, svg.y + svg.height / 2); await page.waitForTimeout(100); check(!(await tip.isVisible()), `${label}：再点一下就收起`) }
        else await page.mouse.move(5, 5)

        if (theme === THEMES[0]) {
          // keyboard: focus the chart, ← moves one day back
          await page.locator('.st-svg').focus()
          await page.keyboard.press('End')
          const a = await text(page.locator('.st-tip strong'))
          await page.keyboard.press('ArrowLeft')
          const b = await text(page.locator('.st-tip strong'))
          check(a === L('今天') && b && b !== a, `${label}：方向键一天一天看（${a} → ${b}）`)
          await page.keyboard.press('Escape')
          // the table
          await page.locator('.st-table-wrap summary').click()
          const rows = await page.locator('.st-table tbody tr').count()
          check(rows >= 20 && rows <= 30, `${label}：表格里每天一行（${rows}）`)
          check(/\d[,，]\d{3}/.test(await text(page.locator('.st-table tbody tr').first())), `${label}：表格里的数带千分位`)
          await layout(page, `${label} 表格`)
          await page.locator('.st-table-wrap summary').click()

          // one pet
          const before = await text(page.locator('.st-hero-num'))
          await pets.nth(1).click()
          await page.waitForTimeout(150)
          const name = await text(page.locator('.st-pet.on .st-pet-name'))
          check((await text(page.locator('.st-hero-label'))).includes(name.replace(L('已送走'), '').trim()), `${label}：点一条鱼，上面写着她的名字（${name}）`)
          check((await text(page.locator('.st-hero-num'))) !== before, `${label}：数字换成她的`)
          check((await text(page.locator('#st-kinds-h'))).includes(name.replace(L('已送走'), '').trim()), `${label}：「用在哪儿」是她的`)
          await layout(page, `${label} 一条鱼`)
          await shot(page, `${lang}-${phone ? 'phone' : 'desktop'}-${theme}-one-pet`)
          await page.locator('.st-who-btn').first().click()

          // today: still 7 bars; all: from the first day
          await range(page, lang, '今天')
          check((await page.locator('.st-svg .st-bar').count()) === 7, `${label}：「今天」也画最近 7 天`)
          check((await text(page.locator('.st-hero-label'))).toLowerCase().includes(L('今天').toLowerCase()), `${label}：「今天」的大数字`)
          await range(page, lang, '全部')
          check((await page.locator('.st-svg .st-bar').count()) >= 40, `${label}：「全部」从第一天开始（${await page.locator('.st-svg .st-bar').count()} 根）`)
          await layout(page, `${label} 全部`)
          if (lang === 'en') {
            const cjk = await page.evaluate(() => {
              const names = [...document.querySelectorAll('.st-who-btn span')].map(e => e.textContent).filter(Boolean) // the pets' own names
              let all = document.querySelector('.stats')?.textContent ?? ''
              for (const n of names) all = all.split(n).join('')
              return all.match(/[一-鿿]+/g)
            })
            check(!cjk, `${label}：英文页面上没有中文（${cjk?.slice(0, 5)}）`)
          }
        }
        await page.context().close()
      }
    }

    // a provider that doesn't say what hit the cache; a fresh install
    process.env.MOCK_STATS = 'nocache'
    for (const [w, h] of SIZES) {
      const page = await open(browser, own.url, { w, h, theme: 'light', lang })
      await goStats(page, lang)
      await range(page, lang, '30 天')
      check((await page.locator('.st-split .st-legend li').count()) === 4, `${lang} ${w}：没说缓存时多一项「${L('没说命中没')}」`)
      check((await page.locator('.st-svg path[fill="url(#st-hatch)"]').count()) > 0, `${lang} ${w}：「没说」那块是斜线`)
      check((await text(page.locator('.st-pets'))).includes(L('服务商没说哪些命中了缓存')), `${lang} ${w}：那条鱼写着服务商没说`)
      await layout(page, `${lang} ${w} 没说缓存`)
      await shot(page, `${lang}-${w < 600 ? 'phone' : 'desktop'}-nocache`)
      await page.context().close()
    }
    process.env.MOCK_STATS = 'empty'
    for (const [w, h] of SIZES) for (const theme of ['light', 'navy']) {
      const page = await open(browser, own.url, { w, h, theme, lang })
      await goStats(page, lang)
      check(await page.locator('.st-empty').isVisible(), `${lang} ${w} ${theme}：刚装好时有空白页的说明`)
      check((await page.locator('.st-svg').count()) === 0, `${lang} ${w} ${theme}：没有空的图`)
      await layout(page, `${lang} ${w} ${theme} 空白`)
      if (theme === 'light') await shot(page, `${lang}-${w < 600 ? 'phone' : 'desktop'}-empty`)
      await page.context().close()
    }
    process.env.MOCK_STATS = ''
  }
} finally {
  await browser.close()
  await own.close()
}
console.log(fails ? `\n✗ 统计页检查：${fails} 处不对` : '\n✓ 统计页检查都通过')
process.exit(fails ? 1 : 0)
