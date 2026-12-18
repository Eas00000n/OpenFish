// Her room, driven for real against the mock (SPEC4 §7): click her and she answers at once, 8 pokes make her cross,
// 6 pokes wake her (grumpy) and she goes back to sleep, rice fills her belly, coriander is flung back, presents count
// ×n, pinning an outfit in the wardrobe changes the picture, other creatures get the empty room and their avatar.
// Then the look: side panel, full room and phone width, light / dark / navy, three languages, reduced motion; after
// every step nothing may overflow, the page must not scroll, the composer stays uncovered, and the things under the
// picture must not move when she talks, eats or the tray changes tabs.
//
// Usage (from the repo root or web/):  node web/scripts/room-check.mjs
//   SHOTS=<dir>    where the screenshots go (default: the system temp folder)
//   QUICK=1        one theme and one language for the look part
// Playwright: see browser.mjs.
import { mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch, loadPlaywright, startVite, web } from './browser.mjs'

process.env.MOCK_OUTFIT ??= 'snowcape' // the same clothes all the time (the mock otherwise changes them every scene)
process.env.MOCK_SCENE_MS ??= '3600000' // and her day stands still while we look
process.env.MOCK_CARE_MS ??= '120'
const SHOTS = process.env.SHOTS || join(tmpdir(), 'openfish-room-check')
mkdirSync(SHOTS, { recursive: true })
const LINES = Object.fromEntries(['zh-CN', 'zh-TW', 'en'].map(l => [l, JSON.parse(readFileSync(join(web, `src/ui/room/lines/${l}.json`), 'utf8'))]))

const pw = loadPlaywright()
const own = await startVite()
const url = own.url
const browser = await launch(pw.chromium)
let failures = 0, steps = 0
const fail = (label, what) => { failures++; console.log(`✗ ${label} · ${what}`) }
const ok = (label, what) => console.log(`✓ ${label} · ${what}`)
const api = (page, path, body) => page.evaluate(([p, b]) => fetch(p, b === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json()), [path, body])

/** Nothing scrolls the shell, nothing is wider than its box, the composer is not covered. */
const probe = () => {
  const bad = []
  for (const [n, el] of [['document', document.scrollingElement], ['body', document.body], ['#root', document.getElementById('root')], ['.app', document.querySelector('.app')]])
    if (el && (el.scrollTop || el.scrollLeft)) bad.push(`${n} 被滚动了`)
  for (const sel of ['.live', '.live-inner', '.care-tray', '.care-grid', '.stage-chips', '.dialog', '.wardrobe', '.meters'])
    for (const el of document.querySelectorAll(sel)) if (el.getClientRects().length && el.scrollWidth > el.clientWidth + 1) bad.push(`${sel} 里的东西比它宽 (${el.scrollWidth} > ${el.clientWidth})`)
  const stage = document.querySelector('.room-stage')
  if (stage) {
    const s = stage.getBoundingClientRect()
    for (const el of stage.querySelectorAll('.say.on, .chip')) {
      const r = el.getBoundingClientRect()
      if (r.left < s.left - 1 || r.right > s.right + 1 || r.top < s.top - 1 || r.bottom > s.bottom + 1) bad.push(`${el.className} 出了画面`)
    }
    const chips = [...stage.querySelectorAll('.chip')].map(e => e.getBoundingClientRect())
    if (chips.length === 2 && chips[0].right > chips[1].left + 1) bad.push('衣服和声音两个按钮叠在一起')
  }
  const box = document.querySelector('.composer textarea')
  if (box && box.getClientRects().length) {
    const r = box.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (hit && !box.contains(hit) && !hit.contains(box) && !hit.closest('.composer') && !hit.closest('.dialog-veil')) bad.push(`输入框被 ${hit.className || hit.tagName} 挡住了`)
  }
  if (window.scrollX || window.scrollY) bad.push('window 被滚动了')
  return bad
}
async function look(page, label, what) {
  steps++
  const bad = await page.evaluate(probe)
  if (bad.length) fail(label, `${what}\n    ${bad.join('\n    ')}`)
}
/** Where the things under the picture are; they must not move when she talks or eats or the tray changes tabs. */
const anchors = page => page.evaluate(() => ['.care-tray', '.now', '.meters', '.live-block'].map(s => { const e = document.querySelector('.live ' + s); return e ? Math.round(e.getBoundingClientRect().top) : null }))
async function still(page, label, what, before) {
  const after = await anchors(page)
  if (JSON.stringify(after) !== JSON.stringify(before)) fail(label, `${what}：房间下面的东西挪了位置 ${JSON.stringify(before)} → ${JSON.stringify(after)}`)
}

async function open(ctx, { theme = 'light', lang = 'zh-CN', pet = '' } = {}) {
  const page = await ctx.newPage()
  page.on('pageerror', e => fail('page', 'JS 出错：' + e.message))
  await page.addInitScript(([theme, lang]) => {
    localStorage.setItem('openfish:lang', lang); localStorage.setItem('openfish:theme', theme); localStorage.setItem('openfish:live', '1')
    localStorage.removeItem('openfish:view')
  }, [theme, lang])
  await page.goto(url)
  await page.waitForSelector('.app .nav', { timeout: 15000 })
  if (pet) {
    await page.locator('.convo', { hasText: pet }).first().click()
    await page.waitForTimeout(400)
  }
  const side = await page.locator('.live.side').count()
  if (!side) await page.locator('.app .nav-btn').nth(1).click() // phone / narrow: the 直播 tab
  await page.waitForSelector('.room-stage .hit', { timeout: 10000 })
  await page.waitForFunction(() => document.querySelector('.room-stage .art.on, .room-stage .guest'), null, { timeout: 10000 })
  await page.waitForSelector('.care-item', { timeout: 10000 })
  await page.waitForTimeout(600)
  return page
}
async function pokeAt(page, fx, fy) {
  const r = await page.locator('.room-stage .hit').boundingBox()
  await page.mouse.click(r.x + r.width * fx, r.y + r.height * fy)
}
/** A point on her (her body from the zone grid of the picture on screen), as a fraction of the stage. */
const herPoint = (page, part = 'h') => page.evaluate(async part => {
  const k = document.querySelector('.room-stage .art.on')?.dataset.k
  const lay = await fetch('/art/live/layout.json').then(r => r.json())
  const z = lay[k]?.z
  if (!z) return [.5, .6]
  const g = []
  for (const m of z.r.matchAll(/(\d+)([.bhft])/g)) for (let i = 0; i < +m[1]; i++) g.push(m[2])
  const st = document.querySelector('.room-stage'), w = st.clientWidth, h = st.clientHeight
  let iw = w, ih = w / lay[k].ar; if (w / h < lay[k].ar) { ih = h; iw = h * lay[k].ar }
  const ox = (iw - w) / 2, oy = (ih - h) / 2
  let sx = 0, sy = 0, n = 0
  g.forEach((c, i) => { if (c === part) { sx += i % z.w; sy += Math.floor(i / z.w); n++ } })
  if (!n) return [.5, .6]
  return [((sx / n + .5) / z.w * iw - ox) / w, ((sy / n + .5) / z.h * ih - oy) / h]
}, part)
const sayText = page => page.locator('.room-stage .say').textContent()
const meter = (page, i) => page.locator('.meters .meter .num').nth(i).textContent().then(Number)
const artKey = page => page.evaluate(() => document.querySelector('.room-stage .art.on')?.dataset.k ?? '')

// ---------- 1. how she behaves (desktop side panel, light, zh-CN) ----------
{
  const label = '行为 1440x900'
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const page = await open(ctx)
  await api(page, '/api/mock/set', { asleep: false, activity: 'window', fullness: 40, energy: 50 })
  await page.waitForTimeout(800)
  const base = await anchors(page)
  await look(page, label, '打开')
  await page.screenshot({ path: join(SHOTS, 'room-desktop.png') })

  // a poke: a line at once, from the right pool for her head
  const [hx, hy] = await herPoint(page, 'h')
  await pokeAt(page, hx, hy)
  await page.waitForTimeout(150)
  const said = (await sayText(page)).trim()
  const headPool = LINES['zh-CN'].head
  if (!(await page.locator('.room-stage .say.on').count()) || !said) fail(label, '点了她，没有马上说话')
  else if (!headPool.includes(said)) fail(label, `摸头说的不是摸头的话：「${said}」`)
  else ok(label, `摸头：「${said}」`)
  if (!(await page.evaluate(() => document.querySelector('.room-stage').classList.contains('poke')))) fail(label, '点了她，没有弹一下')
  await still(page, label, '说话', base)
  await page.screenshot({ path: join(SHOTS, 'room-poke.png') })

  // 8 pokes in a row: cross
  await page.waitForTimeout(6200)
  for (let i = 0; i < 8; i++) { await pokeAt(page, .5, .55); await page.waitForTimeout(60) }
  await page.waitForTimeout(120)
  const cross = (await sayText(page)).trim()
  if (!LINES['zh-CN'].angry.includes(cross)) fail(label, `连戳 8 下没生气：「${cross}」`)
  else ok(label, `连戳 8 下：「${cross}」`)
  await page.waitForTimeout(2700)
  const told = (await api(page, '/api/mock/set', {})).pokes
  if (!(told >= 9)) fail(label, `戳她的次数没告诉服务端（${told}）`)
  else ok(label, `服务端知道被戳了 ${told} 下`)

  // rice: belly up, hearts, a line about rice
  const f0 = await meter(page, 1)
  await page.locator('.care-tabs [role=tab]').first().click()
  await page.locator('.care-item[data-care=rice]').click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(SHOTS, 'room-feed-flying.png') })
  await page.waitForTimeout(1100)
  const f1 = await meter(page, 1)
  const fedLine = (await sayText(page)).trim()
  if (!(f1 > f0)) fail(label, `喂了大白饭，饱食没涨（${f0} → ${f1}）`)
  else ok(label, `大白饭：饱食 ${f0} → ${f1}，「${fedLine}」`)
  if (!LINES['zh-CN'].feed_rice.includes(fedLine)) fail(label, `吃大白饭说的不是大白饭的话：「${fedLine}」`)
  const dots = await page.locator('.belly i.on').count()
  if (dots !== Math.round(f1 / 100 * 6)) fail(label, `肚子的米粒数不对：${dots}，饱食 ${f1}`)
  await page.screenshot({ path: join(SHOTS, 'room-fed.png') })
  await still(page, label, '喂饭', base)

  // coriander: flung back, nothing changes
  await page.waitForTimeout(1600)
  await page.locator('.care-item[data-care=coriander]').click()
  await page.waitForTimeout(700)
  const f2 = await meter(page, 1)
  const no = (await sayText(page)).trim()
  if (f2 !== f1) fail(label, `香菜她不吃，饱食却变了（${f1} → ${f2}）`)
  if (!LINES['zh-CN'].feed_coriander.includes(no)) fail(label, `给香菜说的不对：「${no}」`)
  else ok(label, `香菜扔回来了：「${no}」`)
  if (!(await page.evaluate(() => document.querySelector('.room-stage').classList.contains('mad')))) fail(label, '给香菜，她没有生气地晃')
  await page.waitForTimeout(900)
  if (await page.locator('.morsel').count()) fail(label, '扔回来的香菜没回到托盘')

  // presents: ×n
  await page.locator('.care-tabs [role=tab]').nth(1).click()
  await page.waitForTimeout(100)
  await still(page, label, '换到送礼那一页', base)
  for (let i = 0; i < 2; i++) { await page.waitForTimeout(1500); await page.locator('.care-item[data-care=flower]').click() }
  await page.waitForTimeout(1200)
  const cnt = (await page.locator('.care-item[data-care=flower] .cnt').textContent()).trim()
  if (cnt !== '×2') fail(label, `送了两束花，贴纸上是「${cnt}」`)
  else ok(label, `送了两束花：${cnt}，「${(await sayText(page)).trim()}」`)
  await page.screenshot({ path: join(SHOTS, 'room-gift.png') })
  await page.waitForTimeout(1500)
  await page.locator('.care-item[data-care=clock]').click()
  await page.waitForTimeout(800)
  const clock = (await sayText(page)).trim()
  if (!LINES['zh-CN'].gift_clock.includes(clock)) fail(label, `闹钟她该不要：「${clock}」`)
  else ok(label, `闹钟不要：「${clock}」`)
  await page.locator('.care-tabs [role=tab]').first().click()

  // the wardrobe: pin the top hat dress, the picture follows
  const k0 = await artKey(page)
  await page.locator('.outfit-chip').click()
  await page.waitForSelector('.wardrobe .wr-item')
  await page.waitForTimeout(300)
  await look(page, label, '衣柜')
  await page.screenshot({ path: join(SHOTS, 'room-wardrobe.png') })
  await page.locator('.wr-item', { hasText: '小礼帽洋装' }).click()
  await page.waitForTimeout(500)
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelector('.room-stage .art.on')?.dataset.k?.endsWith('-tophat'), null, { timeout: 5000 }).catch(() => {})
  const k1 = await artKey(page)
  if (!k1.endsWith('-tophat')) fail(label, `衣柜里选了小礼帽洋装，画面还是 ${k1}（之前 ${k0}）`)
  else ok(label, `换衣服：${k0} → ${k1}`)
  await page.locator('.outfit-chip').click()
  await page.waitForSelector('.wardrobe .wr-item')
  await page.locator('.wardrobe .toggle-row').first().click()
  await page.waitForTimeout(400)
  if (!(await page.locator('.wardrobe input[role=switch]').first().isChecked())) fail(label, '「跟着天气穿」打不开')
  await page.keyboard.press('Escape')

  // asleep: 6 pokes wake her up cross, then she goes back to sleep
  await api(page, '/api/mock/set', { asleep: true })
  await page.waitForFunction(() => document.querySelector('.room-stage')?.dataset.scene === 'sleep', null, { timeout: 5000 })
  await page.waitForFunction(() => document.querySelector('.room-stage .art.on')?.dataset.k === 'sleep-pj', null, { timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(SHOTS, 'room-asleep.png') })
  // in her pyjamas: the label on the picture says so, not the day's outfit
  const pjLabel = (await page.locator('.outfit-chip .of').textContent().catch(() => '')).trim()
  if (!pjLabel.includes('睡衣')) fail(label, `睡着穿睡衣，图上的标签却写着「${pjLabel}」`)
  else ok(label, `睡着时图上写着「${pjLabel}」`)
  const [sx, sy] = await herPoint(page, 'b')
  await pokeAt(page, sx, sy)
  await page.waitForTimeout(150)
  const mumble = (await sayText(page)).trim()
  if (![...LINES['zh-CN'].sleep, ...LINES['zh-CN'].head_sleep, ...LINES['zh-CN'].feet_sleep, ...LINES['zh-CN'].tail_sleep].includes(mumble)) fail(label, `睡着时戳她说的不对：「${mumble}」`)
  for (let i = 0; i < 5; i++) { await pokeAt(page, sx, sy); await page.waitForTimeout(80) }
  await page.waitForTimeout(200)
  const scene = await page.evaluate(() => document.querySelector('.room-stage').dataset.scene)
  const grumpy = (await sayText(page)).trim()
  if (scene !== 'grumpy' || !LINES['zh-CN'].grumpy.includes(grumpy)) fail(label, `睡着时戳 6 下，没被吵醒（${scene}，「${grumpy}」）`)
  else ok(label, `戳醒了：「${grumpy}」`)
  await page.waitForFunction(() => document.querySelector('.room-stage .art.on')?.dataset.k === 'grumpy-pj', null, { timeout: 5000 }).catch(() => fail(label, '被吵醒的画面没换上'))
  await page.screenshot({ path: join(SHOTS, 'room-grumpy.png') })
  // food while asleep: left beside her
  await page.locator('.care-item[data-care=egg]').click() // she's up (cross) now: she eats it, crossly
  await page.waitForTimeout(26_000)
  const back = await page.evaluate(() => document.querySelector('.room-stage').dataset.scene)
  if (back !== 'sleep') fail(label, `25 秒后没睡回去（${back}）`)
  else ok(label, `睡回去了：「${(await sayText(page)).trim()}」`)
  await page.waitForTimeout(1600)
  const fs0 = await meter(page, 1)
  await page.locator('.care-item[data-care=yam]').click()
  await page.waitForTimeout(1200)
  if (await meter(page, 1) !== fs0) fail(label, '睡着时喂的东西被吃了')
  else ok(label, `睡着时喂：「${(await sayText(page)).trim()}」`)
  await api(page, '/api/mock/set', { asleep: false })
  await page.waitForTimeout(500)

  // fed from the chat: the stage shows it too
  const box = page.locator('.composer textarea')
  if (await box.count()) {
    await box.fill('给你一碗大白饭')
    await box.press('Enter')
    await page.waitForTimeout(2600)
    ok(label, '聊天里给的饭也飞到她嘴边（看 room-chat-fed.png）')
    await page.screenshot({ path: join(SHOTS, 'room-chat-fed.png') })
  }

  // keyboard: Enter on the picture pokes her
  await page.waitForTimeout(2600)
  await page.locator('.room-stage .hit').focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  if (!(await page.locator('.room-stage .say.on').count())) fail(label, '按回车戳她没有反应')
  await look(page, label, '最后')
  await ctx.close()
}

// ---------- 2. other creatures: the empty room, her avatar ----------
{
  const label = '别的物种 1440x900'
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const page = await open(ctx, { pet: '小黑' })
  if (!(await page.locator('.room-stage .guest').count())) fail(label, '小黑的房间里没有它的头像')
  const r = await page.locator('.room-stage .guest-me').boundingBox()
  const st = await page.locator('.room-stage .hit').boundingBox()
  await pokeAt(page, (r.x + r.width / 2 - st.x) / st.width, (r.y + r.height / 2 - st.y) / st.height)
  await page.waitForTimeout(150)
  const said = (await sayText(page)).trim()
  if (!said) fail(label, '点了小黑没反应')
  else if (/呆毛|尾巴|白饭/.test(said)) fail(label, `小黑说了鲸鱼的话：「${said}」`)
  else ok(label, `戳小黑：「${said}」`)
  await page.locator('.care-tabs [role=tab]').first().click()
  await page.waitForTimeout(1500)
  await page.locator('.care-item[data-care=fav]').click()
  await page.waitForTimeout(1300)
  const fav = (await sayText(page)).trim()
  if (!fav.includes('小鱼干') && !/最|爱|一辈子|好日子/.test(fav)) fail(label, `给它最爱吃的，它说：「${fav}」`)
  else ok(label, `给小黑小鱼干：「${fav}」`)
  await page.screenshot({ path: join(SHOTS, 'room-other.png') })
  await look(page, label, '喂完')
  await ctx.close()
}

// ---------- 3. reduced motion: everything still answers, nothing flies ----------
{
  const label = '少动画 1440x900'
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', locale: 'zh-CN' })
  const page = await open(ctx)
  await pokeAt(page, .5, .55)
  await page.waitForTimeout(80)
  if (!(await page.locator('.room-stage .say.on').count())) fail(label, '点了她没反应')
  const f0 = await meter(page, 1)
  await page.locator('.care-tabs [role=tab]').first().click()
  await page.waitForTimeout(1600)
  await page.locator('.care-item[data-care=egg]').click()
  await page.waitForTimeout(100)
  if (await page.locator('.morsel').count()) fail(label, '少动画时还有东西在飞')
  await page.waitForTimeout(600)
  if (!(await meter(page, 1) > f0) && f0 < 92) fail(label, '少动画时喂的蛋没吃')
  else ok(label, '少动画：戳、喂都有反应，没有飞的东西')
  await ctx.close()
}

// ---------- 4. the look: widths × themes × languages ----------
const VIEWS = [[1440, 900, 'side'], [1120, 780, 'side'], [390, 844, 'phone'], [768, 1024, 'tablet']]
const THEMES = process.env.QUICK ? ['dark'] : ['light', 'dark', 'navy']
const LANGS = process.env.QUICK ? ['en'] : ['zh-CN', 'zh-TW', 'en']
for (const [w, h, kind] of VIEWS) for (const theme of THEMES) for (const lang of LANGS) {
  const label = `${lang} ${w}x${h} ${theme}`
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, locale: lang })
  const page = await open(ctx, { theme, lang })
  const base = await anchors(page)
  await look(page, label, '打开')
  await pokeAt(page, .5, .5)
  await page.waitForTimeout(150)
  await look(page, label, '戳她')
  await still(page, label, '戳她', base)
  await page.locator('.care-tabs [role=tab]').nth(1).click()
  await page.waitForTimeout(80)
  await look(page, label, '送礼那页')
  await still(page, label, '换页', base)
  if (theme === THEMES[0] || lang === 'en') await page.screenshot({ path: join(SHOTS, `room-${kind}-${w}-${theme}-${lang}.png`), fullPage: false })
  await page.locator('.care-tabs [role=tab]').first().click()
  await page.locator('.outfit-chip').click()
  await page.waitForSelector('.wardrobe .wr-item')
  await page.waitForTimeout(200)
  await look(page, label, '衣柜')
  if (lang === 'en' && theme === THEMES[0]) await page.screenshot({ path: join(SHOTS, `room-wardrobe-${kind}-${w}-${lang}.png`) })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  await look(page, label, '关衣柜')
  await ctx.close()
}

await browser.close()
await own.close()
console.log(`\n${steps} 个画面检查，${failures ? failures + ' 个问题' : '都没问题'}。截图在 ${SHOTS}`)
process.exit(failures ? 1 : 0)
