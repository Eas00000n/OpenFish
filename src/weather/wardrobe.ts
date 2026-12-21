// Her clothes, per pet (SPEC4 §5): one outfit per day of hers (the day starts at 05:00), picked at the first look of
// the day. Order: pinned > today's choice by hand (chat or page) > today's weather > the season. The newest hand
// choice wins over a pin for that one day. 大肥鱼's avatar can follow the outfit until the user picks another avatar.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { App, ExplicitRoomStyle, Lang, Outfit, OutfitNow, PetProfile, Tool, WardrobeApi, WardrobeState, WeatherInfo } from '../types.ts'
import { t, tFor, tk } from '../i18n/index.ts'
import { dayKey } from '../life/util.ts'
import { youWord } from '../life/lang/index.ts'
import { OUTFITS, artFromIndex, bandText, dailyFeels, findOutfit, forTemp, outfitsFor, seasonTemp, type Kind } from './outfits.ts'
import type { WeatherService } from './index.ts'

const HOUR = 3_600_000
export const NOTE_EVERY_MS = 3 * HOUR
/** The user talks about the weather or clothes: tell her again. */
export const MENTION = /天气|天氣|冷|热|熱|雨|雪|穿|衣服|衣裳|weather|cold|hot|rain|snow|wear|cloth/i

interface Choice { id: string; by: 'weather' | 'season' | 'chat' | 'user'; day: string; since: number; place?: string }
interface Pin { id: string; since: number }
interface NoteMark { day: string; at: number; id: string; by: string; w: string }

// ---------- which outfits have room art (web/public/art/live/index.json & art/hakimi/live/index.json) ----------
const INDEX_FILES: Record<'whale' | 'hakimi', string[]> = {
  whale: ['../../web/dist/art/live/index.json', '../../web/public/art/live/index.json'].map((p) => fileURLToPath(new URL(p, import.meta.url))),
  hakimi: ['../../web/dist/art/hakimi/live/index.json', '../../web/public/art/hakimi/live/index.json'].map((p) => fileURLToPath(new URL(p, import.meta.url))),
}
const artCache: Partial<Record<'whale' | 'hakimi', { at: number; mtime: number; art: string[] | null }>> = {}
export function liveArt(char: 'whale' | 'hakimi' = 'whale'): string[] | null {
  const file = INDEX_FILES[char].find((f) => existsSync(f))
  if (!file) return null
  try {
    const mtime = statSync(file).mtimeMs
    const cached = artCache[char]
    if (cached && cached.mtime === mtime) return cached.art
    const art = artFromIndex(JSON.parse(readFileSync(file, 'utf8')))
    artCache[char] = { at: Date.now(), mtime, art }
    return art
  } catch {
    return null
  }
}

export interface WardrobeOpts { now?: () => number; art?: string[] | null }
export interface Wardrobe extends WardrobeApi { kind(): Kind; choicesFor(lang: Lang): Outfit[] }

const HAKIMI_SPECIES_RE = /^(hakimi|哈基米|ハキミ)$/i
const WHALE_SPECIES_RE = /^(dafeifish|大肥鱼|大肥魚|big fat fish|whale|whale girl|鲸鱼|鯨魚|大鲸鱼|大鯨魚|小鲸鱼|小鯨魚|鲸鱼女孩|鯨魚女孩|ビッグファットフィッシュ|おデブ魚)$/i

export function isExplicitRoomStyle(v: unknown): v is ExplicitRoomStyle {
  return v === 'dafeifish' || v === 'hakimi' || v === 'none'
}

export function inferRoomStyleFromAvatar(avatar: string | undefined): ExplicitRoomStyle | null {
  const a = (avatar ?? '').trim()
  if (!a) return null
  if (a.startsWith('/art/hakimi/')) return 'hakimi'
  if (a === '/art/avatar.webp' || a.startsWith('/art/avatars/')) return 'dafeifish'
  return null
}

/**
 * Resolve a pet's effective roomStyle with deterministic precedence:
 * 1. Explicit `roomStyle` on profile or sheet ALWAYS wins.
 * 2. Legacy fallback (when `roomStyle` is absent): avatar path FIRST, then presetKey / species.
 */
export function resolveRoomStyle(
  profile?: Pick<PetProfile, 'avatar' | 'species' | 'roomStyle'> | null,
  sheet?: { roomStyle?: unknown; presetKey?: unknown; species?: unknown } | null,
): ExplicitRoomStyle {
  if (isExplicitRoomStyle(profile?.roomStyle)) return profile.roomStyle
  if (isExplicitRoomStyle(sheet?.roomStyle)) return sheet.roomStyle
  const byAvatar = inferRoomStyleFromAvatar(profile?.avatar)
  if (byAvatar) return byAvatar
  if (sheet?.presetKey === 'hakimi') return 'hakimi'
  if (sheet?.presetKey === 'dafeifish') return 'dafeifish'
  if (sheet?.presetKey === 'custom') return 'none'
  const sp = String(profile?.species ?? sheet?.species ?? '').trim()
  if (HAKIMI_SPECIES_RE.test(sp)) return 'hakimi'
  if (WHALE_SPECIES_RE.test(sp)) return 'dafeifish'
  return 'none'
}

export function createWardrobe(app: App, o: WardrobeOpts = {}): Wardrobe {
  const now = o.now ?? Date.now
  const db = app.db
  db.exec('create table if not exists wardrobe_kv(k text primary key, v text not null)')
  const get = <T>(k: string, d: T): T => {
    const row = db.prepare('select v from wardrobe_kv where k=?').get(k) as { v: string } | undefined
    if (!row) return d
    try { return JSON.parse(row.v) as T } catch { return d }
  }
  const set = (k: string, v: unknown) => void db.prepare('insert or replace into wardrobe_kv(k, v) values(?, ?)').run(k, JSON.stringify(v))
  const del = (k: string) => void db.prepare('delete from wardrobe_kv where k=?').run(k)
  const weather = () => app.weather as (WeatherService | undefined)

  /** 大肥鱼 and 哈基米 (the presets) have room art; every other creature dresses in words. */
  function kind(): Kind {
    try {
      const pRow = db.prepare("select v from life_kv where k='profile'").get() as { v: string } | undefined
      const sRow = db.prepare("select v from life_kv where k='sheet'").get() as { v: string } | undefined
      const profile = pRow ? JSON.parse(pRow.v) : null
      const sheet = sRow ? JSON.parse(sRow.v) : null
      const style = resolveRoomStyle(profile, sheet)
      if (style === 'dafeifish') return 'whale'
      if (style === 'hakimi') return 'hakimi'
    } catch { /* no life table yet */ }
    return 'any'
  }
  const hasArt = () => {
    const k = kind()
    return k === 'whale' || k === 'hakimi'
  }
  const available = () => {
    const k = kind()
    return outfitsFor(k, o.art !== undefined ? o.art : (k === 'hakimi' ? liveArt('hakimi') : liveArt('whale')))
  }
  const byId = (list: Outfit[], id: string | undefined) => (id ? list.find((x) => x.id === id) : undefined)
  const herLang = (): Lang => { try { return app.life?.lang?.() ?? 'zh-CN' } catch { return 'zh-CN' } }
  const U = (lang: Lang) => { try { return app.life?.profile()?.userName || youWord(lang) } catch { return youWord(lang) } }

  const sameDate = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()
  /** Today's forecast, if there is one (fetched today, any staleness): else the season decides. */
  function todayWeather(info: WeatherInfo | undefined, t0: number) {
    return info?.place && info.now && sameDate(info.now.at, t0) && t0 - info.now.at < 24 * HOUR ? info.now : null
  }
  const placeKey = (info: WeatherInfo | undefined) => (info?.place ? `${info.place.lat.toFixed(2)},${info.place.lon.toFixed(2)}` : '')

  function autoPick(list: Outfit[], t0: number): { o: Outfit; by: 'weather' | 'season'; place: string } {
    const info = weather()?.info()
    const w = todayWeather(info, t0)
    if (w) return { o: forTemp(list, dailyFeels(w)), by: 'weather', place: placeKey(info) }
    return { o: forTemp(list, seasonTemp(t0, info?.place?.lat)), by: 'season', place: placeKey(info) }
  }

  function evaluate(): OutfitNow {
    const t0 = now(), day = dayKey(t0), list = available()
    const pin = get<Pin | null>('pin', null)
    const ch = get<Choice | null>('choice', null)
    const pinned = pin ? byId(list, pin.id) : undefined
    const handOutfit = ch && ch.day === day && (ch.by === 'chat' || ch.by === 'user') ? byId(list, ch.id) : undefined
    let o: Outfit, by: OutfitNow['by'], since: number
    if (pinned && !(handOutfit && ch!.since > pin!.since)) (o = pinned), (by = 'pinned'), (since = pin!.since)
    else if (handOutfit) (o = handOutfit), (by = ch!.by), (since = ch!.since)
    else {
      const auto = autoPick(list, t0)
      const kept = ch && ch.day === day && (ch.by === 'weather' || ch.by === 'season') ? byId(list, ch.id) : undefined
      // picked once a day; again only when the place moved, or the season stood in until the forecast came
      if (kept && ch!.place === auto.place && !(ch!.by === 'season' && auto.by === 'weather')) (o = kept), (by = ch!.by), (since = ch!.since)
      else {
        ;(o = auto.o), (by = auto.by), (since = t0)
        set('choice', { id: o.id, by, day, since, place: auto.place } satisfies Choice)
      }
    }
    const out: OutfitNow = { id: o.id, name: tFor(herLang(), o.name), emoji: o.emoji, by, since, day }
    if (o.art) out.art = o.art
    if (o.avatar) out.avatar = o.avatar
    applied(out)
    return out
  }

  // ---------- the avatar follows the clothes (大肥鱼 & 哈基米) ----------
  const AUTO_AVATARS = new Set(['/art/avatar.webp', '/art/hakimi/avatar.webp', ...OUTFITS.map((x) => x.avatar).filter(Boolean)])
  function follows(): boolean {
    if (!hasArt()) return false
    if (!get('follow', true)) return false
    const mine = get<string | null>('avatarSet', null)
    let cur: string | undefined
    try { cur = app.life?.profile()?.avatar } catch {}
    // the user picked another avatar since: stop following
    if (cur !== undefined && (mine ? cur !== mine : !AUTO_AVATARS.has(cur))) {
      set('follow', false)
      return false
    }
    return true
  }
  function dressAvatar(out: OutfitNow) {
    if (!out.avatar || !app.life?.setAvatar || !follows()) return
    try {
      const prof = app.life.profile()
      if (!prof) return
      if (prof.avatar !== out.avatar) app.life.setAvatar(out.avatar)
      set('avatarSet', out.avatar)
    } catch (e) {
      app.log('wardrobe', '换头像失败', String(e))
    }
  }

  let pending = false
  /** After a change: her avatar, then (outside the caller, which may be status() itself) the events. */
  function applied(out: OutfitNow) {
    if (get<string | null>('applied', null) === out.id) return
    set('applied', out.id)
    dressAvatar(out)
    announce()
  }
  function announce() {
    if (pending) return
    pending = true
    setImmediate(() => {
      pending = false
      try {
        app.bus.emit({ type: 'wardrobe', wardrobe: state() })
        app.bus.emit({ type: 'status', status: app.life.status() })
        if (app.hub) app.hub.emit({ type: 'pets', pets: app.hub.pets.list() })
      } catch { /* the pet was closed meanwhile */ }
    })
  }

  function choicesFor(lang: Lang) {
    return available().map((x) => ({ ...x, name: tFor(lang, x.name) }))
  }
  function state(lang?: Lang): WardrobeState {
    const current = evaluate()
    const pin = get<Pin | null>('pin', null)
    const pinned = pin && byId(available(), pin.id)
    const s: WardrobeState = {
      mode: pinned ? 'pinned' : 'weather', current, avatarFollows: follows(),
      choices: available().map((x) => {
        const c: WardrobeState['choices'][number] = { id: x.id, name: lang ? tFor(lang, x.name) : t(x.name), emoji: x.emoji }
        if (x.art) c.art = x.art
        if (x.avatar) c.avatar = x.avatar
        const b = bandText(x)
        if (b) c.band = b
        return c
      }),
    }
    if (pinned) s.pinned = pinned.id
    return s
  }
  const unknown = () => Object.assign(new Error(t('衣柜里没有这件衣服')), { status: 400 })

  function pin(id: string | null): WardrobeState {
    if (id === null) del('pin')
    else {
      const x = byId(available(), id) ?? findOutfit(available(), id)
      if (!x) throw unknown()
      set('pin', { id: x.id, since: now() } satisfies Pin)
    }
    evaluate()
    announce()
    return state()
  }
  function wear(id: string, by: 'chat' | 'user'): OutfitNow {
    const x = byId(available(), id) ?? findOutfit(available(), id)
    if (!x) throw unknown()
    set('choice', { id: x.id, by, day: dayKey(now()), since: now() } satisfies Choice)
    const out = evaluate()
    announce()
    return out
  }
  function setAvatarFollows(on: boolean): WardrobeState {
    if (hasArt()) {
      set('follow', !!on)
      if (on) {
        del('avatarSet') // following again: her avatar is the outfit's from now on
        const cur = evaluate()
        const prof = app.life?.profile?.()
        if (cur.avatar && prof && app.life?.setAvatar) {
          try {
            app.life.setAvatar(cur.avatar)
            set('avatarSet', cur.avatar)
          } catch (e) { app.log('wardrobe', '换头像失败', String(e)) }
        }
      }
    }
    announce()
    return state()
  }

  // ---------- her note ----------
  const COND: Record<string, string> = { clear: tk('晴'), cloudy: tk('多云'), fog: tk('有雾'), drizzle: tk('毛毛雨'), rain: tk('下雨'), snow: tk('下雪'), storm: tk('雷雨') }
  function note(userText: string): string {
    const lang = herLang(), t0 = now()
    const cur = evaluate()
    const info = weather()?.info()
    const w = todayWeather(info, t0)
    const mark = get<NoteMark | null>('note', null)
    const wk = `${placeKey(info)}|${w ? 1 : 0}`
    const due = !mark || mark.day !== cur.day || mark.id !== cur.id || mark.by !== cur.by || mark.w !== wk || t0 - mark.at >= NOTE_EVERY_MS || MENTION.test(userText ?? '')
    if (!due) return ''
    set('note', { day: cur.day, at: t0, id: cur.id, by: cur.by, w: wk } satisfies NoteMark)
    const tl = (zh: string, v?: Record<string, string | number>) => tFor(lang, zh, v)
    const parts: string[] = []
    if (w && info?.place) {
      parts.push(tl('天气：{place}，{cond} {temp}°C（体感 {feels}°C），今天 {min}~{max}°C。', {
        place: info.place.name, cond: tl(COND[w.cond] ?? COND.cloudy), temp: Math.round(w.tempC), feels: Math.round(w.feelsC), min: Math.round(w.todayMinC), max: Math.round(w.todayMaxC),
      }))
    }
    const outfit = cur.name + cur.emoji
    if (cur.by === 'season') parts.push(tl('不知道今天的天气，按季节穿了{outfit}。', { outfit }))
    else if (cur.by === 'weather') parts.push(tl('你今天穿着{outfit}（看天气挑的）。', { outfit }))
    else if (cur.by === 'pinned') parts.push(tl('你今天穿着{outfit}（{U}让你一直穿这件）。', { outfit, U: U(lang) }))
    else if (t0 - cur.since < 2 * HOUR) parts.push(tl('你今天穿着{outfit}（{U}刚才让你换的）。', { outfit, U: U(lang) }))
    else parts.push(tl('你今天穿着{outfit}（{U}让你今天穿这件）。', { outfit, U: U(lang) }))
    return parts.join(lang === 'en' ? ' ' : '')
  }

  // ---------- the tool ----------
  const tool: Tool = {
    name: 'change_outfit',
    description: '换衣服。对方在聊天里让你换一件衣服穿、或者你们商量好换哪件的时候调用；你自己想换也可以，但别频繁换。outfit 填衣服的 id 或名字；scope 填 today（只今天穿，明天又看天气穿）或 always（以后一直穿这件，直到对方让你看天气穿）。想回到看天气穿衣服：outfit 填 weather。大肥鱼的衣服：whalehood 鲸鱼帽斗篷、snowcape 鲸鱼斗篷、tophat 小礼帽洋装、summer 夏天的白裙子、hoodie 灰色卫衣、cardigan 针织开衫、scarf 白大衣和红围巾。哈基米的衣服：starry_winter 星夜毛绒斗篷、starry 星空猫娘裙、starry_summer 星光夏裙、starry_hoodie 紫星连帽卫衣、starry_cardigan 淡紫针织开衫、starry_scarf 星夜围巾大衣。其他生物的衣服：down 羽绒服、sweater 毛衣和围巾、hoodie 卫衣、shirt 长袖衬衫、tee T 恤短裤、dress 连衣裙、raincoat 雨衣。只能穿你衣柜里有的，没有的会告诉你。',
    parameters: {
      type: 'object',
      properties: {
        outfit: { type: 'string', maxLength: 30, description: '衣服的 id 或名字；weather = 以后看天气穿' },
        scope: { type: 'string', enum: ['today', 'always'], description: 'today 只今天，always 以后一直穿' },
      },
      required: ['outfit'],
    },
    label: (a) => { // her name for it on screen, never the id (「换衣服：白大衣和红围巾」, not 「scarf」)
      const q = String(a?.outfit ?? '').trim().slice(0, 30)
      if (/^(weather|天气|天氣|看天气|看天氣|跟着天气|跟著天氣|auto)$/i.test(q)) return t('换衣服：{outfit}', { outfit: t('跟着天气穿') })
      const x = findOutfit(OUTFITS, q)
      return t('换衣服：{outfit}', { outfit: x ? t(x.name) : q })
    },
    async run(a) {
      const lang = herLang()
      const tl = (zh: string, v?: Record<string, string | number>) => tFor(lang, zh, v)
      const q = String(a?.outfit ?? '').trim().slice(0, 30)
      if (/^(weather|天气|天氣|看天气|看天氣|跟着天气|跟著天氣|auto)$/i.test(q)) {
        del('pin')
        const ch = get<Choice | null>('choice', null)
        if (ch && (ch.by === 'chat' || ch.by === 'user')) del('choice') // back to the weather today too
        const cur = evaluate()
        announce()
        return { text: tl('以后看天气穿衣服了，今天穿{outfit}。', { outfit: cur.name + cur.emoji }) }
      }
      const list = available()
      const x = findOutfit(list, q)
      if (!x) {
        const names = list.map((y) => `${y.id} ${tFor(lang, y.name)}`).join(lang === 'en' ? ', ' : '、') // i18n-ok: list separator
        return { text: tl('你的衣柜里没有「{q}」。有这些：{names}', { q, names }), isError: true }
      }
      if (a?.scope === 'always') {
        pin(x.id)
        const cur = evaluate()
        return { text: tl('换上了{outfit}，以后一直穿这件。', { outfit: cur.name + cur.emoji }) }
      }
      const cur = wear(x.id, 'chat')
      return { text: tl('换上了{outfit}，今天穿这件。', { outfit: cur.name + cur.emoji }) }
    },
  }
  app.tools?.register(tool)

  // the place moved or a forecast came in: dress again if nothing was chosen by hand
  const w = weather()
  if (w?.on) {
    const off = w.on(() => {
      try { evaluate() } catch { off() } // this pet was closed
    })
  }

  return { state, current: evaluate, pin, wear, setAvatarFollows, note, kind, choicesFor }
}
