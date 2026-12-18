import type { ThemeId } from './api.ts'

// Look and text size are per device (a phone and a computer often want different ones).
// The server copy in config.ui only fills in for a device that has never chosen.
const KEY_THEME = 'openfish:theme', KEY_FS = 'openfish:fs'
export const FS_MIN = 0.8, FS_MAX = 1.6
const BG: Record<Exclude<ThemeId, 'system'>, string> = { light: '#ffffff', dark: '#171717', navy: '#071330' }

const store = (() => { try { return localStorage } catch { return null } })()
const read = (k: string) => store?.getItem(k) ?? null
const write = (k: string, v: string) => { try { store?.setItem(k, v) } catch { /* private mode */ } }

const dark = matchMedia('(prefers-color-scheme: dark)')
// Windows draws classic scrollbars (arrows, grey track); styles.css gives them the app's rounded thumb there only.
if (/Windows/i.test(navigator.userAgent)) document.documentElement.dataset.os = 'win'
let pref: ThemeId = (read(KEY_THEME) as ThemeId) || 'system'
const listeners = new Set<() => void>()

export const resolved = (p: ThemeId = pref): Exclude<ThemeId, 'system'> =>
  p === 'system' ? (dark.matches ? 'dark' : 'light') : (p in BG ? p as Exclude<ThemeId, 'system'> : 'light')

function paint() {
  const t = resolved()
  document.documentElement.dataset.theme = t
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BG[t])
  for (const f of listeners) f()
}
dark.addEventListener('change', () => { if (pref === 'system') paint() })

export const themePref = () => pref
export const hasLocalTheme = () => read(KEY_THEME) !== null
export function setTheme(p: ThemeId, remember = true) {
  pref = p
  if (remember) write(KEY_THEME, p)
  paint()
}
export const onTheme = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }

export const normScale = (v: number) => {
  const s = v > 3 ? v / 100 : v // accept 1.2 or 120
  return Math.min(FS_MAX, Math.max(FS_MIN, Number.isFinite(s) && s > 0 ? s : 1))
}
export const localScale = () => { const v = parseFloat(read(KEY_FS) ?? ''); return Number.isFinite(v) ? normScale(v) : null }
export function setScale(v: number, remember = true) {
  const s = normScale(v)
  document.documentElement.style.setProperty('--fs', String(s))
  if (remember) write(KEY_FS, String(s))
  return s
}
export const currentScale = () => localScale() ?? (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs')) || 1)

/** Applies the server's choice only where this device has not chosen itself. */
export function adoptServerUi(ui: { theme?: ThemeId; fontScale?: number } | undefined) {
  if (!ui) return
  if (!hasLocalTheme() && ui.theme) setTheme(ui.theme, false)
  if (localScale() === null && ui.fontScale) setScale(ui.fontScale, false)
}

// The tab icon follows her avatar: a round crop of the picture, or the emoji drawn on a soft disc.
let lastIcon = ''
export function setTabIcon(avatar: string | undefined) {
  const link = document.getElementById('favicon') as HTMLLinkElement | null
  if (!link || !avatar || avatar === lastIcon) return
  lastIcon = avatar
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  const done = () => { try { link.href = c.toDataURL('image/png') } catch { /* tainted */ } }
  g.beginPath(); g.arc(32, 32, 32, 0, Math.PI * 2); g.closePath()
  if (/^(\/|https?:|data:|blob:)/.test(avatar)) {
    const img = new Image()
    img.onload = () => {
      g.save(); g.clip()
      const s = Math.min(img.width, img.height)
      g.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 64, 64)
      g.restore(); done()
    }
    img.src = avatar
  } else {
    g.fillStyle = '#e9ecef'; g.fill()
    g.font = '40px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'
    g.textAlign = 'center'; g.textBaseline = 'middle'
    g.fillText(avatar, 32, 35); done()
  }
}
