// Round 4 client calls (SPEC4 §2, §3, §5, §6): her body, the feed/gift menu, pokes, sleep times, the weather (shared by all
// pets: no ?pet=) and her wardrobe. Same errors as api.ts: ApiError with the server's message in the page language.
import type {
  Body, CareEvent, CareItem, CareRequest, Lang, Place, PokeReport, SleepPatch, SleepSettings, WardrobeState, WeatherInfo,
} from '../../src/types.ts'
import { ApiError, apiPet } from './api.ts'
import { uiLang as getLang, t } from './i18n.ts'

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
  }
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { /* not json */ }
  if (!res.ok && !data?.error && res.status >= 502 && res.status <= 504) throw new ApiError(0, t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
  if (!res.ok) throw new ApiError(res.status, data?.error || t('出错了（{status}）', { status: res.status }))
  return data as T
}
/** A per-pet endpoint: ?pet=<id> unless it is the first pet. */
const pq = (url: string, pet = apiPet()) => pet === 'main' ? url : url + (url.includes('?') ? '&' : '?') + 'pet=' + encodeURIComponent(pet)

export const r4 = {
  // ---- her body and care (per pet) ----
  body: (pet?: string) => req<Body>('GET', pq('/api/life/body', pet)),
  careMenu: (pet?: string) => req<CareItem[]>('GET', pq('/api/life/care?lang=' + getLang(), pet)),
  /** from 'room' (her room's tray) or 'chat' (the composer; give a clientId so the card bubble can be matched). */
  care: (r: CareRequest, pet?: string) => req<CareEvent>('POST', pq('/api/life/care', pet), r),
  poke: (r: PokeReport, pet?: string) => req<{ ok: boolean }>('POST', pq('/api/life/poke', pet), r),
  // ---- sleep times (per pet) ----
  sleep: (pet?: string) => req<SleepSettings>('GET', pq('/api/life/sleep', pet)),
  setSleep: (p: SleepPatch, pet?: string) => req<SleepSettings>('PUT', pq('/api/life/sleep', pet), p),
  // ---- weather (shared) ----
  weather: () => req<WeatherInfo>('GET', '/api/weather'),
  searchPlace: (q: string, lang?: Lang) => req<Place[]>('GET', '/api/weather/search?q=' + encodeURIComponent(q) + (lang ? '&lang=' + encodeURIComponent(lang) : '')),
  /** null forgets the place. */
  setPlace: (place: Place | null) => req<WeatherInfo>('PUT', '/api/weather/place', { place }),
  /** Only when the user pressed 「定位我」: the server asks an IP lookup service once. */
  locate: () => req<WeatherInfo>('POST', '/api/weather/locate', {}),
  /** Force a fresh forecast now (bypasses the 60 min cache and 30 min failure backoff). */
  refreshWeather: () => req<WeatherInfo>('POST', '/api/weather/refresh', {}),
  // ---- her wardrobe (per pet) ----
  wardrobe: (pet?: string) => req<WardrobeState>('GET', pq('/api/wardrobe?lang=' + getLang(), pet)),
  /** pin: wear it every day (null = follow the weather again); wear: today only; avatarFollows: whale only. */
  setWardrobe: (p: { pin?: string | null; wear?: string; avatarFollows?: boolean }, pet?: string) => req<WardrobeState>('PUT', pq('/api/wardrobe', pet), p),
}
