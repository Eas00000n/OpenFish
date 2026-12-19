// HTTP for the weather place and her wardrobe (server.ts sends the result as JSON 200; undefined = 404; .status on errors).
//   GET /api/weather -> WeatherInfo            GET /api/weather/search?q= -> Place[]
//   PUT /api/weather/place {place|null} -> WeatherInfo   POST /api/weather/locate -> WeatherInfo
//   GET /api/wardrobe -> WardrobeState         PUT /api/wardrobe {pin?, wear?, avatarFollows?} -> WardrobeState
// server.ts passes id '' for /api/weather, the last segment for /api/weather/:id, and id 'wardrobe' for /api/wardrobe.
import type { App, Lang, WardrobeState } from '../types.ts'
import { getLang, t } from '../i18n/index.ts'
import { cleanPlace } from './index.ts'

export interface WeatherApiRequest { method: string; id: string; query: URLSearchParams; body: any }

const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status })
const LANGS: Lang[] = ['zh-CN', 'zh-TW', 'en', 'ja']

export async function handleWeatherApi(app: App, r: WeatherApiRequest): Promise<unknown> {
  const m = r.method.toUpperCase()
  const b = r.body && typeof r.body === 'object' ? r.body : {}
  const id = r.id === 'weather' ? '' : r.id
  if (id === 'wardrobe') {
    const w = app.wardrobe
    if (!w) throw bad(t('这个功能还没装好'), 503)
    if (m === 'GET') {
      const l = r.query.get('lang') as Lang | null
      return w.state(l && LANGS.includes(l) ? l : undefined)
    }
    if (m !== 'PUT') return undefined
    let s: WardrobeState | null = null
    if (typeof b.avatarFollows === 'boolean') s = w.setAvatarFollows(b.avatarFollows)
    if (b.pin === null) s = w.pin(null)
    else if (typeof b.pin === 'string') s = w.pin(b.pin.slice(0, 30))
    if (typeof b.wear === 'string') {
      w.wear(b.wear.slice(0, 30), 'user')
      s = w.state()
    }
    return s ?? w.state()
  }
  const weather = app.weather
  if (!weather) throw bad(t('这个功能还没装好'), 503)
  switch (`${m} ${id}`) {
    case 'GET ':
      return weather.info()
    case 'GET search': {
      const q = String(r.query.get('q') ?? '').trim().slice(0, 60)
      const l = r.query.get('lang') as Lang | null
      return q ? await weather.search(q, l && LANGS.includes(l) ? l : getLang()) : []
    }
    case 'PUT place': {
      if (!('place' in b)) throw bad(t('这个地点不对，重新搜一下城市名吧'))
      return await weather.setPlace(cleanPlace(b.place))
    }
    case 'POST locate': {
      const p = await weather.locate() // only here: the user pressed 「定位我」
      return await weather.setPlace(p)
    }
    case 'POST refresh':
      return await weather.refresh(true)
  }
  return undefined
}
