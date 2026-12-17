// Small shared helpers: a seeded random generator and local-time arithmetic.
import type { Lang } from '../types.ts'
import { tFor } from '../i18n/index.ts'

export function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

/** mulberry32: same seed, same sequence. */
export function rng(seed: number | string): () => number {
  let a = typeof seed === 'string' ? hash(seed) : seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function pick<T>(r: () => number, xs: readonly T[]): T {
  return xs[Math.floor(r() * xs.length) % xs.length]
}

export function sample<T>(r: () => number, xs: readonly T[], n: number): T[] {
  const a = xs.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a.slice(0, Math.max(0, n))
}

export const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x))

export const MIN = 60_000
export const HOUR = 3_600_000
export const DAY = 86_400_000
export const WEEK = '日一二三四五六' // i18n-ok: weekday digits for the zh note

/** Her day starts at 05:00 local: up past midnight still belongs to the previous day. */
export const DAY_START_H = 5

export function dayKey(ts: number): string {
  const d = new Date(ts - DAY_START_H * HOUR)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Local midnight of the calendar date named by a day key. */
export function midnightOf(key: string): number {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d).getTime()
}

/** Timestamp for minute-of-day (may be > 1440 for after midnight) on that key's date. */
export function at(key: string, minuteOfDay: number): number {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d, 0, minuteOfDay).getTime()
}

export function prevKey(key: string): string {
  return dayKey(midnightOf(key) + DAY_START_H * HOUR - 12 * HOUR)
}

export const pad = (n: number) => String(n).padStart(2, '0')
export const hhmm = (ts: number) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }

export function gapText(ms: number, lang: Lang = 'zh-CN'): string {
  if (ms < 3 * MIN) return tFor(lang, '刚刚还在聊')
  if (ms < HOUR) return tFor(lang, '{n} 分钟', { n: Math.round(ms / MIN) })
  if (ms < DAY) return tFor(lang, '{n} 小时', { n: Math.round(ms / HOUR) })
  return tFor(lang, '{n} 天', { n: Math.round(ms / DAY) })
}

/** 「，距上次聊天5 小时」 for the 【现在】 note. */
export function gapPhrase(lang: Lang, ms: number): string {
  return ms < 3 * MIN ? tFor(lang, '，刚刚还在聊') : tFor(lang, '，距上次聊天{gap}', { gap: gapText(ms, lang) })
}

/** 12月17日 周三 / Wed, Dec 17 */
export function noteDate(lang: Lang, ts: number): string {
  const d = new Date(ts)
  if (lang === 'en') return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
  return tFor(lang, '{m}月{d}日 周{w}', { m: d.getMonth() + 1, d: d.getDate(), w: WEEK[d.getDay()] })
}

/** Minute of day (may pass 1440) as a clock time: 0:15 / 12:15am */
export function clockOf(lang: Lang, m: number): string {
  const h = Math.floor(m / 60) % 24, mm = String(m % 60).padStart(2, '0')
  if (lang !== 'en') return `${h}:${mm}`
  return `${h % 12 || 12}${mm === '00' ? '' : ':' + mm}${h < 12 ? 'am' : 'pm'}`
}
