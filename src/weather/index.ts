// Today's weather for one place, shared by all pets of the program (SPEC4 §5). <home>/weather.json keeps the place and
// the last forecast. Nothing goes online until a place is set; the IP lookup runs only when the user presses 「定位我」.
// Every failure ends as a plain-words error on WeatherInfo: callers never see a throw (except locate(), as the contract says).
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Lang, Place, WeatherApi, WeatherCond, WeatherInfo, WeatherNow } from '../types.ts'
import { request as netRequest } from '../tools/net.ts'
import { getLang, t } from '../i18n/index.ts'
import { simpOf, tradOf, CITY_ALIAS } from './names.ts'

export type Fetcher = (url: string, o: { timeoutMs?: number; headers?: Record<string, string> }) => Promise<{ status: number; body: Buffer }>
export interface WeatherOpts {
  request?: Fetcher
  now?: () => number
  emit?(info: WeatherInfo): void // the main pet's bus ('weather' event)
  auto?: boolean // hourly refresh timer (default true); tests turn it off
}
/** The service plus a listener for the wardrobes (weather changed or the place moved). */
export interface WeatherService extends WeatherApi {
  on(fn: (info: WeatherInfo) => void): () => void
  setEmit(fn: ((info: WeatherInfo) => void) | undefined): void
}

const MIN = 60_000, HOUR = 60 * MIN
export const CACHE_MS = 60 * MIN
export const BACKOFF_MS = 30 * MIN
export const STALE_MS = 3 * HOUR
const TIMEOUT_MS = 8_000

type ErrCode = 'offline' | 'timeout' | 'down' | 'garbage'
interface Saved { place: Place | null; now: WeatherNow | null; lastError?: ErrCode | null; failedAt?: number }

class WeatherError extends Error {
  code: ErrCode
  constructor(code: ErrCode) { super(code); this.code = code }
}

/** Plain words for the settings page, in the page language. */
function errorText(code: ErrCode): string {
  switch (code) {
    case 'timeout': return t('天气服务太久没回应，过一会儿会再试')
    case 'down': return t('天气服务暂时用不了，过一会儿会再试')
    case 'garbage': return t('天气服务回的内容看不懂，过一会儿会再试')
    default: return t('连不上天气服务，可能没联网，过一会儿会再试')
  }
}

/** WMO weather code -> our seven kinds. */
export function condOf(code: number): WeatherCond {
  if (code <= 1) return 'clear'
  if (code <= 3) return 'cloudy'
  if (code === 45 || code === 48) return 'fog'
  if (code >= 51 && code <= 57) return 'drizzle'
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain'
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow'
  if (code >= 95 && code <= 99) return 'storm'
  return 'cloudy'
}
const WMO_OF: Record<WeatherCond, number> = { clear: 0, cloudy: 3, fog: 45, drizzle: 51, rain: 61, snow: 71, storm: 95 }
const SEVERITY: WeatherCond[] = ['clear', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'storm']

/** wttr.in (worldweatheronline) codes -> our kinds. */
export function condOfWwo(code: number): WeatherCond {
  if (code === 113) return 'clear'
  if ([116, 119, 122].includes(code)) return 'cloudy'
  if ([143, 248, 260].includes(code)) return 'fog'
  if ([176, 263, 266, 281, 284, 293, 296].includes(code)) return code === 176 || code >= 293 ? 'rain' : 'drizzle'
  if ([200, 386, 389, 392, 395].includes(code)) return 'storm'
  if ([179, 182, 185, 227, 230, 317, 320, 323, 326, 329, 332, 335, 338, 350, 362, 365, 368, 371, 374, 377].includes(code)) return 'snow'
  if (code >= 299 && code <= 359) return 'rain'
  return 'cloudy'
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : typeof v === 'number' ? v : NaN
  if (!Number.isFinite(n)) throw new WeatherError('garbage')
  return n
}
const r1 = (n: number) => Math.round(n * 10) / 10
const r2 = (n: number) => Math.round(n * 100) / 100

function json(body: Buffer): any {
  try { return JSON.parse(body.toString('utf8')) } catch { throw new WeatherError('garbage') }
}

export function forecastUrl(p: Place): string {
  return `https://api.open-meteo.com/v1/forecast?latitude=${r2(p.lat)}&longitude=${r2(p.lon)}&current=temperature_2m,apparent_temperature,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,weather_code&timezone=auto&forecast_days=2`
}
export const wttrUrl = (p: Place) => `https://wttr.in/${r2(p.lat)},${r2(p.lon)}?format=j1`
export const geoUrl = (q: string, lang: 'zh' | 'en' | 'ja') => `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=${lang}&format=json`
export const IPWHO_URL = 'https://ipwho.is/'
export const IPAPI_URL = 'http://ip-api.com/json/?lang=zh-CN'

export function parseOpenMeteo(body: Buffer, at: number): WeatherNow {
  const d = json(body)
  const c = d?.current, dl = d?.daily
  if (!c || !dl) throw new WeatherError('garbage')
  const code = num(c.weather_code), dayCode = num(dl.weather_code?.[0])
  return {
    at, tempC: r1(num(c.temperature_2m)), feelsC: r1(num(c.apparent_temperature)), cond: condOf(code), code, isDay: num(c.is_day) === 1,
    todayMaxC: r1(num(dl.temperature_2m_max?.[0])), todayMinC: r1(num(dl.temperature_2m_min?.[0])),
    todayFeelsMaxC: r1(num(dl.apparent_temperature_max?.[0])), todayFeelsMinC: r1(num(dl.apparent_temperature_min?.[0])),
    todayCond: condOf(dayCode), source: 'open-meteo',
  }
}

/** Local hour at the place (wttr does not say whether it is day). */
function hourAt(at: number, tz?: string): number {
  try {
    if (tz) return Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(at))
  } catch {}
  return new Date(at).getHours()
}

export function parseWttr(body: Buffer, at: number, tz?: string): WeatherNow {
  const d = json(body)
  const c = d?.current_condition?.[0], w = d?.weather?.[0]
  if (!c || !w) throw new WeatherError('garbage')
  const hourly: any[] = Array.isArray(w.hourly) ? w.hourly : []
  const feels = hourly.map((h) => Number(h?.FeelsLikeC)).filter(Number.isFinite)
  const cond = condOfWwo(num(c.weatherCode))
  // the day's weather: the worst of the daytime hours (06:00–21:00)
  const dayConds = hourly.filter((h) => { const tm = Number(h?.time); return tm >= 600 && tm <= 2100 }).map((h) => condOfWwo(Number(h?.weatherCode)))
  const todayCond = dayConds.length ? dayConds.reduce((a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a)) : cond
  const max = num(w.maxtempC), min = num(w.mintempC), h = hourAt(at, tz)
  return {
    at, tempC: num(c.temp_C), feelsC: num(c.FeelsLikeC), cond, code: WMO_OF[cond], isDay: h >= 6 && h < 18,
    todayMaxC: max, todayMinC: min, todayFeelsMaxC: feels.length ? Math.max(...feels) : max, todayFeelsMinC: feels.length ? Math.min(...feels) : min,
    todayCond, source: 'wttr',
  }
}

const CJK = /[㐀-鿿]/
const JP = /[ぁ-んァ-ヶー]/
export function parseGeo(body: Buffer, lang: Lang): (Place & { id?: number; pop?: number })[] {
  const d = json(body)
  const rows: any[] = Array.isArray(d?.results) ? d.results : []
  const out: (Place & { id?: number; pop?: number })[] = []
  const tw = (s: unknown) => (typeof s === 'string' && s ? (lang === 'zh-TW' ? tradOf(s) : s) : undefined)
  for (const x of rows) {
    const lat = Number(x?.latitude), lon = Number(x?.longitude)
    if (!x || typeof x.name !== 'string' || !x.name.trim() || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
    const admin = tw(x.admin1)?.replace(/ or .*$/, '')
    const p: Place & { id?: number; pop?: number } = { name: tw(x.name)!.slice(0, 80), lat, lon, source: 'search' }
    if (admin && admin !== p.name) p.admin = admin.slice(0, 80)
    const country = tw(x.country)
    if (country) p.country = country.slice(0, 80)
    if (typeof x.timezone === 'string' && x.timezone) p.tz = x.timezone
    if (Number.isFinite(x.id)) p.id = x.id
    if (Number.isFinite(x.population)) p.pop = x.population
    out.push(p)
  }
  return out
}

/** ipwho.is, else ip-api.com: a rough city for this computer's network address. */
export function parseIp(body: Buffer): Place {
  const d = json(body)
  const ok = d?.success === true || d?.status === 'success'
  const lat = Number(d?.latitude ?? d?.lat), lon = Number(d?.longitude ?? d?.lon)
  if (!ok || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new WeatherError('garbage')
  const name = [d.city, d.region ?? d.regionName, d.country].find((s) => typeof s === 'string' && s.trim())
  if (!name) throw new WeatherError('garbage')
  const p: Place = { name: String(name).slice(0, 80), lat: r2(lat), lon: r2(lon), source: 'ip' } // a city, not a street: two decimals
  const admin = d.region ?? d.regionName
  if (typeof admin === 'string' && admin && admin !== p.name) p.admin = admin.slice(0, 80)
  if (typeof d.country === 'string' && d.country) p.country = d.country.slice(0, 80)
  const tz = typeof d.timezone === 'string' ? d.timezone : d.timezone?.id
  if (typeof tz === 'string' && tz) p.tz = tz
  return p
}

/** A place from the page: checked field by field. Throws an Error with status 400. */
export function cleanPlace(v: unknown): Place | null {
  if (v === null) return null
  const bad = () => Object.assign(new Error(t('这个地点不对，重新搜一下城市名吧')), { status: 400 })
  if (!v || typeof v !== 'object') throw bad()
  const o = v as Record<string, unknown>
  const lat = Number(o.lat), lon = Number(o.lon)
  if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > 80 || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw bad()
  const p: Place = { name: o.name.trim(), lat, lon, source: o.source === 'ip' ? 'ip' : 'search' }
  for (const k of ['admin', 'country', 'tz'] as const) if (typeof o[k] === 'string' && o[k] && (o[k] as string).length <= 80) p[k] = o[k] as string
  return p
}

function classify(e: unknown): ErrCode {
  if (e instanceof WeatherError) return e.code
  const name = (e as Error)?.name, code = (e as NodeJS.ErrnoException)?.code
  if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT' || code === 'ABORT_ERR') return 'timeout'
  return 'offline'
}

const services = new Map<string, WeatherService>()

/** The hub's shutdown: the folder's service stops refreshing (and writing weather.json); getWeather() starts a new one. */
export function stopWeather(home: string) {
  services.get(resolve(home))?.stop()
}

/** The one service of this data folder (all pets share it). A later call with emit sets where 'weather' events go. */
export function getWeather(home: string, o: WeatherOpts = {}): WeatherService {
  const key = resolve(home)
  let s = services.get(key)
  if (!s) {
    s = createWeather(home, { ...o, onStop: () => services.delete(key) })
    services.set(key, s)
  } else if (o.emit) s.setEmit(o.emit)
  return s
}

export function createWeather(home: string, o: WeatherOpts & { onStop?: () => void } = {}): WeatherService {
  const file = join(home, 'weather.json')
  const now = o.now ?? Date.now
  const get: Fetcher = o.request ?? ((url, ro) => netRequest(url, { ...ro, maxBytes: 512 * 1024 }))
  let emit = o.emit
  const listeners = new Set<(i: WeatherInfo) => void>()
  let saved: Saved = { place: null, now: null }
  try {
    if (existsSync(file)) {
      const d = JSON.parse(readFileSync(file, 'utf8'))
      saved = { place: safePlace(d?.place), now: d?.now && Number.isFinite(d.now.at) && Number.isFinite(d.now.todayFeelsMaxC) ? d.now : null,
        lastError: d?.lastError ?? null, failedAt: Number.isFinite(d?.failedAt) ? d.failedAt : undefined }
    }
  } catch { /* a broken file: start without a place */ }
  let inflight: Promise<WeatherInfo> | null = null
  let timer: ReturnType<typeof setInterval> | undefined
  let stopped = false

  function safePlace(v: unknown): Place | null {
    try { return cleanPlace(v ?? null) } catch { return null }
  }
  function save() {
    try {
      const tmp = file + '.tmp'
      writeFileSync(tmp, JSON.stringify(saved, null, 1))
      renameSync(tmp, file)
    } catch { /* read-only home: keep it in memory */ }
  }
  function info(): WeatherInfo {
    const out: WeatherInfo = { place: saved.place, now: saved.now, stale: !!saved.now && now() - saved.now.at > STALE_MS }
    if (saved.place && saved.lastError) out.error = errorText(saved.lastError)
    return out
  }
  function changed() {
    const i = info()
    try { emit?.(i) } catch {}
    for (const fn of [...listeners]) try { fn(i) } catch {}
  }
  const due = () => !!saved.place && !stopped && !inflight
    && (!saved.now || now() - saved.now.at >= CACHE_MS)
    && !(saved.failedAt && now() - saved.failedAt < BACKOFF_MS)

  async function fetchFor(p: Place): Promise<WeatherNow> {
    const at = now()
    try {
      const r = await get(forecastUrl(p), { timeoutMs: TIMEOUT_MS, headers: { accept: 'application/json' } })
      if (r.status !== 200) throw new WeatherError('down')
      return parseOpenMeteo(r.body, at)
    } catch (first) {
      try {
        const r = await get(wttrUrl(p), { timeoutMs: TIMEOUT_MS, headers: { accept: 'application/json' } })
        if (r.status !== 200) throw new WeatherError('down')
        return parseWttr(r.body, at, p.tz)
      } catch {
        throw first // the main service's reason is the one to show
      }
    }
  }

  function refresh(force = false): Promise<WeatherInfo> {
    if (inflight) return inflight
    if (!saved.place || stopped) return Promise.resolve(info())
    if (!force && !due()) return Promise.resolve(info())
    const p = saved.place
    inflight = (async () => {
      try {
        const w = await fetchFor(p)
        if (saved.place !== p) return info() // the place changed meanwhile
        saved = { place: p, now: w, lastError: null }
      } catch (e) {
        if (saved.place !== p) return info()
        saved = { ...saved, lastError: classify(e), failedAt: now() }
      } finally {
        inflight = null
      }
      save()
      changed()
      return info()
    })()
    return inflight
  }

  async function geocode(q: string, lang: Lang) {
    const geoLang = lang === 'ja' ? 'ja' : lang === 'en' && !CJK.test(q) && !JP.test(q) ? 'en' : 'zh'
    const r = await get(geoUrl(q, geoLang), { timeoutMs: TIMEOUT_MS, headers: { accept: 'application/json' } })
    if (r.status !== 200) throw new WeatherError('down')
    return parseGeo(r.body, lang)
  }

  async function search(q: string, lang: Lang): Promise<Place[]> {
    const text = String(q ?? '').trim().slice(0, 60)
    if (!text) return []
    // the geocoder knows names exactly as written, and mostly in simplified Chinese / English: try the usual spellings
    const tries = [text]
    if (lang === 'ja' || JP.test(text)) {
      const base = text.replace(/[都府県市区]$/, '')
      if (base && base !== text) tries.push(base)
      if (CITY_ALIAS[text]) tries.push(CITY_ALIAS[text])
      if (CITY_ALIAS[base]) tries.push(CITY_ALIAS[base])
    } else if (CJK.test(text)) {
      const s = simpOf(text)
      const base = s.replace(/市$/, '')
      tries.push(s)
      if (CITY_ALIAS[base]) tries.push(CITY_ALIAS[base])
      if (!/[市县縣区區]$/.test(s)) tries.push(s + '市') // i18n-ok: a city suffix for the geocoder
    }
    const uniq = [...new Set(tries)].slice(0, 4)
    const lists = await Promise.all(uniq.map((v) => geocode(v, lang).catch(() => null)))
    const seen = new Set<string>()
    const all: (Place & { id?: number; pop?: number })[] = []
    for (const list of lists) for (const p of list ?? []) {
      const k = p.id !== undefined ? `id${p.id}` : `${r2(p.lat)},${r2(p.lon)}`
      if (seen.has(k)) continue
      seen.add(k)
      all.push(p)
    }
    // big places first (上海 the city before a village called 上海); unknown population keeps its order after them
    const ranked = all.map((p, i) => ({ p, i })).sort((a, b) => (b.p.pop ?? -1) - (a.p.pop ?? -1) || a.i - b.i).map((x) => x.p)
    return ranked.slice(0, 8).map(({ id: _i, pop: _p, ...p }) => p)
  }

  async function locate(): Promise<Place> {
    let p: Place | null = null
    for (const url of [IPWHO_URL, IPAPI_URL]) {
      try {
        const r = await get(url, { timeoutMs: TIMEOUT_MS, headers: { accept: 'application/json' } })
        if (r.status !== 200) continue
        p = parseIp(r.body)
        break
      } catch { /* next one */ }
    }
    if (!p) throw Object.assign(new Error(t('没能定位到你在哪，可以直接搜城市名')), { status: 502 })
    // the IP services answer in English: a non-English page gets the city's localized name when the geocoder knows it nearby
    const lang = getLang()
    if (lang !== 'en' && !CJK.test(p.name) && !JP.test(p.name)) {
      try {
        const near = (await search(p.name, lang)).find((x) => Math.abs(x.lat - p!.lat) < 0.6 && Math.abs(x.lon - p!.lon) < 0.6)
        if (near) p = { ...p, name: near.name, ...(near.admin ? { admin: near.admin } : {}), ...(near.country ? { country: near.country } : {}), tz: near.tz ?? p.tz }
      } catch {}
    }
    return p
  }

  async function setPlace(v: Place | null): Promise<WeatherInfo> {
    const p = cleanPlace(v)
    saved = { place: p, now: null, lastError: null }
    save()
    changed()
    if (!p) return info()
    return refresh(true)
  }

  if (o.auto !== false) {
    timer = setInterval(() => { if (due()) void refresh() }, 5 * MIN) // looks every 5 min, fetches at most hourly (or every 30 min after a failure)
    timer.unref?.()
  }

  return {
    info() {
      if (due()) void refresh() // an old forecast is shown at once and replaced when the new one arrives
      return info()
    },
    setPlace,
    search,
    locate,
    refresh,
    stop() {
      stopped = true
      if (timer) clearInterval(timer)
      timer = undefined
      listeners.clear()
      o.onStop?.()
    },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    setEmit(fn) { emit = fn },
  }
}
