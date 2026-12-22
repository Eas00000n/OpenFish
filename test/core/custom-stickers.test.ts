import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import {
  MAX_CUSTOM_STICKERS,
  addCustomSticker,
  customStickerHint,
  loadCustomStickers,
  removeCustomSticker,
  renameCustomSticker,
} from '../../src/core/custom-stickers.ts'
import { userSticker } from '../../src/core/stickers.ts'
import { shape } from '../../src/life/shape.ts'
import { createLife } from '../../src/life/index.ts'
import { createHub } from '../../src/core/hub.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { startServer } from '../../src/core/server.ts'
import { startMock } from '../mock-llm.ts'
import { bootCore, PNG, stubLife, stubMemory, stubRegistry, tmpHome } from './helpers.ts'

function call(port: number, method: string, path: string, o: { body?: unknown; raw?: Buffer; type?: string } = {}) {
  return new Promise<{ status: number; json: any; headers: Record<string, any>; text: string }>((ok, fail) => {
    const data = o.raw ?? (o.body !== undefined ? Buffer.from(JSON.stringify(o.body)) : undefined)
    const headers: Record<string, string> = { host: `localhost:${port}` }
    if (data) headers['content-type'] = o.type ?? 'application/json'
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString()
        let json: any
        try {
          json = JSON.parse(text)
        } catch {}
        ok({ status: res.statusCode!, json, headers: res.headers, text })
      })
    })
    req.on('error', fail)
    req.end(data)
  })
}

test('custom-stickers store: add, rename, remove, persistence, sanitization, corrupt fallback, 200 cap', () => {
  const home = tmpHome('of-cs-')
  assert.deepEqual(loadCustomStickers(home), [])

  // Corrupt JSON returns []
  writeFileSync(join(home, 'custom-stickers.json'), '{not-valid-json')
  assert.deepEqual(loadCustomStickers(home), [])

  // Sanitization strips brackets, colons, newlines
  const s1 = addCustomSticker(home, { fileId: 'img_abc123', label: ' [摸鱼：猫]\n【测试】 ' })
  assert.match(s1.id, /^cs_[0-9a-f]{12}$/)
  assert.equal(s1.label, '摸鱼 猫 测试')
  assert.equal(s1.fileId, 'img_abc123')
  assert.equal(s1.url, '/files/img_abc123')
  assert.equal(typeof s1.createdAt, 'number')

  // Persistence
  const loaded = loadCustomStickers(home)
  assert.equal(loaded.length, 1)
  assert.deepEqual(loaded[0], s1)

  // Invalid inputs rejected
  assert.throws(() => addCustomSticker(home, { fileId: '../bad', label: 'ok' }))
  assert.throws(() => addCustomSticker(home, { fileId: 'img_1', label: '[:：]\n' }))
  assert.throws(() => addCustomSticker(home, { fileId: 'img_1', label: 'a'.repeat(21) }))

  // Rename
  const renamed = renameCustomSticker(home, s1.id, '摸鱼猫')
  assert.ok(renamed)
  assert.equal(renamed.label, '摸鱼猫')
  assert.equal(loadCustomStickers(home)[0].label, '摸鱼猫')
  assert.equal(renameCustomSticker(home, 'cs_000000000000', '不存在'), null)

  // Remove
  assert.equal(removeCustomSticker(home, 'cs_000000000000'), false)
  assert.equal(removeCustomSticker(home, s1.id), true)
  assert.deepEqual(loadCustomStickers(home), [])

  // 200 cap
  for (let i = 0; i < MAX_CUSTOM_STICKERS; i++) {
    addCustomSticker(home, { fileId: `img_${i}`, label: `表情${i}` })
  }
  assert.equal(loadCustomStickers(home).length, MAX_CUSTOM_STICKERS)
  assert.throws(() => addCustomSticker(home, { fileId: 'img_overflow', label: '超了' }))

  // Hint formatting & 24-item cap
  const list = loadCustomStickers(home)
  assert.equal(customStickerHint([], 'zh-CN'), '')
  const zhHint = customStickerHint(list, 'zh-CN')
  assert.ok(zhHint.startsWith('可用自定义表情：'))
  assert.equal((zhHint.match(/\[sticker:cs_/g) ?? []).length, 24)
  assert.ok(customStickerHint(list.slice(0, 1), 'en').startsWith('Custom stickers you can use:'))
  assert.ok(customStickerHint(list.slice(0, 1), 'zh-TW').startsWith('可用自訂貼圖：'))
  assert.ok(customStickerHint(list.slice(0, 1), 'ja').startsWith('使えるカスタムスタンプ：'))
})

test('userSticker & shape: custom sticker IDs and labels', () => {
  const custom = [
    { id: 'cs_aabbccddeeff', label: '摸鱼猫', fileId: 'img_1', url: '/files/img_1', createdAt: 1 },
    { id: 'cs_112233445566', label: 'CoffeeTime', fileId: 'img_2', url: '/files/img_2', createdAt: 2 },
  ]

  // userSticker with explicit cs_ id
  assert.deepEqual(userSticker('', 'cs_aabbccddeeff', custom), { text: '[表情：摸鱼猫]', sticker: 'cs_aabbccddeeff' })
  assert.deepEqual(userSticker('哈哈哈', 'cs_aabbccddeeff', custom), { text: '哈哈哈', sticker: 'cs_aabbccddeeff' })
  // userSticker with case-insensitive label
  assert.deepEqual(userSticker('', 'coffeetime', custom), { text: '[表情：CoffeeTime]', sticker: 'cs_112233445566' })
  // userSticker from text marker
  assert.deepEqual(userSticker('[表情：摸鱼猫]', undefined, custom), { text: '[表情：摸鱼猫]', sticker: 'cs_aabbccddeeff' })
  assert.deepEqual(userSticker('[sticker:cs_aabbccddeeff]', undefined, custom), { text: '[sticker:cs_aabbccddeeff]', sticker: 'cs_aabbccddeeff' })
  // Built-in still works and wins
  assert.deepEqual(userSticker('', 'hug', custom), { text: '[表情：抱抱]', sticker: 'hug' })

  // shape() with custom stickers
  const baseOpts = { typingSpeed: 9, rand: () => 0.5, serious: false, drowsy: false, lang: 'zh-CN' as const }
  const r1 = shape('哈哈摸鱼啦 [sticker:cs_aabbccddeeff]', { ...baseOpts, customStickers: custom })
  assert.equal(r1.bubbles.length, 1)
  assert.equal(r1.bubbles[0].text, '哈哈摸鱼啦')
  assert.equal(r1.bubbles[0].sticker, 'cs_aabbccddeeff')

  const r2 = shape('来杯咖啡 [表情：coffeetime]', { ...baseOpts, customStickers: custom })
  assert.equal(r2.bubbles[0].sticker, 'cs_112233445566')

  const r3 = shape('[sticker:摸鱼猫]', { ...baseOpts, customStickers: custom })
  assert.equal(r3.bubbles.length, 1)
  assert.equal(r3.bubbles[0].text, '')
  assert.equal(r3.bubbles[0].sticker, 'cs_aabbccddeeff')

  // Without customStickers, built-in still works and unknown cs_ is stripped without attaching
  const r4 = shape('抱抱 [sticker:hug]', baseOpts)
  assert.equal(r4.bubbles[0].sticker, 'hug')
  const r5 = shape('测试 [sticker:cs_aabbccddeeff]', baseOpts)
  assert.equal(r5.bubbles[0].sticker, undefined)
})

test('life integration: nowNote includes customStickerHint and shapeReply parses custom stickers', () => {
  const home = tmpHome('of-life-cs-')
  const app = createBaseApp(home, { quiet: true })
  app.config.patch({ ui: { language: 'zh-CN' } })
  const life = createLife(app)
  app.life = life

  const cs = addCustomSticker(home, { fileId: 'img_life1', label: '摸鱼猫' })
  const note = life.nowNote()
  assert.ok(note.includes(`[sticker:${cs.id}]（摸鱼猫）`))

  app.config.patch({ ui: { language: 'en' } })
  assert.ok(life.nowNote().includes(`[sticker:${cs.id}] (摸鱼猫)`))

  const shaped = life.shapeReply(`今天不想上班 [sticker:${cs.id}]`)
  assert.equal(shaped.bubbles[0].sticker, cs.id)
  assert.equal(shaped.bubbles[0].text, '今天不想上班')
  life.stop()
  app.db.close()
})

test('server HTTP: /api/stickers CRUD, /api/boot, /api/messages with custom sticker, cross-pet /files/:id fallback', async () => {
  const mock = await startMock({ quiet: true })
  const home = tmpHome('of-srv-cs-')
  const hub = createHub(home, {
    quiet: true,
    makePet: ({ dir, config }) => {
      const app = createBaseApp(dir, { quiet: true, config })
      app.config.patch({ human: { debounceMs: 30 }, provider: { baseUrl: mock.url, apiKey: 'test' } })
      app.tools = stubRegistry()
      app.memory = stubMemory(app)
      app.life = stubLife()
      const agent = createAgent(app)
      app.agent = agent
      agent.start()
      return { app, stop: () => agent.shutdown() }
    },
  })
  hub.start()
  const srv = await startServer(hub, { port: 0, host: '127.0.0.1' })
  const p = srv.port
  const events: any[] = []
  const off = hub.on((e) => events.push(e))

  try {
    // Create a second pet
    const p2 = await hub.pets.create()
    assert.ok(p2.id)

    // Upload image under second pet
    const up = await call(p, 'POST', `/api/uploads?pet=${p2.id}`, { raw: PNG, type: 'image/png' })
    assert.equal(up.status, 200)
    const fileId: string = up.json.id

    // Cross-pet GET /files/:id?pet=main should find the file uploaded to p2
    const cross = await call(p, 'GET', `/files/${fileId}?pet=main`)
    assert.equal(cross.status, 200)
    assert.equal(cross.headers['content-type'], 'image/png')

    // Initially empty
    const list0 = await call(p, 'GET', '/api/stickers')
    assert.equal(list0.status, 200)
    assert.deepEqual(list0.json, [])

    // POST /api/stickers with missing file -> 404
    const missing = await call(p, 'POST', '/api/stickers', { body: { fileId: 'img_doesnotexist', label: '摸鱼猫' } })
    assert.equal(missing.status, 404)

    // POST /api/stickers -> 200 + emits stickers event
    const created = await call(p, 'POST', `/api/stickers?pet=${p2.id}`, { body: { fileId, label: '摸鱼猫' } })
    assert.equal(created.status, 200)
    assert.match(created.json.id, /^cs_[0-9a-f]{12}$/)
    assert.equal(created.json.label, '摸鱼猫')
    assert.equal(created.json.url, `/files/${fileId}`)
    assert.ok(events.some((e) => e.type === 'stickers' && e.stickers.length === 1))

    // GET /api/boot includes customStickers
    const boot = await call(p, 'GET', '/api/boot')
    assert.equal(boot.status, 200)
    assert.equal(boot.json.customStickers.length, 1)
    assert.equal(boot.json.customStickers[0].id, created.json.id)

    // POST /api/messages with custom sticker id
    const msg1 = await call(p, 'POST', '/api/messages', { body: { text: '', sticker: created.json.id } })
    assert.equal(msg1.status, 200)
    assert.equal(msg1.json.sticker, created.json.id)
    assert.equal(msg1.json.text, '[表情：摸鱼猫]')

    // POST /api/messages with text marker [表情：摸鱼猫]
    const msg2 = await call(p, 'POST', '/api/messages', { body: { text: '[表情：摸鱼猫]' } })
    assert.equal(msg2.status, 200)
    assert.equal(msg2.json.sticker, created.json.id)

    // PATCH /api/stickers/:id
    const patched = await call(p, 'PATCH', `/api/stickers/${created.json.id}`, { body: { label: '打工人猫' } })
    assert.equal(patched.status, 200)
    assert.equal(patched.json.label, '打工人猫')
    assert.equal((await call(p, 'PATCH', '/api/stickers/cs_000000000000', { body: { label: 'x' } })).status, 404)

    // DELETE /api/stickers/:id
    const del = await call(p, 'DELETE', `/api/stickers/${created.json.id}`)
    assert.equal(del.status, 200)
    assert.deepEqual(del.json, { ok: true })
    assert.equal((await call(p, 'DELETE', `/api/stickers/${created.json.id}`)).status, 404)
    assert.deepEqual((await call(p, 'GET', '/api/stickers')).json, [])
  } finally {
    off()
    await srv.close()
    await hub.shutdown()
    await mock.close()
  }
})
