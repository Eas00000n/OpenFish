// Showcase pictures of OpenFish (docs/showcase/): the real server and pages, driven click by click.
// Usage: node web/scripts/showcase.mjs        (OUT=<folder> elsewhere; ONLY=first,chat,... some parts; WORK=<folder> keeps the data)
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { root } from './browser.mjs'
import { startStack } from './showcase-stack.mjs'

const OUT = process.env.OUT || join(root, 'docs/showcase')
const WORK = process.env.WORK || mkdtempSync(join(tmpdir(), 'openfish-showcase-'))
mkdirSync(OUT, { recursive: true })
const fresh = !existsSync(join(WORK, 'home', 'config.json'))
const S = await startStack({ work: WORK, fresh })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const raw = join(WORK, 'raw')
mkdirSync(raw, { recursive: true })

async function page(o) { current = await newPage(o); return current }
async function newPage({ w = 1440, h = 900, theme = 'light', lang = 'zh-CN', scale = 2, live = true } = {}) {
  const ctx = await S.browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, colorScheme: theme === 'light' ? 'light' : 'dark', locale: lang === 'en' ? 'en-US' : lang })
  const p = await ctx.newPage()
  p.errors = []
  p.on('pageerror', (e) => p.errors.push(e.message))
  await p.addInitScript(([lang, theme, live]) => {
    if (!localStorage.getItem('showcase:init')) {
      localStorage.setItem('openfish:lang', lang); localStorage.setItem('openfish:theme', theme); localStorage.setItem('openfish:live', live ? '1' : '0')
      localStorage.setItem('showcase:init', '1')
    }
  }, [lang, theme, live])
  return p
}

/** Addresses of our stand-ins never show: the scripted model is "api.deepseek.com", the LAN address a made-up one. */
async function tidy(p) {
  const host = new URL(S.model.url).host
  await p.evaluate((host) => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n; (n = w.nextNode());) if (n.nodeValue.includes(host)) n.nodeValue = n.nodeValue.split(host).join('api.deepseek.com')
    for (const i of document.querySelectorAll('input')) if (i.value.includes(host)) i.value = i.value.split(host).join('api.deepseek.com')
  }, host).catch(() => {})
}
let current = null
const shotRaw = async (p, name, o = {}) => { await tidy(p); await p.screenshot({ path: join(raw, name + '.png'), ...o }) }

const only = (process.env.ONLY || '').split(',').filter(Boolean)
const want = (name) => !only.length || only.includes(name)
const click = async (p, sel, o) => { await p.locator(sel, o).first().click(); await sleep(350) }
const btn = (p, text) => click(p, 'button', { hasText: text })

async function firstRun() {
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.onb .setup-card', { timeout: 20000 })
  await sleep(1500)
  await btn(p, '简体中文')
  await shotRaw(p, 'first-look')
  await btn(p, '下一步')
  await p.waitForSelector('.prov-grid', { timeout: 10000 })
  await sleep(1500)
  await shotRaw(p, 'first-model')
  await p.locator('.prov-more').click().catch(() => {})
  await sleep(600)
  await shotRaw(p, 'first-model-all', { fullPage: true })
  await p.locator('.setup-card button.primary', { hasText: '下一步' }).last().click()
  await p.waitForSelector('form.question', { timeout: 15000 })
  const next = () => click(p, 'form.question button[type=submit]')
  const title = () => p.locator('#q-title').textContent()
  for (let i = 0; i < 12; i++) {
    const q = await title(); 
    await sleep(400)
    if (q.includes('怎么叫你')) await p.locator('form.question input.q-text').fill('小明')
    else if (q.includes('养什么')) { await click(p, '.choice', { hasText: '大肥鱼' }); await shotRaw(p, 'first-q-species') }
    else if (q.includes('起个名字')) await p.locator('form.question input.q-text').fill('大肥鱼')
    else if (q.includes('关系')) { await click(p, '.choice', { hasText: '好朋友' }); await shotRaw(p, 'first-q-relation') }
    else if (q.includes('性格')) {
      const r = p.locator('input[type=range]')
      for (const [k, v] of [[0, 70], [1, 60], [2, 85], [3, 55]]) await r.nth(k).fill(String(v))
      await shotRaw(p, 'first-q-personality')
    } else if (q.includes('懂多少')) { await click(p, '.choice', { hasText: '正常人' }); await shotRaw(p, 'first-q-knowledge') }
    else if (q.includes('喜欢吃')) {
      await click(p, '.tile', { hasText: '自己写' })
      await p.locator('form.question input.q-text').fill('螺蛳粉')
      await sleep(300)
      await shotRaw(p, 'first-q-food-custom')
      await click(p, '.tile', { hasText: '大白饭' })
      await sleep(300)
      await shotRaw(p, 'first-q-food')
    } else if (q.includes('喜欢干嘛')) {
      for (const h of ['看番', '打游戏', '做饭', '听歌']) await click(p, '.chip-choice', { hasText: h })
      await shotRaw(p, 'first-q-hobbies')
    } else if (q.includes('作息')) { await click(p, '.choice', { hasText: '睡不醒' }) }
    else if (q.includes('还有什么')) { await p.locator('form.question input.q-text').fill('怕冷，冬天总缩在被子里'); await next(); break }
    await next()
  }
  await p.waitForSelector('.avatar-row, .setup-card', { timeout: 10000 })
  await sleep(1200)
  await p.locator('.setup-card img').nth(0).click()
  await sleep(500)
  await shotRaw(p, 'first-avatar')
  await click(p, 'button.primary', { hasText: '让她孵出来' })
  await sleep(900)
  await shotRaw(p, 'first-hatching')
  await p.waitForSelector('.born', { timeout: 30000 })
  await sleep(1500)
  await shotRaw(p, 'first-born')
  await click(p, '.born button.primary')
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await sleep(6000)
  await shotRaw(p, 'first-chat')
  return p
}

// ---------- helpers for chats ----------
const petMsgs = (p) => p.locator('.chat .msg.pet').count()
/** Type like a person and send; then wait until she has answered with at least `n` bubbles and gone quiet. */
async function say(p, text, n = 1, o = {}) {
  const before = await petMsgs(p)
  const box = p.locator('.composer textarea')
  await box.click()
  await box.fill(text)
  await sleep(200)
  await box.press('Enter')
  if (n) await quiet(p, before + n, o.timeout)
}
async function quiet(p, count, timeout = 40000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if ((await petMsgs(p)) >= count && !(await p.locator('.chat .typing-bubble, .chat .thought.live').count())) { await sleep(1200); if (!(await p.locator('.chat .typing-bubble, .chat .thought.live').count())) return }
    await sleep(300)
  }
  console.log('  (still waiting for her answer)')
}
/** A photo made on the spot (a bowl of noodles drawn with an emoji), for 「发图」. */
async function dinnerPhoto() {
  const file = join(WORK, 'dinner.jpg')
  if (existsSync(file)) return file
  const q = await (await S.browser.newContext({ viewport: { width: 900, height: 700 } })).newPage()
  await q.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 40% 35%,#f3e3c8,#b98a5e)"><div style="font-size:330px;filter:drop-shadow(0 30px 40px rgba(60,30,0,.45))">🍜</div><div style="position:absolute;left:70px;top:90px;font-size:110px">🥢</div><div style="position:absolute;right:90px;bottom:80px;font-size:120px">🥚</div></body>`)
  await q.screenshot({ path: file, type: 'jpeg', quality: 88 })
  await q.context().close()
  return file
}

/** Her body for the demo: a negative "boost" in her own table makes her hungry / tired now (the real numbers then follow). */
function setBody(petId, fullness, energy) {
  const app = S.srv.hub.pet(petId)
  const row = app.db.prepare("select v from life_kv where k='boosts'").get()
  const list = row ? JSON.parse(row.v) : []
  const now = Date.now()
  const b = app.life.body ? app.life.body() : app.life.status()
  list.push({ at: now - 60000, fullness: Math.round(fullness - b.fullness), energy: Math.round(energy - b.energy) })
  app.db.prepare("insert or replace into life_kv(k, v) values('boosts', ?)").run(JSON.stringify(list))
}
const bottom = (p) => p.evaluate(() => { for (const s of document.querySelectorAll('.chat .scroller')) s.scrollTop = s.scrollHeight }).then(() => sleep(500))

async function chat() {
  S.model.add(
    { when: '在干嘛', think: '小明来找我了。我在沙发上看番，懒得动，就随便回两句，顺便拉他一起看。', reply: '窝在沙发上看番//夏目友人帐第三季//你要不要一起看' },
    { when: '刚下班', think: '他听起来很累。别讲道理，让他先去吃饭，吃饱了就好了。撒个娇。', reply: '辛苦辛苦//快去吃饭//吃饱了就不累了[表情包:hug]' },
    { when: '看我晚饭', think: '是一碗面，上面还有个溏心蛋！看起来好香……我也饿了。', reply: '哇！！//溏心蛋诶//好过分 我也饿了//给我留一口汤' },
    { when: '怎么让你记得更多', think: '这个我不太确定在哪改，先翻一下说明书。', tool: 'use_skill', args: { name: 'openfish-help', file: 'context.md' }, reply: '等我翻翻说明书',
      after: '设置里有个「脑容量」//调大一点我就能记得更久//不过每次说话会贵一丢丢//要我帮你调到 512k 吗', thinkAfter: '说明书上写了：设置 → 她 → 脑容量。用大白话讲给他听，再问问要不要帮他调。' },
    { when: '调到512k吧', think: '他同意了，用 change_setting 改，他会先看到确认卡片。', tool: 'change_setting', args: { setting: 'context_length', value: '512k' }, reply: '好嘞',
      after: '调好啦//脑袋大了一圈//以后你说过的话我记得更牢了', denied: '那先不改了' },
  )
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.composer textarea', { timeout: 20000 })
  await sleep(1500)
  await say(p, '在干嘛', 3)
  await say(p, '我刚下班，累死了', 3)
  const file = await dinnerPhoto()
  await p.locator('.composer input[type=file]').first().setInputFiles(file)
  await sleep(800)
  await p.locator('.composer textarea').fill('看我晚饭')
  await sleep(300)
  await shotRaw(p, 'chat-photo-attach')
  const before = await petMsgs(p)
  await p.locator('.composer textarea').press('Enter')
  await quiet(p, before + 4)
  await bottom(p)
  await shotRaw(p, 'chat-bubbles')
  await p.locator('.chat .thought-toggle').last().click().catch(() => {})
  await bottom(p)
  await shotRaw(p, 'chat-thinking')
  await say(p, '怎么让你记得更多', 4)
  await shotRaw(p, 'chat-help')
  await say(p, '那调到512k吧', 0)
  await p.waitForSelector('.approval-actions', { timeout: 30000 })
  await sleep(1200)
  await shotRaw(p, 'chat-approval')
  const n = await petMsgs(p)
  await p.locator('.approval-actions button').first().click()
  await quiet(p, n + 2)
  await shotRaw(p, 'chat-approved')
  await p.context().close()
}

async function chat2() {
  S.model.add(
    { when: '[表情：比心]', think: '他给我比心了，嘿嘿。', reply: '嘿嘿//收到//回你一个[表情包:love]' },
    { when: '递给你：大白饭', think: '大白饭！！正好饿了，最爱吃这个。', reply: '嗷呜//大白饭最好吃了//吃饱了 好幸福[表情包:thumbsup]' },
    { when: '递给你：魔爪', think: '魔爪……喝了就不困了。精力一下子回来了。', reply: '咕咚咕咚//活过来了！！//现在还能再打三把游戏' },
    { when: '降温了', think: '他让我穿暖和点。换上白大衣和红围巾吧，今天就穿这个。', tool: 'change_outfit', args: { outfit: 'scarf', scope: 'today' }, reply: '',
      after: '换上白大衣和红围巾了//软乎乎的 好暖和//你也多穿点' },
    { when: '十二点前睡', think: '他要我以后每天十二点睡、八点半起……好吧，以后都这样。', tool: 'set_bedtime', args: { bed: '00:00', wake: '08:30', scope: 'always' }, reply: '',
      after: '好吧好吧//以后十二点睡 八点半起//那我先把这集看完' },
    { when: 'SHOWCASE-PROACTIVE', think: '好久没跟小明说话了，有点饿，问问他要不要一起吃烤红薯。', reply: '小明//你吃完饭了没//我想吃烤红薯 路过帮我带一个嘛[表情包:please]' },
  )
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.composer textarea', { timeout: 20000 })
  await sleep(1500)
  // she writes first
  let n = await petMsgs(p)
  void S.srv.hub.pet('main').agent.proactive('（SHOWCASE-PROACTIVE）你有一阵没跟小明说话了，想说什么就说。')
  await quiet(p, n + 3)
  await bottom(p)
  await shotRaw(p, 'chat-proactive')
  // stickers
  await p.locator('.composer-tools button[aria-label="发表情"]').click()
  await p.waitForSelector('.popover .sticker-btn')
  await sleep(800)
  await shotRaw(p, 'chat-stickers')
  n = await petMsgs(p)
  await p.locator('.popover .sticker-btn[aria-label="比心"]').click()
  await quiet(p, n + 3)
  await bottom(p)
  await shotRaw(p, 'chat-sticker-sent')
  // feeding from the chat box
  await p.locator('.composer-tools button', { hasText: '喂她' }).click()
  await p.waitForSelector('.care-pop .care-item')
  await sleep(800)
  await shotRaw(p, 'chat-feed-tray')
  n = await petMsgs(p)
  await p.locator('.care-pop .care-item[data-care=rice]').click()
  await quiet(p, n + 3)
  await bottom(p)
  await shotRaw(p, 'chat-feed-card')
  await p.locator('.composer-tools button', { hasText: '喂她' }).click()
  await p.waitForSelector('.care-pop .care-item')
  n = await petMsgs(p)
  await p.locator('.care-pop .care-item[data-care=monster]').click()
  await quiet(p, n + 3)
  await bottom(p)
  await shotRaw(p, 'chat-monster')
  await say(p, '今天降温了，穿暖和点', 3)
  await bottom(p)
  await sleep(1500)
  await shotRaw(p, 'chat-outfit')
  await say(p, '以后每天十二点前睡觉，早上八点半起', 3)
  await bottom(p)
  await shotRaw(p, 'chat-bedtime')
  await p.context().close()
}

// ---------- settings helpers ----------
async function settings(p) {
  await p.locator('.app .nav-btn', { hasText: '设置' }).first().click()
  await p.waitForSelector('.settings-layout', { timeout: 10000 })
  await sleep(800)
}
/** Scroll the settings pane (never the window) so a section is at the top. */
async function goTo(p, sel, pad = 8) {
  await p.evaluate(([sel, pad]) => {
    const el = document.querySelector(sel)
    let pane = el.parentElement
    while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
    pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - pad
  }, [sel, pad])
  await sleep(400)
}
const clipOf = async (p, sel, pad = 0) => { const b = await p.locator(sel).first().boundingBox(); return { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + pad * 2, height: b.height + pad * 2 } }

async function weather() {
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await settings(p)
  await goTo(p, '#s-weather')
  await p.locator('#wx-q').fill('上海')
  await p.locator('#s-weather button[type=submit]').click()
  await p.waitForSelector('.wx-results button')
  await sleep(600)
  await shotRaw(p, 'settings-weather-search')
  await p.locator('.wx-results button').first().click()
  await p.waitForSelector('.wx-now .wx-line', { timeout: 15000 })
  await sleep(1200)
  await goTo(p, '#s-weather')
  await shotRaw(p, 'settings-weather')
  await p.context().close()
}

/** A point on her (from the zone grid of the picture on screen), as a fraction of the stage. (as in room-check.mjs) */
const herPoint = (p, part = 'h') => p.evaluate(async part => {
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
async function pokeAt(p, fx, fy) {
  const r = await p.locator('.room-stage .hit').boundingBox()
  await p.mouse.click(r.x + r.width * fx, r.y + r.height * fy)
}
const roomReady = (p) => p.waitForFunction(() => document.querySelector('.room-stage .art.on, .room-stage .guest'), null, { timeout: 15000 })

async function room() {
  S.model.add(
    { when: '送了你：一束花', think: '花！好香。找个瓶子插起来。', reply: '哇 花！//好香//我去找个瓶子插起来' },
    { when: '送了你：一束花', think: '又一束？今天什么日子……嘿嘿。', reply: '又一束？？//你今天怎么啦//嘿嘿 我收下了[表情包:shy]' },
    { when: '送了你：猫咪玩偶', think: '猫咪玩偶，软乎乎的，今晚抱着睡。', reply: '猫咪玩偶！//软乎乎的//今晚抱着它睡' },
    { when: '送了你：闹钟', think: '闹钟？不要，我要睡到自然醒。', reply: '闹钟拿走//我不要//我要睡到自然醒' },
  )
  {
    const p = await page()
    await p.goto(S.url)
    await p.waitForSelector('.room-stage .hit', { timeout: 20000 })
    await roomReady(p)
    await sleep(2500)
    await bottom(p)
    await shotRaw(p, 'room-desktop')
    await p.locator('.outfit-chip').click()
    await p.waitForSelector('.wardrobe .wr-item')
    await sleep(900)
    await shotRaw(p, 'room-wardrobe-desktop')
    await p.keyboard.press('Escape')
    await p.context().close()
  }
  // the close-ups on the phone, where her room fills the screen
  const p = await page({ w: 390, h: 844, scale: 3 })
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.locator('.app .nav-btn', { hasText: '直播' }).first().click()
  await p.waitForSelector('.room-stage .hit', { timeout: 20000 })
  await roomReady(p)
  await p.waitForSelector('.care-item')
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await sleep(2500)
  const live = undefined
  // poke her head: face, squash and a line
  const [hx, hy] = await herPoint(p, 'h')
  await pokeAt(p, hx, hy)
  await sleep(260)
  await shotRaw(p, 'room-poke', { clip: live })
  await sleep(2600)
  const [fx, fy] = await herPoint(p, 't')
  await pokeAt(p, fx, fy)
  await sleep(300)
  await shotRaw(p, 'room-poke-tail', { clip: live })
  await sleep(6500)
  // feed: rice flies to her mouth
  await p.locator('.care-tabs [role=tab]').first().click()
  await p.locator('.care-item[data-care=rice]').click()
  await sleep(230)
  await shotRaw(p, 'room-feed-flying', { clip: live })
  await sleep(1100)
  await shotRaw(p, 'room-fed', { clip: live })
  await sleep(2000)
  await p.locator('.care-item[data-care=coriander]').click()
  await sleep(650)
  await shotRaw(p, 'room-refuse', { clip: live })
  await sleep(2500)
  // gifts
  await p.locator('.care-tabs [role=tab]').nth(1).click()
  await sleep(300)
  await p.locator('.care-item[data-care=flower]').click()
  await sleep(1800)
  await p.locator('.care-item[data-care=flower]').click()
  await sleep(450)
  await shotRaw(p, 'room-gift', { clip: live })
  await sleep(2200)
  await p.locator('.care-item[data-care=cat]').click()
  await sleep(2800)
  await p.locator('.care-item[data-care=clock]').click()
  await sleep(900)
  await shotRaw(p, 'room-gift-clock', { clip: live })
  await sleep(2000)
  await p.locator('.care-tabs [role=tab]').first().click()
  // wardrobe
  await p.locator('.outfit-chip').click()
  await p.waitForSelector('.wardrobe .wr-item')
  await sleep(900)
  await shotRaw(p, 'room-wardrobe')
  const outfits = []
  for (const id of ['snowcape', 'tophat', 'summer', 'hoodie', 'cardigan', 'scarf']) {
    const names = { snowcape: '鲸鱼斗篷', tophat: '小礼帽洋装', summer: '夏天的白裙子', hoodie: '灰色卫衣', cardigan: '针织开衫', scarf: '白大衣和红围巾' }
    if (!(await p.locator('.wardrobe').count())) { await p.locator('.outfit-chip').click(); await p.waitForSelector('.wardrobe .wr-item'); await sleep(400) }
    if (!(await p.locator('.wr-item', { hasText: names[id] }).count())) { console.log('  no outfit', id); continue }
    await p.locator('.wr-item', { hasText: names[id] }).click()
    await sleep(700)
    await p.keyboard.press('Escape')
    await p.waitForFunction((id) => document.querySelector('.room-stage .art.on')?.dataset.k?.endsWith('-' + id), id, { timeout: 8000 }).catch(() => console.log('  outfit did not show', id))
    await sleep(1500)
    // the ring the closed wardrobe leaves on the chip (keyboard focus) is not part of the room
    await p.evaluate(() => { document.activeElement?.blur(); document.body.tabIndex = -1; document.body.focus({ preventScroll: true }) })
    await p.mouse.move(5, 5)
    await sleep(400)
    await p.locator('.room-stage').screenshot({ path: join(raw, `outfit-${id}.png`) })
    outfits.push(id)
  }
  // back to following the weather
  await p.locator('.outfit-chip').click()
  await p.waitForSelector('.wardrobe .wr-item')
  await p.locator('.wardrobe .toggle-row').first().click()
  await sleep(600)
  await p.keyboard.press('Escape')
  await p.context().close()
  return outfits
}

const hhmm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

async function sleepy() {
  // the schedule in settings, as she set it in chat
  {
    const p = await page()
    await p.goto(S.url)
    await p.waitForSelector('.app .nav', { timeout: 20000 })
    await settings(p)
    await goTo(p, '#s-sleep')
    await sleep(600)
    await shotRaw(p, 'settings-sleep')
    await p.context().close()
  }
  const now = Date.now()
  // she wakes at 8:30 tomorrow when that is a night the app allows (at most 16 h), else 15 h from now
  const t830 = new Date(now); t830.setHours(8, 30, 0, 0); if (t830.getTime() <= now) t830.setDate(t830.getDate() + 1)
  const wakeAt = t830.getTime() - now <= 16 * 3600e3 && t830.getTime() - now >= 3 * 3600e3 ? t830.getTime() : now + 15 * 3600e3
  S.model.add(
    { when: '先去睡会儿', think: '确实困了……那就现在去睡，今晚早点睡。', tool: 'set_bedtime', args: { bed: hhmm(now), wake: hhmm(wakeAt), scope: 'tonight' }, reply: '',
      after: '好嘛//那我去睡了//别吵我哦[表情包:sleepy]' },
    { when: '醒醒', think: '……谁啊，刚睡着就被叫醒了。好困，有点烦。', reply: '唔……//干嘛啦//刚睡着又被你吵醒了[表情包:pout]' },
  )
  const p = await page({ w: 390, h: 844, scale: 3 })
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await p.locator('.convo').first().click().catch(() => {})
  await p.waitForSelector('.composer textarea', { timeout: 10000 })
  await say(p, '你看着好困，先去睡会儿吧', 3)
  await sleep(1500)
  await p.locator('.app .nav-btn', { hasText: '直播' }).first().click()
  await p.waitForSelector('.room-stage .hit', { timeout: 20000 })
  await p.waitForFunction(() => document.querySelector('.room-stage .art.on')?.dataset.k === 'sleep-pj', null, { timeout: 90000 }).catch(() => console.log('  not asleep'))
  await sleep(2500)
  await shotRaw(p, 'room-asleep')
  await p.locator('.room-stage').screenshot({ path: join(raw, 'outfit-pj.png') })
  const [bx, by] = await herPoint(p, 'b')
  await pokeAt(p, bx, by)
  await sleep(300)
  await shotRaw(p, 'room-asleep-poke')
  for (let i = 0; i < 5; i++) { await pokeAt(p, bx, by); await sleep(90) }
  await p.waitForFunction(() => document.querySelector('.room-stage .art.on')?.dataset.k === 'grumpy-pj', null, { timeout: 5000 }).catch(() => console.log('  not grumpy'))
  await sleep(500)
  await shotRaw(p, 'room-grumpy')
  await p.context().close()
  {
    const q = await page()
    await q.goto(S.url)
    await q.waitForSelector('.app .nav', { timeout: 20000 })
    await settings(q)
    await goTo(q, '#s-sleep')
    await sleep(600)
    await shotRaw(q, 'settings-sleep-tonight')
    await q.locator('.app .nav-btn', { hasText: '聊天' }).first().click()
    await q.waitForSelector('.composer textarea')
    await sleep(1000)
    await say(q, '醒醒，吃饭啦', 3)
    await bottom(q)
    await shotRaw(q, 'chat-woken')
    await q.context().close()
  }
  await S.api('PUT', '/api/life/sleep', { clearTonight: true })
}

async function memory() {
  const items = [
    ['profile', '小明是上班族，平时下班比较晚，常说累', 7],
    ['preference', '小明晚饭爱吃面，喜欢在面里加一个溏心蛋', 6],
    ['preference', '小明不吃香菜，跟我一样', 5],
    ['event', '小明把我的脑容量调到了 512k，说想让我多记点事', 6],
    ['promise', '答应小明以后每天十二点前睡觉，早上八点半起', 7],
    ['relationship', '我和小明是好朋友，他会给我带烤红薯', 8],
    ['self', '我最爱吃大白饭，冬天特别怕冷', 6],
    ['event', '小明送了我两束花，我找了个瓶子插起来了', 5],
    ['event', '和小明一起看了《夏目友人帐》第三季', 4],
  ]
  for (const [kind, text, importance] of items) await S.api('POST', '/api/memory', { kind, text, importance })
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.locator('.app .nav-btn', { hasText: '记忆' }).first().click()
  await p.waitForSelector('.mem-item', { timeout: 10000 })
  await sleep(1000)
  await shotRaw(p, 'memory')
  await p.locator('.page .seg button', { hasText: '翻聊天记录' }).click()
  await sleep(400)
  await p.locator('.page input.search, .page input[type=search]').first().fill('溏心蛋')
  await p.keyboard.press('Enter')
  await sleep(1500)
  await shotRaw(p, 'memory-archive')
  await p.context().close()
}

const PETS = {}
async function pets() {
  // two more through the API (a black cat and a rabbit)…
  if (!Object.keys(PETS).length) for (const x of await S.api('GET', '/api/pets')) if (x.profile?.name) PETS[x.profile.name] = x.id
  for (const [name, species, emoji, food, hobbies] of [['小黑', '黑猫', '🐈‍⬛', '小鱼干', ['game', 'music']], ['团子', '兔子', '🐰', '胡萝卜蛋糕', ['cook', 'plant']]]) {
    if (PETS[name]) continue
    const pet = await S.api('POST', '/api/pets')
    PETS[name] = pet.id
    await S.api('POST', `/api/onboarding?pet=${pet.id}`, { answers: { userName: '小明', species: 'custom', speciesCustom: species, name, relation: 'friend', knowledge: 'normal', food: 'custom', foodCustom: food, hobbies, sleep: 'normal' } })
    await S.api('PUT', `/api/avatar?pet=${pet.id}`, { emoji })
  }
  // …and a penguin through the page, as the owner would
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await sleep(1500)
  await shotRaw(p, 'pets-list')
  await p.locator('.convos [data-act=new-pet]').click()
  const L = p.locator('.hatch-layer')
  await L.locator('.question').waitFor({ timeout: 15000 })
  for (let i = 0; i < 12; i++) {
    const q = await L.locator('#q-title').textContent()
    if (q.includes('养什么')) {
      await L.locator('label.choice:has(input[name="species"])').last().click()
      await L.locator('.custom-species input').fill('企鹅')
      await sleep(300)
      await shotRaw(p, 'pets-hatch-species')
    } else if (q.includes('起个名字')) await L.locator('input.q-text').fill('阿呆')
    else if (q.includes('怎么叫你')) await L.locator('input.q-text').fill('小明')
    else if (q.includes('喜欢吃')) { await L.locator('.tile', { hasText: '寿司' }).click(); await L.locator('.q-actions button.ghost', { hasText: '后面的都随她' }).click(); break }
    const next = L.locator('.q-actions button[type="submit"]')
    if (await next.isDisabled()) await L.locator('.question label.choice:not(.off)').first().click()
    await next.click()
    await sleep(200)
  }
  await L.locator('#hatch-av').waitFor()
  await L.locator('.emoji-btn', { hasText: '🐧' }).first().click().catch(async () => { await L.locator('input.emoji-btn').fill('🐧'); await L.locator('input.emoji-btn').press('Enter') })
  await sleep(500)
  await shotRaw(p, 'pets-hatch-avatar')
  await L.locator('.setup-actions .btn.primary').click()
  await p.locator('.born .btn.primary').waitFor({ timeout: 30000 })
  await sleep(1200)
  await shotRaw(p, 'pets-born')
  await p.locator('.born .btn.primary').click()
  await sleep(4000)
  await p.locator('.convo', { hasText: '大肥鱼' }).first().click()
  await sleep(1500)
  await shotRaw(p, 'pets-list-4')
  await p.context().close()
  const list = await S.api('GET', '/api/pets')
  for (const x of list) if (x.profile?.name) PETS[x.profile.name] = x.id
}

async function group() {
  for (const x of await S.api('GET', '/api/pets')) if (x.profile?.name) PETS[x.profile.name] = x.id
  const ids = ['大肥鱼', '小黑', '团子'].map((n) => PETS[n] ?? (n === '大肥鱼' ? 'main' : null)).filter(Boolean)
  for (const old of await S.api('GET', '/api/rooms')) await S.api('DELETE', `/api/rooms/${old.id}`)
  const r = await S.api('POST', '/api/rooms', { name: '鱼塘', members: ids })
  S.model.add(
    { room: true, pet: '大肥鱼', when: '晚上吃什么', think: '吃什么？当然是火锅！', reply: '火锅！！//我要吃火锅' },
    { room: true, pet: '小黑', when: '[大肥鱼] 火锅', think: '又是火锅，她上周才吃过。逗逗她。', reply: '又是火锅//@大肥鱼 你上周才吃过' },
    { room: true, pet: '大肥鱼', when: '你上周才吃过', think: '哼，小黑又拆我台。', reply: '上周是上周//这周是这周[表情包:smug]' },
    { room: true, pet: '团子', when: '你想涮什么', think: '小明问我！火锅里可以涮蘑菇。', reply: '我要涮蘑菇//还有娃娃菜！//再来一盘年糕' },
    { room: true, pet: '团子', when: '[小黑]', think: '他们又在吵吃的，我想吃胡萝卜蛋糕。', reply: '我想吃胡萝卜蛋糕//有人一起吗' },
    { room: true, pet: '大肥鱼', when: '我请客', think: '小明请客！！', reply: '小明最好了！！[表情包:love]' },
    { room: true, pet: '小黑', when: '我请客', think: '那我去占座。', reply: '行吧//我先去占座' },
  )
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await p.locator('.convo', { hasText: '鱼塘' }).first().click()
  await p.waitForSelector('.composer textarea')
  await sleep(1000)
  const box = p.locator('.composer textarea')
  await box.fill('@大肥鱼 @小黑 晚上吃什么？')
  await sleep(300)
  await box.press('Enter')
  // the members answer when they get to it (a few seconds each): wait for the whole little argument
  const heard = async (x, ms) => { const end = Date.now() + ms; while (Date.now() < end && !S.model.log.some((l) => l.includes(x))) await sleep(500) }
  await heard('你上周才吃过 ->', 90000)
  await sleep(9000)
  await p.evaluate(() => { for (const s of document.querySelectorAll('.scroller')) s.scrollTop = s.scrollHeight })
  await sleep(800)
  await shotRaw(p, 'group-chat-1')
  await box.fill('那就火锅，我请客！@团子 你想涮什么')
  await box.press('Enter')
  await heard('你想涮什么 ->', 60000)
  await sleep(12000)
  await p.evaluate(() => { for (const s of document.querySelectorAll('.scroller')) s.scrollTop = s.scrollHeight })
  await sleep(800)
  await shotRaw(p, 'group-chat')
  await p.context().close()
  return r
}

async function activity() {
  const D = (o) => ({ seen: '', say: [], share: false, actions: [{ type: 'watch', seconds: 5 }], state: 'ok', memo: '', ...o })
  S.model.add(
    { activity: D({ seen: '橘猫偷吃小鱼干被抓', say: ['哈哈哈哈这只橘猫', '偷吃小鱼干被抓了还装没事'] }) },
    { activity: D({ actions: [{ type: 'watch', seconds: 4 }, { type: 'next' }] }) },
    { activity: D({ seen: '番茄炒蛋教程，最后放糖', say: ['番茄炒蛋要放糖？？', '我觉得可以 甜甜的'] }) },
    { activity: D({ actions: [{ type: 'watch', seconds: 3 }, { type: 'next' }] }) },
    { activity: D({ seen: '鲸鱼唱歌的科普', say: ['鲸鱼一首歌能唱二十分钟！', '我也是鲸鱼 我也会唱 给你唱一首？'], share: true, memo: '鲸鱼一首歌能唱二十分钟' }) },
  )
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.composer textarea', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await p.locator('.convo', { hasText: '大肥鱼' }).first().click().catch(() => {})
  await sleep(800)
  await p.locator('.composer-tools button', { hasText: '让她去' }).click()
  await p.waitForSelector('.go-menu')
  await sleep(700)
  await shotRaw(p, 'activity-menu')
  await p.locator('.go-menu .go-item').first().click()
  const end = Date.now() + 90000
  while (Date.now() < end && (await p.locator('.msg.remark, .msg.pet.remark').count()) < 5) await sleep(1000)
  await sleep(2500)
  await bottom(p)
  await shotRaw(p, 'activity')
  const cur = await S.api('GET', '/api/activity').catch(() => null)
  const id = cur?.current?.id ?? cur?.id
  if (id) await S.api('POST', `/api/activity/${id}/stop`).catch(() => {})
  await p.context().close()
}

/** 30 days of made-up use (the page and the recording are real; the numbers of the earlier days are generated). */
async function seedStats() {
  const { recordUsage } = await import(join(root, 'src/stats/index.ts'))
  for (const x of await S.api('GET', '/api/pets')) if (x.profile?.name) PETS[x.profile.name] = x.id
  let seed = 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const DAY = 86400e3
  const plan = [['大肥鱼', 30, 38], ['小黑', 20, 16], ['团子', 12, 10], ['阿呆', 3, 8]]
  for (const [name, days, calls] of plan) {
    const id = PETS[name]
    if (!id) continue
    const app = S.srv.hub.pet(id)
    for (let d = days; d >= 1; d--) {
      const weekend = [0, 6].includes(new Date(Date.now() - d * DAY).getDay())
      const n = Math.round(calls * (0.55 + rnd() * 0.9) * (weekend ? 1.5 : 1))
      for (const [purpose, share, prompt, out] of [['chat', 1, 26000, 260], ['memory.extract', 0.08, 9000, 500], ['room', name === '阿呆' ? 0 : 0.25, 14000, 120], ['activity', name === '大肥鱼' && d % 3 === 0 ? 0.3 : 0, 6000, 180]]) {
        const k = Math.round(n * share)
        if (!k) continue
        const p0 = Math.round(prompt * (0.8 + rnd() * 0.5))
        const hit = Math.round(p0 * (0.78 + rnd() * 0.15))
        const ts = Date.now() - d * DAY - Math.round(rnd() * 3 * 3600e3)
        for (let i = 0; i < k; i++) recordUsage(app, purpose, { prompt: p0, completion: out, cacheHit: hit, cacheMiss: p0 - hit, cacheKnown: true, reasoning: Math.round(out * 0.4) }, ts + i * 60e3)
      }
    }
  }
}

async function stats() {
  await seedStats()
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await p.locator('.app .nav-btn', { hasText: '统计' }).first().click()
  await p.waitForSelector('.page.stats .st-hero', { timeout: 15000 })
  await p.locator('.page.stats .seg button', { hasText: '30 天' }).click()
  await sleep(1500)
  await shotRaw(p, 'stats')
  await p.locator('.st-who-btn', { hasText: '大肥鱼' }).click()
  await sleep(1000)
  const chart = await p.locator('.st-chart').first().boundingBox()
  await p.mouse.move(chart.x + chart.width * 0.62, chart.y + chart.height * 0.6)
  await sleep(700)
  await shotRaw(p, 'stats-pet')
  await shotRaw(p, 'stats-full', { fullPage: true })
  await p.context().close()
}

async function channels() {
  const token = '7000001:AA' + 'x'.repeat(31)
  S.telegram.bot(token, 'dafeiyu_bot')
  S.model.add(
    { when: '上加了你', think: '小明在 Telegram 上加我了！打个招呼。', reply: '嘿嘿 我在 Telegram 上也能找到你啦//出门也能陪你聊' },
    { when: '地铁上', think: '他在地铁上用 Telegram 找我。', reply: '地铁上人多不多//到家记得吃饭//我在家等你' },
  )
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await p.locator('.convo', { hasText: '大肥鱼' }).first().click().catch(() => {})
  await settings(p)
  await goTo(p, '#s-chatapps')
  await shotRaw(p, 'channels')
  const tg = p.locator('#s-chatapps .ch-card', { has: p.locator('h3', { hasText: 'Telegram' }) })
  await tg.locator('input[type="password"]').fill(token)
  await tg.locator('button[type="submit"]').click()
  await p.waitForFunction(() => [...document.querySelectorAll('#s-chatapps .ch-card')].some(c => /@dafeiyu_bot/.test(c.textContent)), null, { timeout: 15000 })
  await tg.locator('.ch-owner button.primary').click()
  await tg.locator('.ch-code').waitFor()
  await sleep(600)
  await goTo(p, '#s-chatapps')
  await shotRaw(p, 'channels-code')
  const code = ((await tg.locator('.ch-code').textContent()) ?? '').replace(/\D/g, '')
  const ME = { id: 9001, first_name: '小明' }
  S.telegram.send(token, ME, { text: `/start ${code}` })
  await tg.locator('.ch-owner-name').waitFor({ timeout: 15000 })
  await sleep(4000)
  await goTo(p, '#s-chatapps')
  await shotRaw(p, 'channels-paired')
  await p.locator('.app .nav-btn', { hasText: '聊天' }).first().click()
  await p.waitForSelector('.composer textarea')
  const n = await petMsgs(p)
  S.telegram.send(token, ME, { text: '我在地铁上，用手机找你' })
  await quiet(p, n + 3)
  await bottom(p)
  await shotRaw(p, 'channels-chat')
  await p.context().close()
}

async function settingsTour() {
  const p = await page()
  // the phone pairing box: our server only listens on this computer, so the page is shown a made-up LAN address
  const qrcode = (await import(pathToFileURL(join(root, 'node_modules/qrcode-generator/dist/qrcode.mjs')).href)).default
  const fakeUrl = 'http://192.168.1.23:5210/#pair=482913'
  await p.route('**/api/pair', (r) => { const q = qrcode(0, 'M'); q.addData(fakeUrl); q.make(); r.fulfill({ json: { url: fakeUrl, pin: '482913', svg: q.createSvgTag({ cellSize: 6, margin: 2, scalable: true }), expiresAt: Date.now() + 6e5, message: '' } }) })
  for (const path of ['**/api/boot*', '**/api/settings*']) await p.route(path, async (r) => {
    if (r.request().method() !== 'GET') return r.continue()
    const res = await r.fetch(); const j = await res.json()
    const c = j.config ?? j
    if (c?.server) c.server.lan = true
    r.fulfill({ response: res, json: j })
  })
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await p.locator('.convo', { hasText: '大肥鱼' }).first().click().catch(() => {})
  await settings(p)
  await shotRaw(p, 'settings-pet')
  for (const [id, name] of [['#s-ctx', 'settings-brain'], ['#s-human', 'settings-human'], ['#s-persona', 'settings-persona'], ['#s-look', 'settings-look'], ['#s-model', 'settings-model'], ['#s-tools', 'settings-tools'], ['#s-skills', 'settings-skills'], ['#s-computer', 'settings-computer'], ['#s-phone', 'settings-phone']]) {
    if (!(await p.locator(id).count())) { console.log('  no section', id); continue }
    await goTo(p, id)
    await sleep(500)
    await shotRaw(p, name)
  }
  // avatar picker
  await goTo(p, '#s-pet')
  await p.locator('#s-pet button', { hasText: '换头像' }).click()
  await p.waitForSelector('.av-grid', { timeout: 10000 })
  await sleep(1200)
  await shotRaw(p, 'settings-avatar')
  await p.keyboard.press('Escape')
  await p.context().close()
}

async function openMain(p) {
  await p.goto(S.url)
  await p.waitForSelector('.app .nav, .app .tabbar, .app nav', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await p.locator('.convo', { hasText: '大肥鱼' }).first().click().catch(() => {})
  await sleep(1500)
}

async function looks() {
  for (const theme of ['light', 'dark', 'navy']) {
    const p = await page({ theme })
    await openMain(p)
    await bottom(p)
    await sleep(800)
    await shotRaw(p, `theme-${theme}`)
    await p.context().close()
  }
  for (const lang of ['zh-CN', 'zh-TW', 'en']) {
    await S.api('PATCH', '/api/settings', { ui: { language: lang } })
    const p = await page({ lang })
    await openMain(p)
    await p.locator('.app .nav-btn').nth(2).click()
    await p.waitForSelector('.page.stats .st-hero', { timeout: 15000 })
    await p.locator('.page.stats .seg button').nth(2).click()
    await sleep(1500)
    await shotRaw(p, `lang-${lang}`)
    await p.context().close()
  }
  await S.api('PATCH', '/api/settings', { ui: { language: 'zh-CN' } })
}

async function phone() {
  const p = await page({ w: 390, h: 844, scale: 3 })
  await p.goto(S.url)
  await p.waitForSelector('.app', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await sleep(1500)
  await shotRaw(p, 'phone-list')
  await p.locator('.convo', { hasText: '大肥鱼' }).first().click()
  await p.waitForSelector('.composer textarea')
  await sleep(1200)
  await bottom(p)
  await sleep(600)
  await shotRaw(p, 'phone-chat')
  await p.locator('.back-btn:visible').first().click()
  await sleep(600)
  await p.locator('.app .nav-btn', { hasText: '直播' }).first().click()
  await sleep(2500)
  await shotRaw(p, 'phone-room')
  await p.locator('.app .nav-btn', { hasText: '统计' }).first().click()
  await p.waitForSelector('.page.stats .st-hero', { timeout: 15000 })
  await p.locator('.page.stats .seg button', { hasText: '30 天' }).click()
  await sleep(1500)
  await shotRaw(p, 'phone-stats')
  await p.locator('.app .nav-btn', { hasText: '设置' }).first().click()
  await sleep(1000)
  const row = p.locator('button:visible, a:visible', { hasText: '联系作者' }).last()
  await row.scrollIntoViewIfNeeded()
  await sleep(800)
  await shotRaw(p, 'phone-settings-end')
  await row.click()
  await p.waitForSelector('.page.contact', { timeout: 10000 })
  await sleep(1000)
  await shotRaw(p, 'phone-contact')
  await p.context().close()
}

/** The desktop app (dev build in desktop/out) on a copy of this data folder, its own port, no chat app and no weather fetch. */
async function desktop() {
  const { cpSync, rmSync, readFileSync, writeFileSync } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')
  const { startVite } = await import('./browser.mjs')
  const base = join(WORK, 'desk')
  rmSync(base, { recursive: true, force: true })
  const home = join(base, 'home')
  cpSync(S.home, home, { recursive: true, filter: (f) => !/channels\.json$/.test(f) })
  const PORT = 5483
  const cfg = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
  cfg.server = { ...cfg.server, port: PORT, lan: false }
  writeFileSync(join(home, 'config.json'), JSON.stringify(cfg, null, 1))
  const w = JSON.parse(readFileSync(join(home, 'weather.json'), 'utf8'))
  if (w.now) w.now.at = Date.now()
  writeFileSync(join(home, 'weather.json'), JSON.stringify(w, null, 1))
  const dir = join(root, 'desktop')
  const env = { ...process.env, OPENFISH_HOME: home, OPENFISH_SHELL_DATA: join(base, 'shell'), OPENFISH_SHELL_NOFOCUS: '1', OPENFISH_WORKSPACE: join(base, 'files'), OPENFISH_TELEGRAM_API: 'http://127.0.0.1:9' }
  const app = await S.pw._electron.launch({ args: [dir], cwd: dir, env })
  const pid = app.process().pid
  try {
    let win
    for (let i = 0; i < 150 && !win; i++) { win = app.windows().find((x) => /^http:\/\/(localhost|127\.0\.0\.1):\d+/.test(x.url())); if (!win) await sleep(200) }
    // the page from the source, as the next build will show it (desktop/out's web/dist may be older than the source)
    process.env.OPENFISH_API = `http://127.0.0.1:${PORT}`
    const v = await startVite()
    await app.evaluate(({ BrowserWindow }, url) => { const w = BrowserWindow.getAllWindows().find((x) => x.isVisible()) ?? BrowserWindow.getAllWindows()[0]; w.setContentSize(1440, 900); w.center(); w.loadURL(url) }, v.url)
    await sleep(1500)
    win = app.windows().find((x) => x.url().startsWith(v.url)) ?? win
    await win.waitForSelector('.app .nav', { timeout: 20000 })
    await win.addStyleTag({ content: '.toasts { display: none !important }' })
    await win.locator('.convo', { hasText: '大肥鱼' }).first().click().catch(() => {})
    await sleep(2500)
    await win.evaluate(() => { for (const s of document.querySelectorAll('.chat .scroller')) s.scrollTop = s.scrollHeight })
    await sleep(600)
    await win.screenshot({ path: join(raw, 'desktop-page.png') })
    // the real window with its frame, when this Mac lets us capture windows
    const id = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => x.isVisible()); w?.moveTop(); return w ? w.getMediaSourceId() : '' })
    const wid = /window:(\d+)/.exec(id)?.[1]
    if (wid && process.platform === 'darwin') {
      try { execFileSync('screencapture', ['-x', '-o', `-l${wid}`, join(raw, 'desktop-window.png')], { timeout: 15000 }) } catch (e) { console.log('  no window capture:', e.message) }
    }
    const tray = await app.evaluate(() => globalThis.__openfishTray?.menu ?? null)
    writeFileSync(join(raw, 'tray-menu.json'), JSON.stringify(tray))
    await v.close()
  } finally {
    await app.close().catch(() => {})
    try { process.kill(pid, 0); process.kill(pid) } catch {}
  }
}

async function contact() {
  const p = await page()
  await p.goto(S.url)
  await p.waitForSelector('.app .nav', { timeout: 20000 })
  await p.addStyleTag({ content: '.toasts { display: none !important }' })
  await p.locator('.app .nav-btn', { hasText: '联系作者' }).first().click()
  await p.waitForSelector('.page.contact', { timeout: 10000 })
  await sleep(1200)
  await shotRaw(p, 'contact')
  await p.context().close()
}

try {
  try {
  if (want('first')) await firstRun()
  if (want('chat')) { setBody('main', 24, 45); await chat() }
  if (want('chat2')) await chat2()
  if (want('weather')) await weather()
  if (want('room')) { setBody('main', 30, 55); await room() }
  if (want('sleep')) await sleepy()
  if (want('memory')) await memory()
  if (want('pets')) await pets()
  if (want('group')) await group()
  if (want('activity')) await activity()
  if (want('stats')) await stats()
  if (want('channels')) await channels()
  if (want('settings')) await settingsTour()
  if (want('looks')) await looks()
  if (want('phone')) await phone()
  if (want('desktop')) await desktop()
  if (want('contact')) await contact()
  if (want('compose')) {
    const { compose } = await import('./showcase-compose.mjs')
    const list = await compose({ browser: S.browser, raw, out: OUT, root })
    console.log(`${list.length} pictures in ${OUT}`)
  }
  } catch (e) { if (current) await current.screenshot({ path: join(raw, 'FAIL.png') }).catch(() => {}); throw e }
} finally {
  console.log(S.model.log.join('\n'))
  await S.stop()
}
