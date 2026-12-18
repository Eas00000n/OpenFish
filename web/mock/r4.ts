// Dev-only, round 4 (SPEC4): her body, feeding and gifts, pokes, sleep times, weather and the wardrobe, in the contract's shapes.
// The numbers live in each pet's own status object (energy, fullness, hunger = 100 - fullness, affection = closeness, outfit).
//   MOCK_ASLEEP=1   every pet starts asleep          MOCK_OUTFIT=<id>   she wears that (else it changes with every scene)
//   MOCK_OFFLINE=1  weather: no forecast, stale       MOCK_PLACE=0       no place chosen yet (default: Shanghai)
//   POST /api/mock/set {pet?, asleep?, fullness?, energy?, closeness?, activity?, outfit?}   checks move her around with it
import type { IncomingMessage, ServerResponse } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import type {
  AppEvent, Body, BodyBand, CareEvent, CareItem, CareKind, CareOutcome, CareRef, ChatMessage, Lang, OnboardingQuestion, Outfit, OutfitNow, Place, PetProfile, PetStatus,
  SleepPatch, SleepSettings, WardrobeState, WeatherCond, WeatherInfo, WeatherNow, WireEvent,
} from '../../src/types.ts'

export interface R4Pet { profile: PetProfile | null; status: PetStatus; messages: ChatMessage[]; lang: Lang }
export interface R4Ctx {
  emit(e: AppEvent | WireEvent): void
  json(res: ServerResponse, data: unknown, code?: number): void
  fail(res: ServerResponse, code: number, error: string): void
  read(): Promise<any>
  pet(id: string): R4Pet | null
  petIds(): string[]
  pets(): void // emit the 'pets' list again (avatar or status changed)
}

const now = () => Date.now()
let n = 0
const uid = (p: string) => p + (++n).toString(36) + Math.random().toString(36).slice(2, 6)
const clamp = (v: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Math.round(v)))
type I18n = typeof import('../../src/i18n/index.ts')
let I: I18n | null = null
const i18n = async () => (I ??= await import('../../src/i18n/index.ts'))
const her = (p: R4Pet, zh: string) => I ? I.tFor(p.lang, zh) : zh
const later = (ms: number, f: () => void) => { setTimeout(f, ms) }
const dayKey = (t = now()) => { const d = new Date(t - 5 * 3600_000); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` }

// ---------- bands (same edges as src/life/bands.ts) ----------
const EDGES = { fullness: [16, 31, 70, 92], energy: [13, 26, 60, 85], closeness: [25, 45, 65, 85] } as const
const band = (k: keyof typeof EDGES, v: number): BodyBand => { const e = EDGES[k]; return v >= e[3] ? 'very_high' : v >= e[2] ? 'high' : v >= e[1] ? 'mid' : v >= e[0] ? 'low' : 'very_low' }

// ---------- the menu (SPEC4 §2) ----------
type Base = { id: string; kind: CareKind; name: string; emoji: string; love: CareItem['love']; fullness: number; energy: number }
const MENU: Base[] = [
  { id: 'rice', kind: 'food', name: '大白饭', emoji: '🍚', love: 1, fullness: 25, energy: 0 },
  { id: 'egg', kind: 'food', name: '溏心蛋', emoji: '🥚', love: 1, fullness: 12, energy: 0 },
  { id: 'yam', kind: 'food', name: '烤红薯', emoji: '🍠', love: 1, fullness: 18, energy: 0 },
  { id: 'cookie', kind: 'food', name: '黄油曲奇', emoji: '🍪', love: 1, fullness: 8, energy: 0 },
  { id: 'chestnut', kind: 'food', name: '糖炒栗子', emoji: '🌰', love: 0, fullness: 10, energy: 0 },
  { id: 'coriander', kind: 'food', name: '香菜', emoji: '🌿', love: -1, fullness: 3, energy: 0 },
  { id: 'melon', kind: 'food', name: '苦瓜', emoji: '🥒', love: -1, fullness: 6, energy: 0 },
  { id: 'milk', kind: 'drink', name: '草莓牛奶', emoji: '🥛', love: 1, fullness: 8, energy: 5 },
  { id: 'cola', kind: 'drink', name: '可乐', emoji: '🥤', love: 1, fullness: 3, energy: 12 },
  { id: 'coffee', kind: 'drink', name: '咖啡', emoji: '☕', love: 0, fullness: 2, energy: 20 },
  { id: 'monster', kind: 'drink', name: '魔爪', emoji: '🥫', love: 0, fullness: 2, energy: 40 },
  ...([['token', 'Token', '🪙'], ['sticker', '鲸鱼贴纸', '🐋'], ['pen', '钢笔', '🖋️'], ['game', '游戏卡带', '🎮'], ['tape', '磁带', '📼'],
    ['cat', '猫咪玩偶', '🧸'], ['flower', '一束花', '💐'], ['clock', '闹钟', '⏰']] as const).map(([id, name, emoji]) => ({ id, kind: 'gift' as const, name, emoji, love: 1 as const, fullness: 0, energy: 0 })),
]
// what each pet likes: the whale loves rice and won't eat coriander or bitter melon; the others love something not on the menu
const TASTE: Record<string, { fav: string; favName?: string; favEmoji?: string; likes: string[]; dislikes: string[] }> = {
  whale: { fav: 'rice', likes: ['cookie', 'yam'], dislikes: ['coriander', 'melon'] },
  other: { fav: 'fav', favName: '小鱼干', favEmoji: '🐟', likes: ['egg'], dislikes: ['coffee', 'melon'] },
}

// ---------- outfits (SPEC4 §5) ----------
const OUTFITS: Outfit[] = [
  { id: 'whalehood', name: '鲸鱼帽斗篷', emoji: '🐳', for: 'whale', maxC: 3, art: 'snowcape', avatar: '/art/avatars/classic.webp' },
  { id: 'snowcape', name: '鲸鱼斗篷', emoji: '❄️', for: 'whale', minC: 4, maxC: 12, art: 'snowcape', avatar: '/art/avatars/shy.webp' },
  { id: 'tophat', name: '小礼帽洋装', emoji: '🎩', for: 'whale', minC: 13, maxC: 22, art: 'tophat', avatar: '/art/avatars/smug.webp' },
  { id: 'summer', name: '夏天的白裙子', emoji: '👒', for: 'whale', minC: 23, art: 'summer', avatar: '/art/avatars/summer.webp' },
  { id: 'hoodie', name: '灰色卫衣', emoji: '🎧', for: 'whale', art: 'hoodie', avatar: '/art/avatars/gamer.webp' },
  { id: 'cardigan', name: '针织开衫', emoji: '📖', for: 'whale', art: 'cardigan', avatar: '/art/avatars/reading.webp' },
  { id: 'scarf', name: '白大衣和红围巾', emoji: '🧣', for: 'whale', art: 'scarf', avatar: '/art/avatars/scarf.webp' },
  { id: 'down', name: '羽绒服', emoji: '🧥', for: 'any', maxC: 3 },
  { id: 'sweater', name: '毛衣和围巾', emoji: '🧣', for: 'any', minC: 4, maxC: 11 },
  { id: 'hoodie', name: '卫衣', emoji: '👚', for: 'any', minC: 12, maxC: 18 },
  { id: 'shirt', name: '长袖衬衫', emoji: '👔', for: 'any', minC: 19, maxC: 24 },
  { id: 'tee', name: 'T 恤短裤', emoji: '👕', for: 'any', minC: 25 },
  { id: 'dress', name: '连衣裙', emoji: '👗', for: 'any' },
  { id: 'raincoat', name: '雨衣', emoji: '☔', for: 'any' },
]
/** Outfit art the room has (web/public/art/live/index.json from package F; before it lands, the flat scenes have these two). */
function artIds(): string[] {
  const f = new URL('../public/art/live/index.json', import.meta.url)
  try {
    if (existsSync(f)) {
      const ix = JSON.parse(readFileSync(f, 'utf8')) as { keys?: string[]; outfits?: string[] }
      const have = new Set((ix.keys ?? []).filter(k => k.startsWith('window-')).map(k => k.slice(7)))
      for (const o of ix.outfits ?? []) if ((ix.keys ?? []).length === 0) have.add(o)
      if (have.size) return [...have]
    }
  } catch { /* not there yet */ }
  return ['snowcape', 'tophat']
}
const outfitsFor = (whale: boolean) => {
  if (!whale) return OUTFITS.filter(o => o.for === 'any')
  const art = new Set(artIds())
  return OUTFITS.filter(o => o.for === 'whale' && art.has(o.art!))
}
const bandText = (o: Outfit) => o.minC === undefined && o.maxC === undefined ? undefined : o.minC === undefined ? `≤${o.maxC}°C` : o.maxC === undefined ? `≥${o.minC}°C` : `${o.minC}–${o.maxC}°C`

// ---------- weather (shared by every pet) ----------
const CITIES: { zh: string; en: string; adminZh: string; adminEn: string; countryZh: string; countryEn: string; lat: number; lon: number; tz: string; w: [number, number, number, WeatherCond, number] }[] = [
  { zh: '上海', en: 'Shanghai', adminZh: '上海市', adminEn: 'Shanghai', countryZh: '中国', countryEn: 'China', lat: 31.22, lon: 121.46, tz: 'Asia/Shanghai', w: [8, 5, 10, 'rain', 61] },
  { zh: '哈尔滨', en: 'Harbin', adminZh: '黑龙江省', adminEn: 'Heilongjiang', countryZh: '中国', countryEn: 'China', lat: 45.75, lon: 126.65, tz: 'Asia/Shanghai', w: [-14, -20, -9, 'snow', 73] },
  { zh: '广州', en: 'Guangzhou', adminZh: '广东省', adminEn: 'Guangdong', countryZh: '中国', countryEn: 'China', lat: 23.13, lon: 113.26, tz: 'Asia/Shanghai', w: [21, 21, 25, 'cloudy', 3] },
]
const offline = process.env.MOCK_OFFLINE === '1'
let place: Place | null = process.env.MOCK_PLACE === '0' ? null : { name: '上海', admin: '上海市', country: '中国', lat: 31.22, lon: 121.46, tz: 'Asia/Shanghai', source: 'search' }
let lastNow: WeatherNow | null = null
function forecast(p: Place | null): WeatherNow | null {
  if (!p) return null
  const c = CITIES.find(x => Math.abs(x.lat - p.lat) < .2 && Math.abs(x.lon - p.lon) < .2) ?? CITIES[0]
  const [temp, min, max, cond, code] = c.w
  const h = new Date().getHours()
  return { at: now(), tempC: temp, feelsC: temp - 3, cond, code, isDay: h >= 6 && h < 18, todayMaxC: max, todayMinC: min, todayFeelsMaxC: max - 2, todayFeelsMinC: min - 3, todayCond: cond, source: 'open-meteo' }
}
function weather(): WeatherInfo {
  if (offline) return { place, now: lastNow, stale: true, error: place ? '连不上天气服务，过一会儿会再试' : undefined }
  if (place && !lastNow) lastNow = forecast(place)
  return { place, now: place ? lastNow : null, stale: false }
}
/** Daily feels-like, or the month's normal when there is no forecast. */
function feels(): { c: number; by: 'weather' | 'season' } {
  const w = weather().now
  if (w && !offline) return { c: (w.todayFeelsMaxC + w.todayFeelsMinC) / 2, by: 'weather' }
  const NORTH = [2, 2, 9, 15, 20, 25, 28, 28, 24, 17, 9, 2]
  const m = new Date().getMonth()
  return { c: place && place.lat < 0 ? NORTH[(m + 6) % 12] : NORTH[m], by: 'season' }
}

// ---------- per pet ----------
interface PetR4 {
  gifts: Record<string, number>; giftTimes: number[]; giftCloseToday: [string, number]; foodCloseToday: [string, number]
  hour: { at: number; fullness: number; energy: number }[]
  pinned?: string; wear?: { id: string; day: string; by: 'chat' | 'user' }; avatarFollows: boolean; cycle: number; lastAvatar?: string
  sleep: SleepSettings; pokes: number; init?: boolean
}
const per = new Map<string, PetR4>()
const isWhale = (p: R4Pet) => !p.profile || p.profile.species === 'dafeifish' || p.profile.species === '大肥鱼'
function st(id: string): PetR4 {
  let s = per.get(id)
  if (!s) {
    s = { gifts: {}, giftTimes: [], giftCloseToday: ['', 0], foodCloseToday: ['', 0], hour: [], avatarFollows: true, cycle: 0, pokes: 0,
      sleep: { bed: '23:30', wake: '08:00', nap: true, exact: false, source: 'hatch' } }
    if (id !== 'main') s.sleep = { ...s.sleep, bed: '22:45', wake: '07:15' }
    per.set(id, s)
  }
  return s
}

function current(id: string, p: R4Pet): OutfitNow {
  const s = st(id), whale = isWhale(p), list = outfitsFor(whale), day = dayKey()
  let o: Outfit | undefined, by: OutfitNow['by']
  if (s.pinned && (o = list.find(x => x.id === s.pinned))) by = 'pinned'
  else if (s.wear && s.wear.day === day && (o = list.find(x => x.id === s.wear!.id))) by = s.wear.by
  else {
    const fixed = process.env.MOCK_OUTFIT
    if (fixed && (o = list.find(x => x.id === fixed))) by = 'weather'
    else if (!fixed) {
      // the mock walks through her clothes, one per scene, so the stage shows them all
      const banded = list.filter(x => x.minC !== undefined || x.maxC !== undefined)
      const f = feels()
      const fit = banded.find(x => (x.minC ?? -99) <= f.c && f.c <= (x.maxC ?? 99)) ?? banded[0] ?? list[0]
      o = s.cycle ? banded[(banded.indexOf(fit) + s.cycle) % banded.length] : fit
      by = f.by
    }
    o ??= list[0]; by ??= 'weather'
  }
  return { id: o.id, name: o.name, emoji: o.emoji, art: o.art, avatar: o.avatar, by: by!, since: now(), day }
}

/** Puts her body numbers and outfit into her status (the one object the mock keeps for her). */
export function sync(id: string, p: R4Pet | null) {
  if (!p) return
  const s = p.status, x = st(id)
  if (!x.init) { x.init = true; if (process.env.MOCK_ASLEEP === '1') Object.assign(s, { asleep: true, activity: 'sleep', text: '' }) }
  s.fullness ??= clamp(100 - (s.hunger ?? 40))
  s.fullness = clamp(s.fullness); s.energy = clamp(s.energy); s.affection = clamp(s.affection)
  s.hunger = 100 - s.fullness
  const o = current(id, p)
  if (!s.outfit || s.outfit.id !== o.id || s.outfit.by !== o.by) s.outfit = { ...o, name: her(p, o.name) }
}
const bodyOf = (p: R4Pet): Body => {
  const b = { energy: clamp(p.status.energy), fullness: clamp(p.status.fullness ?? 100 - p.status.hunger), closeness: clamp(p.status.affection) }
  return { ...b, bands: { energy: band('energy', b.energy), fullness: band('fullness', b.fullness), closeness: band('closeness', b.closeness) } }
}
const tag = (id: string) => (id === 'main' ? {} : { petId: id })
function emitStatus(ctx: R4Ctx, id: string, p: R4Pet) {
  sync(id, p)
  ctx.emit({ type: 'status', status: { ...p.status }, ...tag(id) } as WireEvent)
  ctx.pets()
}
async function wardrobeState(id: string, p: R4Pet, lang: Lang | null = null): Promise<WardrobeState> {
  const { t: ui, tFor } = await i18n()
  const t = (zh: string) => lang ? tFor(lang, zh) : ui(zh)
  sync(id, p)
  const s = st(id), whale = isWhale(p)
  return {
    mode: s.pinned ? 'pinned' : 'weather', pinned: s.pinned, current: p.status.outfit ?? current(id, p),
    choices: outfitsFor(whale).map(o => ({ id: o.id, name: t(o.name), emoji: o.emoji, art: o.art, avatar: o.avatar, band: bandText(o) })),
    avatarFollows: whale && s.avatarFollows,
  }
}
/** Her clothes changed: the avatar follows (whale), then wardrobe + status go out. */
async function clothesChanged(ctx: R4Ctx, id: string, p: R4Pet) {
  const s = st(id)
  sync(id, p)
  const o = current(id, p)
  p.status.outfit = { ...o, name: her(p, o.name) }
  if (isWhale(p) && s.avatarFollows && o.avatar && p.profile && p.profile.avatar !== o.avatar) { p.profile.avatar = o.avatar; s.lastAvatar = o.avatar }
  const w = await wardrobeState(id, p) // names in the page language, like the real server's
  ctx.emit({ type: 'wardrobe', wardrobe: w, ...tag(id) } as WireEvent)
  emitStatus(ctx, id, p)
}
/** The scene tick of api.ts: with MOCK_OUTFIT unset she changes clothes now and then. */
export function tick(ctx: R4Ctx) {
  for (const id of ctx.petIds()) {
    const p = ctx.pet(id)
    if (!p?.profile) continue
    sync(id, p)
    if (!process.env.MOCK_OUTFIT && !st(id).pinned) { st(id).cycle++; void clothesChanged(ctx, id, p) }
  }
}
/** The user picked another avatar: it no longer follows her clothes. */
export function avatarPicked(id: string) { st(id).avatarFollows = false }

// ---------- the menu for one pet ----------
/** Names in every language from package A's real menu (src/life/feed.ts), when it is there. */
type FeedMod = { MENU: { id: string; name: Record<Lang, string> }[] }
let feedMod: Promise<FeedMod | null> | null = null
const feed = () => (feedMod ??= import('../../src/life/feed.ts').then(m => m as unknown as FeedMod).catch(() => null))
async function nameIn(lang: Lang | null, id: string, zh: string) {
  const f = await feed(), { t, tFor } = await i18n()
  return f?.MENU.find(x => x.id === id)?.name[lang ?? (await i18n()).getLang()] ?? (lang ? tFor(lang, zh) : t(zh))
}
async function menu(p: R4Pet, lang: Lang | null = null): Promise<CareItem[]> {
  const { t, tFor } = await i18n()
  const taste = TASTE[isWhale(p) ? 'whale' : 'other']
  const counts = st(idOf(p)).gifts
  const out: CareItem[] = []
  if (taste.fav === 'fav') out.push({ id: 'fav', kind: 'food', name: lang ? tFor(lang, taste.favName!) : t(taste.favName!), emoji: taste.favEmoji ?? '🍱', love: 2, fullness: 35, energy: 0 })
  for (const b of MENU) {
    let love = b.love
    if (b.kind !== 'gift') {
      if (b.id === taste.fav) love = 2
      else if (taste.likes.includes(b.id)) love = Math.max(1, love) as CareItem['love']
      if (taste.dislikes.includes(b.id)) love = -1
    }
    const k = love === 2 ? 1.4 : love === 0 ? .8 : 1
    out.push({ id: b.id, kind: b.kind, name: await nameIn(lang, b.id, b.name), emoji: b.emoji, icon: `/art/care/${b.id}.svg`, love, fullness: Math.round(b.fullness * k), energy: b.energy,
      ...(b.kind === 'gift' ? { count: counts[b.id] ?? 0 } : {}) })
  }
  return out
}
const idOfMap = new WeakMap<R4Pet, string>()
const idOf = (p: R4Pet) => idOfMap.get(p) ?? 'main'

/** Hand her something. Returns the event (already emitted). */
async function care(ctx: R4Ctx, id: string, p: R4Pet, r: { kind: CareKind; item: string; from: 'room' | 'chat' | 'model'; clientId?: string; what?: string; fullness?: number; energy?: number }): Promise<CareEvent> {
  const { t, tFor } = await i18n()
  sync(id, p)
  const s = st(id), list = await menu(p), day = dayKey()
  const it: CareItem = r.item === 'other'
    ? { id: 'other', kind: r.kind, name: r.what ?? '?', emoji: r.kind === 'drink' ? '🥤' : '🍱', love: 1, fullness: r.fullness ?? 10, energy: r.energy ?? 0 }
    : list.find(x => x.id === r.item && x.kind === r.kind) ?? (() => { throw Object.assign(new Error(t('没有这样东西')), { status: 400 }) })()
  const before = bodyOf(p)
  const delta: CareEvent['delta'] = {}
  s.hour = s.hour.filter(h => now() - h.at < 3600_000)
  const hourF = s.hour.reduce((a, h) => a + h.fullness, 0), hourE = s.hour.reduce((a, h) => a + h.energy, 0)
  let outcome: CareOutcome, many = false
  if (it.kind === 'gift') {
    if (p.status.asleep) outcome = it.id === 'clock' ? 'declined' : 'asleep'
    else if (it.id === 'clock') outcome = 'declined'
    else outcome = 'kept'
    if (outcome !== 'declined') {
      s.giftTimes = s.giftTimes.filter(x => now() - x < 30_000); s.giftTimes.push(now())
      if (!p.status.asleep && s.giftTimes.length >= 6) { many = true; s.giftTimes = [] }
      const first = !s.gifts[it.id]
      s.gifts[it.id] = (s.gifts[it.id] ?? 0) + 1
      if (s.giftCloseToday[0] !== day) s.giftCloseToday = [day, 0]
      const add = Math.min(first ? 3 : 1, 8 - s.giftCloseToday[1])
      if (add > 0) { s.giftCloseToday[1] += add; p.status.affection = clamp(p.status.affection + add); delta.closeness = add }
    }
  } else if (p.status.asleep && r.from !== 'model') outcome = 'asleep'
  else if (it.love < 0) outcome = 'dislike'
  else if ((it.kind === 'food' && it.fullness > 3 && before.fullness >= 92) || (it.kind === 'drink' && before.energy >= 95)) outcome = 'full'
  else if (hourF + it.fullness > 70 || hourE + it.energy > 60) outcome = 'declined'
  else {
    outcome = it.kind === 'drink' ? 'drank' : 'ate'
    const f = clamp(before.fullness + it.fullness) - before.fullness, e = clamp(before.energy + it.energy) - before.energy
    p.status.fullness = before.fullness + f; p.status.energy = before.energy + e
    if (f) delta.fullness = f
    if (e) delta.energy = e
    s.hour.push({ at: now(), fullness: f, energy: e })
    if (it.love === 2) {
      if (s.foodCloseToday[0] !== day) s.foodCloseToday = [day, 0]
      if (s.foodCloseToday[1] < 3) { s.foodCloseToday[1]++; p.status.affection = clamp(p.status.affection + 1); delta.closeness = 1 }
    }
  }
  sync(id, p)
  const ev: CareEvent = { id: uid('care'), ts: now(), kind: it.kind, item: it.id, name: it.name, emoji: it.emoji, icon: it.icon, from: r.from, outcome, delta, body: bodyOf(p), love: it.love, ...(many ? { many } : {}) }
  // a chat turn: from the chat always, from the room only for a gift she is awake for
  if (r.from === 'chat' || (r.from === 'room' && it.kind === 'gift' && outcome !== 'asleep')) {
    const ref: CareRef = { kind: it.kind, item: it.id, name: await nameIn(p.lang, it.id, MENU.find(x => x.id === it.id)?.name ?? it.name), emoji: it.emoji, icon: it.icon, outcome, delta: { ...delta } }
    const u = p.profile?.userName && p.profile.userName !== '你' ? p.profile.userName : tFor(p.lang, '你')
    const text = it.kind === 'gift' ? tFor(p.lang, '（{U}送了你：{what}）', { U: u, what: ref.name + ref.emoji }) : tFor(p.lang, '（{U}递给你：{what}）', { U: u, what: ref.name + ref.emoji })
    const m: ChatMessage = { id: uid('m'), role: 'user', text, images: [], ts: now(), turnId: uid('t'), clientId: r.clientId, care: ref }
    p.messages.push(m)
    ctx.emit({ type: 'message', message: m, ...tag(id) } as WireEvent)
    ev.messageId = m.id
    const say = outcome === 'ate' || outcome === 'drank' ? (it.love === 2 ? '哇！我最爱这个' : '谢谢，好吃') : outcome === 'kept' ? (many ? '够了够了，拆不过来了' : '送我的？我收下啦')
      : outcome === 'full' ? '吃不下了，真的' : outcome === 'dislike' ? '这个我不吃，拿走拿走' : outcome === 'declined' ? '这个不要' : '（她睡着了）'
    later(700, () => ctx.emit({ type: 'typing', active: true, ...tag(id) } as WireEvent))
    later(1000, () => {
      const rep: ChatMessage = { id: uid('m'), role: 'pet', text: say, images: [], ts: now(), turnId: m.turnId }
      p.messages.push(rep)
      ctx.emit({ type: 'typing', active: false, ...tag(id) } as WireEvent)
      ctx.emit({ type: 'message', message: rep, ...tag(id) } as WireEvent)
    })
  }
  ctx.emit({ type: 'care', care: ev, ...tag(id) } as WireEvent)
  emitStatus(ctx, id, p)
  return ev
}

/** The mock model's eat_or_drink: 「给你一碗大白饭」「请你喝魔爪」 in the chat. */
let bound: R4Ctx | null = null
/** api.ts hands over its context once, so hub.ts can call onUserText without one. */
export const bindR4 = (ctx: R4Ctx) => { bound = ctx }
export function onUserText(id: string, text: string) {
  const ctx = bound
  const p = ctx?.pet(id)
  if (!ctx) return
  if (!p || p.status.asleep) return
  const drink = /喝|魔爪|咖啡|可乐|drink|coffee|monster/i.test(text)
  if (!/给你|请你|吃吧|喝吧|魔爪|have some|for you/i.test(text)) return
  const what = (text.match(/(?:给你|请你喝|请你吃)(?:一[碗杯块个罐])?(.{1,8})/)?.[1] ?? (drink ? '饮料' : '吃的')).replace(/[，。！!?？]+$/, '')
  later(1800, () => { void care(ctx, id, p, { kind: drink ? 'drink' : 'food', item: 'other', from: 'model', what, fullness: drink ? 2 : 20, energy: /魔爪|monster/i.test(text) ? 40 : drink ? 15 : 0 }) })
}

// ---------- sleep (override 1: any time to the minute, the night 3 to 16 h) ----------
const toMin = (s: unknown) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? '')); if (!m || +m[1] > 23 || +m[2] > 59) return null; return +m[1] * 60 + +m[2] }
async function setSleep(id: string, b: SleepPatch): Promise<SleepSettings> {
  const { t } = await i18n()
  const s = st(id)
  if (b.reset) { s.sleep = { bed: id === 'main' ? '23:30' : '22:45', wake: id === 'main' ? '08:00' : '07:15', nap: s.sleep.nap, exact: false, source: 'hatch' }; return s.sleep }
  if (b.clearTonight) { delete s.sleep.tonight; return s.sleep }
  const bed = b.bed ?? (b.scope === 'tonight' ? s.sleep.tonight?.bed ?? s.sleep.bed : s.sleep.bed), wake = b.wake ?? (b.scope === 'tonight' ? s.sleep.tonight?.wake ?? s.sleep.wake : s.sleep.wake)
  const bm = toMin(bed), wm = toMin(wake)
  if (bm === null || wm === null) throw Object.assign(new Error(t('时间要写成 23:30 这样')), { status: 400 })
  const night = (wm - bm + 1440) % 1440
  if (night < 180 || night > 960) throw Object.assign(new Error(t('一晚要睡 3 到 16 个小时')), { status: 400 })
  if (b.scope === 'tonight') s.sleep.tonight = { day: dayKey(), bed: b.bed, wake: b.wake, by: b.by ?? 'user' }
  else s.sleep = { ...s.sleep, bed, wake, exact: true, source: b.by ?? 'user' }
  if (typeof b.nap === 'boolean') s.sleep.nap = b.nap
  return s.sleep
}

// ---------- Q7 (B's questions.ts may not have the 16 choices yet) ----------
const FOODS: [string, string, string][] = [['rice', '大白饭', '🍚'], ['hotpot', '火锅', '🍲'], ['dumpling', '饺子', '🥟'], ['ramen', '拉面', '🍜'], ['chicken', '炸鸡', '🍗'],
  ['yam', '烤红薯', '🍠'], ['sushi', '寿司', '🍣'], ['malatang', '麻辣烫', '🌶️'], ['crayfish', '小龙虾', '🦞'], ['tomatoegg', '番茄炒蛋', '🍅'], ['burger', '汉堡', '🍔'],
  ['cake', '草莓蛋糕', '🍰'], ['milktea', '奶茶', '🧋'], ['watermelon', '西瓜', '🍉'], ['chocolate', '巧克力', '🍫'], ['jianbing', '煎饼果子', '🫓']]
export async function patchQuestions(qs: OnboardingQuestion[]): Promise<OnboardingQuestion[]> {
  const i = qs.findIndex(q => q.id === 'food')
  if (i < 0 || qs[i].type === 'single') return qs
  const { t } = await i18n()
  const out = [...qs]
  out[i] = { ...qs[i], type: 'single', optional: true, options: [...FOODS.map(([value, label, emoji]) => ({ value, label: t(label), emoji })), { value: 'custom', label: t('自己写'), emoji: '✍️' }] }
  return out
}

// ---------- HTTP ----------
/** Round-4 routes. pid: the ?pet= of the request ('main' without one). false: not ours. */
export async function r4Handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx: R4Ctx): Promise<boolean> {
  const p = url.pathname, m = req.method
  if (!/^\/api\/(life\/(body|care|poke|sleep)|weather|wardrobe|mock\/set)(\/|$)/.test(p)) return false
  const { t, getLang } = await i18n()
  const pid = url.searchParams.get('pet') || 'main'
  const ql = url.searchParams.get('lang'), qLang = ql === 'en' || ql === 'zh-TW' || ql === 'zh-CN' ? ql as Lang : null // names in the page's language
  const pet = ctx.pet(pid)
  for (const id of ctx.petIds()) { const x = ctx.pet(id); if (x) idOfMap.set(x, id) }
  const ok = (d: unknown) => (ctx.json(res, d), true)
  const bad = (e: unknown) => (ctx.fail(res, (e as { status?: number }).status ?? 500, (e as Error).message), true)

  // weather is shared: no ?pet=
  if (p === '/api/weather' && m === 'GET') return ok(weather())
  if (p === '/api/weather/search') {
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
    await new Promise(r => setTimeout(r, 250))
    if (!q) return ok([])
    const zh = getLang() !== 'en'
    const all = CITIES.map(c => ({ name: zh ? c.zh : c.en, admin: zh ? c.adminZh : c.adminEn, country: zh ? c.countryZh : c.countryEn, lat: c.lat, lon: c.lon, tz: c.tz, source: 'search' as const }))
    const hit = (c: typeof CITIES[number]) => c.zh.includes(q) || c.en.toLowerCase().includes(q)
    return ok([...all.filter((_, i) => hit(CITIES[i])), ...all.filter((_, i) => !hit(CITIES[i]))])
  }
  const placeChanged = async () => {
    lastNow = offline ? null : forecast(place)
    const w = weather()
    ctx.emit({ type: 'weather', weather: w } as WireEvent)
    for (const id of ctx.petIds()) { const x = ctx.pet(id); if (x?.profile) { st(id).cycle = 0; await clothesChanged(ctx, id, x) } }
    return w
  }
  if (p === '/api/weather/place' && m === 'PUT') {
    const b = await ctx.read()
    const pl = b.place
    if (pl !== null && (typeof pl?.lat !== 'number' || typeof pl?.lon !== 'number')) return bad(Object.assign(new Error(t('这个地方不对')), { status: 400 }))
    place = pl ? { name: String(pl.name ?? ''), admin: pl.admin, country: pl.country, lat: pl.lat, lon: pl.lon, tz: pl.tz, source: pl.source === 'ip' ? 'ip' : 'search' } : null
    return ok(await placeChanged())
  }
  if (p === '/api/weather/locate' && m === 'POST') {
    await new Promise(r => setTimeout(r, 600))
    if (offline) return bad(Object.assign(new Error(t('定位没成功：连不上网，可以直接搜城市名')), { status: 502 }))
    const zh = getLang() !== 'en'
    place = { name: zh ? '上海' : 'Shanghai', admin: zh ? '上海市' : 'Shanghai', country: zh ? '中国' : 'China', lat: 31.22, lon: 121.46, tz: 'Asia/Shanghai', source: 'ip' }
    return ok(await placeChanged())
  }
  if (!pet) return ctx.fail(res, 404, t('没有这条鱼')), true

  if (p === '/api/mock/set') {
    const b = await ctx.read()
    for (const k of ['fullness', 'energy'] as const) if (typeof b[k] === 'number') pet.status[k] = b[k]
    if (typeof b.closeness === 'number') pet.status.affection = b.closeness
    if (typeof b.asleep === 'boolean') Object.assign(pet.status, b.asleep ? { asleep: true, activity: 'sleep', text: '' } : { asleep: false, activity: b.activity ?? 'window', text: '坐在窗边发呆' })
    else if (b.activity) Object.assign(pet.status, { activity: b.activity })
    if (b.outfit !== undefined) { st(pid).pinned = b.outfit || undefined; await clothesChanged(ctx, pid, pet) } else if (Object.keys(b).length) emitStatus(ctx, pid, pet)
    return ok({ ...pet.status, pokes: st(pid).pokes })
  }
  if (p === '/api/life/body') { sync(pid, pet); return ok(bodyOf(pet)) }
  if (p === '/api/life/care' && m === 'GET') return ok(await menu(pet, qLang))
  if (p === '/api/life/care' && m === 'POST') {
    const b = await ctx.read()
    if (!['food', 'drink', 'gift'].includes(b.kind) || typeof b.item !== 'string' || !['room', 'chat'].includes(b.from)) return bad(Object.assign(new Error(t('没有这样东西')), { status: 400 }))
    await new Promise(r => setTimeout(r, Number(process.env.MOCK_CARE_MS) || 150))
    try { return ok(await care(ctx, pid, pet, b)) } catch (e) { return bad(e) }
  }
  if (p === '/api/life/poke' && m === 'POST') {
    const b = await ctx.read()
    st(pid).pokes += Array.isArray(b.pokes) ? b.pokes.length : 0
    return ok({ ok: true })
  }
  if (p === '/api/life/sleep' && m === 'GET') return ok(st(pid).sleep)
  if (p === '/api/life/sleep' && m === 'PUT') { try { return ok(await setSleep(pid, await ctx.read())) } catch (e) { return bad(e) } }
  if (p === '/api/wardrobe' && m === 'GET') return ok(await wardrobeState(pid, pet, qLang))
  if (p === '/api/wardrobe' && m === 'PUT') {
    const b = await ctx.read(), s = st(pid), list = outfitsFor(isWhale(pet))
    const known = (x: unknown) => typeof x === 'string' && list.some(o => o.id === x)
    if (b.pin !== undefined) {
      if (b.pin !== null && !known(b.pin)) return bad(Object.assign(new Error(t('没有这件衣服')), { status: 400 }))
      s.pinned = b.pin ?? undefined
      if (b.pin === null) { delete s.wear; s.cycle = 0 }
    }
    if (b.wear !== undefined) {
      if (!known(b.wear)) return bad(Object.assign(new Error(t('没有这件衣服')), { status: 400 }))
      s.wear = { id: b.wear, day: dayKey(), by: 'user' }
    }
    if (typeof b.avatarFollows === 'boolean') s.avatarFollows = b.avatarFollows
    await clothesChanged(ctx, pid, pet)
    return ok(await wardrobeState(pid, pet))
  }
  return false
}
