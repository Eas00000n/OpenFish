import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { startServer } from '../../src/core/server.ts'
import { createConfig } from '../../src/core/config.ts'
import { updateSettings, SettingsError } from '../../src/core/settings.ts'
import { createMemory } from '../../src/memory/index.ts'
import { configuredEmbedder } from '../../src/memory/embedding.ts'
import { bootCore, tmpHome } from './helpers.ts'

test('a correction during automatic recall reaches the first chat request and the cancelled recall consumes no memory', { timeout: 10000 }, async t => {
  const { app, agent } = bootCore(tmpHome(), 'http://127.0.0.1:9')
  const first = '明早七点提醒我', correction = '等等，改成下午三点'
  const chats: string[] = []
  app.llm.chat = async req => {
    chats.push(String(req.messages.at(-1)?.content))
    return { message: { role: 'assistant', content: '收到' }, usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 }, finish: 'stop' }
  }
  let started!: () => void, release!: () => void
  const waiting = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const memory = createMemory(app, { embedder: { async embed(texts) {
    if (texts.includes(first)) { started(); await gate }
    return texts.map(() => Float32Array.of(1, 0))
  } } })
  // Keep the item out of the frozen prefix so it can only arrive through automatic recall.
  memory.snapshot = () => ''
  app.memory = memory
  t.after(async () => { release(); await agent.shutdown(); memory.close(); app.db.close() })
  const item = memory.add({ kind: 'event', text: '预约体检' })
  agent.send({ text: first, images: [] })
  await waiting
  agent.send({ text: correction, images: [] })
  release()
  await agent.idle()
  assert.equal(chats.length, 1)
  assert.ok(chats[0].includes(first + '\n' + correction))
  assert.ok(chats[0].includes(item.id + '#1'))
  assert.equal(memory.store.get(item.id)?.useCount, 1)
  const rows = app.db.prepare("select text from archive where role='user'").all()
  assert.deepEqual(rows.map(r => r.text), [first + '\n' + correction])
})

test('a saved OpenAI-compatible profile powers the existing settings and memory routes, with isolated credentials', async t => {
  const seen: { path?: string; auth?: string; custom?: string; model: string; input: string[] }[] = []
  let mode: 'ok' | 'overflow' | 'invalid' | 'unavailable' = 'ok'
  const mock = createServer(async (req, res) => {
    const buffers = []
    for await (const part of req) buffers.push(part)
    const { model, input } = JSON.parse(Buffer.concat(buffers).toString()) as { model: string; input: string[] }
    seen.push({ path: req.url, auth: req.headers.authorization, custom: String(req.headers['x-profile']), model, input })
    res.setHeader('content-type', 'application/json')
    if (mode === 'overflow' && input.some(x => x.length > 100)) {
      res.writeHead(400).end('maximum context length exceeded')
      return
    }
    if (mode === 'unavailable') { res.writeHead(503).end('temporarily down'); return }
    res.end(JSON.stringify({ data: input.map((s, index) => ({
      index: mode === 'invalid' ? 5 : index,
      embedding: /自行车|cycling|A/.test(s) !== (req.headers['x-profile'] === 'other') ? [1, 0] : [0, 1],
    })).reverse() }))
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  const url = 'http://127.0.0.1:' + (mock.address() as AddressInfo).port
  const home = tmpHome()
  const { app, agent } = bootCore(home, 'http://127.0.0.1:9', { provider: { apiKey: 'chat-secret' } })
  const memory = createMemory(app)
  app.memory = memory
  const srv = await startServer(app, { port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await srv.close()
    await agent.shutdown()
    memory.close()
    app.db.close()
    mock.close()
  })
  const api = async (method: string, route: string, data?: unknown, status = 200) => {
    const res = await fetch('http://127.0.0.1:' + srv.port + '/api/' + route, {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    })
    const text = await res.text()
    assert.equal(res.status, status, text)
    assert.ok(!text.includes('embedding-secret') && !text.includes('chat-secret'))
    return JSON.parse(text)
  }

  const profile = { id: 'vector', providerId: 'custom', name: 'Vector', baseUrl: url + '/v1/', apiKey: 'embedding-secret', headers: { 'x-profile': 'index' } }
  await api('PATCH', 'settings', { provider: { profiles: [profile] } })
  const first = await api('POST', 'memory', { text: '骑自行车去上班' })
  await api('POST', 'memory', { text: '早餐吃鸡蛋' })
  assert.deepEqual(await api('GET', 'memory?q=cycling'), [])
  assert.equal(seen.length, 0, 'adding a profile alone is not consent to send memories')
  await api('PATCH', 'settings', { provider: { embeddingProfile: 'unknown', embeddingModel: 'v1' } }, 400)
  await api('PATCH', 'settings', { provider: { embeddingProfile: profile.id, embeddingBaseUrl: profile.baseUrl, embeddingModel: 'v1' } })
  assert.equal(createConfig(home).get().provider.embeddingModel, 'v1')
  const hits = await api('GET', 'memory?q=cycling')
  assert.equal(hits.length, 1)
  assert.deepEqual(hits[0].chunk, { memoryId: first.id, index: 1, text: first.text, score: 0.75 })
  const afterIndex = seen.length
  await api('PATCH', 'settings', { provider: { embeddingBaseUrl: profile.baseUrl, vectorWeight: 0.5 } })
  assert.equal(createConfig(home).get().provider.vectorWeight, 0.5)
  assert.equal((await api('GET', 'memory?q=cycling'))[0].chunk.score, 0.5)
  assert.deepEqual(seen.slice(afterIndex).map(r => r.input), [['cycling']], 'an explicit old weight only reranks')
  assert.equal((await api('GET', 'memory'))[0].chunk, undefined)
  assert.ok(seen.some(x => x.input.length === 2), 'batch response was deliberately reversed')
  assert.ok(seen.every(x => x.model === 'v1' && x.path === '/v1/embeddings' && x.auth === 'Bearer embedding-secret' && x.custom === 'index'))

  mode = 'unavailable'
  assert.equal((await api('GET', 'memory?q=' + encodeURIComponent('自行车')))[0].chunk.score, 1)
  mode = 'invalid'
  assert.deepEqual(await api('GET', 'memory?q=cycling'), [])
  mode = 'overflow'
  const encoder = configuredEmbedder(app.config.get().provider)!
  const split = await encoder.embed(['A'.repeat(90) + 'B'.repeat(90)])
  assert.deepEqual(split[0], Float32Array.of(0.5, 0.5))

  const etsu = configuredEmbedder({ ...app.config.get().provider, embeddingModel: 'Rebine/Etsu-Embedding-0.8B-Memory-Q8_0.gguf' })!
  for (const provider of [etsu, encoder]) {
    assert.equal(provider.minSimilarity, 0.35)
    assert.equal(provider.minRecallSimilarity, 0.35)
  }
  const prefix = 'Instruct: Given a query, retrieve relevant passages that answer the query\nQuery: '
  await etsu.embed(['自行车'], undefined, 'passage')
  assert.deepEqual(seen.at(-1)?.input, ['自行车'])
  await etsu.embed(['单车'], undefined, 'query')
  assert.deepEqual(seen.at(-1)?.input, ['单车'], 'no model supplies a hidden prefix')
  const instructed = configuredEmbedder({ ...app.config.get().provider,
    embeddingModel: 'Rebine/Etsu-Embedding-0.8B-Memory-Q8_0.gguf', embeddingQueryPrefix: prefix })!
  assert.equal(instructed.id, etsu.id)
  const before = seen.length
  await instructed.embed(['x'.repeat(40)], undefined, 'query')
  const attempts = seen.slice(before).flatMap(r => r.input)
  assert.ok(attempts.length > 1, 'the mock rejected the first prefixed query as too long')
  assert.ok(attempts.every(s => s.startsWith(prefix) && /^x+$/.test(s.slice(prefix.length))))
  await encoder.embed(['cycling'], undefined, 'query')
  assert.deepEqual(seen.at(-1)?.input, ['cycling'])

  const custom = configuredEmbedder({ ...app.config.get().provider, embeddingPassagePrefix: ' doc\n ', embeddingQueryPrefix: ' ask\n ' })!
  for (const [inputType, start] of [['passage', ' doc\n '], ['query', ' ask\n ']] as const) {
    const offset = seen.length
    await custom.embed(['z'.repeat(180)], undefined, inputType)
    const retries = seen.slice(offset).flatMap(r => r.input)
    assert.ok(retries.length > 1)
    assert.ok(retries.every(s => s.startsWith(start) && /^z+$/.test(s.slice(start.length))))
  }
  await api('PATCH', 'settings', { provider: { embeddingQueryPrefix: 123 } }, 400)
  await api('PATCH', 'settings', { provider: { embeddingPassagePrefix: 'p'.repeat(2001) } }, 400)

  mode = 'ok'
  await api('PATCH', 'settings', { provider: { embeddingModel: 'v2' } })
  assert.equal((await api('GET', 'memory?q=cycling'))[0].id, first.id)
  assert.ok(seen.some(x => x.model === 'v2' && x.input.includes(first.text)), 'new model, same dimension, new index')
  const routed = { ...profile, headers: { 'x-profile': 'other', 'x-request-id': '{{uuid}}' } }
  await api('PATCH', 'settings', { provider: { profiles: [routed] } })
  assert.deepEqual((await api('GET', 'memory?q=cycling')).map((m: { id: string }) => m.id), [first.id])
  assert.ok(seen.some(x => x.custom === 'other' && x.input.includes(first.text)), 'new gateway route, same model alias and dimension')
  const requestsAfterRouting = seen.length
  await api('PATCH', 'settings', { provider: { profiles: [{ ...routed, headers: { 'X-Request-Id': '{{uuid}}', 'X-Profile': 'other' } }] } })
  await api('GET', 'memory?q=cycling')
  assert.deepEqual(seen.slice(requestsAfterRouting).map(r => r.input), [['cycling']], 'header order, case and generated UUIDs are not route changes')
  const changed = await api('PATCH', 'settings', { provider: { profiles: [{ ...profile, baseUrl: url + '/elsewhere' }] } })
  assert.equal(changed.provider.embeddingProfile, undefined)
  const requests = seen.length
  assert.deepEqual(await api('GET', 'memory?q=cycling'), [])
  assert.equal(seen.length, requests)
  // The other tab still has the old profile selected when it adjusts the weight.
  const stale = { embeddingProfile: profile.id, embeddingModel: 'v2', vectorWeight: 0.6 }
  await api('PATCH', 'settings', { provider: { vectorWeight: 0.6, embeddingBaseUrl: profile.baseUrl } }, 400)
  await api('PATCH', 'settings', { provider: { ...stale, embeddingBaseUrl: profile.baseUrl } }, 400)
  await api('PATCH', 'settings', { provider: stale }, 400)
  assert.equal(app.config.get().provider.embeddingProfile, undefined)
  assert.equal(app.config.get().provider.vectorWeight, 0.5)
  assert.deepEqual(await api('GET', 'memory?q=cycling'), [])
  assert.equal(seen.length, requests)
  const confirmed = await api('PATCH', 'settings', { provider: { ...stale, embeddingBaseUrl: url + '/elsewhere' } })
  assert.equal(confirmed.provider.embeddingBaseUrl, undefined, 'endpoint confirmation is request-only')
  await api('PATCH', 'settings', { provider: { vectorWeight: 0.6, embeddingBaseUrl: profile.baseUrl } }, 400)
  await api('GET', 'memory?q=cycling')
  assert.ok(seen.slice(requests).some(x => x.path === '/elsewhere/embeddings' && x.input.includes(first.text)))
})

test('literal multiline prefixes survive reload and only changes to passage inputs trigger reindexing', async t => {
  const home = tmpHome()
  const { app, agent } = bootCore(home, 'http://127.0.0.1:9')
  const memory = createMemory(app)
  app.memory = memory
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const calls: string[][] = []
  let firstSignal: AbortSignal | null | undefined
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] }
    calls.push(input)
    if (calls.length === 1) { firstSignal = init.signal; await pending }
    return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) })
  })
  t.after(async () => { release(); memory.close(); await agent.shutdown(); app.db.close() })
  const save = async (provider: unknown) => (await updateSettings(app, { provider })).next.provider
  const model = 'Etsu-Embedding-0.8B-Memory-Q8_0.gguf'
  const profile = { id: 'local', name: 'Local', providerId: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '' }
  const docs = ['first memory', 'second memory']
  for (const text of docs) memory.add({ text, kind: 'profile' })
  await save({ profiles: [profile], embeddingProfile: profile.id, embeddingBaseUrl: profile.baseUrl, embeddingModel: model })
  const id = () => memory.store.meta('embedding_id')
  const original = id()
  assert.deepEqual(calls, [docs])

  const query = '  task\nQuery: '
  await save({ embeddingQueryPrefix: query })
  assert.equal(firstSignal?.aborted, false, 'an in-flight passage batch must survive query edits')
  release()
  await memory.search('lookup')
  assert.deepEqual(calls.splice(0), [docs, [query + 'lookup']])
  assert.equal(id(), original)
  assert.equal(createConfig(home).get().provider.embeddingQueryPrefix, query)

  const passage = '  context\nPassage: \n'
  await save({ embeddingPassagePrefix: passage })
  assert.notEqual(id(), original)
  assert.deepEqual(calls, [docs.map(text => passage + text)], 'rebuild begins without a search')
  await memory.search('next')
  assert.deepEqual(calls.splice(0), [docs.map(text => passage + text), [query + 'next']])
  assert.deepEqual(memory.list().map(m => m.text).sort(), docs)
  const updated = id()
  await save({ embeddingQueryPrefix: '', embeddingPassagePrefix: passage })
  await memory.search('bare')
  assert.deepEqual(calls.splice(0), [['bare']])
  assert.equal(id(), updated)
  const saved = createConfig(home).get().provider
  assert.equal(saved.embeddingQueryPrefix, '')
  assert.equal(saved.embeddingPassagePrefix, passage)

  await save({ embeddingPassagePrefix: '' })
  await memory.search('again')
  assert.deepEqual(calls.splice(0), [docs, ['again']])
  assert.equal(id(), original, 'an empty passage prefix uses the existing unprefixed index identity')
  assert.equal(createConfig(home).get().provider.embeddingPassagePrefix, '')
  await save({ embeddingQueryPrefix: '\n  ' })
  await memory.search('whitespace')
  assert.deepEqual(calls, [['\n  whitespace']])
  assert.equal(createConfig(home).get().provider.embeddingQueryPrefix, '\n  ')
  await assert.rejects(save({ embeddingPassagePrefix: false }), SettingsError)
})
