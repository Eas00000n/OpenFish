// i18n-prompts: date words of the three languages, picked by the lang argument or by the language of the memory text.
// Dates in local time. Memory stores absolute dates; relative wording is made fresh when it is shown.
import type { Lang } from '../i18n/index.ts'
import { toSimplified } from './text.ts'
const DAY = 86_400_000
const WD = '日一二三四五六'
const WD_INDEX: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 }

export function dayStart(ts: number): number { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime() }
/** Monday 00:00 of ts's week. */
export function weekStart(ts: number): number { const d = new Date(dayStart(ts)); return d.getTime() - ((d.getDay() + 6) % 7) * DAY }
function addDays(ts: number, n: number): number { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime() }
const daysBetween = (a: number, b: number) => Math.round((dayStart(b) - dayStart(a)) / DAY)

export function isoDay(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const EN_WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const EN_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The language a piece of memory text is written in: Chinese (Traditional when it has Traditional characters) or English. */
export function textLang(text: string): Lang {
  if (!/[㐀-鿿]/.test(text || '')) return /[a-z]/i.test(text || '') ? 'en' : 'zh-CN'
  return toSimplified(text) !== text ? 'zh-TW' : 'zh-CN'
}

export const weekday = (ts: number, lang: Lang = 'zh-CN') =>
  lang === 'en' ? EN_WD[new Date(ts).getDay()] : (lang === 'zh-TW' ? '週' : '周') + WD[new Date(ts).getDay()]

/** 12月20日（周六） / Sat, Dec 20; with the year when it is not refTs's year. */
export function fmtDay(ts: number, refTs?: number, withWeekday = true, lang: Lang = 'zh-CN'): string {
  const d = new Date(ts)
  const otherYear = refTs !== undefined && new Date(refTs).getFullYear() !== d.getFullYear()
  if (lang === 'en') {
    const day = `${EN_MON[d.getMonth()]} ${d.getDate()}` + (otherYear ? `, ${d.getFullYear()}` : '')
    return withWeekday ? `${weekday(ts, lang)}, ${day}` : day
  }
  const y = otherYear ? `${d.getFullYear()}年` : ''
  return `${y}${d.getMonth() + 1}月${d.getDate()}日` + (withWeekday ? `（${weekday(ts, lang)}）` : '')
}
export function partOfDay(ts: number, lang: Lang = 'zh-CN'): string {
  const h = new Date(ts).getHours()
  const i = h < 5 ? 0 : h < 11 ? 1 : h < 13 ? 2 : h < 18 ? 3 : 4
  return (lang === 'en' ? ['early morning', 'morning', 'noon', 'afternoon', 'evening'] : ['凌晨', '上午', '中午', '下午', '晚上'])[i]
}

/** Natural wording for a past or future moment seen from now: 昨天 / 上周三 / 下周六 / 3月2日 (or yesterday / last Wed / Mar 2). */
export function relDay(ts: number, now: number, lang: Lang = 'zh-CN'): string {
  const n = daysBetween(now, ts)
  const en = lang === 'en', tw = lang === 'zh-TW'
  if (n === 0) return en ? 'today' : '今天'
  if (n === -1) return en ? 'yesterday' : '昨天'
  if (n === -2) return en ? 'the day before yesterday' : '前天'
  if (n === 1) return en ? 'tomorrow' : '明天'
  if (n === 2) return en ? 'the day after tomorrow' : tw ? '後天' : '后天'
  const w = en ? EN_WD[new Date(ts).getDay()] : WD[new Date(ts).getDay()]
  const wk = Math.round((weekStart(ts) - weekStart(now)) / (7 * DAY))
  if (wk === 0) return en ? 'this ' + w : (tw ? '這週' : '这周') + w
  if (wk === -1) return en ? 'last ' + w : (tw ? '上週' : '上周') + w
  if (wk === 1) return en ? 'next ' + w : (tw ? '下週' : '下周') + w
  if (n < 0 && n > -31) return n > -21 ? (en ? `${-n} days ago` : `${-n}天前`) : en ? 'about a month ago' : tw ? '差不多一個月前' : '差不多一个月前'
  return fmtDay(ts, now, false, lang)
}

/** 'YYYY-MM-DD' or 'YYYY-MM-DD HH:mm' (also with / or 年月日) -> ms, else undefined. */
export function parseWhen(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined
  const m = s.match(/(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})日?(?:\D+(\d{1,2})[:：点](\d{2})?)?/)
  if (!m) return undefined
  const d = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0)
  return isNaN(d.getTime()) ? undefined : d.getTime()
}

const REL = /(大[后後]天|[后後]天|明天|明早|明晚|今天|今早|今晚|昨天|昨晚|前天|(?:下下|下|这|這|本|上)?(?:个|個)?(?:周|週|星期|礼拜|禮拜)([一二三四五六日天]))/g
const REL_EN = /\b(?:on\s+)?(the day after tomorrow|the day before yesterday|tomorrow(?:\s+(?:morning|night|evening))?|tonight|today|this (?:morning|evening)|yesterday(?:\s+(?:morning|evening))?|last night|(?:(next|this|last|coming)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b(?!s)/gi

/** Rewrites relative day words into absolute dates seen from refTs (when it was said). Returns the text and the first date found. */
export function absolutize(text: string, refTs: number): { text: string; at?: number } {
  let at: number | undefined
  const base = dayStart(refTs)
  const ws = weekStart(refTs)
  const day = (wd: string, which: string) => {
    const want = WD_INDEX[wd.toLowerCase()]
    const inWeek = (k: number) => addDays(ws, k * 7 + ((want + 6) % 7))
    if (/^下下/.test(which)) return inWeek(2)
    if (/^(下|next)/i.test(which)) return inWeek(1)
    if (/^(上|last)/i.test(which)) return inWeek(-1)
    if (/^(这|這|本|this)/i.test(which)) return inWeek(0)
    const t = inWeek(0)
    return t < base ? inWeek(1) : t // bare 周三 / Friday: the next one
  }
  if (textLang(text) === 'en') {
    const out = text.replace(REL_EN, (all, word: string, which: string | undefined, wd: string | undefined, off: number, whole: string) => {
      if (wd && !which && /\b(every|each)\s+$/i.test(whole.slice(Math.max(0, off - 6), off))) return all // every Wednesday is not a date
      const w = word.toLowerCase()
      let t: number, part = ''
      if (wd) t = day(wd, which ?? '')
      else {
        const k = /after tomorrow/.test(w) ? 2 : /before yesterday/.test(w) ? -2 : /^tomorrow/.test(w) ? 1 : /^(yesterday|last night)/.test(w) ? -1 : 0
        t = addDays(base, k)
        part = /morning/.test(w) ? 'morning' : /(night|evening|tonight)/.test(w) ? 'evening' : ''
      }
      at ??= t
      const s = part ? `on the ${part} of ${fmtDay(t, refTs, false, 'en')}` : `on ${fmtDay(t, refTs, !!wd, 'en')}`
      return /^[A-Z]/.test(all) ? s[0].toUpperCase() + s.slice(1) : s
    })
    return { text: out, at }
  }
  const lang = textLang(text)
  const out = text.replace(REL, (all, word: string, wd: string | undefined, off: number, whole: string) => {
    if (!/^(下|这|這|本|上)/.test(word) && /[每逢一两兩几幾\d][个個]?$/.test(whole.slice(Math.max(0, off - 2), off))) return all // 每周三 / 一周三次 are not dates
    let t: number | undefined, suffix = ''
    if (wd) t = day(wd, word)
    else {
      const k: Record<string, number> = { 大后天: 3, 大後天: 3, 后天: 2, 後天: 2, 明天: 1, 明早: 1, 明晚: 1, 今天: 0, 今早: 0, 今晚: 0, 昨天: -1, 昨晚: -1, 前天: -2 }
      t = addDays(base, k[word])
      if (/早$/.test(word)) suffix = '早上'
      if (/晚$/.test(word)) suffix = '晚上'
    }
    if (t === undefined) return all
    at ??= t
    return fmtDay(t, refTs, !!wd, lang) + suffix
  })
  return { text: out, at }
}

export const RELATIVE_LEFT = /(明天|[后後]天|昨天|前天|下[周週]|上[周週]|下[个個]月|上[个個]月|明年|去年|今晚|明晚|\btomorrow\b|\byesterday\b|\btonight\b|\b(?:next|last) (?:week|month|year)\b)/i
