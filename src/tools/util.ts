import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fmtDate, getLang, getLangPref, resolveLang, t, type Lang } from '../i18n/index.ts'
import type { App, ToolResult } from '../types.ts'

export function fail(text: string): ToolResult {
  return { text, isError: true }
}

export function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : v == null ? fallback : String(v)
}

/** Shortens text for labels and approval details. */
export function short(s: unknown, n = 24): string {
  const t = str(s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

/** Keeps the head and the tail of long output. */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s
  const head = Math.floor(max * 0.35)
  const tail = max - head
  return `${s.slice(0, head)}\n…` + t('（中间省略 {n} 字）', { n: s.length - max }) + `…\n${s.slice(-tail)}`
}

export function expandHome(p: string): string {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2))
  return p
}

export function workspaceDir(app: App): string {
  const w = path.resolve(expandHome(app.config.get().tools.workspace || '~/OpenFish-files'))
  fs.mkdirSync(w, { recursive: true })
  return realpathLoose(w)
}

/** realpath that also works for paths that don't exist yet: resolves the nearest existing ancestor. */
export function realpathLoose(p: string): string {
  let cur = path.resolve(p)
  const rest: string[] = []
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest.reverse())
    } catch {
      const parent = path.dirname(cur)
      if (parent === cur) return path.resolve(p)
      rest.push(path.basename(cur))
      cur = parent
    }
  }
}

const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32'
const norm = (p: string) => (caseInsensitive ? p.toLowerCase() : p)

export function isInside(child: string, parent: string): boolean {
  const c = norm(child), p = norm(parent)
  if (c === p) return true
  return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}

export function decodeText(buf: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return new TextDecoder('gb18030').decode(buf) // old Chinese Windows files
  }
}

export function looksBinary(buf: Uint8Array): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', copy: '©', reg: '®', times: '×', yen: '¥', ensp: ' ', emsp: ' ', laquo: '«', raquo: '»', bull: '•',
}
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

export function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
}

/** 2026年12月18日 周五 08:30 in Chinese, the locale's own full date elsewhere. */
export function fmtTime(ts: number, lang: Lang = getLang()): string {
  if (lang !== 'zh-CN') return fmtDate(ts, 'full', lang)
  const d = new Date(ts)
  const wd = '日一二三四五六'[d.getDay()] // i18n-ok: zh-CN only
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 周${wd} ${p(d.getHours())}:${p(d.getMinutes())}` // i18n-ok: zh-CN only
}

export function errText(e: unknown): string {
  const err = e as { name?: string; code?: string; message?: string }
  if (err?.name === 'AbortError') return t('被打断了（超时或者主人叫停）')
  return err?.message || String(e)
}

/** The language she speaks: her own `lang` if the pet has one, else the UI language. */
export function petLang(app: App): Lang {
  const c = app.config.get() as ReturnType<App['config']['get']> & { lang?: string }
  let own: unknown = c.lang
  try {
    own ??= (app.life as unknown as { lang?: () => string } | undefined)?.lang?.()
  } catch {}
  return resolveLang(typeof own === 'string' ? own : c.ui?.language ?? getLangPref())
}
