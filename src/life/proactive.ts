// When she speaks first, and what about. Pure functions; index.ts runs them on a timer.
import type { Lang, MemoryItem } from '../types.ts'
import { tFor, tk } from '../i18n/index.ts'
import { DAY, HOUR, MIN, pick } from './util.ts'
import { BODY } from './lang/body.ts'

export type Level = 'off' | 'low' | 'normal' | 'high'
export interface ProRecord { ts: number; status: 'sent' | 'skip' | 'fail'; reason: string; ref?: string }

export const LEVELS: Record<Exclude<Level, 'off'>, { cap: number; quiet: number; gap: number }> = {
  low: { cap: 1, quiet: 10 * HOUR, gap: 20 * HOUR },
  normal: { cap: 2, quiet: 5 * HOUR, gap: 6 * HOUR },
  high: { cap: 4, quiet: 150 * MIN, gap: 3 * HOUR },
}

export interface GateInput {
  now: number; level: Level; asleep: boolean; window: [number, number]; dayStart: number
  lastUserTs: number; lastPetTs: number; history: ProRecord[]; optedOut: boolean; crisisAt: number
}

/** Messages she sent first that got no answer yet, newest first. */
export function unanswered(history: ProRecord[], lastUserTs: number): number {
  let n = 0
  for (const h of [...history].sort((a, b) => b.ts - a.ts)) {
    if (h.status !== 'sent') continue
    if (h.ts <= lastUserTs) break
    n++
  }
  return n
}

/** null when she may write now, else why not (for the log). */
export function gate(i: GateInput): string | null {
  if (i.level === 'off' || !LEVELS[i.level]) return 'off'
  if (i.optedOut) return 'opted out'
  if (i.asleep) return 'asleep'
  if (i.now < i.window[0] || i.now > i.window[1]) return 'quiet hours'
  const L = LEVELS[i.level]
  const sent = i.history.filter(h => h.status === 'sent')
  if (sent.filter(h => h.ts >= i.dayStart).length >= L.cap) return 'daily cap reached'
  const lastTry = Math.max(0, ...i.history.map(h => h.ts))
  if (i.now - lastTry < 90 * MIN) return 'tried recently'
  const caring = i.crisisAt && i.now - i.crisisAt < DAY && i.now - i.crisisAt > 3 * HOUR && !sent.some(h => h.ts > i.crisisAt)
  const lastTalk = Math.max(i.lastUserTs, i.lastPetTs)
  if (i.now - lastTalk < (caring ? 2 * HOUR : L.quiet)) return 'talked recently'
  const streak = unanswered(i.history, i.lastUserTs)
  if (streak >= 4) return 'waiting for a reply'
  const lastSent = Math.max(0, ...sent.map(h => h.ts))
  if (i.now - lastSent < L.gap * 2 ** streak) return 'too soon after the last one'
  if (streak >= 2 && i.now - lastSent < 3 * DAY) return 'unanswered, easing off'
  return null
}

export interface ReasonInput {
  now: number; rand: () => number; U: string; lang?: Lang; lastTalk: number; crisisAt: number; history: ProRecord[]
  memories: MemoryItem[]; todayEvents: string[]; doing: string
}
export interface Reason { kind: string; ref?: string; instruction: string }

// zh-CN instructions; the zh-TW and English ones are in ./lang/ (written for that language, same {slots})
const I = {
  tail: tk('这是你自己主动发的消息，不是在回复谁。一两条短消息就够了，用你平时的口气；不要解释为什么来找{U}，不提提醒、记忆、系统这些词；{U}之前没回你也别提这件事，更别抱怨。要是想了想现在没什么自然想说的，就只回 SKIP。'),
  care: tk('{U}之前情绪很低落，说过让人担心的话。轻轻地问一句{U}现在怎么样，认真、温柔，不开玩笑，不带表情包；不用提热线，除非{U}说还是很难受。'),
  upcoming: tk('{U}之前提过：{text}（{when}）。快到了，可以顺口说一句，像朋友那样，不用正式。'),
  followup: tk('{U}之前提过：{text}（{when}）。这事应该已经过去了，问问后来怎么样。'),
  promise: tk('你们之前说好的：{text}。看看现在提起来合不合适，合适就自然地提一下。'),
  topic: tk('最近聊天里{U}说过：{text}。可以接着这个随口说点你的想法，或者问一句。'),
  share: tk('你今天{text}。想跟{U}说就说，像随手发给朋友的那种，不用铺垫。'),
  miss: tk('你们 {n} 天没聊了，你有点想{U}。随便找个由头打个招呼，别提{U}这几天没来找你。'),
  random: tk('你正在{text}，突然想到{U}了，随便说点什么，可以是你正在干的事，也可以是突然想到的念头。'),
  question: tk('你突然对{U}的一件小事好奇（今天吃了什么、在忙什么这一类），问一句就行，别连着问好几个。'),
}

const when = (ts: number, now: number, lang: Lang = 'zh-CN') => {
  const d = Math.round((ts - now) / DAY)
  return d === 0 ? tFor(lang, '今天') : d === 1 ? tFor(lang, '明天') : d === -1 ? tFor(lang, '昨天') : d > 0 ? tFor(lang, '{n} 天后', { n: d }) : tFor(lang, '{n} 天前', { n: -d })
}

/** Picks why she writes now. Things the user is waiting on come first, then her own day, then just saying hi. */
export function chooseReason(i: ReasonInput): Reason {
  const lang = i.lang ?? 'zh-CN'
  const T = (zh: string, v: Record<string, string | number> = {}) => tFor(lang, zh, { ...v, U: '{U}' })
  const used = new Set(i.history.map(h => h.ref).filter(Boolean))
  const fresh = i.memories.filter(m => !used.has(m.id) && !m.supersededBy)
  const options: { w: number; r: Reason }[] = []
  if (i.crisisAt && i.now - i.crisisAt < DAY && !i.history.some(h => h.ts > i.crisisAt && h.status === 'sent'))
    options.push({ w: 100, r: { kind: 'care', instruction: T(I.care) } })
  for (const m of fresh) {
    if (!m.eventAt || !['event', 'promise'].includes(m.kind)) continue
    if (m.eventAt > i.now && m.eventAt - i.now < 36 * HOUR)
      options.push({ w: 8, r: { kind: 'upcoming', ref: m.id, instruction: T(I.upcoming, { text: m.text, when: when(m.eventAt, i.now, lang) }) } })
    else if (m.eventAt < i.now - 2 * HOUR && i.now - m.eventAt < 3 * DAY)
      options.push({ w: 9, r: { kind: 'followup', ref: m.id, instruction: T(I.followup, { text: m.text, when: when(m.eventAt, i.now, lang) }) } })
  }
  for (const m of fresh.filter(m => m.kind === 'promise' && !m.eventAt && i.now - m.createdAt < 14 * DAY).slice(0, 2))
    options.push({ w: 5, r: { kind: 'promise', ref: m.id, instruction: T(I.promise, { text: m.text }) } })
  for (const m of fresh.filter(m => ['event', 'preference', 'profile'].includes(m.kind) && i.now - m.createdAt < 7 * DAY && m.importance >= 5).slice(0, 3))
    options.push({ w: 2, r: { kind: 'topic', ref: m.id, instruction: T(I.topic, { text: m.text }) } })
  for (const e of i.todayEvents.slice(-2))
    options.push({ w: 4, r: { kind: 'share', ref: 'day:' + e, instruction: T(I.share, { text: e }) } })
  const gapDays = (i.now - i.lastTalk) / DAY
  if (gapDays >= 2) options.push({ w: 3, r: { kind: 'miss', instruction: T(I.miss, { n: Math.floor(gapDays) }) } })
  options.push({ w: 1.5, r: { kind: 'random', instruction: T(I.random, { text: i.doing }) } })
  options.push({ w: 0.8, r: { kind: 'question', instruction: T(I.question) } })
  const lastKind = i.history.filter(h => h.status === 'sent').at(-1)?.reason
  for (const o of options) if (o.r.kind === lastKind && o.w < 50) o.w *= 0.3 // not the same kind of opener twice in a row

  const total = options.reduce((s, o) => s + o.w, 0)
  let x = i.rand() * total
  const chosen = options.find(o => (x -= o.w) < 0)?.r ?? pick(i.rand, options).r
  return { ...chosen, instruction: (chosen.instruction + T(I.tail)).replaceAll('{U}', i.U) }
}

/** She is hungry (fullness ≤ 25, not near a meal): ask for something to eat. At most once a day (index.ts checks). */
export function hungryReason(lang: Lang, U: string, fullness: number): Reason {
  const instruction = BODY[lang].hungry.replaceAll('{n}', String(Math.round(fullness))) + tFor(lang, I.tail, { U: '{U}' })
  return { kind: 'hungry', instruction: instruction.replaceAll('{U}', U) }
}
