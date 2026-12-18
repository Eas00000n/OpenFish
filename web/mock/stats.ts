// Mock of GET /api/stats/tokens (SPEC4 §9): made-up use for the pets of the mock hub plus one sent away, written into
// a throwaway stats.db through the real store (src/stats/), so the page reads exactly what the server would send.
// MOCK_STATS=empty: a fresh install (nothing counted yet). MOCK_STATS=nocache: one pet's provider doesn't report the cache.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PetSummary } from '../../src/types.ts'

type Store = Awaited<ReturnType<typeof import('../../src/stats/index.ts')['openStats']>>
const stores = new Map<string, Store>() // per MOCK_STATS, read at each request (a check can switch it)
const GONE = { petId: 'pgone', name: '小橙子', avatar: '🦊', species: '狐狸' }

/** A small seeded random, so every run (and every screenshot) shows the same numbers. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

async function seed(pets: PetSummary[], mode: string): Promise<Store> {
  const { openStats } = await import('../../src/stats/index.ts')
  const dir = mkdtempSync(join(tmpdir(), 'openfish-mock-stats-'))
  const now = Date.now()
  const s = openStats(dir, { now: () => now })
  if (mode === 'empty') return s
  s.remember([GONE])
  const live = pets.filter(p => p.onboarded).slice(0, 3)
  const who = [
    ...live.map((p, i) => ({ id: p.id, scale: [1, 0.55, 0.3][i] ?? 0.2, from: [44, 30, 12][i] ?? 6, to: 0, cache: !(mode === 'nocache' && i === 1) })),
    { id: GONE.petId, scale: 0.4, from: 40, to: 19, cache: true },
  ]
  const day = 86_400_000
  const r = rng(7)
  for (const w of who) {
    for (let d = w.from; d >= w.to; d--) {
      const base = new Date(now - d * day)
      const weekend = base.getDay() === 0 || base.getDay() === 6
      if (r() < 0.07) continue // a day without her
      const share = d === 0 ? Math.min(1, new Date(now).getHours() / 22) : 1
      const calls = Math.max(1, Math.round((20 + r() * 70) * w.scale * (weekend ? 1.5 : 1) * share))
      for (const [purpose, part] of [['chat', 0.72], ['memory.extract', 0.1], ['room', 0.1], ['compact.summary', 0.04], ['activity', 0.04]] as const) {
        const n = Math.max(0, Math.round(calls * part))
        if (!n) continue
        const prompt = Math.round(n * (18_000 + r() * 30_000))
        const hitRate = purpose === 'memory.extract' ? 0.35 + r() * 0.2 : 0.82 + r() * 0.14
        const out = Math.round(n * (120 + r() * 380))
        const ts = base.setHours(d === 0 ? Math.min(new Date(now).getHours(), 12) : 12, 0, 0, 0)
        s.record(w.id, purpose, w.cache
          ? { prompt, completion: out, cacheHit: Math.round(prompt * hitRate), cacheMiss: prompt - Math.round(prompt * hitRate), reasoning: Math.round(out * 0.3) }
          : { prompt, completion: out, cacheHit: 0, cacheMiss: prompt, cacheKnown: false }, ts)
      }
    }
  }
  return s
}

export async function statsHandle(req: IncomingMessage, res: ServerResponse, url: URL, ctx: { json(res: ServerResponse, d: unknown, code?: number): void; pets(): PetSummary[] }): Promise<boolean> {
  if (url.pathname !== '/api/stats/tokens' || req.method !== 'GET') return false
  const pets = ctx.pets()
  const mode = process.env.MOCK_STATS ?? ''
  if (!stores.has(mode)) stores.set(mode, await seed(pets, mode))
  const store = stores.get(mode)!
  const days = Number(url.searchParams.get('days') ?? 7)
  const refs = pets.map(p => ({ petId: p.id, name: p.profile?.name ?? '', avatar: p.profile?.avatar ?? '', species: p.profile?.species ?? '' }))
  await new Promise(r => setTimeout(r, 250)) // a little like a real request
  ctx.json(res, store.query({ days: [0, 1, 7, 30].includes(days) ? days : 7, pets: refs }))
  return true
}
