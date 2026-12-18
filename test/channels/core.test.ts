// The chat-app core with a made-up platform whose adapter is in the test: QR login (with digits typed in the page), a
// platform without buttons or pictures, a send window that closes, group chats. The real program, the mock model.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMock } from '../mock-llm.ts'
import { startOpenFish } from '../../src/main.ts'
import { channelsOf, createChannels, splitText } from '../../src/channels/manager.ts'
import type { ChannelAdapter, ChannelContext, ChannelDefinition } from '../../src/channels/types.ts'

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
  const r = await fetch(base + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json().catch(() => null)) as any }
}

interface Fake { ctx: ChannelContext | null; sent: { chatId: string; text?: string; image?: boolean }[]; codes: string[]; logins: number; window: boolean; starts: number }
function fakeDef(f: Fake): ChannelDefinition {
  return {
    kind: 'wechat',
    order: 3,
    describe: () => ({ title: 'Fakechat', intro: 'a test platform', steps: [{ text: 'scan it' }], fields: [{ key: 'proxy', label: 'proxy', kind: 'text', advanced: true }], login: 'qr', pairHint: 'send the code' }),
    create(ctx): ChannelAdapter {
      f.ctx = ctx
      f.starts++
      let n = 0
      return {
        caps: { buttons: false, typing: false, images: false, edit: false, maxText: 50, proactive: true },
        async start() { ctx.setStatus('login', 'scan please') },
        async stop() {},
        async sendText(chatId, text) { f.sent.push({ chatId, text }); return { messageId: String(++n) } },
        async sendImage(chatId) { f.sent.push({ chatId, image: true }); return { messageId: String(++n) } },
        async startLogin() { f.logins++; ctx.setQr({ image: 'data:image/svg+xml;base64,PHN2Zy8+', state: 'scanned', askCode: true }) },
        submitLoginCode(code) { f.codes.push(code); ctx.setQr(null); ctx.setStatus('ok', 'connected', { name: 'fakebot' }) },
        canSendNow: () => f.window,
      }
    },
  }
}

test('chat-app core: QR login with digits, no buttons, no pictures, long text split, closed send window, groups', async () => {
  assert.deepEqual(splitText('一二三。四五六。七八九', 5), ['一二三。', '四五六。', '七八九'])
  const mock = await startMock({ quiet: true })
  const home = mkdtempSync(join(tmpdir(), 'of-chcore-'))
  const s = await startOpenFish({ home, port: 0, quiet: true })
  const api = client(s.url)
  const f: Fake = { ctx: null, sent: [], codes: [], logins: 0, window: true, starts: 0 }
  try {
    await channelsOf(s.hub)!.shutdown()
    await createChannels(s.hub, { defs: [fakeDef(f)] })
    assert.equal((await api('PATCH', '/api/settings', { provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' }, human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 } })).status, 200)
    assert.equal((await api('POST', '/api/onboarding?pet=main', { answers: { name: '小蓝', userName: '阿明' } })).status, 200)

    // nothing to fill in: the first 扫码登录 creates the record, starts the adapter and shows the code; digits reach the adapter
    let info = (await api('GET', '/api/channels/wechat')).json
    assert.equal(info.configured, false)
    info = (await api('POST', '/api/channels/wechat/login')).json
    assert.equal(info.configured, true)
    assert.equal(f.logins, 1)
    assert.equal(info.qr.askCode, true)
    info = (await api('POST', '/api/channels/wechat/login', { code: ' 12 34 ' })).json
    assert.deepEqual(f.codes, ['1234'])
    assert.equal(info.state, 'ok')
    assert.equal(info.botName, 'fakebot')

    // pair, then talk
    const code = (await api('POST', '/api/channels/wechat/pair')).json.pairing.code
    const me = { id: 'u1', name: '阿明' }, chat = { id: 'c1', type: 'direct' as const }
    f.ctx!.emit({ type: 'message', chat, from: me, messageId: 'm1', ts: Date.now(), text: code })
    await waitFor(async () => (await api('GET', '/api/channels/wechat')).json.owner, 10_000, 'owner')
    await waitFor(() => f.sent.length > 0, 10_000, 'hello')

    // right after pairing (her hello may still be on its way) a long answer is split under the platform's limit;
    // her sticker becomes words (no pictures here). The message must not wait behind the hello.
    f.sent.length = 0
    const long = '这是一句很长很长的话。'.repeat(12)
    f.ctx!.emit({ type: 'message', chat, from: me, messageId: 'm2', ts: Date.now(), text: `[mock:reply:${long}{表情：抱抱}]` })
    await waitFor(() => f.sent.some((x) => x.text === '[抱抱]'), 15_000, 'sticker as words')
    const parts = f.sent.filter((x) => x.text?.includes('很长'))
    assert.ok(parts.length >= 3 && parts.every((x) => x.text!.length <= 50), JSON.stringify(parts))
    assert.equal(parts.map((x) => x.text).join(''), long)
    assert.ok(!f.sent.some((x) => x.image))

    // an approval on a platform without buttons: she says it waits in the app; nothing is decided for the owner
    await sleep(1200)
    f.sent.length = 0
    f.ctx!.emit({ type: 'message', chat, from: me, messageId: 'm3', ts: Date.now(), text: '改成深色 [mock:tool:change_setting][mock:args:{"setting":"theme","value":"dark"}]' })
    await waitFor(() => f.sent.some((x) => /OpenFish 里点一下同意/.test(x.text ?? '')), 15_000, 'approval notice')
    await sleep(500)
    assert.notEqual((await api('GET', '/api/settings')).json.ui.theme, 'dark')
    const pending = (await api('GET', '/api/boot')).json.approvals
    assert.equal(pending.length, 1)
    assert.equal((await api('POST', `/api/approvals/${pending[0].id}`, { decision: 'deny' })).status, 200)
    await waitFor(() => f.sent.some((x) => /弄好啦/.test(x.text ?? '')), 15_000, 'her answer after deny')
    assert.notEqual((await api('GET', '/api/settings')).json.ui.theme, 'dark')

    // the platform's send window is closed: her proactive words stay in the app
    await sleep(1200)
    f.window = false
    f.sent.length = 0
    assert.ok((await s.app.agent.proactive('【提醒到点】喝水', { wait: true })).length > 0)
    await sleep(500)
    assert.equal(f.sent.length, 0)

    // a group: listed, silent, the model never asked
    const calls = mock.requests.length
    f.ctx!.emit({ type: 'message', chat: { id: 'g1', type: 'group', title: '鱼塘' }, from: me, messageId: 'm4', ts: Date.now(), text: '大家好' })
    await waitFor(async () => (await api('GET', '/api/channels/wechat')).json.groups.length === 1, 5000, 'group listed')
    await sleep(400)
    assert.equal(f.sent.length, 0)
    assert.equal(mock.requests.length, calls)
  } finally {
    await s.stop()
    await channelsOf(s.hub)?.shutdown()
    await mock.close()
  }
})
