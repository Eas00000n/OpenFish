// Bands of her body numbers (精力 / 饱食 / 亲近). Pure, no node imports: the web imports it too.
// The page shows t(BAND_LABEL[kind][band]); the server's per-turn note uses the same bands.
import type { Body, BodyBand } from '../types.ts'
import { tk } from '../i18n/index.ts'

export type BodyKind = 'energy' | 'fullness' | 'closeness'
export const BANDS: BodyBand[] = ['very_low', 'low', 'mid', 'high', 'very_high']

/** Lowest value of each band from 'low' up: [low, mid, high, very_high]. */
const EDGES: Record<BodyKind, [number, number, number, number]> = {
  fullness: [16, 31, 70, 92], // very_low ≤15, low 16–30, mid 31–69, high 70–91, very_high ≥92
  energy: [13, 26, 60, 85], // ≤12, 13–25, 26–59, 60–84, ≥85
  closeness: [25, 45, 65, 85], // <25, 25–44, 45–64, 65–84, ≥85
}

export function band(kind: BodyKind, v: number): BodyBand {
  const e = EDGES[kind]
  const x = Math.round(v)
  return x >= e[3] ? 'very_high' : x >= e[2] ? 'high' : x >= e[1] ? 'mid' : x >= e[0] ? 'low' : 'very_low'
}

export function bandsOf(b: { energy: number; fullness: number; closeness: number }): Body['bands'] {
  return { energy: band('energy', b.energy), fullness: band('fullness', b.fullness), closeness: band('closeness', b.closeness) }
}

/** zh-CN keys (t() them on the page; tFor() them for her). */
export const BAND_LABEL: Record<BodyKind, Record<BodyBand, string>> = {
  fullness: { very_low: tk('饿得没力气'), low: tk('饿了'), mid: tk('不饿'), high: tk('饱饱的'), very_high: tk('撑了') },
  energy: { very_low: tk('困得睁不开眼'), low: tk('累了'), mid: tk('还行'), high: tk('精神不错'), very_high: tk('精神满满') },
  closeness: { very_low: tk('有点生分'), low: tk('还不太熟'), mid: tk('熟了'), high: tk('很亲近'), very_high: tk('特别亲') },
}

/** Name of each meter, zh-CN keys. */
export const BODY_LABEL: Record<BodyKind, string> = { energy: tk('精力'), fullness: tk('饱食'), closeness: tk('亲近') }
