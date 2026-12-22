import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMock } from '../mock-llm.ts'
import { startOpenFish } from '../../src/main.ts'
import { channelsOf, createChannels } from '../../src/channels/manager.ts'
import type { ChannelAdapter, ChannelContext, ChannelDefinition } from '../../src/channels/types.ts'

const WHALE_STICKER_DIR = resolve(fileURLToPath(new URL('../../web/public/art/stickers', import.meta.url)))
const HAKIMI_STICKER_DIR = resolve(fileURLToPath(new URL('../../web/public/art/hakimi/stickers', import.meta.url)))

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor<T>(fn: () => Promise<T | false | null | undefined> | T | false | null | undefined, ms = 15_000, what = 'condition'): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v as T
    await sleep(60)
  }
  throw new Error('timed out waiting for ' + what)
}

const client = (base: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, json: (await r.json().catch(() => null)) as any }
}

interface FakeChannel {
  ctx: ChannelContext | null
  sent: { chatId: string; text?: string; image?: { data: Buffer; mime: string; name: string; sticker?: boolean } }[]
}

function fakeImageDef(f: FakeChannel): ChannelDefinition {
  return {
    kind: 'wechat',
    order: 3,
    describe: () => ({ title: 'FakeImg', intro: 'test', steps: [], fields: [], login: 'qr', pairHint: 'code' }),
    create(ctx): ChannelAdapter {
      f.ctx = ctx
      let n = 0
      return {
        caps: { buttons: false, typing: false, images: true, edit: false, maxText: 200, proactive: true },
        async start() { ctx.setStatus('ok', 'connected', { name: 'imgbot' }) },
        async stop() {},
        async sendText(chatId, text) { f.sent.push({ chatId, text }); return { messageId: String(++n) } },
        async sendImage(chatId, image) { f.sent.push({ chatId, image }); return { messageId: String(++n) } },
        async startLogin() { ctx.setStatus('ok', 'connected', { name: 'imgbot' }) },
      }
    },
  }
}

test('Issue #24: Hakimi outbound channel stickers use web/public/art/hakimi/stickers instead of whale stickers', async () => {
  const whaleBytes = readFileSync(resolve(WHALE_STICKER_DIR, 'hug.webp'))
  const hakimiBytes = readFileSync(resolve(HAKIMI_STICKER_DIR, 'hug.webp'))
  assert.notEqual(Buffer.compare(whaleBytes, hakimiBytes), 0, 'hakimi and whale hug.webp fixtures must differ')

  const mock = await startMock({ quiet: true })
  const home = mkdtempSync(join(tmpdir(), 'of-hakimi-st-'))
  const s = await startOpenFish({ home, port: 0, quiet: true })
  const api = client(s.url)
  const f: FakeChannel = { ctx: null, sent: [] }
  try {
    await channelsOf(s.hub)!.shutdown()
    await createChannels(s.hub, { defs: [fakeImageDef(f)] })

    assert.equal(
      (await api('PATCH', '/api/settings', {
        provider: { baseUrl: mock.url, apiKey: 'test' },
        ui: { language: 'zh-CN' },
        human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 },
      })).status,
      200,
    )
    // Hatch a Hakimi pet
    assert.equal(
      (await api('POST', '/api/onboarding?pet=main', { answers: { species: 'hakimi', name: '小咪', userName: '阿明' } })).status,
      200,
    )
    assert.ok(s.app.life.profile()?.avatar.startsWith('/art/hakimi/'))

    assert.equal((await api('POST', '/api/channels/wechat/login')).status, 200)
    const code = (await api('POST', '/api/channels/wechat/pair')).json.pairing.code
    const me = { id: 'u1', name: '阿明' }
    const chat = { id: 'c1', type: 'direct' as const }
    f.ctx!.emit({ type: 'message', chat, from: me, messageId: 'm1', ts: Date.now(), text: code })
    await waitFor(async () => (await api('GET', '/api/channels/wechat')).json.owner, 10_000, 'owner')
    await waitFor(() => f.sent.length > 0, 10_000, 'hello')

    // Send a message that triggers a hug sticker from Hakimi
    await sleep(300)
    f.sent.length = 0
    f.ctx!.emit({ type: 'message', chat, from: me, messageId: 'm2', ts: Date.now(), text: '[mock:reply:抱抱你！{表情：抱抱}]' })
    const imgMsg = await waitFor(() => f.sent.find((x) => x.image?.sticker), 15_000, 'hakimi sticker image')
    assert.equal(imgMsg.image!.name, 'hug.webp')
    assert.equal(imgMsg.image!.mime, 'image/webp')
    assert.equal(Buffer.compare(imgMsg.image!.data, hakimiBytes), 0, 'outbound sticker bytes must match hakimi/stickers/hug.webp')
    assert.notEqual(Buffer.compare(imgMsg.image!.data, whaleBytes), 0, 'outbound sticker bytes must not be whale sticker')

    // Switching Hakimi to whale room & whale avatar (roomStyle=dafeifish) sends whale stickers
    await sleep(300)
    s.app.life.setAvatar?.('/art/avatars/classic.webp', { roomStyle: 'dafeifish' })
    assert.equal(s.app.life.profile()?.roomStyle, 'dafeifish')
    f.sent.length = 0
    f.ctx!.emit({ type: 'message', chat, from: me, messageId: 'm2b', ts: Date.now(), text: '[mock:reply:抱抱你！{表情：抱抱}]' })
    const whaleImgMsg = await waitFor(() => f.sent.find((x) => x.image?.sticker), 15_000, 'whale sticker image after roomStyle switch')
    assert.equal(Buffer.compare(whaleImgMsg.image!.data, whaleBytes), 0, 'outbound sticker bytes must match whale stickers/hug.webp after switching to dafeifish room')
    assert.notEqual(Buffer.compare(whaleImgMsg.image!.data, hakimiBytes), 0, 'outbound sticker bytes must not remain hakimi sticker')

    // Switching avatar to emoji falls back to text label
    await sleep(300)
    s.app.life.setAvatar?.('🐱')
    f.sent.length = 0
    f.ctx!.emit({ type: 'message', chat, from: me, messageId: 'm3', ts: Date.now(), text: '[mock:reply:来抱抱{表情：抱抱}]' })
    await waitFor(() => f.sent.some((x) => x.text === '[抱抱]'), 15_000, 'emoji avatar text fallback')
    assert.ok(!f.sent.some((x) => x.image?.sticker), 'emoji avatar must not send image sticker')
  } finally {
    await s.stop()
    await mock.close()
  }
})
