// The shared weather service: forecast, fallback, cache, back-off, stale, every failure, place search, IP lookup.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { condOf, condOfWwo, createWeather, getWeather, BACKOFF_MS, CACHE_MS, STALE_MS } from '../../src/weather/index.ts'
import { setLang } from '../../src/i18n/index.ts'
import type { WeatherInfo } from '../../src/types.ts'
import { fakeNet, fx, meteo, tmpHome, SHANGHAI, LONDON } from './helpers.ts'

const MIN = 60_000
setLang('zh-CN')

function setup(routes: Parameters<typeof fakeNet>[0] = {}, home = tmpHome()) {
  const clock = { t: new Date(2026, 11, 18, 10, 0).getTime() }
  const net = fakeNet(routes)
  const events: WeatherInfo[] = []
  const w = createWeather(home, { request: net.request, now: () => clock.t, emit: (i) => events.push(i), auto: false })
  return { w, net, clock, events, home }
}

test('nothing goes online without a place, at start or later', async () => {
  const { w, net } = setup({ 'open-meteo': { body: fx('open-meteo.json') } })
  assert.deepEqual(w.info(), { place: null, now: null, stale: false })
  await w.refresh(true)
  assert.equal(net.calls.length, 0)
  w.stop()
})

test('a place set from a search: open-meteo forecast parsed, saved, announced; coordinates rounded to 2 decimals', async () => {
  const { w, net, events, home } = setup({ '//api.open-meteo.com': { body: fx('open-meteo.json') } })
  const info = await w.setPlace(SHANGHAI)
  assert.equal(net.calls.length, 1)
  assert.match(net.calls[0], /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=31\.22&longitude=121\.46&current=temperature_2m,apparent_temperature,weather_code,is_day&daily=.*&timezone=auto&forecast_days=2$/)
  const n = info.now!
  assert.equal(n.source, 'open-meteo')
  assert.deepEqual([n.tempC, n.feelsC, n.code, n.cond, n.isDay], [7.8, 5, 51, 'drizzle', true])
  assert.deepEqual([n.todayMinC, n.todayMaxC, n.todayFeelsMinC, n.todayFeelsMaxC, n.todayCond], [2.8, 8.1, -0.1, 5.5, 'rain'])
  assert.equal(info.stale, false)
  assert.equal(info.error, undefined)
  assert.equal(info.place?.name, '上海')
  const saved = JSON.parse(readFileSync(join(home, 'weather.json'), 'utf8'))
  assert.equal(saved.place.name, '上海')
  assert.equal(saved.now.tempC, 7.8)
  assert.ok(events.length >= 2 && events.at(-1)!.now) // place set, then the forecast
  w.stop()
  // a restart reads the file and sends nothing by itself
  const again = setup({}, home)
  assert.equal(again.w.info().now?.tempC, 7.8)
  assert.equal(again.net.calls.length, 0)
  again.w.stop()
})

test('cached 60 minutes; an old one is shown at once and refreshed in the background', async () => {
  const { w, net, clock } = setup({ '//api.open-meteo.com': { body: fx('open-meteo.json') } })
  await w.setPlace(SHANGHAI)
  clock.t += CACHE_MS - MIN
  await w.refresh()
  w.info()
  assert.equal(net.calls.length, 1)
  clock.t += MIN
  net.routes['//api.open-meteo.com'] = { body: meteo(10, 14) }
  const shown = w.info() // still the old one
  assert.equal(shown.now?.todayFeelsMaxC, 5.5)
  assert.equal(net.calls.length, 2)
  const fresh = await w.refresh() // joins the running fetch
  assert.equal(net.calls.length, 2)
  assert.equal(fresh.now?.todayFeelsMaxC, 14)
  w.stop()
})

test('open-meteo down: wttr.in fills in (its own codes, feels-like from the hours)', async () => {
  const { w, net } = setup({ '//api.open-meteo.com': { status: 503, body: 'busy' }, 'wttr.in': { body: fx('wttr.json') } })
  const info = await w.setPlace(SHANGHAI)
  assert.deepEqual(net.calls.map((u) => new URL(u).host), ['api.open-meteo.com', 'wttr.in'])
  assert.equal(net.calls[1], 'https://wttr.in/31.22,121.46?format=j1')
  const n = info.now!
  assert.equal(n.source, 'wttr')
  assert.deepEqual([n.tempC, n.feelsC, n.cond, n.code], [8, 6, 'drizzle', 51]) // 266 light drizzle
  assert.deepEqual([n.todayMinC, n.todayMaxC], [4, 8])
  assert.ok(n.todayFeelsMinC <= n.todayFeelsMaxC && n.todayFeelsMinC >= -5 && n.todayFeelsMaxC <= 10)
  assert.equal(info.error, undefined)
  w.stop()
})

test('every failure ends in plain words, keeps the last forecast, backs off 30 minutes, turns stale after 3 hours', async () => {
  const { w, net, clock } = setup({ '//api.open-meteo.com': { body: fx('open-meteo.json') } })
  await w.setPlace(SHANGHAI)
  const cases: [string, any, RegExp][] = [
    ['timeout', 'timeout', /太久没回应/],
    ['garbage', { body: '<html>oops</html>' }, /看不懂/],
    ['half an answer', { body: { current: { temperature_2m: 'x' }, daily: {} } }, /看不懂/],
    ['service down', { status: 502, body: '' }, /暂时用不了/],
    ['no network', 'offline', /可能没联网/],
  ]
  for (const [name, answer, re] of cases) {
    clock.t += CACHE_MS + BACKOFF_MS
    net.routes['//api.open-meteo.com'] = answer
    net.routes['wttr.in'] = answer
    const before = net.calls.length
    const info = await w.refresh()
    assert.equal(net.calls.length, before + 2, name) // both services tried
    assert.match(info.error ?? '', re, name)
    assert.equal(info.now?.tempC, 7.8, name) // the last good one stays
    // back-off: nothing for 30 minutes, then one more try
    clock.t += BACKOFF_MS - MIN
    await w.refresh()
    w.info()
    assert.equal(net.calls.length, before + 2, name)
  }
  assert.equal(w.info().stale, true) // hours since the last good forecast
  // the service is back: fresh, not stale, no error
  clock.t += BACKOFF_MS
  net.routes['//api.open-meteo.com'] = { body: fx('open-meteo.json') }
  const ok = await w.refresh()
  assert.equal(ok.stale, false)
  assert.equal(ok.error, undefined)
  w.stop()
})

test('stale is about age: a forecast older than 3 hours', async () => {
  const { w, clock, net } = setup({ '//api.open-meteo.com': { body: fx('open-meteo.json') } })
  await w.setPlace(SHANGHAI)
  net.routes['//api.open-meteo.com'] = 'offline'
  net.routes['wttr.in'] = 'offline'
  clock.t += STALE_MS - MIN
  assert.equal((await w.refresh()).stale, false)
  clock.t += 2 * MIN
  assert.equal(w.info().stale, true)
  w.stop()
})

test('a broken weather.json or none: no place, no throw; forgetting the place stops all requests', async () => {
  const home = tmpHome()
  writeFileSync(join(home, 'weather.json'), '{not json')
  const { w, net } = setup({ '//api.open-meteo.com': { body: fx('open-meteo.json') } }, home)
  assert.equal(w.info().place, null)
  await w.setPlace(SHANGHAI)
  const forgot = await w.setPlace(null)
  assert.deepEqual(forgot, { place: null, now: null, stale: false })
  const n = net.calls.length
  await w.refresh(true)
  assert.equal(net.calls.length, n)
  assert.equal(JSON.parse(readFileSync(join(home, 'weather.json'), 'utf8')).place, null)
  await assert.rejects(() => w.setPlace({ name: 'x', lat: 200, lon: 0, source: 'search' }), (e: any) => e.status === 400)
  w.stop()
})

test('WMO and wttr codes map to the seven kinds', () => {
  const wmo: [number, string][] = [[0, 'clear'], [1, 'clear'], [2, 'cloudy'], [3, 'cloudy'], [45, 'fog'], [48, 'fog'], [51, 'drizzle'], [57, 'drizzle'],
    [61, 'rain'], [67, 'rain'], [80, 'rain'], [82, 'rain'], [71, 'snow'], [77, 'snow'], [85, 'snow'], [86, 'snow'], [95, 'storm'], [99, 'storm']]
  for (const [c, k] of wmo) assert.equal(condOf(c), k, String(c))
  const wwo: [number, string][] = [[113, 'clear'], [116, 'cloudy'], [122, 'cloudy'], [248, 'fog'], [266, 'drizzle'], [296, 'rain'], [308, 'rain'],
    [338, 'snow'], [371, 'snow'], [389, 'storm']]
  for (const [c, k] of wwo) assert.equal(condOfWwo(c), k, String(c))
})

test('search: 简体, 繁體 and English names find the city; big places first; zh-TW names in Taiwan script; offline = []', async () => {
  const { w, net } = setup({
    'name=%E4%B8%8A%E6%B5%B7&': { body: fx('geo-shanghai.json') }, // 上海
    'name=Taipei&': { body: fx('geo-taipei.json') },
    'name=%E5%B9%BF%E5%B7%9E&': { body: fx('geo-guangzhou.json') }, // 广州
    'name=London&': { body: fx('geo-london.json') },
    'geocoding-api': { body: fx('geo-empty.json') },
  })
  const sh = await w.search('上海', 'zh-CN')
  assert.equal(sh[0].name, '上海')
  assert.equal(sh[0].admin, '上海市')
  assert.equal(sh[0].tz, 'Asia/Shanghai')
  assert.equal(sh[0].source, 'search')
  assert.ok(sh.length <= 8)
  assert.ok(net.calls.every((u) => /language=zh/.test(u)))

  net.calls.length = 0
  for (const q of ['臺北', '台北', '臺北市']) {
    const r = await w.search(q, 'zh-TW')
    assert.equal(r[0]?.name, '台北市', q)
    assert.equal(r[0].country, '台灣', q) // the geocoder says 台湾
    assert.equal(r[0].admin, '臺灣省', q)
    assert.equal(r[0].lat, 25.05306)
  }
  assert.ok(net.calls.some((u) => u.includes('name=Taipei&')))

  assert.equal((await w.search('廣州', 'zh-TW'))[0]?.name, '廣州')
  assert.equal((await w.search('广州', 'zh-CN'))[0]?.name, '广州')
  const lon = await w.search('London', 'en')
  assert.equal(lon[0].name, 'London')
  assert.match(net.calls.at(-1)!, /name=London&count=8&language=en&format=json$/)

  net.calls.length = 0
  await w.search('臺北', 'zh-TW')
  assert.ok(net.calls.length <= 4)
  assert.deepEqual(await w.search('   ', 'zh-CN'), [])
  assert.deepEqual(await w.search('Nowhere', 'en'), [])
  net.routes['geocoding-api'] = 'offline'
  delete net.routes['name=London&']
  assert.deepEqual(await w.search('London', 'en'), [])
  net.routes['geocoding-api'] = { body: '<<garbage' }
  assert.deepEqual(await w.search('Paris', 'en'), [])
  w.stop()
})

test('locate: ipwho.is, else ip-api.com; a city with two decimals, its Chinese name when the page is Chinese; failure says what to do', async () => {
  const { w, net } = setup({ 'ipwho.is': { body: fx('ipwho.json') }, 'name=Shanghai&': { body: fx('geo-shanghai.json') }, 'geocoding-api': { body: fx('geo-empty.json') } })
  const p = await w.locate()
  assert.equal(net.calls[0], 'https://ipwho.is/')
  assert.deepEqual([p.name, p.lat, p.lon, p.tz, p.source], ['上海', 31.23, 121.47, 'Asia/Shanghai', 'ip'])
  assert.ok(!net.calls.some((u) => u.includes('forecast'))) // locating does not fetch the weather by itself
  assert.equal(w.info().place, null) // nor set the place: the page does that (PUT place / POST locate)

  setLang('en')
  net.calls.length = 0
  assert.equal((await w.locate()).name, 'Shanghai') // English page: as the service said it
  assert.equal(net.calls.length, 1)
  setLang('zh-CN')

  net.routes['ipwho.is'] = { body: { success: false, message: 'reserved range' } }
  net.routes['ip-api.com'] = { body: fx('ipapi.json') }
  const q = await w.locate()
  assert.deepEqual([q.name, q.lat, q.lon], ['上海', 31.22, 121.46])
  assert.ok(net.calls.includes('http://ip-api.com/json/?lang=zh-CN'))

  net.routes['ipwho.is'] = 'timeout'
  net.routes['ip-api.com'] = { status: 429, body: '' }
  await assert.rejects(() => w.locate(), /没能定位到你在哪/)
  w.stop()
})

test('one service per data folder; the main pet sets where events go', async () => {
  const home = tmpHome()
  const got: string[] = []
  const a = getWeather(home, { auto: false, request: fakeNet({ '//api.open-meteo.com': { body: fx('open-meteo.json') } }).request })
  const b = getWeather(home, { emit: () => got.push('main') })
  assert.equal(a, b)
  await a.setPlace(LONDON)
  assert.ok(got.length >= 1)
  assert.ok(existsSync(join(home, 'weather.json')))
  a.stop()
  assert.notEqual(getWeather(home, { auto: false }), a) // stopped: a new one next time
  getWeather(home).stop()
})
