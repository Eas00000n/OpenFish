// Recording at the one place every call passes (src/core/llm.ts): the mock model's cache numbers, a provider that
// says nothing about the cache, reasoning tokens, an answer that can't be read but did use tokens,
// the utility model, and the day a call is counted on (fake clock around midnight).
process.env.TZ = 'Asia/Shanghai'
import { test, mock as nodeMock } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createBaseApp } from '../../src/core/app.ts'
import type { CoreLlm } from '../../src/core/llm.ts'
import { closeAllStats, openStats } from '../../src/stats/index.ts'
import { startMock } from '../mock-llm.ts'
import { tmpHome } from '../core/helpers.ts'

process.env.OPENFISH_RETRY_SCALE = '0.01'
const msgs = [{ role: 'user' as const, content: '你好' }]

/** An OpenAI-compatible server that answers with whatever `next` says. */
async function fakeProvider() {
  let next: () => object = () => ({})
  const srv = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(next()))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, set: (f: () => object) => void (next = f), close: () => new Promise((r) => srv.close(r)) }
}
const reply = (usage: object) => ({ choices: [{ message: { role: 'assistant', content: '嗯' }, finish_reason: 'stop' }], usage })

test('the mock model (DeepSeek style): hit and miss per call, the utility model counts too', async () => {
  const m = await startMock({ quiet: true })
  const home = tmpHome('of-stats-rec-')
  const app = createBaseApp(home, { quiet: true })
  app.config.patch({ provider: { baseUrl: m.url, apiKey: 'test', utilityModel: 'mock-mini' } })
  try {
    const llm = app.llm as CoreLlm
    const long = [{ role: 'system' as const, content: '你是一条鱼。'.repeat(400) }, ...msgs]
    await llm.chat({ purpose: 'chat', messages: long })
    await llm.chat({ purpose: 'chat', messages: long })
    await llm.chat({ purpose: 'memory.extract', model: 'mock-mini', messages: msgs })
    const q = openStats(home).query({ days: 1, pets: [] })
    const me = q.pets.find((p) => p.petId === 'main')!
    assert.equal(me.total.calls, 3)
    const reqs = m.requests
    assert.equal(me.total.hit, reqs.reduce((a, r) => a + r.hit, 0), 'hit = what the provider said')
    assert.equal(me.total.hit + me.total.miss, reqs.reduce((a, r) => a + r.prompt, 0))
    assert.ok(me.total.hit > 0, 'the second identical call hits the cache')
    assert.equal(me.total.unknown, 0)
    assert.deepEqual(me.kinds.map((k) => k.kind).sort(), ['chat', 'memory'])
  } finally {
    app.db.close()
    closeAllStats()
    await m.close()
  }
})

test('a provider without cache numbers, reasoning tokens, an unreadable answer that still used tokens', async () => {
  const p = await fakeProvider()
  const home = tmpHome('of-stats-rec-')
  const app = createBaseApp(home, { quiet: true })
  app.config.patch({ provider: { id: 'custom', baseUrl: p.url, apiKey: 'test', model: 'local' } })
  const llm = app.llm as CoreLlm
  try {
    p.set(() => reply({ prompt_tokens: 1200, completion_tokens: 80 }))
    const r = await llm.chat({ purpose: 'chat', messages: msgs })
    assert.equal(r.usage.cacheKnown, false)
    p.set(() => reply({ prompt_tokens: 1000, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 600 }, completion_tokens_details: { reasoning_tokens: 200 } }))
    const r2 = await llm.chat({ purpose: 'chat', messages: msgs })
    assert.deepEqual([r2.usage.cacheKnown, r2.usage.cacheHit, r2.usage.reasoning], [true, 600, 200])
    // 200 with usage but no answer: retried (server error), every try counted
    p.set(() => ({ usage: { prompt_tokens: 500, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 500 } }))
    await assert.rejects(llm.chat({ purpose: 'chat', messages: msgs }))
    const q = openStats(home).query({ days: 1, pets: [] })
    const t = q.total
    assert.equal(t.unknown, 1200, 'no cache numbers: counted as "did not say"')
    assert.equal(t.hit, 600)
    assert.equal(t.miss, 400 + 500 * 5, 'one try + 4 retries of the unreadable answer')
    assert.equal(t.reasoning, 200)
    assert.equal(t.output, 80 + 300)
    assert.equal(t.calls, 2 + 5)
  } finally {
    app.db.close()
    closeAllStats()
    await p.close()
  }
})

test('a call is counted on the local day it came back (fake clock around midnight)', async () => {
  const m = await startMock({ quiet: true })
  const home = tmpHome('of-stats-rec-')
  const app = createBaseApp(home, { quiet: true })
  app.config.patch({ provider: { baseUrl: m.url, apiKey: 'test' } })
  nodeMock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T23:59:59.500+08:00').getTime() })
  try {
    await (app.llm as CoreLlm).chat({ purpose: 'chat', messages: msgs })
    nodeMock.timers.tick(1000)
    await (app.llm as CoreLlm).chat({ purpose: 'chat', messages: msgs })
    await (app.llm as CoreLlm).chat({ purpose: 'chat', messages: msgs })
    const q = openStats(home).query({ days: 2, pets: [] })
    assert.deepEqual(q.days.map((d) => [d.day, d.calls]), [['2026-12-17', 1], ['2026-12-18', 2]])
  } finally {
    nodeMock.timers.reset()
    app.db.close()
    closeAllStats()
    await m.close()
  }
})
