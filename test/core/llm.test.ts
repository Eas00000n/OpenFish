import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBaseApp } from '../../src/core/app.ts'
import { LlmError } from '../../src/core/llm.ts'
import { saveFile } from '../../src/core/files.ts'
import { startMock } from '../mock-llm.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

test('llm: chat, usage table, cache hits, errors, retries, images', async () => {
  const mock = await startMock({ quiet: true })
  const app = createBaseApp(mkdtempSync(join(tmpdir(), 'of-llm-')), { quiet: true })
  try {
    await assert.rejects(app.llm.chat({ purpose: 'chat', messages: [{ role: 'user', content: 'hi' }] }), (e: LlmError) => e.code === 'no_key')
    app.config.patch({ provider: { baseUrl: mock.url, apiKey: 'test' } })
    const sys = { role: 'system' as const, content: '你是一条鱼。'.repeat(200) }
    const r1 = await app.llm.chat({ purpose: 'chat', messages: [sys, { role: 'user', content: '你好' }] })
    assert.match(String(r1.message.content), /\S/)
    const r2 = await app.llm.chat({ purpose: 'chat', messages: [sys, { role: 'user', content: '你好' }, r1.message, { role: 'user', content: '在干嘛' }] })
    assert.ok(r2.usage.cacheHit > 0, 'second call should hit the prefix cache')
    const n = app.db.prepare('SELECT COUNT(*) AS n FROM usage').get() as { n: number }
    assert.equal(n.n, 2)

    await assert.rejects(app.llm.chat({ purpose: 'chat', messages: [{ role: 'user', content: 'x [mock:402]' }] }), (e: LlmError) => e.code === 'balance' && /余额/.test(e.message))
    await assert.rejects(app.llm.chat({ purpose: 'chat', messages: [{ role: 'user', content: 'x [mock:ctx]' }] }), (e: LlmError) => e.code === 'context')
    const r3 = await app.llm.chat({ purpose: 'chat', messages: [{ role: 'user', content: 'x [mock:429]' }] })
    assert.ok(r3.message.content)

    const img = saveFile(app, PNG, 'image/png')
    assert.deepEqual([img.width, img.height], [1, 1])
    assert.equal(saveFile(app, PNG, 'image/png').id, img.id)
    assert.throws(() => saveFile(app, Buffer.from('not an image'), 'image/png'))
    const msgs = [{ role: 'user' as const, content: [{ type: 'text' as const, text: '看' }, { type: 'image_url' as const, image_url: { url: img.url } }] }]
    const b1 = app.llm.body({ purpose: 'chat', messages: msgs })
    assert.ok(b1.includes('data:image/png;base64,'))
    assert.equal(b1, app.llm.body({ purpose: 'chat', messages: structuredClone(msgs) }))
    const r4 = await app.llm.chat({ purpose: 'chat', messages: msgs })
    assert.match(String(r4.message.content), /图/)
    assert.ok(app.llm.countTokens('你好世界') > 0)

    const bad = await app.llm.testKey({ providerId: 'deepseek', apiKey: 'bad', baseUrl: mock.url, model: 'deepseek-flash' })
    assert.equal(bad.ok, false)
    assert.equal((await app.llm.testKey({ providerId: 'deepseek', apiKey: 'good', baseUrl: mock.url, model: 'deepseek-flash' })).ok, true)
  } finally {
    await mock.close()
  }
})
