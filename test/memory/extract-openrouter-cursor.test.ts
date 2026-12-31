process.env.TZ = 'Asia/Shanghai'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { flavorOf } from '../../src/core/providers.ts'
import { LlmError } from '../../src/core/llm.ts'
import { createMemory } from '../../src/memory/index.ts'
import { isProviderOrConfigError, isReasoningMandatoryError } from '../../src/memory/extract.ts'
import type { LlmRequest, LlmResult } from '../../src/types.ts'
import { buildDays } from './fixture.ts'
import { FakeLlm, clock, insertDay, makeApp, openDb } from './helpers.ts'

const T = (s: string) => new Date(s).getTime()
const maxSeq = (db: any) => Number(db.prepare('select max(seq) m from archive').get().m)

test('openrouter thinking mapping: mandatory-reasoning Gemini models map off -> low, others stay none', () => {
  const fl = flavorOf('openrouter')
  for (const model of [
    'google/gemini-helium',
    'google/gemini-helium:free',
    'google/gemini-4-hydrogen',
    'google/gemini-4-neon',
    'google/gemini-4-carbon',
    'google/gemini-3-pro',
    'google/gemini-neon',
    'google/gemini-carbon',
    'google/gemini-hydrogen',
  ]) {
    assert.deepEqual(fl.thinking('off', model), { reasoning: { effort: 'low' } }, `${model} off -> low`)
    assert.deepEqual(fl.thinking('low', model), { reasoning: { effort: 'low' } }, `${model} low -> low`)
    assert.deepEqual(fl.thinking('medium', model), { reasoning: { effort: 'medium' } }, `${model} medium -> medium`)
    assert.deepEqual(fl.thinking('high', model), { reasoning: { effort: 'high' } }, `${model} high -> high`)
  }
  for (const model of ['deepseek/deepseek-flash', 'anthropic/claude-sonnet-5-5', 'mock/router-model', 'google/gemini-2.5-flash']) {
    assert.deepEqual(fl.thinking('off', model), { reasoning: { effort: 'none' } }, `${model} off -> none`)
    assert.deepEqual(fl.thinking('low', model), { reasoning: { effort: 'low' } }, `${model} low -> low`)
    assert.deepEqual(fl.thinking('high', model), { reasoning: { effort: 'high' } }, `${model} high -> high`)
  }
})

test('error classification helpers distinguish reasoning-mandatory and provider/config errors from batch-poison errors', () => {
  const mandatoryErr = new LlmError('bad_request', 'Reasoning is mandatory for this endpoint and cannot be disabled.', 400)
  assert.equal(isReasoningMandatoryError(mandatoryErr), true)
  assert.equal(isReasoningMandatoryError(new Error('Thinking is required on this model')), true)
  assert.equal(isReasoningMandatoryError(new Error('模型没有给出能读懂的结果')), false)

  assert.equal(isProviderOrConfigError(mandatoryErr), true)
  assert.equal(isProviderOrConfigError(new LlmError('auth', 'invalid key', 401)), true)
  assert.equal(isProviderOrConfigError(new LlmError('rate', 'too many requests', 429)), true)
  assert.equal(isProviderOrConfigError(new LlmError('network', 'ECONNREFUSED')), true)
  assert.equal(isProviderOrConfigError(new LlmError('server', 'upstream 502', 502)), true)
  assert.equal(isProviderOrConfigError(new LlmError('balance', 'insufficient credits', 402)), true)
  assert.equal(isProviderOrConfigError(Object.assign(new Error('gateway error'), { status: 503 })), true)
  assert.equal(isProviderOrConfigError(new Error('HTTP 401 Unauthorized')), true)

  // Context overflow and unparseable JSON are NOT provider/config errors
  assert.equal(isProviderOrConfigError(new LlmError('context', 'too long', 400)), false)
  assert.equal(isProviderOrConfigError(new Error('模型没有给出能读懂的结果')), false)
})

test('Extractor retries with thinking=low on reasoning-mandatory error and remembers for subsequent batches', async () => {
  const db = openDb(':memory:')
  const c = clock(T('2026-11-18T23:00:00'))
  const base = new FakeLlm()
  const days = buildDays().slice(0, 2)
  for (const d of days) for (const [k, v] of insertDay(db, d, 1)) base.facts.set(k, v)

  const seenThinking: (string | undefined)[] = []
  let rejectedOffCount = 0
  const llm = {
    async chat(r: LlmRequest): Promise<LlmResult> {
      seenThinking.push(r.thinking)
      if (r.thinking === 'off') {
        rejectedOffCount++
        throw new LlmError('bad_request', 'Reasoning is mandatory for this endpoint and cannot be disabled.', 400)
      }
      return base.chat(r)
    },
    countTokens: (m: any) => base.countTokens(m),
  }

  const h = makeApp(db, llm)
  const mem = createMemory(h.app, { now: c.now, debounceMs: 3_600_000 })
  try {
    const top = maxSeq(db)
    await mem.extractor.runAll(false, top)

    assert.equal(mem.extractor.cursor, top, 'all batches extracted cleanly')
    assert.equal(rejectedOffCount, 1, 'only fails once with off, then remembers low for subsequent batches')
    assert.equal(seenThinking[0], 'off')
    assert.ok(seenThinking.slice(1).every((t) => t === 'low'), `subsequent calls use low: ${JSON.stringify(seenThinking)}`)

    const active = mem.list().filter((m) => !m.supersededBy)
    assert.ok(active.some((m) => m.text.includes('团子')), 'memories extracted')
    const episodes = Number((db.prepare('select count(*) n from mem_episode where level=0').get() as any).n)
    assert.ok(episodes >= 2, `episodes created: ${episodes}`)
  } finally {
    mem.close()
  }
})

test('Extractor NEVER skips extract_upto on persistent provider/auth/bad_request errors, and recovers all queued batches cleanly', async () => {
  const db = openDb(':memory:')
  const c = clock(T('2026-11-18T23:00:00'))
  const base = new FakeLlm()
  const days = buildDays().slice(0, 2)
  for (const d of days) for (const [k, v] of insertDay(db, d, 1)) base.facts.set(k, v)

  let outage: Error | null = new LlmError('auth', 'API key expired', 401)
  const llm = {
    async chat(r: LlmRequest): Promise<LlmResult> {
      if (outage) throw outage
      return base.chat(r)
    },
    countTokens: (m: any) => base.countTokens(m),
  }

  const h = makeApp(db, llm)
  const mem = createMemory(h.app, { now: c.now, debounceMs: 3_600_000 })
  try {
    const top = maxSeq(db)
    // Simulate 8 consecutive background runs failing (> MAX_TRIES=5) across different provider errors
    const errors: Error[] = [
      new LlmError('auth', 'invalid key', 401),
      new LlmError('bad_request', 'unsupported parameter', 400),
      new LlmError('rate', 'rate limited', 429),
      new LlmError('balance', 'insufficient balance', 402),
      new LlmError('network', 'socket hang up'),
      new LlmError('server', 'upstream 502', 502),
      new LlmError('timeout', 'request timed out'),
      new LlmError('bad_request', 'endpoint rejected request', 400),
    ]
    for (const err of errors) {
      outage = err
      await mem.extractor.runAll(false, top)
      assert.equal(mem.extractor.cursor, 0, `cursor must stay 0 after provider error (${err.message})`)
      assert.equal(Number(mem.store.meta('extract_fails') ?? 0), 0, 'poison counter must not increment on provider errors')
    }
    // Cancel pending backoff timer before recovery run
    mem.extractor.stop()

    // Provider recovers: next run extracts ALL queued messages cleanly with zero lost batches and zero duplicates
    outage = null
    await mem.extractor.runAll(false, top)
    assert.equal(mem.extractor.cursor, top, 'all queued messages extracted after recovery')

    const active = mem.list().filter((m) => !m.supersededBy)
    const cat = active.filter((m) => m.text.includes('团子'))
    assert.equal(cat.length, 1, 'extracted cleanly with zero duplicates')
    const episodes = Number((db.prepare('select count(*) n from mem_episode where level=0').get() as any).n)
    assert.ok(episodes >= 2, `all batches produced episodes: ${episodes}`)

    // Re-running after recovery does nothing extra
    const callsBefore = base.calls.length
    await mem.extractor.runAll(false, top)
    assert.equal(base.calls.length, callsBefore, 'no duplicate extraction calls')
  } finally {
    mem.close()
  }
})
