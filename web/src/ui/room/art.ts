// Her room picture in layers (web/public/art/live/, made by package F from the owner's own art): per scene and outfit a
// room (.bg, opaque), her alone (.base, transparent, same frame) and a few faces. layout.json has, per key, the faces,
// the point under her feet (squash anchor), the aspect ratio and a 96×54 grid of which part of her is where.
import { useEffect, useState } from 'react'
import type { PetStatus } from '../../api.ts'

export type LiveChar = 'whale' | 'hakimi'
export interface Lay { faces: string[]; foot: [number, number]; ar: number; z?: { w: number; h: number; r: string } }
// bg: scenes that share another key's room picture (a new outfit in the same room) say whose: {"anime-summer": "anime-tophat"} or an absolute "/art/live/..." path
export interface LiveArt { base: string; keys: Set<string>; faces: Record<string, string[]>; flat: Set<string>; lay: Record<string, Lay>; bg: Record<string, string> }

const BASE: Record<LiveChar, string> = { whale: '/art/live', hakimi: '/art/hakimi/live' }
const loading: Partial<Record<LiveChar, Promise<LiveArt | null>>> = {}
const artCache: Partial<Record<LiveChar, LiveArt | null>> = {}
/** The index and layout, fetched once per character. null: no layered art (an older build, or it failed). */
export function loadLiveArt(char: LiveChar = 'whale'): Promise<LiveArt | null> {
  const base = BASE[char]
  loading[char] ??= (async () => {
    try {
      const [ix, lay] = await Promise.all([`${base}/index.json`, `${base}/layout.json`].map(u => fetch(u).then(r => r.ok ? r.json() : null)))
      if (!ix?.keys?.length) return null
      return { base, keys: new Set<string>(ix.keys), faces: ix.faces ?? {}, flat: new Set<string>(ix.flat ?? []), lay: lay ?? {}, bg: ix.bg ?? {} }
    } catch { return null }
  })().then(a => (artCache[char] = a))
  return loading[char]!
}
export function useLiveArt(char: LiveChar = 'whale'): LiveArt | null | undefined {
  const [a, setA] = useState<LiveArt | null | undefined>(artCache[char])
  useEffect(() => {
    let stale = false
    if (char in artCache) { setA(artCache[char]); return }
    setA(undefined)
    void loadLiveArt(char).then(v => { if (!stale) setA(v) })
    return () => { stale = true }
  }, [char])
  return a
}

export const url = (k: string, layer?: string, base = '/art/live') =>
  k.startsWith('/') ? k : `${base}/${k}${layer ? '.' + layer : ''}.webp`
/** The room picture of a layered key (shared with another key or an absolute /art/... path when the index says so). */
export const bgUrl = (a: LiveArt, k: string, base?: string) => {
  const ref = a.bg?.[k]
  if (ref && ref.startsWith('/')) return ref
  return url(ref ?? k, 'bg', base ?? a.base)
}

// ---------- which picture ----------
const PJ = new Set(['sleep', 'wake', 'sick', 'grumpy'])
const ALIASES: Record<string, string> = {
  game: 'game_tv', pcgame: 'game_pc', work: 'game_pc', browse: 'game_pc', read: 'window', knit: 'window', daydream: 'window',
  walk: 'window', chat: 'phone', journal: 'sticker', draw: 'sticker', drama: 'anime', nap: 'sleep', doze: 'sleep', room: 'window',
}
/** Her scene id from her status ('sleep' while asleep). */
export function sceneOf(status: PetStatus | null): string {
  const a = status?.asleep ? 'sleep' : (status?.activity || 'window')
  return ALIASES[a] ?? a
}
/** Outfits drawn the nearest to each other: a missing one falls to the next. */
const NEAR: Record<string, string[]> = {
  snowcape: ['snowcape', 'scarf', 'tophat'], whalehood: ['snowcape', 'scarf', 'tophat'], tophat: ['tophat', 'cardigan', 'snowcape'],
  summer: ['summer', 'tophat', 'snowcape'], hoodie: ['hoodie', 'tophat', 'snowcape'], cardigan: ['cardigan', 'tophat', 'snowcape'], scarf: ['scarf', 'snowcape', 'tophat'],
  starry: ['starry'],
}
/** Outfit art by the month, for a server that does not say what she wears (before round 4). */
export const monthArt = (d = new Date()) => { const m = d.getMonth(); return m >= 10 || m <= 2 ? 'snowcape' : 'tophat' }

/** The key of the picture for a scene and an outfit, like the live page's pick(): pyjamas first, then her outfit, then the nearest. */
export function pick(a: LiveArt, scene: string, outfitArt: string): string | null {
  for (const s of ['pj', ...(NEAR[outfitArt] ?? [outfitArt, 'starry', 'tophat', 'snowcape'])]) if (a.keys.has(scene + '-' + s)) return scene + '-' + s
  return null
}
export const isPj = (scene: string) => PJ.has(scene)

// ---------- where on her ----------
const grids: Record<string, { w: number; h: number; g: Uint8Array } | null> = {}
export const PART = [null, 'body', 'head', 'feet', 'tail'] as const
export type Part = 'body' | 'head' | 'feet' | 'tail'
export function grid(a: LiveArt, k: string) {
  const gk = `${a.base}:${k}`
  if (gk in grids) return grids[gk]
  const z = a.lay[k]?.z
  if (!z) return (grids[gk] = null)
  const g = new Uint8Array(z.w * z.h)
  let i = 0
  for (const m of z.r.matchAll(/(\d+)([.bhft])/g)) { const n = +m[1]; g.fill('.bhft'.indexOf(m[2]), i, i + n); i += n }
  return (grids[gk] = { w: z.w, h: z.h, g })
}
/** The picture is cropped to the stage (object-fit: cover): its size there and how much is cut off each side. */
export function cover(ar: number, w: number, h: number) {
  let iw = w, ih = w / ar
  if (w / h < ar) { ih = h; iw = h * ar }
  return { iw, ih, ox: (iw - w) / 2, oy: (ih - h) / 2 }
}
/** Which part of her a poke at (x, y) on the stage hit; null: beside her. A fingertip just off her still counts. */
export function partAt(a: LiveArt, k: string, x: number, y: number, w: number, h: number): Part | null {
  const z = grid(a, k), ly = a.lay[k]
  if (!z || !ly) return null
  const c = cover(ly.ar, w, h)
  const cx = Math.floor((x + c.ox) / c.iw * z.w), cy = Math.floor((y + c.oy) / c.ih * z.h)
  let v = 0
  for (let r = 0; r <= 1 && !v; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const X = cx + dx, Y = cy + dy
    if (X >= 0 && Y >= 0 && X < z.w && Y < z.h) v = Math.max(v, z.g[Y * z.w + X])
  }
  return PART[v]
}
/** A point on her: v 2 her head (drop: how far below its middle, for her mouth), 1 the rest of her. No grid: the middle. */
export function spot(a: LiveArt | null, k: string | null, v: 1 | 2, drop: number, w: number, h: number): [number, number] {
  let x = w * .5, y = h * (v === 2 ? .46 : .6)
  const z = a && k ? grid(a, k) : null
  if (a && k && z) {
    let sx = 0, sy = 0, n = 0, lo = 1e9, hi = -1
    for (let i = 0; i < z.g.length; i++) if (z.g[i] === v) { const X = i % z.w, Y = (i - X) / z.w; sx += X; sy += Y; n++; lo = Math.min(lo, Y); hi = Math.max(hi, Y) }
    if (n) { const c = cover(a.lay[k].ar, w, h); x = (sx / n + .5) / z.w * c.iw - c.ox; y = (sy / n + .5 + (hi - lo) * drop) / z.h * c.ih - c.oy }
  }
  return [Math.min(w - 30, Math.max(30, x)), Math.min(h - 30, Math.max(30, y))]
}
/** Her squash and bounce anchor: the point under her feet, placed for the crop. */
export function footOrigin(a: LiveArt, k: string, w: number, h: number): string {
  const ly = a.lay[k]
  if (!ly) return '50% 100%'
  const c = cover(ly.ar, w, h)
  return `${(ly.foot[0] * c.iw - c.ox).toFixed(1)}px ${(ly.foot[1] * c.ih - c.oy).toFixed(1)}px`
}

/** Her picture for a small window (the group's windows): room + her, or null for the empty room with her avatar. */
export function scenePic(a: LiveArt | null | undefined, status: PetStatus | null, hasArt: boolean, now = new Date()): { bg: string; me: string } | null {
  if (!a || !(status?.outfit ? status.outfit.art : hasArt)) return null
  const sc = sceneOf(status)
  const fallbackArt = a.base.includes('/hakimi/') ? 'starry' : monthArt(now)
  const k = pick(a, sc, isPj(sc) ? '' : status?.outfit?.art ?? fallbackArt)
  if (!k) return null
  return a.flat.has(k) || !a.lay[k] ? { bg: url(k, undefined, a.base), me: '' } : { bg: bgUrl(a, k), me: url(k, 'base', a.base) }
}
