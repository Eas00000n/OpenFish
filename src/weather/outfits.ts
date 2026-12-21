// What she wears: the outfit catalog, the temperature bands, the season rule (SPEC4 §5). Pure: no node imports.
import type { Lang, Outfit, WeatherNow } from '../types.ts'
import { tFor, tk } from '../i18n/index.ts'

/** Names are zh-CN keys (tFor(lang, name)); bands are the daily feels-like, rounded to whole degrees. */
export const OUTFITS: Outfit[] = [
  // 大肥鱼: room art per outfit; 'whalehood' (hood up, coldest days) is drawn with the snowcape art
  { id: 'whalehood', name: tk('鲸鱼帽斗篷'), emoji: '🐳', for: 'whale', maxC: 3, art: 'snowcape', avatar: '/art/avatars/classic.webp' },
  { id: 'snowcape', name: tk('鲸鱼斗篷'), emoji: '❄️', for: 'whale', minC: 4, maxC: 12, art: 'snowcape', avatar: '/art/avatars/shy.webp' },
  { id: 'tophat', name: tk('小礼帽洋装'), emoji: '🎩', for: 'whale', minC: 13, maxC: 22, art: 'tophat', avatar: '/art/avatars/smug.webp' },
  { id: 'summer', name: tk('夏天的白裙子'), emoji: '👒', for: 'whale', minC: 23, art: 'summer', avatar: '/art/avatars/summer.webp' },
  { id: 'hoodie', name: tk('灰色卫衣'), emoji: '🎧', for: 'whale', art: 'hoodie', avatar: '/art/avatars/gamer.webp' },
  { id: 'cardigan', name: tk('针织开衫'), emoji: '📖', for: 'whale', art: 'cardigan', avatar: '/art/avatars/reading.webp' },
  { id: 'scarf', name: tk('白大衣和红围巾'), emoji: '🧣', for: 'whale', art: 'scarf', avatar: '/art/avatars/scarf.webp' },
  // 哈基米: room art with starry outfit
  { id: 'starry_winter', name: tk('星夜毛绒斗篷'), emoji: '❄️', for: 'hakimi', maxC: 12, art: 'starry', avatar: '/art/hakimi/avatars/classic.webp' },
  { id: 'starry', name: tk('星空猫娘裙'), emoji: '✨', for: 'hakimi', minC: 13, maxC: 22, art: 'starry', avatar: '/art/hakimi/avatars/smug.webp' },
  { id: 'starry_summer', name: tk('星光夏裙'), emoji: '🌟', for: 'hakimi', minC: 23, art: 'starry', avatar: '/art/hakimi/avatars/summer.webp' },
  { id: 'starry_hoodie', name: tk('紫星连帽卫衣'), emoji: '🎧', for: 'hakimi', art: 'starry', avatar: '/art/hakimi/avatars/gamer.webp' },
  { id: 'starry_cardigan', name: tk('淡紫针织开衫'), emoji: '📖', for: 'hakimi', art: 'starry', avatar: '/art/hakimi/avatars/reading.webp' },
  { id: 'starry_scarf', name: tk('星夜围巾大衣'), emoji: '🧣', for: 'hakimi', art: 'starry', avatar: '/art/hakimi/avatars/scarf.webp' },
  // every other creature: words and an emoji only
  { id: 'down', name: tk('羽绒服'), emoji: '🧥', for: 'any', maxC: 3 },
  { id: 'sweater', name: tk('毛衣和围巾'), emoji: '🧣', for: 'any', minC: 4, maxC: 11 },
  { id: 'hoodie', name: tk('卫衣'), emoji: '👚', for: 'any', minC: 12, maxC: 18 },
  { id: 'shirt', name: tk('长袖衬衫'), emoji: '👔', for: 'any', minC: 19, maxC: 24 },
  { id: 'tee', name: tk('T 恤短裤'), emoji: '👕', for: 'any', minC: 25 },
  { id: 'dress', name: tk('连衣裙'), emoji: '👗', for: 'any' },
  { id: 'raincoat', name: tk('雨衣'), emoji: '☔', for: 'any' },
]

export type Kind = 'whale' | 'hakimi' | 'any'

/** Room art present when nothing says otherwise (an install without art/live/index.json): the site's two outfits. */
export const DEFAULT_ART = ['snowcape', 'tophat']

/** The outfits this pet can wear. whale: only those whose room art exists (the window scene is the test); hakimi: starry outfits. */
export function outfitsFor(kind: Kind, art: Iterable<string> | null): Outfit[] {
  if (kind === 'hakimi') {
    const have = new Set(art ?? ['starry'])
    return OUTFITS.filter((o) => o.for === 'hakimi' && (!o.art || o.art === 'starry' || have.has(o.art)))
  }
  const have = new Set(art ?? DEFAULT_ART)
  return OUTFITS.filter((o) => o.for === kind && (kind !== 'whale' || (o.art && have.has(o.art))))
}

/** Art ids from art/live/index.json ({keys: ['window-snowcape', ...], outfits?: [...]}): outfits that have a window scene. */
export function artFromIndex(index: unknown): string[] | null {
  if (!index || typeof index !== 'object') return null
  const keys = (index as { keys?: unknown }).keys
  const flat = (index as { flat?: unknown }).flat
  const all = [...(Array.isArray(keys) ? keys : []), ...(Array.isArray(flat) ? flat : [])].filter((k): k is string => typeof k === 'string')
  if (!all.length) return null
  return [...new Set(all.filter((k) => k.startsWith('window-')).map((k) => k.slice('window-'.length)))]
}

/** The outfit for a daily feels-like temperature: the band that holds it, else the nearest band that is available. */
export function forTemp(list: Outfit[], feelsC: number): Outfit {
  const t = Math.round(feelsC)
  const banded = list.filter((o) => o.minC !== undefined || o.maxC !== undefined)
  const dist = (o: Outfit) => (o.minC !== undefined && t < o.minC ? o.minC - t : o.maxC !== undefined && t > o.maxC ? t - o.maxC : 0)
  let best = banded[0] ?? list[0]
  for (const o of banded) if (dist(o) < dist(best)) best = o
  return best
}

/** Daily feels-like: the middle of today's feels-like range. */
export const dailyFeels = (w: WeatherNow) => (w.todayFeelsMaxC + w.todayFeelsMinC) / 2

// north: Jan..Dec (°C, a typical day); south of the equator six months later
const SEASON = [2, 2, 9, 15, 20, 25, 28, 28, 24, 17, 9, 2]
/** No forecast (offline or no place): a typical temperature for the month and hemisphere. */
export function seasonTemp(ts: number, lat?: number): number {
  const m = new Date(ts).getMonth()
  return SEASON[lat !== undefined && lat < 0 ? (m + 6) % 12 : m]
}

/** '≤3°C', '4–12°C', '≥23°C'; '' for wardrobe-only outfits. */
export function bandText(o: Outfit): string {
  if (o.minC === undefined && o.maxC === undefined) return ''
  if (o.minC === undefined) return `≤${o.maxC}°C`
  if (o.maxC === undefined) return `≥${o.minC}°C`
  return `${o.minC}–${o.maxC}°C`
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{Extended_Pictographic}‍️'"「」“”。.,，!！?？]/gu, '')

/** An outfit by id or by its name in any supported language; also a part of a name when only one outfit has it. */
export function findOutfit(list: Outfit[], query: string): Outfit | undefined {
  const q = norm(String(query ?? ''))
  if (!q) return undefined
  const names = (o: Outfit) => [o.id, o.name, tFor('zh-TW', o.name), tFor('en', o.name), tFor('ja', o.name)].map(norm)
  const exact = list.find((o) => names(o).includes(q))
  if (exact) return exact
  const part = list.filter((o) => names(o).some((n) => n.includes(q) || (q.length >= 2 && q.includes(n))))
  if (part.length === 1) return part[0]
  // 「斗篷」 fits both capes: the shortest name that contains it (the plain one)
  const inName = part.filter((o) => names(o).some((n) => n.includes(q)))
  if (inName.length) return inName.sort((a, b) => a.name.length - b.name.length)[0]
  return part[0]
}

export const outfitName = (lang: Lang, o: Outfit) => tFor(lang, o.name)
