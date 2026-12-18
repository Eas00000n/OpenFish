// Her wardrobe: one outfit per day, pin and unpin, today's choice, the avatar following the clothes, her note,
// the change_outfit tool, the HTTP routes. Real life module and weather service; recorded answers, a fake clock.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { App, AppEvent, Tool } from '../../src/types.ts'
import { fakeApp } from '../life/fake-app.ts'
import { createWeather } from '../../src/weather/index.ts'
import { createWardrobe } from '../../src/weather/wardrobe.ts'
import { handleWeatherApi } from '../../src/weather/http.ts'
import { setLang } from '../../src/i18n/index.ts'
import { stubRegistry } from '../core/helpers.ts'
import { fakeNet, fx, meteo, tmpHome, SHANGHAI, LONDON, SYDNEY } from './helpers.ts'

const HOUR = 3_600_000, DAY = 24 * HOUR
const ALL_ART = ['snowcape', 'tophat', 'summer', 'hoodie', 'cardigan', 'scarf']
const tick = () => new Promise((r) => setImmediate(r))
setLang('zh-CN')

async function setup(o: { species?: string; lang?: 'en' | 'zh-TW'; art?: string[] | null; start?: Date; routes?: Parameters<typeof fakeNet>[0] } = {}) {
  const f = fakeApp({ start: (o.start ?? new Date(2026, 11, 18, 9, 0)).getTime() })
  await f.life.hatch(o.species ? { species: o.species, userName: '阿明' } : { userName: '阿明' })
  if (o.lang) f.app.config.patch({ lang: o.lang } as any)
  const net = fakeNet(o.routes ?? { '//api.open-meteo.com': { body: meteo(0, 5) } }) // feels 2.5 °C -> 3 -> whalehood
  const weather = createWeather(tmpHome(), { request: net.request, now: () => f.clock.t, auto: false })
  const app = f.app as App
  app.weather = weather
  app.tools = stubRegistry()
  const w = createWardrobe(app, { now: () => f.clock.t, art: o.art === undefined ? ALL_ART : o.art })
  app.wardrobe = w
  const tool = app.tools.get('change_outfit') as Tool
  const run = (args: object) => tool.run(args, { app, turnId: 't', signal: new AbortController().signal })
  const of = (type: string) => f.events.filter((e: AppEvent) => e.type === type)
  return { ...f, app, net, weather, w, tool, run, of }
}

test('an old install with no place: dressed by the season, nothing sent anywhere', async () => {
  const s = await setup({ art: null }) // and no art index either
  const cur = s.w.current()
  assert.deepEqual([cur.id, cur.by, cur.art, cur.day], ['whalehood', 'season', 'snowcape', '2026-12-18'])
  assert.equal(cur.name, '鲸鱼帽斗篷')
  assert.equal(s.net.calls.length, 0)
  const st = s.w.state()
  assert.equal(st.mode, 'weather')
  assert.deepEqual(st.choices.map((c) => c.id), ['whalehood', 'snowcape', 'tophat'])
  assert.equal(st.choices[1].band, '4–12°C')
  assert.match(s.w.note(''), /^不知道今天的天气，按季节穿了鲸鱼帽斗篷🐳。$/)
  // south of the equator in December: summer clothes (offline there)
  s.net.routes['//api.open-meteo.com'] = 'offline'
  s.net.routes['wttr.in'] = 'offline'
  const t = await setup({ routes: { '//api.open-meteo.com': 'offline' } })
  await t.weather.setPlace(SYDNEY)
  assert.deepEqual([t.w.current().id, t.w.current().by], ['summer', 'season'])
})

test('one outfit a day: chosen at the first look, kept when the forecast changes, chosen again the next day', async () => {
  const s = await setup()
  await s.weather.setPlace(SHANGHAI)
  const a = s.w.current()
  assert.deepEqual([a.id, a.by], ['whalehood', 'weather'])
  // a warmer forecast later that day: same clothes
  s.clock.t += 2 * HOUR
  s.net.routes['//api.open-meteo.com'] = { body: meteo(15, 20) }
  await s.weather.refresh(true)
  assert.equal(s.w.current().id, 'whalehood')
  // up past midnight still belongs to the same day of hers (her day starts at 05:00)
  s.clock.t = new Date(2026, 11, 19, 4, 30).getTime()
  assert.equal(s.w.current().day, '2026-12-18')
  // the next morning: the old forecast is not today's -> season for a moment, then the new forecast dresses her
  s.clock.t = new Date(2026, 11, 19, 8, 0).getTime()
  s.net.routes['//api.open-meteo.com'] = { body: meteo(14, 20) } // 17 -> tophat
  const morning = s.w.current()
  assert.equal(morning.day, '2026-12-19')
  await s.weather.refresh()
  await tick()
  const b = s.w.current()
  assert.deepEqual([b.id, b.by, b.day], ['tophat', 'weather', '2026-12-19'])
})

test('a new place dresses her again, unless she was dressed by hand', async () => {
  const s = await setup()
  await s.weather.setPlace(SHANGHAI)
  assert.equal(s.w.current().id, 'whalehood')
  s.net.routes['//api.open-meteo.com'] = { body: meteo(20, 30) } // 25 -> summer
  await s.weather.setPlace(LONDON)
  await tick()
  assert.equal(s.w.current().id, 'summer')
  assert.ok(s.of('wardrobe').length >= 1, 'the page hears about it')
  s.w.wear('cardigan', 'user')
  s.net.routes['//api.open-meteo.com'] = { body: meteo(0, 2) }
  await s.weather.setPlace(SHANGHAI)
  assert.deepEqual([s.w.current().id, s.w.current().by], ['cardigan', 'user'])
})

test('pin and unpin; a hand choice is for today only and the newest one wins over a pin for that day', async () => {
  const s = await setup()
  await s.weather.setPlace(SHANGHAI)
  let st = s.w.pin('scarf')
  assert.deepEqual([st.mode, st.pinned, st.current.id, st.current.by], ['pinned', 'scarf', 'scarf', 'pinned'])
  s.clock.t += DAY
  await s.weather.refresh(true)
  assert.deepEqual([s.w.current().id, s.w.current().by], ['scarf', 'pinned'])
  s.clock.t += HOUR
  const today = s.w.wear('summer', 'chat')
  assert.deepEqual([today.id, today.by], ['summer', 'chat'])
  s.clock.t += DAY
  await s.weather.refresh(true)
  assert.deepEqual([s.w.current().id, s.w.current().by], ['scarf', 'pinned']) // the pin is back
  st = s.w.pin(null)
  assert.deepEqual([st.mode, st.pinned, st.current.by], ['weather', undefined, 'weather'])
  assert.equal(st.current.id, 'whalehood')
  // by hand today, back to the weather tomorrow
  s.w.wear('tophat', 'user')
  assert.equal(s.w.current().by, 'user')
  s.clock.t += DAY
  await s.weather.refresh(true)
  assert.deepEqual([s.w.current().id, s.w.current().by], ['whalehood', 'weather'])
  // names work too; unknown ones are refused with a message for the page
  assert.equal(s.w.pin('白大衣和红围巾').pinned, 'scarf')
  assert.throws(() => s.w.pin('pyjamas'), (e: any) => e.status === 400 && /衣柜里没有/.test(e.message))
  assert.throws(() => s.w.wear('pyjamas', 'user'), /衣柜里没有/)
})

test('a pinned outfit whose art went away falls back to the weather', async () => {
  const s = await setup({ art: ['snowcape', 'tophat'] })
  assert.throws(() => s.w.pin('summer')) // not offered without its art
  assert.ok(!s.w.state().choices.some((c) => c.id === 'summer'))
})

test('her avatar follows the clothes until the user picks another one', async () => {
  const s = await setup()
  assert.equal(s.life.profile()!.avatar, '/art/avatar.webp')
  await s.weather.setPlace(SHANGHAI)
  s.w.current()
  assert.equal(s.life.profile()!.avatar, '/art/avatars/classic.webp') // whalehood
  s.w.wear('tophat', 'user')
  assert.equal(s.life.profile()!.avatar, '/art/avatars/smug.webp')
  assert.equal(s.w.state().avatarFollows, true)
  await tick()
  assert.ok(s.of('status').length && s.of('wardrobe').length)
  // the user picks another avatar: following stops, her avatar stays
  s.life.setAvatar('/art/avatars/plush.webp')
  s.w.wear('scarf', 'user')
  assert.equal(s.life.profile()!.avatar, '/art/avatars/plush.webp')
  assert.equal(s.w.state().avatarFollows, false)
  // switched on again: the outfit's avatar at once
  const st = s.w.setAvatarFollows(true)
  assert.equal(st.avatarFollows, true)
  assert.equal(s.life.profile()!.avatar, '/art/avatars/scarf.webp')
  s.w.setAvatarFollows(false)
  s.w.wear('cardigan', 'user')
  assert.equal(s.life.profile()!.avatar, '/art/avatars/scarf.webp')
})

test('an old pet with her own avatar: following starts off, her avatar is kept', async () => {
  const f = fakeApp()
  await f.life.hatch({})
  f.life.setAvatar('/art/avatars/gamer.webp') // picked before this round... but that is an outfit avatar; take a file one
  f.life.setAvatar('🐋')
  const app = f.app as App
  app.tools = stubRegistry()
  const w = createWardrobe(app, { now: () => f.clock.t, art: ALL_ART })
  w.current()
  assert.equal(f.life.profile()!.avatar, '🐋')
  assert.equal(w.state().avatarFollows, false)
})

test('other creatures: their own clothes in words and emoji, the avatar never touched', async () => {
  const s = await setup({ species: 'cat' })
  await s.weather.setPlace(SHANGHAI)
  const st = s.w.state()
  assert.deepEqual(st.choices.map((c) => c.id), ['down', 'sweater', 'hoodie', 'shirt', 'tee', 'dress', 'raincoat'])
  assert.deepEqual([st.current.id, st.current.art, st.current.avatar, st.avatarFollows], ['down', undefined, undefined, false])
  const before = s.life.profile()!.avatar
  s.w.wear('dress', 'user')
  assert.equal(s.life.profile()!.avatar, before)
  assert.equal(s.w.setAvatarFollows(true).avatarFollows, false)
})

test('her note: the first of the day, after a change, every 3 hours, when the user talks about weather or clothes', async () => {
  const s = await setup()
  await s.weather.setPlace(SHANGHAI)
  const first = s.w.note('早')
  assert.equal(first, '天气：上海，多云 5°C（体感 3°C），今天 2~7°C。你今天穿着鲸鱼帽斗篷🐳（看天气挑的）。')
  assert.equal(s.w.note('在干嘛'), '')
  assert.notEqual(s.w.note('今天好冷啊'), '')
  assert.notEqual(s.w.note('明天要不要穿厚点'), '')
  assert.equal(s.w.note('嗯嗯'), '')
  s.w.wear('tophat', 'user')
  assert.match(s.w.note('嗯'), /你今天穿着小礼帽洋装🎩（阿明刚才让你换的）。$/)
  s.clock.t += 3 * HOUR
  assert.match(s.w.note('嗯'), /阿明让你今天穿这件/)
  s.w.pin('summer')
  assert.match(s.w.note('嗯'), /夏天的白裙子👒（阿明让你一直穿这件）。$/)
  s.clock.t += DAY
  assert.notEqual(s.w.note('嗯'), '') // a new day
})

test('her note in her own language', async () => {
  const en = await setup({ lang: 'en' })
  await en.weather.setPlace(SHANGHAI)
  assert.equal(en.w.note(''), 'Weather: 上海, cloudy 5°C (feels like 3°C), today 2 to 7°C. Today you\'re wearing your whale hood cape🐳 (picked for the weather).')
  assert.equal(en.w.current().name, 'whale hood cape')
  const tw = await setup({ lang: 'zh-TW', species: 'cat', routes: { '//api.open-meteo.com': 'offline' } })
  assert.equal(tw.w.note(''), '不知道今天的天氣，照季節穿了羽絨外套🧥。')
})

test('change_outfit from chat: by id or a name in any language, today or always, back to the weather, refusals', async () => {
  const s = await setup()
  await s.weather.setPlace(SHANGHAI)
  let r = await s.run({ outfit: '鲸鱼斗篷', scope: 'today' })
  assert.equal(r.text, '换上了鲸鱼斗篷❄️，今天穿这件。')
  assert.deepEqual([s.w.current().id, s.w.current().by], ['snowcape', 'chat'])
  r = await s.run({ outfit: 'top hat and dress' })
  assert.equal(s.w.current().id, 'tophat')
  r = await s.run({ outfit: '白大衣和紅圍巾', scope: 'always' })
  assert.equal(r.text, '换上了白大衣和红围巾🧣，以后一直穿这件。')
  assert.equal(s.w.state().mode, 'pinned')
  r = await s.run({ outfit: 'weather', scope: 'always' })
  assert.equal(r.text, '以后看天气穿衣服了，今天穿鲸鱼帽斗篷🐳。')
  assert.deepEqual([s.w.state().mode, s.w.current().by], ['weather', 'weather'])
  r = await s.run({ outfit: '睡衣' })
  assert.equal(r.isError, true)
  assert.match(r.text, /^你的衣柜里没有「睡衣」。有这些：whalehood 鲸鱼帽斗篷、snowcape 鲸鱼斗篷/)
  // constant schema and description (they sit in the cached prompt prefix)
  assert.equal(s.tool.name, 'change_outfit')
  assert.match(s.tool.description, /whalehood 鲸鱼帽斗篷/)
  assert.deepEqual((s.tool.parameters as any).required, ['outfit'])
  assert.equal(s.tool.approval, undefined)
  assert.equal(s.tool.label({ outfit: '鲸鱼斗篷' }), '换衣服：鲸鱼斗篷')
  // a pet that speaks English gets an English answer
  const en = await setup({ lang: 'en' })
  assert.equal((await en.run({ outfit: 'scarf' })).text, 'Changed into your white coat and red scarf🧣 for today.')
})

test('HTTP: weather place, search, locate, wardrobe; bad input is a 400; unknown routes 404', async () => {
  const s = await setup({ routes: {
    '//api.open-meteo.com': { body: meteo(0, 5) }, 'name=%E4%B8%8A%E6%B5%B7&': { body: fx('geo-shanghai.json') }, 'name=Shanghai&': { body: fx('geo-shanghai.json') },
    'geocoding-api': { body: fx('geo-empty.json') }, 'ipwho.is': { body: fx('ipwho.json') },
  } })
  const call = (method: string, id: string, body: any = {}, q = '') => handleWeatherApi(s.app, { method, id, query: new URLSearchParams(q), body })
  assert.deepEqual(await call('GET', ''), { place: null, now: null, stale: false })
  assert.equal(s.net.calls.length, 0)
  const found = (await call('GET', 'search', {}, 'q=上海')) as any[]
  assert.equal(found[0].name, '上海')
  assert.deepEqual(await call('GET', 'search', {}, 'q='), [])
  const set = (await call('PUT', 'place', { place: found[0] })) as any
  assert.equal(set.place.name, '上海')
  assert.equal(set.now.source, 'open-meteo')
  await assert.rejects(() => call('PUT', 'place', { place: { name: '', lat: 1, lon: 1 } }) as Promise<unknown>, (e: any) => e.status === 400)
  await assert.rejects(() => call('PUT', 'place', {}) as Promise<unknown>, (e: any) => e.status === 400)
  const located = (await call('POST', 'locate')) as any
  assert.deepEqual([located.place.name, located.place.source], ['上海', 'ip'])
  assert.equal((await call('PUT', 'place', { place: null }) as any).place, null)

  const ward = (await call('GET', 'wardrobe')) as any
  assert.equal(ward.mode, 'weather')
  assert.equal(((await call('PUT', 'wardrobe', { pin: 'tophat' })) as any).pinned, 'tophat')
  assert.equal(((await call('PUT', 'wardrobe', { pin: null })) as any).mode, 'weather')
  const worn = (await call('PUT', 'wardrobe', { wear: 'cardigan' })) as any
  assert.deepEqual([worn.current.id, worn.current.by], ['cardigan', 'user'])
  assert.equal(((await call('PUT', 'wardrobe', { avatarFollows: false })) as any).avatarFollows, false)
  await assert.rejects(() => call('PUT', 'wardrobe', { pin: 'nope' }) as Promise<unknown>, (e: any) => e.status === 400)
  assert.equal(await call('DELETE', 'wardrobe'), undefined)
  assert.equal(await call('GET', 'nope'), undefined)
  const bare = { ...s.app, weather: undefined, wardrobe: undefined } as App
  await assert.rejects(() => handleWeatherApi(bare, { method: 'GET', id: '', query: new URLSearchParams(), body: {} }) as Promise<unknown>, (e: any) => e.status === 503)
})
