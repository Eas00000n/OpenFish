// Her body beyond the planned day: food and drink boosts, the feed/gift menu and its outcomes, gift memories, pokes,
// and the one-off lines her next note carries. index.ts adds the boosts to the planned values (one source for panel and note).
import { randomUUID } from 'node:crypto'
import type { App, Body, CareEvent, CareItem, CareKind, CareRef, CareRequest, Lang, PokeReport, Tool } from '../types.ts'
import { getLang, t } from '../i18n/index.ts'
import { bandsOf } from './bands.ts'
import { MENU, matches, type PetMenuItem, type PetTaste, giftPhrase, petMenu, serving, toCareItem } from './feed.ts'
import { localName } from './lang/index.ts'

/** A food she names in her own words or by its menu id, shown in the page's language (「white rice」 → 大白饭). */
function foodName(what: string): string {
  const lang = getLang()
  const w = what.toLowerCase()
  const d = MENU.find(x => x.id === w || x.name.en.toLowerCase() === w || matches(x, what))
  return d ? d.name[lang] : localName(lang, what)
}
import { CARE, careText } from './lang/body.ts'
import { HOUR, MIN, clamp, dayKey } from './util.ts'

export interface Boost { at: number; fullness: number; energy: number }
interface Gifts {
  counts: Record<string, number> // all time, per gift id
  day: string; today: Record<string, number> // per gift id, this day
  giftCl: number; foodCl: number // closeness given today by gifts / by favourite food
  recent: number[] // gift times (for 「拆不过来了」)
  mem: Record<string, string> // `${day}:${id}` -> memory id
}
interface Pokes { first: number; last: number; n: number; parts: Record<string, number>; woke: boolean; annoyed: boolean; nightKey: string; nightPenalty: number }
interface PendingNote { at: number; text: string }

export const BOOST_TTL = 24 * HOUR
export const ENERGY_FADE = 6 * HOUR
export const CAP = { fullness: 70, energy: 60 } // per rolling hour, menu + tool together
const NOTE_TTL = 12 * HOUR
const POKE_TTL = 2 * HOUR

export interface BodyDeps {
  app: App
  now: () => number
  lang: () => Lang // hers
  U: () => string
  getKv<T>(k: string, d: T): T
  setKv(k: string, v: unknown): void
  taste: () => PetTaste
  favEmoji?: (food: string) => string | undefined
  /** End of the first planned meal block that ends after `at` (a fullness boost lasts until then). */
  mealEnd: (at: number) => number
  /** The full body right now (planned + boosts), from index.ts. */
  body: () => Body
  asleep: () => boolean
  addCloseness: (d: number) => void
  nightKey: (t: number) => string
  changed: () => void // body changed: emit status
}

export function createBody(d: BodyDeps) {
  const { app, now } = d
  const boosts = (): Boost[] => {
    const t = now()
    return d.getKv<Boost[]>('boosts', []).filter(b => b && t - b.at < BOOST_TTL && b.at <= t + MIN)
  }
  /** What the boosts add at time t (fullness until the meal after it, energy fading over 6 h). */
  function boostAt(t: number): { fullness: number; energy: number } {
    let f = 0, e = 0
    for (const b of d.getKv<Boost[]>('boosts', [])) {
      if (!b || b.at > t || t - b.at >= BOOST_TTL) continue
      if (b.fullness && t < d.mealEnd(b.at)) f += b.fullness
      if (b.energy) e += b.energy * Math.max(0, 1 - (t - b.at) / ENERGY_FADE)
    }
    return { fullness: f, energy: e }
  }
  function lastHour(t: number) {
    let f = 0, e = 0
    for (const b of boosts()) if (t - b.at < HOUR) { f += b.fullness; e += b.energy }
    return { fullness: f, energy: e }
  }
  function addBoost(fullness: number, energy: number) {
    const t = now()
    const list = boosts()
    list.push({ at: t, fullness, energy })
    d.setKv('boosts', list.slice(-60))
  }

  // ---------- gifts and day counters ----------
  function gifts(): Gifts {
    const g = d.getKv<Partial<Gifts>>('gifts', {})
    const day = dayKey(now())
    const out: Gifts = { counts: g.counts ?? {}, day: g.day ?? day, today: g.today ?? {}, giftCl: g.giftCl ?? 0, foodCl: g.foodCl ?? 0, recent: g.recent ?? [], mem: g.mem ?? {} }
    if (out.day !== day) { out.day = day; out.today = {}; out.giftCl = 0; out.foodCl = 0; out.mem = {} }
    return out
  }

  // ---------- one-off lines for her next note ----------
  function pushNote(text: string) {
    const t = now()
    const list = d.getKv<PendingNote[]>('careNotes', []).filter(n => t - n.at < NOTE_TTL)
    list.push({ at: t, text })
    d.setKv('careNotes', list.slice(-8))
  }

  const menu = (): PetMenuItem[] => petMenu(d.taste(), d.favEmoji)
  function careMenu(lang?: Lang): CareItem[] {
    const g = gifts()
    const l = lang ?? getLang()
    return menu().map(m => toCareItem(m, l, m.kind === 'gift' ? g.counts[m.id] ?? 0 : undefined))
  }

  const fmt = (l: Lang, kind: 'fullness' | 'energy' | 'closeness', a: number, b: number) => `${CARE[l][kind]} ${CARE[l].arrow(a, b)}`

  /** Applies food/drink amounts under the full rules and the hourly caps. */
  function eat(kind: 'food' | 'drink', amount: { fullness: number; energy: number }):
    { outcome: 'ate' | 'drank' | 'full' | 'declined'; before: Body; after: Body; why?: 'full' | 'energy' | 'cap' } {
    const before = d.body()
    const t = now()
    if (kind === 'food' && amount.fullness > 3 && before.fullness >= 92) return { outcome: 'full', before, after: before, why: 'full' }
    if (kind === 'drink' && before.energy >= 95) return { outcome: 'full', before, after: before, why: 'energy' }
    const used = lastHour(t)
    const roomF = Math.max(0, CAP.fullness - used.fullness), roomE = Math.max(0, CAP.energy - used.energy)
    const wantF = Math.max(0, amount.fullness), wantE = Math.max(0, amount.energy)
    // what it is for is used up this hour: a meal when she has eaten 70 in the last hour, a drink when it brought 60 energy
    const spent = kind === 'food' || wantE === 0 ? wantF > 0 && roomF <= 0 : roomE <= 0
    if (spent) return { outcome: 'declined', before, after: before, why: 'cap' }
    const f = Math.min(wantF, roomF, Math.max(0, 100 - before.fullness))
    const e = Math.min(wantE, roomE, Math.max(0, 100 - before.energy))
    if (f > 0 || e > 0) addBoost(f, e)
    const after = d.body()
    return { outcome: kind === 'food' ? 'ate' : 'drank', before, after }
  }

  function changeText(l: Lang, before: Body, after: Body, kinds: ('fullness' | 'energy')[]): string {
    const moved = kinds.filter(k => before[k] !== after[k])
    return (moved.length ? moved : kinds.slice(0, 1)).map(k => fmt(l, k, before[k], after[k])).join(CARE[l].join)
  }

  async function care(r: CareRequest): Promise<CareEvent> {
    const l = d.lang()
    const U = d.U()
    const all = menu()
    const item = all.find(m => m.id === r.item && m.kind === r.kind) ?? all.find(m => m.id === r.item)
    if (!item) throw Object.assign(new Error(t('不认识这样东西')), { status: 400 })
    const kind: CareKind = item.kind
    const ts = now()
    const asleep = d.asleep()
    const pageName = item.name[getLang()]
    const herName = item.name[l]
    const ev: CareEvent = {
      id: randomUUID(), ts, kind, item: item.id, name: pageName, emoji: item.emoji,
      ...(item.id !== 'fav' ? { icon: `/art/care/${item.id}.svg` } : {}),
      from: r.from, outcome: 'ate', delta: {}, body: d.body(), love: item.petLove,
    }
    let result = '' // for the chat turn's note
    const before = d.body()
    if (kind === 'gift') {
      const g = gifts()
      if (item.refuse) {
        ev.outcome = 'declined'
        result = careText(l, 'clock')
      } else {
        g.recent = [...g.recent.filter(x => ts - x < 30_000), ts]
        const many = g.recent.length >= 6
        const first = !(g.today[item.id] > 0)
        g.counts[item.id] = (g.counts[item.id] ?? 0) + 1
        g.today[item.id] = (g.today[item.id] ?? 0) + 1
        const cl = Math.max(0, Math.min(first ? 3 : 1, 8 - g.giftCl))
        g.giftCl += cl
        d.setKv('gifts', g)
        if (cl) d.addCloseness(cl)
        rememberGift(item, g)
        const after = d.body()
        ev.delta = after.closeness !== before.closeness ? { closeness: after.closeness - before.closeness } : {}
        ev.outcome = asleep ? 'asleep' : 'kept'
        if (many) ev.many = true
        const what = fmt(l, 'closeness', before.closeness, after.closeness)
        result = asleep ? careText(l, 'giftAsleep', { U }) : careText(l, first ? 'keptFirst' : 'kept', { what }) + (many ? CARE[l].many : '')
        if (asleep && r.from === 'room') pushNote(careText(l, 'giftAsleepNote', { U, name: herName + item.emoji }))
      }
    } else if (asleep) {
      ev.outcome = 'asleep'
      result = careText(l, 'asleep', { U })
      if (r.from === 'room') pushNote(careText(l, 'roomAsleep', { U, name: herName }))
    } else if (item.petLove === -1) {
      ev.outcome = 'dislike'
      result = careText(l, 'dislike')
      if (r.from === 'room') pushNote(careText(l, 'roomDislike', { U, name: herName }))
    } else {
      const amt = serving(item, item.petLove)
      const res = eat(kind as 'food' | 'drink', amt)
      ev.outcome = res.outcome
      const kinds: ('fullness' | 'energy')[] = kind === 'drink' && amt.energy ? (amt.fullness ? ['energy', 'fullness'] : ['energy']) : ['fullness']
      if (res.outcome === 'ate' || res.outcome === 'drank') {
        // her favourite brings her a little closer (at most +3 a day from food)
        if (item.fav) {
          const g = gifts()
          const cl = Math.max(0, Math.min(1, 3 - g.foodCl))
          if (cl) { g.foodCl += cl; d.setKv('gifts', g); d.addCloseness(cl) }
        }
        const after = d.body()
        for (const k of ['fullness', 'energy', 'closeness'] as const) if (after[k] !== before[k]) ev.delta[k] = after[k] - before[k]
        const what = changeText(l, before, after, kinds) + (item.petLove === 2 ? CARE[l].fav : item.petLove === 1 ? CARE[l].like : CARE[l].meh)
        result = careText(l, res.outcome, { what })
        if (r.from === 'room') pushNote(careText(l, kind === 'drink' ? 'roomDrink' : 'roomFood', { U, name: herName, what: changeText(l, before, after, kinds) }))
      } else {
        result = careText(l, res.why === 'cap' ? 'tooMuch' : 'full')
        if (r.from === 'room') pushNote(careText(l, res.why === 'cap' ? 'roomCap' : 'roomFull', { U, name: herName }))
      }
    }
    ev.body = d.body()
    // a chat turn: anything handed over in the chat, and a gift from the room while she is awake
    const turn = r.from === 'chat' || (kind === 'gift' && !asleep)
    if (turn) {
      pushNote(result)
      const hand = kind === 'gift' ? 'handGift' : kind === 'drink' ? 'handDrink' : 'handFood'
      const ref: CareRef = { kind, item: item.id, name: pageName, emoji: item.emoji, ...(ev.icon ? { icon: ev.icon } : {}), outcome: ev.outcome, delta: { ...ev.delta } }
      try {
        const m = app.agent.send({ text: careText(l, hand, { U, name: herName, emoji: item.emoji }), images: [], ...(r.clientId ? { clientId: r.clientId } : {}), care: ref })
        if (m?.id) ev.messageId = m.id
      } catch (e) { app.log('life', '喂她的消息没发出去', String(e)) }
    }
    app.bus.emit({ type: 'care', care: ev })
    d.changed()
    return ev
  }

  function rememberGift(item: PetMenuItem, g: Gifts) {
    const mem = app.memory
    if (!mem?.add) return
    const l = d.lang()
    const n = g.today[item.id] ?? 1
    const phrase = giftPhrase(item, l, n)
    const text = careText(l, 'memory', { date: CARE[l].date(now()), U: d.U(), gift: l !== 'en' && /^\d/.test(phrase) ? ' ' + phrase : phrase })
    const key = `${g.day}:${item.id}`
    const id = g.mem[key]
    try {
      if (id && mem.list?.().some(m => m.id === id)) { mem.update(id, { text }); return }
      const m = mem.add({ kind: 'event', text, importance: 5, eventAt: now() })
      g.mem[key] = m.id
      d.setKv('gifts', g)
    } catch (e) { app.log('life', '礼物没记住', String(e)) }
  }

  /** Tool eat_or_drink: she ate or drank something offered in plain words. */
  async function eatOrDrink(a: { what: string; kind: 'food' | 'drink'; fullness: number; energy: number }): Promise<{ text: string; isError?: boolean }> {
    const l = d.lang()
    const kind: 'food' | 'drink' = a?.kind === 'drink' ? 'drink' : 'food'
    const what = String(a?.what ?? '').replace(/\s+/g, ' ').trim().slice(0, 20) || (kind === 'drink' ? '🥤' : '🍽️')
    const int = (x: unknown, hi: number) => Math.max(0, Math.min(hi, Math.round(Number(x) || 0)))
    const amt = { fullness: int(a?.fullness, 40), energy: int(a?.energy, 50) }
    if (d.asleep()) return { text: careText(l, 'toolAsleep') }
    const res = eat(kind, amt)
    const ev: CareEvent = {
      id: randomUUID(), ts: now(), kind, item: 'other', name: what, emoji: kind === 'drink' ? '🥤' : '🍽️', from: 'model',
      outcome: res.outcome, delta: {}, body: res.after,
    }
    for (const k of ['fullness', 'energy'] as const) if (res.after[k] !== res.before[k]) ev.delta[k] = res.after[k] - res.before[k]
    app.bus.emit({ type: 'care', care: ev })
    d.changed()
    if (res.outcome === 'full') return { text: careText(l, res.why === 'energy' ? 'toolNoEnergy' : 'toolNoFull', { f: res.before.fullness, e: res.before.energy }) }
    if (res.outcome === 'declined') return { text: careText(l, 'toolNoCap') }
    return { text: careText(l, 'toolAte', { what, change: changeText(l, res.before, res.after, kind === 'drink' ? ['energy', 'fullness'] : ['fullness', 'energy']) }) }
  }

  const tool: Tool = {
    name: 'eat_or_drink',
    // i18n-ok: constant tool description (cached prefix)
    description: '对方在聊天里给你吃的或喝的（文字或照片都算，比如「给你一碗大白饭」「请你喝魔爪」），你决定吃下去或喝下去的时候调用。fullness 是饱了多少（一碗饭大约 25，一块饼干 5），energy 是恢复多少精力（咖啡 20 左右，魔爪这种能量饮料 30~50；睡一觉才回得最多）。吃不下、不爱吃就别调用，直说。只有对方给你的才算，你自己想吃、聊到吃的都不算。',
    parameters: {
      type: 'object',
      properties: {
        what: { type: 'string', maxLength: 20 },
        kind: { type: 'string', enum: ['food', 'drink'] },
        fullness: { type: 'integer', minimum: 0, maximum: 40 },
        energy: { type: 'integer', minimum: 0, maximum: 50 },
      },
      required: ['what', 'kind', 'fullness', 'energy'],
    },
    label: (a: { what?: string; kind?: string }) => `${a?.kind === 'drink' ? '🥤' : '🍽️'} ${foodName(String(a?.what ?? '').trim().slice(0, 20))}`,
    run: async (a) => {
      const r = await eatOrDrink(a)
      return { text: r.text, summary: r.text }
    },
  }

  // ---------- pokes ----------
  function poke(r: PokeReport) {
    const t = now()
    const p0 = d.getKv<Pokes | null>('pokes', null)
    const p: Pokes = p0 && t - p0.last < POKE_TTL ? p0 : { first: t, last: t, n: 0, parts: {}, woke: false, annoyed: false, nightKey: p0?.nightKey ?? '', nightPenalty: p0?.nightPenalty ?? 0 }
    for (const x of r.pokes ?? []) {
      p.n++
      if (x.part === 'head' || x.part === 'body' || x.part === 'feet' || x.part === 'tail') p.parts[x.part] = (p.parts[x.part] ?? 0) + 1
    }
    p.last = t
    if (r.annoyed) p.annoyed = true
    if (r.woke) {
      p.woke = true
      const night = d.nightKey(t)
      if (p.nightKey !== night) { p.nightKey = night; p.nightPenalty = 0 }
      if (p.nightPenalty < 3) { p.nightPenalty++; d.addCloseness(-1); d.changed() }
    }
    d.setKv('pokes', p)
  }
  function pokeLine(l: Lang): string {
    const p = d.getKv<Pokes | null>('pokes', null)
    if (!p || !p.n && !p.woke && !p.annoyed) return ''
    const t = now()
    d.setKv('pokes', { ...p, n: 0, parts: {}, woke: false, annoyed: false })
    if (t - p.last > POKE_TTL) return ''
    const T = CARE[l]
    const parts = (['head', 'body', 'feet', 'tail'] as const).filter(k => p.parts[k]).map(k => T.pokeParts[k].replace('{n}', String(p.parts[k])))
    let s = careText(l, 'poke', { U: d.U(), n: Math.max(1, p.n) })
    if (parts.length) s += l === 'en' ? ` (${parts.join(', ')})` : `（${parts.join('、')}）` // i18n-ok: her note punctuation
    if (p.woke) s += T.join + T.woke
    else if (p.annoyed) s += T.join + T.annoyed
    return s + (l === 'en' ? '.' : '。') // i18n-ok: her note punctuation
  }

  /** The one-off lines for her next note (care results, things given in the room, pokes); read once. */
  function takeNotes(): string[] {
    const t = now()
    const l = d.lang()
    const list = d.getKv<PendingNote[]>('careNotes', []).filter(n => t - n.at < NOTE_TTL)
    if (list.length) d.setKv('careNotes', [])
    const out = list.map(n => /[。.!！]$/.test(n.text) ? n.text : n.text + (l === 'en' ? '.' : '。')) // i18n-ok: her note punctuation
    const pk = pokeLine(l)
    if (pk) out.push(pk)
    return out
  }

  return { boostAt, careMenu, care, eatOrDrink, tool, poke, takeNotes, bands: bandsOf, MENU }
}
export type BodyEngine = ReturnType<typeof createBody>
export const clampBody = (x: number) => Math.round(clamp(x))
