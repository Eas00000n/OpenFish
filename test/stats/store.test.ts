// The token statistics store (src/stats/): local days, several pets, providers that don't report the cache,
// a pet sent away, a restart, filling in older days from each pet's own usage table, and every call purpose sorted.
process.env.TZ = 'Asia/Shanghai'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '../../src/core/db.ts'
import { addDays, closeAllStats, dayOf, kindOf, openStats, statsRoot, tokensOf, type PetRef } from '../../src/stats/index.ts'

const root = () => mkdtempSync(join(tmpdir(), 'of-stats-'))
const at = (s: string) => new Date(s).getTime() // local time (TZ set above)
const pets: PetRef[] = [
  { petId: 'main', name: '小蓝', avatar: '/art/avatar.webp', species: '大肥鱼' },
  { petId: 'p1', name: '阿紫', avatar: '🐱', species: '猫' },
]
const U = (prompt: number, hit: number, out: number, extra: object = {}) => ({ prompt, completion: out, cacheHit: hit, cacheMiss: prompt - hit, ...extra })

test('days follow the local calendar: 23:59 and 00:01 are two days, DST-safe day arithmetic', () => {
  const r = root()
  const s = openStats(r, { now: () => at('2026-12-18T00:30:00') })
  s.record('main', 'chat', U(1000, 800, 50), at('2026-12-17T23:59:30'))
  s.record('main', 'chat', U(2000, 1500, 70), at('2026-12-18T00:00:10'))
  const q = s.query({ days: 7, pets, now: at('2026-12-18T00:30:00') })
  assert.equal(q.today, '2026-12-18')
  assert.equal(q.from, '2026-12-12')
  assert.equal(q.days.length, 7, 'every day of the range, zero days included')
  const d17 = q.days.find((d) => d.day === '2026-12-17')!, d18 = q.days.find((d) => d.day === '2026-12-18')!
  assert.deepEqual([d17.hit, d17.miss, d17.output, d17.calls], [800, 200, 50, 1])
  assert.deepEqual([d18.hit, d18.miss, d18.output, d18.calls], [1500, 500, 70, 1])
  assert.equal(s.query({ days: 1, pets, now: at('2026-12-18T00:30:00') }).total.calls, 1, '"today" is only after midnight')
  assert.equal(addDays('2026-03-31', 1), '2026-04-01')
  assert.equal(addDays('2026-01-01', -1), '2025-12-31')
  assert.equal(dayOf(at('2026-12-18T00:00:00')), '2026-12-18')
  closeAllStats()
})

test('several pets, shares, per-pet days and kinds; a provider without cache numbers is "unknown", not "0 hit"', () => {
  const r = root()
  const now = at('2026-12-18T12:00:00')
  const s = openStats(r, { now: () => now })
  s.record('main', 'chat', U(10_000, 9_000, 300, { reasoning: 120 }), now)
  s.record('main', 'memory.extract', U(2_000, 0, 200), now)
  s.record('main', 'room', U(3_000, 2_000, 100), now - 86_400_000)
  s.record('p1', 'chat', { prompt: 4_000, completion: 100, cacheHit: 0, cacheMiss: 4_000, cacheKnown: false }, now)
  const q = s.query({ days: 30, pets, now })
  assert.equal(q.days.length, 30)
  assert.deepEqual({ ...q.total }, { calls: 4, hit: 11_000, miss: 4_000, unknown: 4_000, output: 700, reasoning: 120 })
  const [a, b] = q.pets
  assert.equal(a.petId, 'main', 'biggest first')
  assert.equal(a.name, '小蓝')
  assert.deepEqual(a.kinds.map((k) => k.kind), ['chat', 'group', 'memory'])
  assert.equal(a.days.length, 2)
  assert.equal(b.petId, 'p1')
  assert.deepEqual([b.total.hit, b.total.miss, b.total.unknown], [0, 0, 4_000], 'no cache numbers: neither hit nor miss')
  assert.equal(tokensOf(a.total) + tokensOf(b.total), tokensOf(q.total))
  // a pet with no use in the range still shows (zero); today only
  const t = s.query({ days: 1, pets: [...pets, { petId: 'p2', name: '橙子', avatar: '🦊', species: '狐狸' }], now })
  assert.equal(t.pets.find((p) => p.petId === 'p2')!.total.calls, 0)
  assert.equal(t.total.calls, 3)
  closeAllStats()
})

test('a pet sent away keeps her name and her past use; her own uploaded picture is not linked any more', () => {
  const r = root()
  const now = at('2026-12-18T12:00:00')
  const s = openStats(r, { now: () => now })
  s.remember([{ petId: 'p9', name: '橙子', avatar: '/files/abc', species: '狐狸' }])
  s.record('p9', 'chat', U(500, 100, 20), now)
  const q = s.query({ days: 7, pets, now }) // p9 is not in the list any more
  const gone = q.pets.find((p) => p.petId === 'p9')!
  assert.equal(gone.deleted, true)
  assert.equal(gone.name, '橙子')
  assert.equal(gone.avatar, '')
  assert.equal(gone.total.hit, 100)
  // the hub's last summary wins when given
  const q2 = s.query({ days: 7, pets: [...pets, { petId: 'p9', name: '橙子二号', avatar: '🦊', species: '狐狸', deleted: true }], now })
  assert.equal(q2.pets.find((p) => p.petId === 'p9')!.name, '橙子二号')
  closeAllStats()
})

test('restart: the numbers stay, nothing is filled in twice, new calls add up', () => {
  const r = root()
  const now = at('2026-12-18T12:00:00')
  openStats(r, { now: () => now }).record('main', 'chat', U(1000, 600, 10), now)
  closeAllStats()
  const s = openStats(r, { now: () => now + 1000 })
  assert.equal(s.query({ days: 1, pets, now }).total.calls, 1)
  s.record('main', 'chat', U(1000, 600, 10), now + 1000)
  assert.equal(s.query({ days: 1, pets, now }).total.hit, 1200)
  closeAllStats()
})

test('first open fills in older days from each pet\'s own usage table (pets, main, the trash); a model that never hit counts as unknown', () => {
  const r = root()
  const old = at('2026-12-01T10:00:00')
  const mk = (dir: string, rows: [number, string, string, number, number, number, number][]) => {
    mkdirSync(dir, { recursive: true })
    const db = openDb(dir)
    for (const x of rows) db.prepare('INSERT INTO usage(ts, purpose, model, prompt, completion, hit, miss, ms, est) VALUES(?,?,?,?,?,?,?,0,0)').run(...x)
    db.close()
  }
  mk(r, [[old, 'chat', 'deepseek-chat', 1000, 50, 900, 100], [old, 'memory.extract', 'deepseek-chat', 400, 30, 0, 400]])
  mk(join(r, 'pets', 'p1'), [[old + 86_400_000, 'chat', 'local-llama', 700, 40, 0, 700]])
  mk(join(r, 'trash', 'p7-2026-12-05T10-00-00-000Z'), [[old, 'room', 'deepseek-chat', 300, 20, 100, 200]])
  const now = at('2026-12-18T12:00:00')
  const s = openStats(r, { now: () => now })
  assert.equal(s.countedFrom(), '2026-12-18')
  const q = s.query({ days: 0, pets, now })
  assert.equal(q.first, '2026-12-01')
  assert.equal(q.from, '2026-12-01', '"all" starts at the first day with use')
  assert.equal(q.days.length, 18)
  const by = Object.fromEntries(q.pets.map((p) => [p.petId, p]))
  assert.deepEqual([by.main.total.hit, by.main.total.miss, by.main.total.unknown, by.main.total.calls], [900, 500, 0, 2], 'deepseek had hits: its zero-hit row is a real miss')
  assert.deepEqual([by.p1.total.hit, by.p1.total.unknown], [0, 700], 'a local model that never hit: unknown')
  assert.equal(by.p7.deleted, true)
  assert.equal(by.p7.total.calls, 1)
  closeAllStats()
  // a second open does not fill in again
  assert.equal(openStats(r, { now: () => now }).query({ days: 0, pets, now }).total.calls, 4)
  closeAllStats()
})

test('the data folder of a pet: <home> for the first one, <home> of <home>/pets/<id> for the others', () => {
  // resolved, as statsRoot returns them (on Windows '/x/home' is 'C:\\x\\home')
  const home = resolve('/x/home')
  assert.equal(statsRoot('/x/home'), home)
  assert.equal(statsRoot('/x/home', 'main'), home)
  assert.equal(statsRoot(join('/x/home', 'pets', 'p1'), 'p1'), home)
})

test('every purpose used in src/ is sorted into a kind (a new one must be added to kindOf)', () => {
  const files: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (p.endsWith('.ts')) files.push(p)
    }
  }
  walk(fileURLToPath(new URL('../../src', import.meta.url)))
  const purposes = new Set<string>()
  for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/purpose: *['`]([\w.]+)['`]/g)) purposes.add(m[1])
  assert.ok(purposes.has('chat') && purposes.has('room') && purposes.has('activity'))
  const expect: Record<string, string> = { chat: 'chat', room: 'group', 'room.compact': 'group', 'room.facts': 'group', 'memory.extract': 'memory', 'memory.rollup': 'memory',
    'compact.summary': 'tidy', 'compact.check': 'tidy', 'compact.condense': 'tidy', activity: 'activity', 'activity.summary': 'activity',
    'life.persona': 'other', 'life.import': 'other', 'social.moment': 'other', 'social.comment': 'other', 'social.reply': 'other', 'social.diary': 'other', test: 'other' }
  for (const p of purposes) assert.ok(p in expect, `new purpose "${p}": decide its kind in kindOf() and here`)
  for (const [p, k] of Object.entries(expect)) assert.equal(kindOf(p), k, p)
})
