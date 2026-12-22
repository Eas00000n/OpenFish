import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'

// ---------- Minimal Browser / LocalStorage Mock ----------
class MockStorage {
  data = new Map<string, string>()
  failSetKeys: Set<string> | null = null

  get length(): number { return this.data.size }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null }
  getItem(key: string): string | null { return this.data.has(key) ? this.data.get(key)! : null }
  setItem(key: string, value: string): void {
    if (this.failSetKeys?.has(key)) {
      const err = new Error(`QuotaExceededError: ${key}`)
      err.name = 'QuotaExceededError'
      throw err
    }
    this.data.set(key, String(value))
  }
  removeItem(key: string): void { this.data.delete(key) }
  clear(): void { this.data.clear() }
}

const mockStorage = new MockStorage()
let mockFetchImpl: typeof fetch = async () =>
  new Response(JSON.stringify({ choices: [{ message: { content: '好呀！' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

function installBrowserEnv(): void {
  const g = globalThis as any
  g.localStorage = mockStorage
  g.document = {
    hidden: false,
    documentElement: {
      lang: 'zh-CN',
      dataset: { shell: 'mobile' },
      style: { setProperty() {} },
    },
    getElementById() { return null },
    addEventListener() {},
    removeEventListener() {},
  }
  g.location = {
    origin: 'http://localhost',
    search: '?mobile=1',
    href: 'http://localhost/?mobile=1',
  }
  if (!g.navigator) {
    Object.defineProperty(g, 'navigator', {
      value: { language: 'zh-CN', languages: ['zh-CN'] },
      configurable: true,
    })
  }
  g.addEventListener = () => {}
  g.removeEventListener = () => {}
  g.window = g
  g.fetch = ((input: RequestInfo | URL, init?: RequestInit) => mockFetchImpl(input, init)) as typeof fetch
}

installBrowserEnv()

type StandaloneMod = typeof import('../../web/src/mobile/standalone.ts')

let reloadSeq = 0
async function loadFreshStandalone(): Promise<StandaloneMod> {
  const tag = `t=${Date.now()}_${++reloadSeq}`
  return import(`../../web/src/mobile/standalone.ts?${tag}`) as Promise<StandaloneMod>
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

// 1x1 transparent PNG bytes
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])

async function uploadTinyPng(mod: StandaloneMod): Promise<{ id: string; url: string }> {
  const res = await mod.standaloneFetch('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: new Blob([TINY_PNG], { type: 'image/png' }),
  })
  assert.equal(res.status, 200)
  return readJson(res)
}

describe('Mobile Standalone: Custom Sticker Pack', () => {
  beforeEach(() => {
    mockStorage.clear()
    mockStorage.failSetKeys = null
    mockFetchImpl = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '好呀！' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
  })

  it('uploads image, creates custom sticker with slim localStorage persistence and hydrated API/boot responses', async () => {
    const mod = await loadFreshStandalone()

    const es = mod.createStandaloneEventSource()
    const stickerEvents: any[] = []
    es.onmessage = (ev: MessageEvent) => {
      const parsed = JSON.parse(String(ev.data))
      if (parsed.type === 'stickers') stickerEvents.push(parsed)
    }
    await new Promise(r => setTimeout(r, 10))

    const uploaded = await uploadTinyPng(mod)
    assert.ok(uploaded.id)
    assert.ok(uploaded.url.startsWith('data:image/png;base64,'))

    const createRes = await mod.standaloneFetch('/api/stickers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileId: uploaded.id, label: '  [贴贴]：开心\n  ' }),
    })
    assert.equal(createRes.status, 200)
    const created = await readJson(createRes)
    assert.ok(created.id.startsWith('cs_'), `expected cs_ id, got ${created.id}`)
    assert.equal(created.label, '贴贴 开心')
    assert.equal(created.fileId, uploaded.id)
    assert.ok(created.url.startsWith('data:image/png;base64,'), 'POST /api/stickers must return hydrated dataUrl')

    // GET /api/stickers returns hydrated dataUrl
    const listRes = await mod.standaloneFetch('/api/stickers')
    assert.equal(listRes.status, 200)
    const list = await readJson(listRes)
    assert.equal(list.length, 1)
    assert.equal(list[0].id, created.id)
    assert.ok(list[0].url.startsWith('data:image/png;base64,'))

    // GET /api/boot includes hydrated customStickers
    const bootRes = await mod.standaloneFetch('/api/boot')
    assert.equal(bootRes.status, 200)
    const boot = await readJson(bootRes)
    assert.ok(Array.isArray(boot.customStickers))
    assert.equal(boot.customStickers.length, 1)
    assert.equal(boot.customStickers[0].id, created.id)
    assert.ok(boot.customStickers[0].url.startsWith('data:image/png;base64,'))

    // Verify localStorage STATE_KEY stores ONLY slim /files/<fileId> (zero base64 bloat)
    const rawState = mockStorage.getItem('openfish:sa:state:v1')
    assert.ok(rawState)
    assert.ok(!rawState.includes('data:image/'), 'STATE_KEY must NOT embed raw base64 dataUrl')
    const parsedState = JSON.parse(rawState)
    assert.equal(parsedState.customStickers.length, 1)
    assert.equal(parsedState.customStickers[0].url, `/files/${uploaded.id}`)

    // Verify SSE stickers event emitted with hydrated dataUrl
    assert.equal(stickerEvents.length, 1)
    assert.equal(stickerEvents[0].stickers.length, 1)
    assert.ok(stickerEvents[0].stickers[0].url.startsWith('data:image/png;base64,'))

    es.close()
  })

  it('supports PATCH rename, DELETE removal, 404 on unknown ID, and SSE events', async () => {
    const mod = await loadFreshStandalone()
    const uploaded = await uploadTinyPng(mod)

    const es = mod.createStandaloneEventSource()
    const stickerEvents: any[] = []
    es.onmessage = (ev: MessageEvent) => {
      const parsed = JSON.parse(String(ev.data))
      if (parsed.type === 'stickers') stickerEvents.push(parsed)
    }
    await new Promise(r => setTimeout(r, 10))

    const created = await readJson(await mod.standaloneFetch('/api/stickers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileId: uploaded.id, label: '摸鱼猫' }),
    }))

    // PATCH rename
    const patchRes = await mod.standaloneFetch(`/api/stickers/${encodeURIComponent(created.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: '摸鱼大师' }),
    })
    assert.equal(patchRes.status, 200)
    const patched = await readJson(patchRes)
    assert.equal(patched.label, '摸鱼大师')
    assert.ok(patched.url.startsWith('data:image/png;base64,'))

    // PATCH unknown ID -> 404
    const patch404 = await mod.standaloneFetch('/api/stickers/cs_nonexistent', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: '不存在' }),
    })
    assert.equal(patch404.status, 404)

    // DELETE unknown ID -> 404
    const del404 = await mod.standaloneFetch('/api/stickers/cs_nonexistent', { method: 'DELETE' })
    assert.equal(del404.status, 404)

    // DELETE existing
    const delRes = await mod.standaloneFetch(`/api/stickers/${encodeURIComponent(created.id)}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    assert.deepEqual(await readJson(delRes), { ok: true })

    // Verify list is now empty
    const listAfter = await readJson(await mod.standaloneFetch('/api/stickers'))
    assert.deepEqual(listAfter, [])

    // Verify SSE emitted for create, patch, delete (3 events)
    assert.equal(stickerEvents.length, 3)
    assert.equal(stickerEvents[1].stickers[0].label, '摸鱼大师')
    assert.equal(stickerEvents[2].stickers.length, 0)

    es.close()
  })

  it('rejects POST /api/stickers with 507 on QuotaExceededError without mutating state', async () => {
    const mod = await loadFreshStandalone()
    const uploaded = await uploadTinyPng(mod)
    // Ensure initial state is persisted
    await mod.standaloneFetch('/api/boot')
    const rawBefore = mockStorage.getItem('openfish:sa:state:v1')

    mockStorage.failSetKeys = new Set(['openfish:sa:state:v1'])
    const res = await mod.standaloneFetch('/api/stickers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileId: uploaded.id, label: '存不下' }),
    })
    assert.equal(res.status, 507)
    assert.equal(mockStorage.getItem('openfish:sa:state:v1'), rawBefore)
    mockStorage.failSetKeys = null
    const list = await readJson(await mod.standaloneFetch('/api/stickers'))
    assert.deepEqual(list, [])
  })

  it('allows sending custom stickers in 1:1 chat and group chat', async () => {
    const mod = await loadFreshStandalone()
    const uploaded = await uploadTinyPng(mod)
    const created = await readJson(await mod.standaloneFetch('/api/stickers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileId: uploaded.id, label: '柴犬赞' }),
    }))

    // 1:1 chat with sticker ID and empty text -> defaults text to [表情：柴犬赞]
    const msgRes1 = await mod.standaloneFetch('/api/messages?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '', sticker: created.id, images: [], clientId: 'c1' }),
    })
    assert.equal(msgRes1.status, 200)
    const msg1 = await readJson(msgRes1)
    assert.equal(msg1.sticker, created.id)
    assert.equal(msg1.text, '[表情：柴犬赞]')

    // 1:1 chat with [表情：柴犬赞] text only -> resolves sticker ID
    const msgRes2 = await mod.standaloneFetch('/api/messages?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '[表情：柴犬赞]', images: [], clientId: 'c2' }),
    })
    assert.equal(msgRes2.status, 200)
    const msg2 = await readJson(msgRes2)
    assert.equal(msg2.sticker, created.id)

    // Create a second pet and a group room, send custom sticker in group chat
    const pet2 = await readJson(await mod.standaloneFetch('/api/pets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lang: 'zh-CN' }),
    }))
    const room = await readJson(await mod.standaloneFetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '表情群', members: ['main', pet2.id] }),
    }))

    const roomMsgRes = await mod.standaloneFetch(`/api/rooms/${encodeURIComponent(room.id)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '', sticker: created.id, images: [], clientId: 'rc1' }),
    })
    assert.equal(roomMsgRes.status, 200)
    const roomMsg = await readJson(roomMsgRes)
    assert.equal(roomMsg.sticker, created.id)
    assert.equal(roomMsg.text, '[表情：柴犬赞]')
  })

  it('parses pet replies with [sticker:<custom-label>] and [sticker:cs_...] into sticker: cs.id', async () => {
    const mod = await loadFreshStandalone()
    const uploaded = await uploadTinyPng(mod)
    const created = await readJson(await mod.standaloneFetch('/api/stickers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileId: uploaded.id, label: '暗中观察' }),
    }))

    // Direct shapeReply checks
    const byLabel = mod.shapeReply('哈哈我看见啦 [sticker:暗中观察]', 20, false, [created])
    assert.equal(byLabel.bubbles.length, 1)
    assert.equal(byLabel.bubbles[0].sticker, created.id)
    assert.equal(byLabel.bubbles[0].text, '哈哈我看见啦')

    const byId = mod.shapeReply(`收到！[表情包:${created.id}]`, 20, false, [created])
    assert.equal(byId.bubbles.length, 1)
    assert.equal(byId.bubbles[0].sticker, created.id)
    assert.equal(byId.bubbles[0].text, '收到！')

    // End-to-end pet turn: configure API key, onboard pet, mock LLM reply with [sticker:暗中观察]
    await mod.standaloneFetch('/api/onboarding?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: { name: '小鱼' } }),
    })
    await mod.standaloneFetch('/api/settings?pet=main', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: { id: 'deepseek', apiKey: 'sk-test-1234567890', model: 'deepseek-chat' },
        human: { typingSpeed: 100 },
      }),
    })

    let capturedLlmBody: any = null
    mockFetchImpl = async (_url, init) => {
      capturedLlmBody = JSON.parse(String(init?.body ?? '{}'))
      return new Response(JSON.stringify({
        choices: [{ message: { content: '偷偷看你一眼 [sticker:暗中观察]' } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const es = mod.createStandaloneEventSource()
    const petBubbles: any[] = []
    es.onmessage = (ev: MessageEvent) => {
      const parsed = JSON.parse(String(ev.data))
      if (parsed.type === 'message' && parsed.message?.role === 'pet') petBubbles.push(parsed.message)
    }

    await mod.standaloneFetch('/api/messages?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '在干嘛呀', images: [], clientId: 'c3' }),
    })

    // Wait for pet reply bubble
    const deadline = Date.now() + 3000
    while (petBubbles.length === 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 30))
    }
    es.close()

    assert.ok(petBubbles.length >= 1, 'expected at least 1 pet bubble')
    assert.equal(petBubbles[0].sticker, created.id)
    assert.equal(petBubbles[0].text, '偷偷看你一眼')

    // Verify nowNote informed the LLM about available custom stickers
    const lastUserContent = capturedLlmBody?.messages?.at(-1)?.content
    assert.ok(typeof lastUserContent === 'string' && lastUserContent.includes(`${created.id}（暗中观察）`), 'buildNowNote must list custom stickers for the pet')
  })
})
