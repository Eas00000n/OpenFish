// Dates in local time. Memory stores absolute dates; relative wording is made fresh when it is shown.
const DAY = 86_400_000
const WD = '日一二三四五六'
const WD_INDEX: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

export function dayStart(ts: number): number { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime() }
/** Monday 00:00 of ts's week. */
export function weekStart(ts: number): number { const d = new Date(dayStart(ts)); return d.getTime() - ((d.getDay() + 6) % 7) * DAY }
function addDays(ts: number, n: number): number { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime() }
const daysBetween = (a: number, b: number) => Math.round((dayStart(b) - dayStart(a)) / DAY)

export function isoDay(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export const weekday = (ts: number) => '周' + WD[new Date(ts).getDay()]

/** 12月20日（周六）; with the year when it is not refTs's year. */
export function fmtDay(ts: number, refTs?: number, withWeekday = true): string {
  const d = new Date(ts)
  const y = refTs !== undefined && new Date(refTs).getFullYear() !== d.getFullYear() ? `${d.getFullYear()}年` : ''
  return `${y}${d.getMonth() + 1}月${d.getDate()}日` + (withWeekday ? `（${weekday(ts)}）` : '')
}
export function partOfDay(ts: number): string {
  const h = new Date(ts).getHours()
  return h < 5 ? '凌晨' : h < 11 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上'
}

/** Natural wording for a past or future moment seen from now: 昨天 / 上周三 / 下周六 / 3月2日. */
export function relDay(ts: number, now: number): string {
  const n = daysBetween(now, ts)
  if (n === 0) return '今天'
  if (n === -1) return '昨天'
  if (n === -2) return '前天'
  if (n === 1) return '明天'
  if (n === 2) return '后天'
  const w = WD[new Date(ts).getDay()]
  const wk = Math.round((weekStart(ts) - weekStart(now)) / (7 * DAY))
  if (wk === 0) return '这周' + w
  if (wk === -1) return '上周' + w
  if (wk === 1) return '下周' + w
  if (n < 0 && n > -31) return n > -21 ? `${-n}天前` : '差不多一个月前'
  return fmtDay(ts, now, false)
}

/** 'YYYY-MM-DD' or 'YYYY-MM-DD HH:mm' (also with / or 年月日) -> ms, else undefined. */
export function parseWhen(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined
  const m = s.match(/(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})日?(?:\D+(\d{1,2})[:：点](\d{2})?)?/)
  if (!m) return undefined
  const d = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0)
  return isNaN(d.getTime()) ? undefined : d.getTime()
}

const REL = /(大后天|后天|明天|明早|明晚|今天|今早|今晚|昨天|昨晚|前天|(?:下下|下|这|本|上)?(?:个)?(?:周|星期|礼拜)([一二三四五六日天]))/g

/** Rewrites relative day words into absolute dates seen from refTs (when it was said). Returns the text and the first date found. */
export function absolutize(text: string, refTs: number): { text: string; at?: number } {
  let at: number | undefined
  const out = text.replace(REL, (all, word: string, wd: string | undefined, off: number, whole: string) => {
    if (!/^(下|这|本|上)/.test(word) && /[每逢一两几\d]个?$/.test(whole.slice(Math.max(0, off - 2), off))) return all // 每周三 / 一周三次 are not dates
    let t: number | undefined, suffix = ''
    const base = dayStart(refTs)
    if (wd) {
      const want = WD_INDEX[wd]
      const ws = weekStart(refTs)
      const inWeek = (k: number) => addDays(ws, k * 7 + ((want + 6) % 7))
      if (/^下下/.test(word)) t = inWeek(2)
      else if (/^下/.test(word)) t = inWeek(1)
      else if (/^上/.test(word)) t = inWeek(-1)
      else if (/^(这|本)/.test(word)) t = inWeek(0)
      else { t = inWeek(0); if (t < base) t = inWeek(1) } // bare 周三: the next one
    } else {
      const k: Record<string, number> = { 大后天: 3, 后天: 2, 明天: 1, 明早: 1, 明晚: 1, 今天: 0, 今早: 0, 今晚: 0, 昨天: -1, 昨晚: -1, 前天: -2 }
      t = addDays(base, k[word])
      if (/早$/.test(word)) suffix = '早上'
      if (/晚$/.test(word)) suffix = '晚上'
    }
    if (t === undefined) return all
    at ??= t
    return fmtDay(t, refTs, !!wd) + suffix
  })
  return { text: out, at }
}

export const RELATIVE_LEFT = /(明天|后天|昨天|前天|下周|上周|下个月|上个月|明年|去年|今晚|明晚)/
