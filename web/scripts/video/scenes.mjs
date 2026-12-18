// The scenes of the film, played on the real app (showcase-stack.mjs: real server, scripted mock model, recorded
// weather, fake Telegram) and recorded as clips (capture.mjs). Same story as the picture tour (showcase.mjs), but
// performed for the camera: an eased pointer, typing at a human pace, pauses where the viewer needs to look.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { root } from '../browser.mjs'
import { Clip, prepare, hand } from './capture.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DESK = { w: 1280, h: 800, scale: 2 }
const PHONE = { w: 390, h: 844, scale: 3 }

export function scenes(S, clipsDir) {
  const PETS = {}

  async function newPage({ w, h, scale, theme = 'light', lang = 'zh-CN' }) {
    const ctx = await S.browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, colorScheme: theme === 'light' ? 'light' : 'dark', locale: lang === 'en' ? 'en-US' : lang, reducedMotion: 'no-preference', timezoneId: S.timezoneId })
    const p = await ctx.newPage()
    p.errors = []
    p.on('pageerror', (e) => p.errors.push(e.message))
    await p.addInitScript(([lang, theme]) => {
      if (!localStorage.getItem('video:init')) {
        localStorage.setItem('openfish:lang', lang); localStorage.setItem('openfish:theme', theme); localStorage.setItem('openfish:live', '1')
        localStorage.setItem('video:init', '1')
      }
    }, [lang, theme])
    await prepare(p)
    p.hand = hand(p)
    p.dsf = scale
    return p
  }
  /** Stand-in addresses never show (the scripted model reads as api.deepseek.com). */
  async function tidy(p) {
    const host = new URL(S.model.url).host
    await p.evaluate((host) => {
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        for (let n; (n = w.nextNode());) if (n.nodeValue.includes(host)) n.nodeValue = n.nodeValue.split(host).join('api.deepseek.com')
        for (const i of document.querySelectorAll('input')) if (i.value.includes(host)) i.value = i.value.split(host).join('api.deepseek.com')
      }
      fix(); if (!window.__tidy) { window.__tidy = new MutationObserver(fix); window.__tidy.observe(document.body, { childList: true, subtree: true, characterData: true }) }
    }, host).catch(() => {})
  }
  const noToasts = (p) => p.addStyleTag({ content: '.toasts { display: none !important }' })
  async function rec(p, name, kind, fn) {
    await tidy(p)
    const c = await new Clip(p, name, clipsDir, { dsf: p.dsf, kind }).start()
    try { await fn(c) } finally { await c.stop() }
    if (p.errors.length) console.log('  page errors:', p.errors.slice(0, 3).join(' | '))
  }

  const petMsgs = (p) => p.locator('.chat .msg.pet').count()
  async function quiet(p, count, timeout = 45000) {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      if ((await petMsgs(p)) >= count && !(await p.locator('.chat .typing-bubble, .chat .thought.live').count())) { await sleep(900); if (!(await p.locator('.chat .typing-bubble, .chat .thought.live').count())) return }
      await sleep(200)
    }
    console.log('  (still waiting for her answer)')
  }
  /** Click the box, type like a person, send with Enter, wait for her bubbles. */
  async function say(p, c, text, n = 1, o = {}) {
    const before = await petMsgs(p)
    const box = p.locator('.composer textarea')
    await p.hand.click(box, { fx: 0.3 })
    await p.hand.type(box, text, o.delay ?? 95)
    await sleep(350)
    c.mark('send', { text })
    await box.press('Enter')
    if (n) await quiet(p, before + n, o.timeout)
  }
  const bottom = (p) => p.evaluate(() => { for (const s of document.querySelectorAll('.chat .scroller')) s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' }) }).then(() => sleep(600))

  function setBody(petId, fullness, energy) {
    const app = S.srv.hub.pet(petId)
    const row = app.db.prepare("select v from life_kv where k='boosts'").get()
    const list = row ? JSON.parse(row.v) : []
    const b = app.life.body ? app.life.body() : app.life.status()
    list.push({ at: Date.now() - 60000, fullness: Math.round(fullness - b.fullness), energy: Math.round(energy - b.energy) })
    app.db.prepare("insert or replace into life_kv(k, v) values('boosts', ?)").run(JSON.stringify(list))
  }
  async function settings(p) {
    await p.hand.click(p.locator('.app .nav-btn', { hasText: '设置' }).first())
    await p.waitForSelector('.settings-layout', { timeout: 10000 })
    await sleep(700)
  }
  /** Scroll the settings pane smoothly so a section comes to the top. */
  async function goTo(p, sel, pad = 8, smooth = true) {
    await p.evaluate(([sel, pad, smooth]) => {
      const el = document.querySelector(sel)
      let pane = el.parentElement
      while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
      pane.scrollTo({ top: pane.scrollTop + el.getBoundingClientRect().top - pane.getBoundingClientRect().top - pad, behavior: smooth ? 'smooth' : 'instant' })
    }, [sel, pad, smooth])
    await sleep(smooth ? 1100 : 300)
  }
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
  async function pokeAt(p, c, fx, fy, name = 'poke') {
    const r = await p.locator('.room-stage .hit').boundingBox()
    const x = r.x + r.width * fx, y = r.y + r.height * fy
    await p.hand.glide(x, y)
    await sleep(120)
    c.mark(name, { x, y })
    await p.hand.press(60)
  }
  const roomReady = (p) => p.waitForFunction(() => document.querySelector('.room-stage .art.on, .room-stage .guest'), null, { timeout: 15000 })
  async function openMain(p, o = {}) {
    await p.goto(S.url)
    await p.waitForSelector('.app .nav, .app .tabbar, .app nav', { timeout: 20000 })
    await noToasts(p)
    if (!o.stay) await p.locator('.convo', { hasText: '大肥鱼' }).first().click().catch(() => {})
    await sleep(1500)
    await p.evaluate(() => { for (const s of document.querySelectorAll('.chat .scroller')) s.scrollTop = s.scrollHeight })
    await sleep(400)
  }

  // ---------------------------------------------------------------- the scenes
  const list = {}

  list.first = async () => {
    const p = await newPage(DESK)
    await p.goto(S.url)
    await p.waitForSelector('.onb .setup-card', { timeout: 20000 })
    await sleep(1800)
    const H = p.hand
    const btn = (text) => H.click(p.locator('button', { hasText: text }).first())
    await rec(p, 'first', 'desk', async (c) => {
      await sleep(900)
      c.mark('lang')
      await btn('简体中文')
      await sleep(700)
      for (const th of ['深色', '深海蓝', '浅色']) { c.mark('theme-' + th); await H.click(p.locator('button', { hasText: th }).last()); await sleep(1300) }
      c.mark('next-model')
      await btn('下一步')
      await p.waitForSelector('.prov-grid', { timeout: 10000 })
      await sleep(1400)
      c.mark('model')
      await H.click(p.locator('.prov-more')).catch(() => {})
      await sleep(1600)
      await H.click(p.locator('.setup-card button.primary', { hasText: '下一步' }).last())
      await p.waitForSelector('form.question', { timeout: 15000 })
      const next = async () => { await H.click(p.locator('form.question button[type=submit]'), { after: 450 }) }
      const title = () => p.locator('#q-title').textContent()
      for (let i = 0; i < 12; i++) {
        const q = await title()
        await sleep(500)
        c.mark('q', { q })
        if (q.includes('怎么叫你')) { await H.click(p.locator('form.question input.q-text')); await H.type(p.locator('form.question input.q-text'), '小明', 140) }
        else if (q.includes('养什么')) { c.mark('species'); await H.click(p.locator('.choice', { hasText: '大肥鱼' })); await sleep(600) }
        else if (q.includes('起个名字')) { await H.click(p.locator('form.question input.q-text')); await H.type(p.locator('form.question input.q-text'), '大肥鱼', 140) }
        else if (q.includes('关系')) { await H.click(p.locator('.choice', { hasText: '好朋友' })) }
        else if (q.includes('性格')) {
          c.mark('personality')
          const r = p.locator('input[type=range]')
          for (const [k, v] of [[0, 72], [1, 62], [2, 88], [3, 55]]) {
            const b = await r.nth(k).boundingBox()
            const cur = Number(await r.nth(k).inputValue())
            const min = Number(await r.nth(k).getAttribute('min') ?? 0), max = Number(await r.nth(k).getAttribute('max') ?? 100)
            const xAt = (val) => b.x + 10 + (b.width - 20) * (val - min) / (max - min)
            await H.drag(xAt(cur), b.y + b.height / 2, xAt(v), b.y + b.height / 2, 650)
            await sleep(250)
          }
          await sleep(500)
        } else if (q.includes('懂多少')) { await H.click(p.locator('.choice', { hasText: '正常人' })) }
        else if (q.includes('喜欢吃')) {
          c.mark('food')
          await H.click(p.locator('.tile', { hasText: '大白饭' }))
          await sleep(700)
        } else if (q.includes('喜欢干嘛')) {
          for (const h of ['看番', '打游戏', '做饭', '听歌']) await H.click(p.locator('.chip-choice', { hasText: h }), { after: 120 })
        } else if (q.includes('作息')) { await H.click(p.locator('.choice', { hasText: '睡不醒' })) }
        else if (q.includes('还有什么')) { await H.click(p.locator('form.question input.q-text')); await H.type(p.locator('form.question input.q-text'), '怕冷，冬天总缩在被子里', 70); await next(); break }
        await next()
      }
      await p.waitForSelector('.avatar-row, .setup-card', { timeout: 10000 })
      await sleep(1000)
      c.mark('avatar')
      await H.click(p.locator('.setup-card img').nth(0))
      await sleep(800)
      c.mark('hatch')
      await H.click(p.locator('button.primary', { hasText: '让她孵出来' }))
      await p.waitForSelector('.born', { timeout: 30000 })
      c.mark('born')
      await H.rest()
      await sleep(3500)
      await H.click(p.locator('.born button.primary'))
      c.mark('enter')
      await p.waitForSelector('.app .nav', { timeout: 20000 })
      await sleep(7000)
    })
    await p.context().close()
  }

  list.chat = async () => {
    setBody('main', 24, 45)
    S.model.add(
      { when: '在干嘛', think: '小明来找我了。我在沙发上看番，懒得动，就随便回两句，顺便拉他一起看。', reply: '窝在沙发上看番//夏目友人帐第三季//你要不要一起看' },
      { when: '刚下班', think: '他听起来很累。别讲道理，让他先去吃饭，吃饱了就好了。撒个娇。', reply: '辛苦辛苦//快去吃饭//吃饱了就不累了[表情包:hug]' },
      { when: '看我晚饭', think: '是一碗面，上面还有个溏心蛋！看起来好香……我也饿了。', reply: '哇！！//溏心蛋诶//好过分 我也饿了//给我留一口汤' },
      { when: '怎么让你记得更多', think: '这个我不太确定在哪改，先翻一下说明书。', tool: 'use_skill', args: { name: 'openfish-help', file: 'context.md' }, reply: '等我翻翻说明书',
        after: '设置里有个「脑容量」//调大一点我就能记得更久//要我帮你调到 512k 吗', thinkAfter: '说明书上写了：设置 → 她 → 脑容量。用大白话讲给他听，再问问要不要帮他调。' },
      { when: '调到512k吧', think: '他同意了，用 change_setting 改，他会先看到确认卡片。', tool: 'change_setting', args: { setting: 'context_length', value: '512k' }, reply: '好嘞',
        after: '调好啦//脑袋大了一圈//以后你说过的话我记得更牢了', denied: '那先不改了' },
    )
    const p = await newPage(DESK)
    await p.goto(S.url)
    await p.waitForSelector('.composer textarea', { timeout: 20000 })
    await noToasts(p)
    await sleep(2500)
    await rec(p, 'chat', 'desk', async (c) => {
      await sleep(800)
      await say(p, c, '在干嘛', 3)
      await sleep(600)
      await say(p, c, '我刚下班，累死了', 3)
      await sleep(600)
      // a photo of dinner
      const file = await dinnerPhoto()
      c.mark('photo-btn')
      await p.hand.click(p.locator('.composer-tools button').first()).catch(() => {})
      await p.locator('.composer input[type=file]').first().setInputFiles(file)
      await p.keyboard.press('Escape').catch(() => {})
      await sleep(1000)
      c.mark('photo-attached')
      await say(p, c, '看我晚饭', 4)
      await bottom(p)
      await sleep(900)
      c.mark('think-open')
      await p.hand.click(p.locator('.chat .thought-toggle').last())
      await sleep(400)
      await bottom(p)
      await sleep(2600)
      await say(p, c, '怎么让你记得更多', 4)
      await sleep(900)
      await say(p, c, '那调到512k吧', 0)
      await p.waitForSelector('.approval-actions', { timeout: 30000 })
      await bottom(p)
      await sleep(2200)
      const n = await petMsgs(p)
      c.mark('allow')
      await p.hand.click(p.locator('.approval-actions button').first())
      await quiet(p, n + 2)
      await sleep(1500)
    })
    await p.context().close()
  }

  async function dinnerPhoto() {
    const file = join(S.home, '..', 'dinner.jpg')
    if (existsSync(file)) return file
    const q = await (await S.browser.newContext({ viewport: { width: 900, height: 700 } })).newPage()
    await q.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 40% 35%,#f3e3c8,#b98a5e)"><div style="font-size:330px;filter:drop-shadow(0 30px 40px rgba(60,30,0,.45))">🍜</div><div style="position:absolute;left:70px;top:90px;font-size:110px">🥢</div><div style="position:absolute;right:90px;bottom:80px;font-size:120px">🥚</div></body>`)
    await q.screenshot({ path: file, type: 'jpeg', quality: 88 })
    await q.context().close()
    return file
  }

  list.chat2 = async () => {
    S.model.add(
      { when: '[表情：比心]', think: '他给我比心了，嘿嘿。', reply: '嘿嘿//收到//回你一个[表情包:love]' },
      { when: '递给你：大白饭', think: '大白饭！！正好饿了，最爱吃这个。', reply: '嗷呜//大白饭最好吃了//吃饱了 好幸福[表情包:thumbsup]' },
      { when: '递给你：魔爪', think: '魔爪……喝了就不困了。精力一下子回来了。', reply: '咕咚咕咚//活过来了！！//现在还能再打三把游戏' },
      { when: '降温了', think: '他让我穿暖和点。换上白大衣和红围巾吧，今天就穿这个。', tool: 'change_outfit', args: { outfit: 'scarf', scope: 'today' }, reply: '',
        after: '换上白大衣和红围巾了//软乎乎的 好暖和//你也多穿点' },
      { when: 'VIDEO-PROACTIVE', think: '好久没跟小明说话了，有点饿，问问他要不要一起吃烤红薯。', reply: '小明//你吃完饭了没//我想吃烤红薯 路过帮我带一个嘛[表情包:please]' },
    )
    setBody('main', 22, 18)
    const p = await newPage(DESK)
    await p.goto(S.url)
    await p.waitForSelector('.composer textarea', { timeout: 20000 })
    await noToasts(p)
    await sleep(2500)
    await rec(p, 'chat2', 'desk', async (c) => {
      await sleep(1200)
      let n = await petMsgs(p)
      c.mark('proactive')
      void S.srv.hub.pet('main').agent.proactive('（VIDEO-PROACTIVE）你有一阵没跟小明说话了，想说什么就说。')
      await quiet(p, n + 3)
      await bottom(p)
      await sleep(1200)
      c.mark('stickers')
      await p.hand.click(p.locator('.composer-tools button[aria-label="发表情"]'))
      await p.waitForSelector('.popover .sticker-btn')
      await sleep(1300)
      n = await petMsgs(p)
      c.mark('sticker-send')
      await p.hand.click(p.locator('.popover .sticker-btn[aria-label="比心"]'))
      await quiet(p, n + 3)
      await bottom(p)
      await sleep(900)
      c.mark('feed-open')
      await p.hand.click(p.locator('.composer-tools button', { hasText: '喂她' }))
      await p.waitForSelector('.care-pop .care-item')
      await sleep(1100)
      n = await petMsgs(p)
      c.mark('feed-rice')
      await p.hand.click(p.locator('.care-pop .care-item[data-care=rice]'))
      await quiet(p, n + 3)
      await bottom(p)
      await sleep(1000)
      await p.hand.click(p.locator('.composer-tools button', { hasText: '喂她' }))
      await p.waitForSelector('.care-pop .care-item')
      await sleep(900)
      n = await petMsgs(p)
      c.mark('feed-monster')
      await p.hand.click(p.locator('.care-pop .care-item[data-care=monster]'))
      await quiet(p, n + 3)
      await bottom(p)
      await sleep(1500)
      c.mark('outfit-ask')
      await say(p, c, '今天降温了，穿暖和点', 3)
      await bottom(p)
      await sleep(2500)
    })
    await p.context().close()
  }

  list.room = async () => {
    S.model.add(
      { when: '送了你：一束花', think: '花！好香。找个瓶子插起来。', reply: '哇 花！//好香//我去找个瓶子插起来' },
      { when: '送了你：猫咪玩偶', think: '猫咪玩偶，软乎乎的，今晚抱着睡。', reply: '猫咪玩偶！//软乎乎的//今晚抱着它睡' },
      { when: '送了你：闹钟', think: '闹钟？不要，我要睡到自然醒。', reply: '闹钟拿走//我不要//我要睡到自然醒' },
    )
    setBody('main', 30, 55)
    // her room on the desktop, next to the chat (a calm wide shot)
    {
      const p = await newPage(DESK)
      await openMain(p)
      await p.waitForSelector('.room-stage .hit', { timeout: 20000 })
      await roomReady(p)
      await sleep(2500)
      await p.mouse.move(1270, 790)
      await rec(p, 'room-desk', 'desk', async (c) => {
        await sleep(12000)
      })
      await p.context().close()
    }
    const p = await newPage(PHONE)
    await p.goto(S.url)
    await p.waitForSelector('.app .nav', { timeout: 20000 })
    await noToasts(p)
    await p.locator('.app .nav-btn', { hasText: '直播' }).first().click()
    await p.waitForSelector('.room-stage .hit', { timeout: 20000 })
    await roomReady(p)
    await p.waitForSelector('.care-item')
    await sleep(3000)
    await rec(p, 'room', 'phone', async (c) => {
      const H = p.hand
      await sleep(2500)
      const [hx, hy] = await herPoint(p, 'h')
      await pokeAt(p, c, hx, hy, 'poke-head')
      await sleep(2900)
      const [tx, ty] = await herPoint(p, 't')
      await pokeAt(p, c, tx, ty, 'poke-tail')
      await sleep(3200)
      const [fx, fy] = await herPoint(p, 'f')
      await pokeAt(p, c, fx, fy, 'poke-feet')
      await sleep(3800)
      // feed
      await H.click(p.locator('.care-tabs [role=tab]').first())
      c.mark('feed-rice')
      await H.click(p.locator('.care-item[data-care=rice]'), { after: 0 })
      await sleep(3200)
      c.mark('feed-egg')
      await H.click(p.locator('.care-item').nth(1), { after: 0 })
      await sleep(3000)
      c.mark('feed-coriander')
      await H.click(p.locator('.care-item[data-care=coriander]'), { after: 0 })
      await sleep(3400)
      // gifts
      await H.click(p.locator('.care-tabs [role=tab]').nth(1))
      await sleep(500)
      c.mark('gift-flower')
      await H.click(p.locator('.care-item[data-care=flower]'), { after: 0 })
      await sleep(3200)
      c.mark('gift-cat')
      await H.click(p.locator('.care-item[data-care=cat]'), { after: 0 })
      await sleep(3200)
      c.mark('gift-clock')
      await H.click(p.locator('.care-item[data-care=clock]'), { after: 0 })
      await sleep(3200)
      await H.click(p.locator('.care-tabs [role=tab]').first())
      await H.rest(370, 300)
      await sleep(600)
    })
    // the wardrobe and the outfits
    await rec(p, 'wardrobe', 'phone', async (c) => {
      const H = p.hand
      await sleep(1000)
      c.mark('open')
      await H.click(p.locator('.outfit-chip'))
      await p.waitForSelector('.wardrobe .wr-item')
      await sleep(2200)
      const names = { snowcape: '鲸鱼斗篷', tophat: '小礼帽洋装', summer: '夏天的白裙子', hoodie: '灰色卫衣', cardigan: '针织开衫', scarf: '白大衣和红围巾' }
      for (const id of ['snowcape', 'summer', 'tophat', 'hoodie', 'cardigan', 'scarf']) {
        if (!(await p.locator('.wardrobe').count())) { await H.click(p.locator('.outfit-chip')); await p.waitForSelector('.wardrobe .wr-item'); await sleep(500) }
        const it = p.locator('.wr-item', { hasText: names[id] })
        if (!(await it.count())) { console.log('  no outfit', id); continue }
        c.mark('pick-' + id)
        await H.click(it, { after: 500 })
        await p.keyboard.press('Escape')
        await p.waitForFunction((id) => document.querySelector('.room-stage .art.on')?.dataset.k?.endsWith('-' + id), id, { timeout: 8000 }).catch(() => console.log('  outfit did not show', id))
        c.mark('on-' + id)
        await p.evaluate(() => { document.activeElement?.blur() })
        await H.rest(370, 300)
        await sleep(2400)
      }
      // back to following the weather
      await H.click(p.locator('.outfit-chip'))
      await p.waitForSelector('.wardrobe .wr-item')
      await sleep(600)
      c.mark('follow')
      await H.click(p.locator('.wardrobe .toggle-row').first())
      await sleep(1400)
      await p.keyboard.press('Escape')
      await sleep(1200)
    })
    await p.context().close()
  }

  list.weather = async () => {
    const p = await newPage(DESK)
    await openMain(p)
    await settings(p)
    await goTo(p, '#s-weather', 8, false)
    await sleep(500)
    await rec(p, 'weather', 'desk', async (c) => {
      await sleep(600)
      const q = p.locator('#wx-q')
      await p.hand.click(q)
      await q.fill('')
      await p.hand.type(q, '上海', 160)
      await sleep(300)
      c.mark('search')
      await p.hand.click(p.locator('#s-weather button[type=submit]'))
      await p.waitForSelector('.wx-results button')
      await sleep(1000)
      c.mark('pick')
      await p.hand.click(p.locator('.wx-results button').first())
      await p.waitForSelector('.wx-now .wx-line', { timeout: 15000 })
      c.mark('now')
      await sleep(2600)
    })
    await p.context().close()
  }

  const hhmm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
  list.sleep = async () => {
    const now = Date.now()
    const t830 = new Date(now); t830.setHours(8, 30, 0, 0); if (t830.getTime() <= now) t830.setDate(t830.getDate() + 1)
    const wakeAt = t830.getTime() - now <= 16 * 3600e3 && t830.getTime() - now >= 3 * 3600e3 ? t830.getTime() : now + 15 * 3600e3
    S.model.add(
      { when: '先去睡会儿', think: '确实困了……那就现在去睡，今晚早点睡。', tool: 'set_bedtime', args: { bed: hhmm(now), wake: hhmm(wakeAt), scope: 'tonight' }, reply: '',
        after: '好嘛//那我去睡了//别吵我哦[表情包:sleepy]' },
      { when: '醒醒', think: '……谁啊，刚睡着就被叫醒了。好困，有点烦。', reply: '唔……//干嘛啦//刚睡着又被你吵醒了[表情包:pout]' },
    )
    const p = await newPage(PHONE)
    await p.goto(S.url)
    await p.waitForSelector('.app .nav', { timeout: 20000 })
    await noToasts(p)
    await p.locator('.convo').first().click().catch(() => {})
    await p.waitForSelector('.composer textarea', { timeout: 10000 })
    await sleep(1500)
    await rec(p, 'sleep-chat', 'phone', async (c) => {
      await sleep(600)
      await say(p, c, '你看着好困，先去睡会儿吧', 3, { delay: 80 })
      await sleep(1500)
    })
    await p.locator('.back-btn:visible').first().click().catch(() => {})
    await sleep(400)
    await p.locator('.app .nav-btn', { hasText: '直播' }).first().click()
    await p.waitForSelector('.room-stage .hit', { timeout: 20000 })
    await p.waitForFunction(() => document.querySelector('.room-stage .art.on')?.dataset.k === 'sleep-pj', null, { timeout: 90000 }).catch(() => console.log('  not asleep'))
    await sleep(2500)
    await rec(p, 'asleep', 'phone', async (c) => {
      await sleep(4500)
      const [bx, by] = await herPoint(p, 'b')
      await pokeAt(p, c, bx, by, 'poke-1')
      await sleep(2600)
      c.mark('pokes')
      for (let i = 0; i < 5; i++) { await pokeAt(p, c, bx + (i % 2 ? 0.02 : -0.02), by, 'poke-n'); await sleep(140) }
      await p.waitForFunction(() => document.querySelector('.room-stage .art.on')?.dataset.k === 'grumpy-pj', null, { timeout: 5000 }).catch(() => console.log('  not grumpy'))
      c.mark('grumpy')
      await p.hand.rest(370, 300)
      await sleep(4000)
    })
    await p.context().close()
    // the night as set in chat, in settings; then a message wakes her
    const q = await newPage(DESK)
    await openMain(q)
    await rec(q, 'woken', 'desk', async (c) => {
      await sleep(800)
      await say(q, c, '醒醒，吃饭啦', 3)
      await bottom(q)
      await sleep(2000)
      await settings(q)
      c.mark('sleep-settings')
      await goTo(q, '#s-sleep')
      await sleep(3000)
    })
    await q.context().close()
    await S.api('PUT', '/api/life/sleep', { clearTonight: true })
  }

  list.memory = async () => {
    const items = [
      ['profile', '小明是上班族，平时下班比较晚，常说累', 7],
      ['preference', '小明晚饭爱吃面，喜欢在面里加一个溏心蛋', 6],
      ['preference', '小明不吃香菜，跟我一样', 5],
      ['event', '小明把我的脑容量调到了 512k，说想让我多记点事', 6],
      ['promise', '答应小明以后每天十二点前睡觉，早上八点半起', 7],
      ['relationship', '我和小明是好朋友，他会给我带烤红薯', 8],
      ['self', '我最爱吃大白饭，冬天特别怕冷', 6],
      ['event', '小明送了我一束花，我找了个瓶子插起来了', 5],
      ['event', '和小明一起看了《夏目友人帐》第三季', 4],
    ]
    const have = await S.api('GET', '/api/memory').catch(() => null)
    if (!JSON.stringify(have ?? '').includes('溏心蛋')) for (const [kind, text, importance] of items) await S.api('POST', '/api/memory', { kind, text, importance })
    const p = await newPage(DESK)
    await openMain(p)
    await rec(p, 'memory', 'desk', async (c) => {
      await sleep(600)
      c.mark('open')
      await p.hand.click(p.locator('.app .nav-btn', { hasText: '记忆' }).first())
      await p.waitForSelector('.mem-item', { timeout: 10000 })
      await sleep(3000)
      c.mark('archive')
      await p.hand.click(p.locator('.page .seg button', { hasText: '翻聊天记录' }))
      await sleep(500)
      const s = p.locator('.page input.search, .page input[type=search]').first()
      await p.hand.click(s)
      await p.hand.type(s, '溏心蛋', 160)
      await p.keyboard.press('Enter')
      c.mark('found')
      await sleep(3000)
    })
    await p.context().close()
  }

  list.pets = async () => {
    for (const x of await S.api('GET', '/api/pets')) if (x.profile?.name) PETS[x.profile.name] = x.id
    for (const [name, species, emoji, food, hobbies] of [['小黑', '黑猫', '🐈‍⬛', '小鱼干', ['game', 'music']], ['团子', '兔子', '🐰', '胡萝卜蛋糕', ['cook', 'plant']]]) {
      if (PETS[name]) continue
      const pet = await S.api('POST', '/api/pets')
      PETS[name] = pet.id
      await S.api('POST', `/api/onboarding?pet=${pet.id}`, { answers: { userName: '小明', species: 'custom', speciesCustom: species, name, relation: 'friend', knowledge: 'normal', food: 'custom', foodCustom: food, hobbies, sleep: 'normal' } })
      await S.api('PUT', `/api/avatar?pet=${pet.id}`, { emoji })
    }
    if (PETS['阿呆']) return
    const p = await newPage(DESK)
    await openMain(p)
    await rec(p, 'hatch', 'desk', async (c) => {
      const H = p.hand
      await sleep(800)
      c.mark('new')
      await H.click(p.locator('.convos [data-act=new-pet]'))
      const L = p.locator('.hatch-layer')
      await L.locator('.question').waitFor({ timeout: 15000 })
      await sleep(800)
      for (let i = 0; i < 12; i++) {
        const q = await L.locator('#q-title').textContent()
        if (q.includes('养什么')) {
          c.mark('species')
          await H.click(L.locator('label.choice:has(input[name="species"])').last())
          await H.type(L.locator('.custom-species input'), '企鹅', 180)
          await sleep(700)
        } else if (q.includes('起个名字')) { await H.click(L.locator('input.q-text')); await H.type(L.locator('input.q-text'), '阿呆', 160) }
        else if (q.includes('怎么叫你')) await L.locator('input.q-text').fill('小明')
        else if (q.includes('喜欢吃')) { await H.click(L.locator('.tile', { hasText: '寿司' })); await H.click(L.locator('.q-actions button.ghost', { hasText: '后面的都随她' })); break }
        const next = L.locator('.q-actions button[type="submit"]')
        if (await next.isDisabled()) await H.click(L.locator('.question label.choice:not(.off)').first())
        await H.click(next, { after: 350 })
      }
      await L.locator('#hatch-av').waitFor()
      await sleep(500)
      await H.click(L.locator('.emoji-btn', { hasText: '🐧' }).first()).catch(async () => { await L.locator('input.emoji-btn').fill('🐧'); await L.locator('input.emoji-btn').press('Enter') })
      await sleep(600)
      c.mark('hatch')
      await H.click(L.locator('.setup-actions .btn.primary'))
      await p.locator('.born .btn.primary').waitFor({ timeout: 30000 })
      c.mark('born')
      await H.rest()
      await sleep(3500)
      await H.click(p.locator('.born .btn.primary'))
      await sleep(2500)
      c.mark('list')
      await H.rest()
      await sleep(2500)
    })
    await p.context().close()
    for (const x of await S.api('GET', '/api/pets')) if (x.profile?.name) PETS[x.profile.name] = x.id
  }

  list.group = async () => {
    for (const x of await S.api('GET', '/api/pets')) if (x.profile?.name) PETS[x.profile.name] = x.id
    const ids = ['大肥鱼', '小黑', '团子'].map((n) => PETS[n] ?? (n === '大肥鱼' ? 'main' : null)).filter(Boolean)
    for (const old of await S.api('GET', '/api/rooms')) await S.api('DELETE', `/api/rooms/${old.id}`)
    await S.api('POST', '/api/rooms', { name: '鱼塘', members: ids })
    S.model.add(
      { room: true, pet: '大肥鱼', when: '晚上吃什么', think: '吃什么？当然是火锅！', reply: '火锅！！//我要吃火锅' },
      { room: true, pet: '小黑', when: '[大肥鱼] 火锅', think: '又是火锅，她上周才吃过。逗逗她。', reply: '又是火锅//@大肥鱼 你上周才吃过' },
      // if 小黑 is asked before 大肥鱼 has answered, he guesses instead (the order of the members' turns is not fixed)
      { room: true, pet: '小黑', when: '晚上吃什么', think: '她肯定又要吃火锅，先拆个台。', reply: '我猜//@大肥鱼 又要吃火锅' },
      { room: true, pet: '大肥鱼', when: /你上周才吃过|又要吃火锅/, think: '哼，小黑又拆我台。', reply: '上周是上周//这周是这周[表情包:smug]' },
      { room: true, pet: '团子', when: '你想涮什么', think: '小明问我！火锅里可以涮蘑菇。', reply: '我要涮蘑菇//还有娃娃菜！//再来一盘年糕' },
      { room: true, pet: '大肥鱼', when: '我请客', think: '小明请客！！', reply: '小明最好了！！[表情包:love]' },
      { room: true, pet: '小黑', when: '我请客', think: '那我去占座。', reply: '行吧//我先去占座' },
    )
    const p = await newPage(DESK)
    await p.goto(S.url)
    await p.waitForSelector('.app .nav', { timeout: 20000 })
    await noToasts(p)
    await p.locator('.convo', { hasText: '鱼塘' }).first().click()
    await p.waitForSelector('.composer textarea')
    await sleep(1500)
    const heard = async (x, ms) => { const end = Date.now() + ms; while (Date.now() < end && !S.model.log.some((l) => l.includes(x))) await sleep(300) }
    const scroll = () => p.evaluate(() => { for (const s of document.querySelectorAll('.scroller')) s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' }) })
    await rec(p, 'group', 'desk', async (c) => {
      const box = p.locator('.composer textarea')
      await sleep(600)
      await p.hand.click(box, { fx: 0.3 })
      await p.hand.type(box, '@大肥鱼 @小黑 晚上吃什么？', 85)
      c.mark('send1')
      await box.press('Enter')
      const stopAt = Date.now() + 120000
      while (Date.now() < stopAt && !S.model.log.some((l) => l.includes('-> 上周是上周'))) { await scroll(); await sleep(500) }
      for (let i = 0; i < 16; i++) { await scroll(); await sleep(500) }
      c.mark('argued')
      await sleep(1000)
      await p.hand.click(box, { fx: 0.3 })
      await p.hand.type(box, '那就火锅，我请客！@团子 你想涮什么', 75)
      c.mark('send2')
      await box.press('Enter')
      await heard('你想涮什么 ->', 60000)
      for (let i = 0; i < 26; i++) { await scroll(); await sleep(500) }
      c.mark('done')
      await sleep(1500)
    })
    await p.context().close()
  }

  list.activity = async () => {
    const D = (o) => ({ seen: '', say: [], share: false, actions: [{ type: 'watch', seconds: 4 }], state: 'ok', memo: '', ...o })
    S.model.add(
      { activity: D({ seen: '橘猫偷吃小鱼干被抓', say: ['哈哈哈哈这只橘猫', '偷吃小鱼干被抓了还装没事'] }) },
      { activity: D({ actions: [{ type: 'watch', seconds: 3 }, { type: 'next' }] }) },
      { activity: D({ seen: '番茄炒蛋教程，最后放糖', say: ['番茄炒蛋要放糖？？', '我觉得可以 甜甜的'] }) },
      { activity: D({ actions: [{ type: 'watch', seconds: 3 }, { type: 'next' }] }) },
      { activity: D({ seen: '鲸鱼唱歌的科普', say: ['鲸鱼一首歌能唱二十分钟！', '我也是鲸鱼 我也会唱 给你唱一首？'], share: true, memo: '鲸鱼一首歌能唱二十分钟' }) },
    )
    const p = await newPage(DESK)
    await openMain(p)
    await rec(p, 'activity', 'desk', async (c) => {
      await sleep(700)
      c.mark('menu')
      await p.hand.click(p.locator('.composer-tools button', { hasText: '让她去' }))
      await p.waitForSelector('.go-menu')
      await sleep(1600)
      c.mark('go')
      await p.hand.click(p.locator('.go-menu .go-item').first())
      await p.hand.rest()
      const end = Date.now() + 90000
      while (Date.now() < end && (await p.locator('.msg.remark').count()) < 6) { await p.evaluate(() => { for (const s of document.querySelectorAll('.chat .scroller')) s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' }) }); await sleep(500) }
      await sleep(2500)
      await bottom(p)
      c.mark('done')
      await sleep(1500)
    })
    const cur = await S.api('GET', '/api/activity').catch(() => null)
    const id = cur?.current?.id ?? cur?.id
    if (id) await S.api('POST', `/api/activity/${id}/stop`).catch(() => {})
    await p.context().close()
  }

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

  list.stats = async () => {
    if (!S.statsSeeded) { await seedStats(); S.statsSeeded = true }
    const p = await newPage(DESK)
    await openMain(p)
    await rec(p, 'stats', 'desk', async (c) => {
      await sleep(500)
      await p.hand.click(p.locator('.app .nav-btn', { hasText: '统计' }).first())
      await p.waitForSelector('.page.stats .st-hero', { timeout: 15000 })
      await sleep(1200)
      for (const r of ['7 天', '30 天']) { c.mark('range-' + r); await p.hand.click(p.locator('.page.stats .seg button', { hasText: r })); await sleep(1700) }
      c.mark('pet')
      await p.hand.click(p.locator('.st-who-btn', { hasText: '大肥鱼' }))
      await sleep(1000)
      const chart = await p.locator('.st-chart').first().boundingBox()
      c.mark('hover')
      for (const fx of [0.45, 0.62, 0.8]) { await p.hand.glide(chart.x + chart.width * fx, chart.y + chart.height * 0.62, 650); await sleep(900) }
      await sleep(800)
    })
    await p.context().close()
  }

  list.channels = async () => {
    const token = '7000001:AA' + 'x'.repeat(31)
    S.telegram.bot(token, 'dafeiyu_bot')
    S.model.add(
      { when: '上加了你', think: '小明在 Telegram 上加我了！打个招呼。', reply: '嘿嘿 我在 Telegram 上也能找到你啦//出门也能陪你聊' },
      { when: '地铁上', think: '他在地铁上用 Telegram 找我。', reply: '地铁上人多不多//到家记得吃饭//我在家等你' },
    )
    const p = await newPage(DESK)
    await openMain(p)
    await settings(p)
    await goTo(p, '#s-chatapps', 8, false)
    await rec(p, 'channels', 'desk', async (c) => {
      await sleep(1500)
      const tg = p.locator('#s-chatapps .ch-card', { has: p.locator('h3', { hasText: 'Telegram' }) })
      const field = tg.locator('input[type="password"]')
      await p.hand.click(field)
      await field.fill(token)
      c.mark('token')
      await sleep(600)
      await p.hand.click(tg.locator('button[type="submit"]'))
      await p.waitForFunction(() => [...document.querySelectorAll('#s-chatapps .ch-card')].some(c => /@dafeiyu_bot/.test(c.textContent)), null, { timeout: 15000 })
      await sleep(900)
      c.mark('pair')
      await p.hand.click(tg.locator('.ch-owner button.primary'))
      await tg.locator('.ch-code').waitFor()
      c.mark('code')
      await sleep(2800)
      const code = ((await tg.locator('.ch-code').textContent()) ?? '').replace(/\D/g, '')
      const ME = { id: 9001, first_name: '小明' }
      S.telegram.send(token, ME, { text: `/start ${code}` })
      await tg.locator('.ch-owner-name').waitFor({ timeout: 15000 })
      c.mark('paired')
      await sleep(2800)
      await p.hand.click(p.locator('.app .nav-btn', { hasText: '聊天' }).first())
      await p.waitForSelector('.composer textarea')
      await sleep(800)
      const n = await petMsgs(p)
      c.mark('tg-msg')
      S.telegram.send(token, ME, { text: '我在地铁上，用手机找你' })
      await quiet(p, n + 3)
      await bottom(p)
      await sleep(2000)
    })
    await p.context().close()
  }

  list.settings = async () => {
    const p = await newPage(DESK)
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
    await openMain(p)
    await settings(p)
    await rec(p, 'settings', 'desk', async (c) => {
      await sleep(1500)
      for (const id of ['#s-ctx', '#s-persona', '#s-phone']) {
        if (!(await p.locator(id).count())) { console.log('  no section', id); continue }
        c.mark('to' + id)
        await goTo(p, id)
        await sleep(1700)
      }
      await goTo(p, '#s-pet')
      await sleep(500)
      c.mark('avatar')
      await p.hand.click(p.locator('#s-pet button', { hasText: '换头像' }))
      await p.waitForSelector('.av-grid', { timeout: 10000 })
      await sleep(2500)
      await p.keyboard.press('Escape')
      await sleep(600)
    })
    await p.context().close()
  }

  list.looks = async () => {
    const p = await newPage(DESK)
    await openMain(p)
    await settings(p)
    await goTo(p, '#set-app-h', 30, false).catch(() => {})
    await rec(p, 'looks', 'desk', async (c) => {
      await sleep(1000)
      for (const th of ['深色', '深海蓝', '浅色']) { c.mark('theme-' + th); await p.hand.click(p.locator('.settings button', { hasText: th }).first()); await sleep(1800) }
      for (const lang of ['繁體中文', 'English', '简体中文']) {
        c.mark('lang-' + lang)
        await p.hand.click(p.locator('.settings button, .settings label', { hasText: lang }).first())
        await sleep(1900)
      }
      await sleep(600)
    })
    await p.context().close()
    await S.api('PATCH', '/api/settings', { ui: { language: 'zh-CN' } }).catch(() => {})
  }

  list.phone = async () => {
    const p = await newPage(PHONE)
    await p.goto(S.url)
    await p.waitForSelector('.app', { timeout: 20000 })
    await noToasts(p)
    await sleep(1800)
    await rec(p, 'phone', 'phone', async (c) => {
      const H = p.hand
      await sleep(1200)
      c.mark('chat')
      await H.click(p.locator('.convo', { hasText: '大肥鱼' }).first())
      await p.waitForSelector('.composer textarea')
      await sleep(500)
      await p.evaluate(() => { for (const s of document.querySelectorAll('.chat .scroller')) s.scrollTop = s.scrollHeight })
      await sleep(2200)
      await H.click(p.locator('.back-btn:visible').first())
      await sleep(500)
      for (const tab of ['直播', '记忆', '统计', '设置']) { c.mark('tab-' + tab); await H.click(p.locator('.app .nav-btn', { hasText: tab }).first()); await sleep(2100) }
      const row = p.locator('button:visible, a:visible', { hasText: '联系作者' }).last()
      await row.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
      await sleep(1300)
      c.mark('contact')
      await H.click(row)
      await p.waitForSelector('.page.contact', { timeout: 10000 })
      await sleep(2600)
    })
    await p.context().close()
  }

  list.contact = async () => {
    const p = await newPage(DESK)
    await openMain(p)
    await rec(p, 'contact', 'desk', async (c) => {
      await sleep(500)
      c.mark('open')
      await p.hand.click(p.locator('.app .nav-btn', { hasText: '联系作者' }).first())
      await p.waitForSelector('.page.contact', { timeout: 10000 })
      await sleep(3000)
    })
    await p.context().close()
  }

  return list
}

export const ORDER = ['first', 'chat', 'chat2', 'room', 'weather', 'sleep', 'memory', 'pets', 'group', 'activity', 'stats', 'channels', 'settings', 'looks', 'phone', 'contact']
