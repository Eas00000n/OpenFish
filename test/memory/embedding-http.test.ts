import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createMemory } from '../../src/memory/index.ts'
import { makeApp, openDb, FakeLlm } from './helpers.ts'

function setup(t: TestContext, respond: (input: string[], attempt: number) => Promise<Response | undefined>) {
  const db = openDb(':memory:')
  const { app } = makeApp(db, new FakeLlm())
  const config = app.config.get()
  const profile = { id: 'local', name: 'Local', providerId: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '' }
  Object.assign(config.provider, { profiles: [profile], embeddingProfile: profile.id,
    embeddingModel: 'test', embeddingPassagePrefix: 'doc\n' })
  app.config.get = () => config
  const sent: string[][] = []
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    sent.push(input)
    return await respond(input, sent.length) ?? Response.json({ data: input.map(() => ({ embedding: [1, 0] })) })
  })
  const mem = createMemory(app)
  t.after(() => { mem.close(); db.close() })
  const pending = () => db.prepare('select text from mem_chunk where vector is null order by n').all().map(r => r.text)
  return { mem, sent, pending }
}

test('HTTP context retries discard deleted, edited and superseded inputs and finish live passages', async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const { mem, sent, pending } = setup(t, async (_, attempt) => {
    if (attempt === 1) {
      await gate
      return new Response('maximum context length exceeded', { status: 400 })
    }
  })
  const [gone, edit, old, kept] = ['forgotten', 'before', 'obsolete', 'kept'].map(text => mem.add({ kind: 'event', text }))
  await setImmediate()
  assert.deepEqual(sent, [['doc\nforgotten', 'doc\nbefore', 'doc\nobsolete', 'doc\nkept']])
  mem.remove(gone.id)
  mem.update(edit.id, { text: 'after' })
  mem.store.tx(() => mem.store.patch(old.id, { supersededBy: kept.id }, Date.now()))
  release()
  await setImmediate()
  assert.deepEqual(sent.slice(1).flat().sort(), ['doc\nafter', 'doc\nkept'])
  assert.deepEqual(pending(), [])
})

test('HTTP recursive overflow checks again between fragments of the same passage', async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const { mem, sent, pending } = setup(t, async (_, attempt) => {
    if (attempt <= 2) return new Response('', { status: 413 })
    if (attempt === 3) await gate
  })
  const item = mem.add({ kind: 'event', text: 'abcdefghABCDEFGH' })
  await setImmediate()
  assert.deepEqual(sent[2], ['doc\nabcdefgh'])
  mem.remove(item.id)
  mem.add({ kind: 'event', text: 'replacement' })
  release()
  await setImmediate()
  assert.deepEqual(sent.slice(3), [['doc\nreplacement']])
  assert.deepEqual(pending(), [])
})

for (const [status, error] of [
  [400, { param: 'model', message: 'Invalid model name' }],
  [422, { code: 'model_not_found' }],
  [422, { param: 'encoding_format', message: 'Unsupported parameter' }],
] as const) test('HTTP ' + status + ' configuration failure pauses the whole queue: ' + JSON.stringify(error), async t => {
  let now = Date.now()
  const restored = now + 31_000
  t.mock.method(Date, 'now', () => now)
  const { mem, sent, pending } = setup(t, async () => {
    if (now < restored) return Response.json({ error }, { status })
  })
  for (let i = 0; i < 16; i++) mem.add({ kind: 'event', text: 'record ' + i })
  await setImmediate()
  assert.equal(sent.length, 1)
  mem.add({ kind: 'event', text: 'later' })
  await setImmediate()
  assert.equal(sent.length, 1)
  assert.equal(pending().length, 17)
  now = restored
  mem.add({ kind: 'event', text: 'retry' })
  await setImmediate()
  assert.deepEqual(sent.map(batch => batch.length), [8, 8, 8, 2])
  assert.deepEqual(pending(), [])
})

test('HTTP 422 token limits retry smaller inputs and retain one prefix per part', async t => {
  const { mem, sent, pending } = setup(t, async (_, attempt) => {
    if (attempt === 1) return Response.json({ error: { param: 'input[0]', code: 'input_too_long' } }, { status: 422 })
  })
  mem.add({ kind: 'event', text: 'abcdefghABCDEFGH' })
  await setImmediate()
  assert.deepEqual(sent, [['doc\nabcdefghABCDEFGH'], ['doc\nabcdefgh', 'doc\nABCDEFGH']])
  assert.deepEqual(pending(), [])
})

test('llama.cpp 2K overflow retries prefer newlines, otherwise preserving both sides of the cut', async t => {
  const { mem, sent, pending } = setup(t, async input => {
    if (input.some(s => s.length > 2048)) return Response.json({ error: {
      type: 'exceed_context_size_error', message: 'request (2400 tokens) exceeds the available context size (2048 tokens)',
    } }, { status: 400 })
  })
  const a = '甲'.repeat(570), b = '乙'.repeat(1800)
  mem.add({ kind: 'event', text: a + '\n' + b })
  await setImmediate()
  assert.deepEqual(sent[1], ['doc\n' + a, 'doc\n' + b])
  const single = '甲'.repeat(1200) + '乙'.repeat(1200)
  mem.add({ kind: 'event', text: single })
  await setImmediate()
  assert.deepEqual(sent[3], ['doc\n' + single.slice(0, 1280), 'doc\n' + single.slice(1120)])
  assert.deepEqual(pending(), [])
})

test('HTTP input errors still isolate one invalid document and let later batches through', async t => {
  const { mem, pending } = setup(t, async input => {
    if (input.includes('doc\nbad')) return Response.json({ error: { param: 'input', message: 'Invalid input' } }, { status: 422 })
  })
  mem.add({ kind: 'event', text: 'bad' })
  for (let i = 0; i < 16; i++) mem.add({ kind: 'event', text: 'record ' + i })
  await setImmediate()
  assert.deepEqual(pending(), ['bad'])
})
