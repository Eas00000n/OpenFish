// Translations. The zh-CN source string is the key: t('设置') -> 'Settings' / '設定'.
// No node imports: the web bundle and the desktop shell use this file unchanged.
import type { Lang } from '../types.ts'
import en from './en.ts'
import zhTW from './zh-TW.ts'
import ja from './ja.ts'
import { areas } from './areas/index.ts'

export type { Lang }
/** An English entry may be split by number: picked with vars.n (or vars.count). */
export type Entry = string | { one: string; other: string }
export type Dict = Record<string, Entry>
export interface AreaDict { en: Dict; 'zh-TW': Record<string, string>; ja?: Dict }
export type Vars = Record<string, string | number>

export const LANGS: Lang[] = ['zh-CN', 'zh-TW', 'en', 'ja']
/** Names in their own language, for language pickers. */
export const LANG_NAMES: Record<Lang, string> = { 'zh-CN': '简体中文', 'zh-TW': '繁體中文', en: 'English', ja: '日本語' }

function merge(base: Dict, lang: 'en' | 'zh-TW' | 'ja'): Dict {
  const out: Dict = { ...base }
  for (const a of areas) if (a[lang]) Object.assign(out, a[lang])
  return out
}
const dicts: Record<'en' | 'zh-TW' | 'ja', Dict> = { en: merge(en, 'en'), 'zh-TW': merge(zhTW, 'zh-TW'), ja: merge(ja, 'ja') }
/** Dictionaries only the server needs (her own texts), added when their module loads, so the web bundle stays small. */
export const serverAreas: [string, AreaDict][] = []
export function addArea(name: string, a: AreaDict): void {
  if (serverAreas.some(x => x[0] === name)) return
  serverAreas.push([name, a])
  Object.assign(dicts.en, a.en)
  Object.assign(dicts['zh-TW'], a['zh-TW'])
  if (a.ja) Object.assign(dicts.ja, a.ja)
}

/** 'zh-HK', 'zh-Hant-TW' -> zh-TW; other zh -> zh-CN; 'ja'/'ja-JP' -> ja; everything else -> en. */
export function resolveLang(pref?: string | null): Lang {
  if (!pref || pref === 'system') pref = systemLocale()
  const p = pref.toLowerCase().replace('_', '-')
  if (p === 'zh-tw' || p === 'en' || p === 'zh-cn' || p === 'ja') return (p === 'en' ? 'en' : p === 'zh-tw' ? 'zh-TW' : p === 'ja' ? 'ja' : 'zh-CN')
  if (p.startsWith('ja')) return 'ja'
  if (p.startsWith('zh')) return /hant|-tw|-hk|-mo/.test(p) ? 'zh-TW' : 'zh-CN'
  return 'en'
}
function systemLocale(): string {
  const nav = (globalThis as { navigator?: { language?: string } }).navigator
  try { return nav?.language || Intl.DateTimeFormat().resolvedOptions().locale || 'zh-CN' } catch { return 'zh-CN' }
}

let pref: Lang | 'system' = 'zh-CN'
let current: Lang = 'zh-CN'
const listeners = new Set<(l: Lang) => void>()

/** Server: the process-wide UI language (config.ui.language). Browser: the page language. */
export function setLang(l: Lang | 'system' | undefined | null): Lang {
  pref = l || 'system'
  const next = resolveLang(pref)
  if (next !== current) { current = next; for (const fn of listeners) fn(next) }
  return current
}
export function getLang(): Lang { return current }
export function getLangPref(): Lang | 'system' { return pref }
export function onLangChange(fn: (l: Lang) => void): () => void { listeners.add(fn); return () => listeners.delete(fn) }

export function fill(s: string, vars?: Vars): string {
  if (!vars) return s
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

const plural = new Map<string, Intl.PluralRules>()
function pick(e: Entry, lang: Lang, vars?: Vars): string {
  if (typeof e === 'string') return e
  const n = Number(vars?.n ?? vars?.count ?? 0)
  let pr = plural.get(lang)
  if (!pr) plural.set(lang, (pr = new Intl.PluralRules(locale(lang))))
  return pr.select(n) === 'one' ? e.one : e.other
}

/** Text in a given language, e.g. for a pet whose own language differs from the UI. */
export function tFor(lang: Lang, zh: string, vars?: Vars): string {
  if (lang === 'zh-CN') return fill(zh, vars)
  const e = dicts[lang][zh]
  return fill(e === undefined ? zh : pick(e, lang, vars), vars)
}
let back: Map<string, string> | null = null
let backAreas = -1
/** A finished sentence (no {vars}) kept in one language, said again in another: a status saved while the page was
 *  in English and read after a switch to Chinese. Text that is not a known sentence comes back unchanged. */
export function relang(text: string, lang: Lang): string {
  if (!text) return text
  if (!back || backAreas !== serverAreas.length) {
    back = new Map()
    backAreas = serverAreas.length
    for (const l of ['en', 'zh-TW', 'ja'] as const) for (const [zh, e] of Object.entries(dicts[l])) if (typeof e === 'string' && !zh.includes('{')) back.set(e, zh)
  }
  const zh = back.get(text) ?? text
  return zh.includes('{') ? text : tFor(lang, zh)
}
/** Text in the current UI language. */
export function t(zh: string, vars?: Vars): string { return tFor(current, zh, vars) }
/** Marks a string as a key that is translated later with t(variable), e.g. in a list of labels. Returns it unchanged. */
export function tk(zh: string): string { return zh }
/** Is there a translation for this key? (tests, fallbacks) */
export function has(lang: Lang, zh: string): boolean { return lang === 'zh-CN' || dicts[lang][zh] !== undefined }
export function dict(lang: 'en' | 'zh-TW' | 'ja'): Dict { return dicts[lang] }

/** Pick one of ready-made texts (long prompts, lists) by language. Falls back to en if ja is omitted. */
export function byLang<T>(lang: Lang, v: { 'zh-CN': T; 'zh-TW': T; en: T; ja?: T }): T { return (lang === 'ja' ? (v.ja ?? v.en) : v[lang]) }

// ---------- dates and numbers ----------
export function locale(lang: Lang = current): string { return lang === 'en' ? 'en-US' : lang === 'ja' ? 'ja-JP' : lang }

export function fmtNumber(n: number, lang: Lang = current, o?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(locale(lang), o).format(n)
}
/** 12000 -> 1.2万 / 1.2萬 / 12K */
export function fmtCompact(n: number, lang: Lang = current): string {
  return new Intl.NumberFormat(locale(lang), { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}
/** 'date' 12月17日 / Dec 17; 'time' 21:05 / 9:05 PM; 'datetime' both; 'weekday' 星期三 / Wednesday */
export function fmtDate(ts: number | Date, style: 'date' | 'time' | 'datetime' | 'weekday' | 'full' = 'datetime', lang: Lang = current): string {
  const d = typeof ts === 'number' ? new Date(ts) : ts
  const o: Intl.DateTimeFormatOptions =
    style === 'date' ? { month: 'short', day: 'numeric' }
    : style === 'time' ? { hour: 'numeric', minute: '2-digit', hour12: lang === 'en' }
    : style === 'weekday' ? { weekday: 'long' }
    : style === 'full' ? { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: lang === 'en' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: lang === 'en' }
  return new Intl.DateTimeFormat(locale(lang), o).format(d)
}
/** 3 分钟前 / 3 分鐘前 / 3 minutes ago; 'now' under a minute. */
export function fmtAgo(ts: number, now = Date.now(), lang: Lang = current): string {
  const s = Math.round((ts - now) / 1000)
  const rtf = new Intl.RelativeTimeFormat(locale(lang), { numeric: 'auto' })
  const a = Math.abs(s)
  if (a < 60) return rtf.format(0, 'second')
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute')
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour')
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day')
  if (a < 86400 * 365) return rtf.format(Math.round(s / (86400 * 30)), 'month')
  return rtf.format(Math.round(s / (86400 * 365)), 'year')
}
/** 1 小时 20 分钟 / 1 小時 20 分鐘 / 1 hr 20 min */
export function fmtDuration(ms: number, lang: Lang = current): string {
  const m = Math.max(0, Math.round(ms / 60000)), h = Math.floor(m / 60), r = m % 60
  if (lang === 'en') return h ? (r ? `${h} hr ${r} min` : `${h} hr`) : `${m} min`
  if (lang === 'ja') return h ? (r ? `${h} 時間 ${r} 分` : `${h} 時間`) : `${m} 分`
  const [H, M] = lang === 'zh-TW' ? ['小時', '分鐘'] : ['小时', '分钟']
  return h ? (r ? `${h} ${H} ${r} ${M}` : `${h} ${H}`) : `${m} ${M}`
}
/** 'a, b and c' / 'a、b 和 c' / 'a、b 和 c' */
export function fmtList(items: string[], lang: Lang = current): string {
  return new Intl.ListFormat(locale(lang), { type: 'conjunction' }).format(items)
}
