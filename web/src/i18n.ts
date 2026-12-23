import { useSyncExternalStore } from 'react'
import { fmtAgo, fmtCompact, fmtDate, fmtNumber, getLang, LANG_NAMES, LANGS, onLangChange, resolveLang, setLang, t, tFor, tk, type Lang } from '../../src/i18n/index.ts'

// The page speaks config.ui.language ('system' = this browser's language: zh-TW/HK/Hant -> 繁體, other zh -> 简体, the rest English).
// t('正在读设置…') with the zh-CN text as the key; t('给{name}换个头像', { name }). Dictionaries live in src/i18n (web: areas/web.ts).
// A switch takes effect at once: the root calls useLang(), so the whole tree renders again.

export { t, tFor, tk, onLangChange, LANGS, LANG_NAMES, fmtAgo, fmtCompact, fmtDate, fmtNumber }
export type { Lang }
export type LangPref = Lang | 'system'

const KEY = 'openfish:lang' // the last choice on this device, so the first paint (and the pairing page) speak it too
const store = (() => { try { return localStorage } catch { return null } })()
const known = (v: unknown): v is LangPref => v === 'system' || v === 'zh-CN' || v === 'zh-TW' || v === 'en' || v === 'ja'

/** Browser languages in order of preference; the first one decides. */
export const browserLang = (): Lang => resolveLang(navigator.languages?.[0] || navigator.language || 'en')

// Latin/digits first (Segoe UI on Windows), then the CJK faces: fallback is per glyph, so a Chinese sentence
// gets Segoe UI for "map"/"12:52" and Microsoft YaHei UI for the hanzi. Putting a CJK font first makes Windows
// draw Latin with YaHei's poorly hinted Latin glyphs, which look blurry at UI sizes.
const FONTS: Record<Lang, string> = {
  'zh-CN': '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, "PingFang SC", "HarmonyOS Sans SC", "MiSans", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", "Hiragino Sans GB", sans-serif',
  'zh-TW': '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, "PingFang TC", "Microsoft JhengHei UI", "Microsoft JhengHei", "Noto Sans CJK TC", "Source Han Sans TC", sans-serif',
  en: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, Roboto, "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei UI", sans-serif',
  ja: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Meiryo", "Noto Sans CJK JP", "Source Han Sans JP", sans-serif',
}

let pref: LangPref = (() => { const v = store?.getItem(KEY); return known(v) ? v : 'system' })()

function paint(l: Lang) {
  const d = document.documentElement
  d.lang = l
  d.style.setProperty('--font', FONTS[l])
  document.getElementById('manifest')?.setAttribute('href', l === 'zh-CN' ? '/manifest.webmanifest' : `/manifest.${l}.webmanifest`)
}
onLangChange(paint)
setLang(pref === 'system' ? browserLang() : pref)
paint(getLang())
addEventListener('languagechange', () => { if (pref === 'system') setLang(browserLang()) })

export const uiLang = getLang
export const langPref = () => pref
/** Follows config.ui.language; also remembered on this device for the next first paint. */
export function setLangPref(p: string | undefined | null) {
  pref = known(p) ? p : 'system'
  try { store?.setItem(KEY, pref) } catch { /* private mode */ }
  setLang(pref === 'system' ? browserLang() : pref)
}
const subscribe = (f: () => void) => onLangChange(() => f())
export const useLang = () => useSyncExternalStore(subscribe, getLang)

// ---------- formats used across the page ----------
export const num = (n: number) => fmtNumber(n)
export const hm = (ts: number) => new Intl.DateTimeFormat(getLang() === 'en' ? 'en-US' : getLang() === 'ja' ? 'ja-JP' : getLang(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ts)

/** 今天 / 昨天 / 星期三 / 12月17日 / 2025年12月17日, in the page language. */
export function dayLabel(ts: number, now = Date.now()): string {
  const d = new Date(ts), n = new Date(now)
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(n) - start(d)) / 86400000)
  if (diff === 0) return t('今天')
  if (diff === 1) return t('昨天')
  const loc = getLang() === 'en' ? 'en-US' : getLang() === 'ja' ? 'ja-JP' : getLang()
  if (diff > 0 && diff < 7) return new Intl.DateTimeFormat(loc, { weekday: 'long' }).format(d)
  const o: Intl.DateTimeFormatOptions = getLang() === 'en' ? { month: 'short', day: 'numeric' } : { month: 'long', day: 'numeric' }
  if (d.getFullYear() !== n.getFullYear()) o.year = 'numeric'
  return new Intl.DateTimeFormat(loc, o).format(d)
}
/** 刚刚 / 5 分钟前 / … then the day. */
export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return t('刚刚')
  if (s < 86400) return fmtAgo(ts, now)
  return dayLabel(ts, now)
}
