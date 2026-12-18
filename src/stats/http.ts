// GET /api/stats/tokens?days=1|7|30|0: the whole hub's token use (SPEC4 §9). Live pets from the hub's list, pets that
// were sent away from the hub's last summary of them (and the store's own snapshot when that is gone too).
import type { DatabaseSync } from 'node:sqlite'
import type { Hub, PetSummary, TokenStats } from '../types.ts'
import { openStats, type PetRef } from './index.ts'

type StatsHub = Pick<Hub, 'home'> & { pets: Pick<Hub['pets'], 'list'>; db?: DatabaseSync }

const refOf = (s: Pick<PetSummary, 'id' | 'profile'>, deleted = false): PetRef => ({
  petId: s.id, name: s.profile?.name ?? '', avatar: s.profile?.avatar ?? '', species: s.profile?.species ?? '', deleted,
})

export function petRefs(hub: StatsHub): PetRef[] {
  const out = hub.pets.list().map((p) => refOf(p))
  try {
    const rows = hub.db?.prepare('SELECT id, cache FROM pets WHERE removed_at IS NOT NULL').all() as { id: string; cache: string | null }[] | undefined
    for (const r of rows ?? []) {
      if (out.some((p) => p.petId === r.id)) continue
      let profile = null
      try { profile = r.cache ? JSON.parse(r.cache).profile ?? null : null } catch {}
      out.push(refOf({ id: r.id, profile }, true))
    }
  } catch {}
  return out
}

export function tokenStats(hub: StatsHub, days: number, now?: number): TokenStats {
  const d = [0, 1, 7, 30].includes(days) ? days : 7
  return openStats(hub.home).query({ days: d, pets: petRefs(hub), ...(now !== undefined ? { now } : {}) })
}
