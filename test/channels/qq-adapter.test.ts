// The QQ adapter against a fake QQ bot API (test/channels/qq-fake.ts): gateway handshake and heartbeat, token refresh,
// incoming text/pictures/emoji/quotes, the reply window and what happens outside it on a fake clock, recall messages,
// the user's "active messages" switch, pictures out, reconnects, wrong secrets, and no secret in any log or status.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { channelHttp } from '../../src/channels/net.ts'
import type { ChannelContext, InboundEvent } from '../../src/channels/types.ts'
import { ChannelError } from '../../src/channels/types.ts'
import type { ChannelState } from '../../src/types.ts'
import qq from '../../src/channels/qq/index.ts'
import { cleanContent } from '../../src/channels/qq/inbound.ts'
import { acceptKey, encodeFrame, FrameReader, MessageAssembler, connectWs } from '../../src/channels/qq/ws.ts'
import * as W from '../../src/channels/qq/window.ts'
import { startFakeQQ, startCountingProxy, C2C_QUOTE_EXAMPLE, type FakeQQ } from './qq-fake.ts'

const MIN = 60_000
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')

function harness(fake: FakeQQ, clock: { t: number }, over: Record<string, string | boolean> = {}, proxy: URL | null = null) {
  const state = new Map<string, unknown>()
  const statuses: { state: ChannelState; text: string; name?: string }[] = []
  const events: InboundEvent[] = []
  const logs: string[] = []
  const ctl = new AbortController()
  const config = { appId: fake.appId, appSecret: fake.secret, proxy: '', ...over }
  const ctx: ChannelContext = {
    kind: 'qq', petId: 'main', config,
    state: { get: <T>(k: string) => state.get(k) as T, set: (k, v) => void state.set(k, JSON.parse(JSON.stringify(v))) },
    setStatus: (s, text, extra) => void statuses.push({ state: s, text: text ?? '', name: extra?.name }),
    setQr: () => {},
    emit: (e) => void events.push(e),
    http: (url, o) => channelHttp(url, { ...o, signal: o?.signal ? AbortSignal.any([o.signal, ctl.signal]) : ctl.signal }, proxy),
    proxy: () => proxy,
    log: (msg, extra) => void logs.push(msg + (extra === undefined ? '' : ' ' + (extra instanceof Error ? extra.message : JSON.stringify(extra)))),
    lang: () => 'zh-CN',
    endpoint: fake.url,
    signal: ctl.signal,
    now: () => clock.t,
  }
  const adapter = qq.create(ctx)
  const last = () => statuses[statuses.length - 1]
  return { ctx, adapter, state, statuses, events, logs, last, stop: async () => { await adapter.stop(); ctl.abort() } }
}
const until = async (fn: () => boolean, ms = 8000) => {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

test('ws codec: the fake gateway (our frames) talks to Node\'s own WebSocket client, and our client to it', async () => {
  const server = createServer()
  const got: string[] = []
  server.on('upgrade', (req, sock) => {
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(String(req.headers['sec-websocket-key']))}\r\n\r\n`)
    const reader = new FrameReader()
    const asm = new MessageAssembler({
      message: (d) => { got.push(d.toString()); sock.write(encodeFrame(0x1, Buffer.from('echo:' + d.toString()), false)) },
      ping: (p) => sock.write(encodeFrame(0xa, p, false)),
      close: () => sock.end(encodeFrame(0x8, Buffer.from([0x03, 0xe8]), false)),
    })
    sock.on('data', (d) => { for (const f of reader.push(d)) asm.feed(f) })
    sock.write(encodeFrame(0x9, Buffer.from('hi'), false)) // a ping first: the client must answer it
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/`
  try {
    const big = 'x'.repeat(70_000) // 64-bit length on the way back
    const mid = '中'.repeat(300) // 16-bit length
    // Node's built-in client (a different implementation) against our server frames
    const ws = new WebSocket(url)
    const answers: string[] = []
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => { ws.send(mid); ws.send(big) }
      ws.onmessage = (e) => { answers.push(String(e.data)); if (answers.length === 2) resolve() }
      ws.onerror = () => reject(new Error('ws error'))
    })
    assert.deepEqual(answers, ['echo:' + mid, 'echo:' + big])
    ws.close()
    // our client
    const c = await connectWs(url)
    const mine: string[] = []
    c.onMessage = (t) => void mine.push(t)
    c.send('你好')
    c.send(big)
    await until(() => mine.length === 2)
    assert.deepEqual(mine, ['echo:你好', 'echo:' + big])
    const closed = new Promise<number>((r) => { c.onClose = (code) => r(code) })
    c.close(1000)
    assert.equal(await closed, 1000)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('window rules on a fake clock: 4 replies in 60 minutes, then active, recall once per period, user switch', () => {
  let p: W.PeerState = {}
  const t0 = 1_000_000_000_000
  p = W.noteInbound(p, 'm1', t0)
  for (let i = 1; i <= 4; i++) {
    const r = W.route(p, t0 + i * MIN)
    assert.deepEqual(r, { kind: 'reply', msgId: 'm1', seq: i })
    p = W.spendReply(p)
  }
  assert.equal(W.route(p, t0 + 5 * MIN).kind, 'active')
  p = W.noteInbound(p, 'm2', t0 + 10 * MIN)
  assert.equal(W.route(p, t0 + 10 * MIN + 57 * MIN).kind, 'reply')
  assert.equal(W.route(p, t0 + 10 * MIN + 59 * MIN).kind, 'active', 'not in the last two minutes')
  p = W.blockActive(p, 'permission', t0 + 80 * MIN)
  assert.deepEqual(W.route(p, t0 + 80 * MIN), { kind: 'wakeup', period: 0 })
  p = W.spendWake(p, 0)
  assert.deepEqual(W.route(p, t0 + 81 * MIN), { kind: 'none', why: 'blocked' })
  assert.equal(W.canSend(p, t0 + 81 * MIN), false)
  // a day later the block is over (and a new recall period has begun)
  assert.equal(W.route(p, t0 + 80 * MIN + 24 * 3600_000 - MIN).kind, 'wakeup', 'still blocked a minute before the day is over')
  assert.equal(W.route(p, t0 + 10 * MIN + 26 * 3600_000).kind, 'active')
  p = W.blockActive(p, 'permission', t0 + 10 * MIN + 26 * 3600_000)
  assert.deepEqual(W.route(p, t0 + 10 * MIN + 26 * 3600_000), { kind: 'wakeup', period: 1 })
  assert.equal(W.wakePeriod(p, t0 + 10 * MIN + 31 * 24 * 3600_000), -1, 'nothing after 30 days')
  p = { ...p, userOff: true }
  assert.deepEqual(W.route(p, t0 + 2 * 24 * 3600_000), { kind: 'none', why: 'user_off' })
  p = W.noteInbound(p, 'm3', t0 + 3 * 24 * 3600_000)
  assert.equal(W.route(p, t0 + 3 * 24 * 3600_000 + MIN).kind, 'reply', 'a reply is fine even with active messages off')
})

test('QQ emoji and quotes are passed on as words', () => {
  const ext = Buffer.from(JSON.stringify({ text: '[微笑]' })).toString('base64')
  assert.equal(cleanContent(`早<faceType=1,faceId="14",ext="${ext}">`), '早[微笑]')
  assert.equal(cleanContent('<faceType=6,faceId="1">'), '[表情]')
})

test('setup form, validation and account key', () => {
  for (const lang of ['zh-CN', 'zh-TW', 'en'] as const) {
    const f = qq.describe(lang)
    assert.equal(f.title, 'QQ')
    assert.deepEqual(f.fields.map((x) => [x.key, x.kind]), [['appId', 'text'], ['appSecret', 'secret'], ['proxy', 'text']])
    assert.ok(f.fields.find((x) => x.key === 'proxy')?.advanced)
    assert.ok(f.steps.length >= 5 && f.steps[0].link?.url === 'https://q.qq.com/')
    assert.ok(f.pairHint)
    assert.equal(f.login, undefined, 'no QR login: the owner pastes AppID and AppSecret')
    assert.equal(f.unavailable, undefined)
  }
  assert.match(qq.describe('zh-CN').steps.map((s) => s.text).join('\n'), /第三方 QQ 客户端.*腾讯不支持.*封号/)
  assert.match(qq.describe('en').steps.map((s) => s.text).join('\n'), /Third-party QQ clients.*not supported by Tencent/)
  assert.equal(qq.validate!({ appId: '102345678', appSecret: 'abcDEF123456' }, 'zh-CN'), null)
  assert.equal(qq.validate!({ appId: '102345678', appSecret: '' }, 'zh-CN'), null, 'empty = keep the stored secret')
  assert.equal(qq.validate!({ appId: '102345678', appSecret: 'abc••••f123' }, 'zh-CN'), null, 'masked = keep')
  assert.match(qq.validate!({ appId: 'abc', appSecret: 'x' }, 'en')!, /AppID is a number/)
  assert.match(qq.validate!({ appId: '102345678', appSecret: 'has space inside' }, 'zh-CN')!, /AppSecret/)
  assert.match(qq.validate!({ appId: '102345678', proxy: 'socks5://x:1' }, 'zh-CN')!, /代理/)
  assert.equal(qq.accountKey!({ appId: ' 102345678 ' }), 'qq:102345678')
})

test('handshake, heartbeat, a conversation with a picture each way, typing and the reply window', { timeout: 30_000 }, async () => {
  const clock = { t: Date.parse('2026-12-18T10:00:00+08:00') }
  const fake = await startFakeQQ({ now: () => clock.t })
  const h = harness(fake, clock)
  try {
    await h.adapter.start()
    await until(() => h.last()?.state === 'ok')
    assert.equal(h.last().name, '大肥鱼')
    assert.equal(h.last().text, '已连上 QQ')
    assert.equal(fake.identifies.length, 1)
    assert.deepEqual({ ...fake.identifies[0], properties: undefined }, { token: `QQBot ${fake.tokens[0]}`, intents: 1 << 25, shard: [0, 1], properties: undefined })
    await until(() => fake.heartbeats.length >= 1, 3000)
    assert.ok(typeof fake.heartbeats[0].d === 'number', 'the heartbeat carries the last sequence number')

    // the user sends text with a QQ emoji, then a picture, then a quote
    fake.images.set('cat.png', PNG)
    const id1 = fake.userSays('OPENID_OWNER', '在吗', { face: true, username: '阿明' })
    const id2 = fake.userSays('OPENID_OWNER', '', { image: 'cat.png' })
    const quote = { ...C2C_QUOTE_EXAMPLE, author: { ...C2C_QUOTE_EXAMPLE.author, user_openid: 'OPENID_OWNER', id: 'OPENID_OWNER' } }
    const quoteId = fake.userSays('OPENID_OWNER', '', { raw: quote })
    fake.dispatch('C2C_MESSAGE_CREATE', { ...quote, id: quoteId }) // pushed twice
    await until(() => h.events.length >= 3)
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(h.events.length, 3, 'the same message pushed twice is passed on once')
    const [e1, e2, e3] = h.events as Extract<InboundEvent, { type: 'message' }>[]
    assert.deepEqual([e1.chat, e1.from, e1.messageId, e1.text], [{ id: 'OPENID_OWNER', type: 'direct' }, { id: 'OPENID_OWNER', name: '阿明' }, id1, '在吗[微笑]'])
    assert.equal(e2.messageId, id2)
    assert.equal(e2.text, '')
    assert.equal(e2.images?.length, 1)
    assert.ok(e2.images![0].data.equals(PNG))
    assert.equal(e2.images![0].mime, 'image/png')
    assert.deepEqual(e3.replyTo, { messageId: 'REFIDX_aaaaaaaaaaaaaaa==', text: '每天坚持阅读半小时，一个月后你会发现自己的变化' })

    // her answers: typing once, then replies that carry the user's latest msg_id with rising msg_seq
    await h.adapter.sendTyping!('OPENID_OWNER')
    await h.adapter.sendTyping!('OPENID_OWNER') // only once per message: it costs one of the four replies
    await h.adapter.sendText('OPENID_OWNER', '在呀')
    await h.adapter.sendImage('OPENID_OWNER', { data: PNG, mime: 'image/png', name: 'hug.png', sticker: true })
    await h.adapter.sendText('OPENID_OWNER', '这只猫好胖')
    const out = fake.sent.filter((s) => s.ok)
    assert.deepEqual(out.map((s) => [s.body.msg_type, s.body.msg_id, s.body.msg_seq]), [[6, quoteId, 1], [0, quoteId, 2], [7, quoteId, 3], [0, quoteId, 4]])
    assert.equal(out[1].body.content, '在呀')
    assert.equal(fake.uploads.length, 1)
    assert.ok(fake.uploads[0].data.equals(PNG), 'the picture is uploaded as base64 file_data')
    assert.equal(fake.uploads[0].body.srv_send_msg, false)
    assert.deepEqual(out[2].body.media, { file_info: 'FILEINFO_1' })
    // the fifth message to the same msg_id is no longer a reply: it goes as an active message
    await h.adapter.sendText('OPENID_OWNER', '还有一句')
    assert.equal(fake.sent.at(-1)!.body.msg_id, undefined)
    assert.equal(fake.sent.at(-1)!.ok, true)
    assert.equal(h.adapter.canSendNow!('OPENID_OWNER'), true)
  } finally {
    await h.stop()
    await fake.close()
  }
})

test('outside the window: active refused → one recall per period → honest "not now"; status says what QQ allows; a new message reopens', { timeout: 30_000 }, async () => {
  const clock = { t: Date.parse('2026-12-18T10:00:00+08:00') }
  const fake = await startFakeQQ({ now: () => clock.t })
  const h = harness(fake, clock)
  try {
    await h.adapter.start()
    await until(() => h.last()?.state === 'ok')
    fake.userSays('U1', '晚安')
    await until(() => h.events.length === 1)
    clock.t += 61 * MIN // the reply window is over
    fake.activePolicy = 'deny'
    const s1 = await h.adapter.sendText('U1', '早上好呀') // active refused → recall (is_wakeup) for today's period
    assert.ok(s1.messageId)
    const tail = fake.sent.slice(-2)
    assert.deepEqual(tail.map((s) => [s.body.msg_id, s.body.is_wakeup, s.err]), [[undefined, undefined, 40034105], [undefined, true, undefined]])
    assert.match(h.last().text, /QQ 现在不让她先发消息/)
    assert.equal(h.adapter.canSendNow!('U1'), false, 'the recall of this period is used and active messages are refused')
    await assert.rejects(h.adapter.sendText('U1', '在吗'), (e: unknown) => e instanceof ChannelError && e.code === 'blocked' && /QQ 现在不让她先发消息/.test(e.message))
    await assert.rejects(h.adapter.sendImage('U1', { data: PNG, mime: 'image/png', name: 'a.png' }), (e: unknown) => e instanceof ChannelError && e.code === 'blocked')
    assert.equal(fake.uploads.length, 0, 'nothing is uploaded when it cannot be sent')
    // two days later: a new recall period; the one-day block on active messages has also run out
    clock.t += 2 * 24 * 3600_000
    assert.equal(h.adapter.canSendNow!('U1'), true)
    await h.adapter.sendText('U1', '想你了')
    assert.deepEqual(fake.sent.slice(-2).map((s) => [s.body.is_wakeup, s.err]), [[undefined, 40034105], [true, undefined]])
    // the user writes again: plain replies again, and the token was renewed on the way (it lives 2 hours)
    fake.userSays('U1', '我回来了')
    await until(() => h.events.length === 2)
    await h.adapter.sendText('U1', '欢迎回来')
    assert.ok(fake.sent.at(-1)!.body.msg_id && fake.sent.at(-1)!.ok)
    assert.ok(fake.tokens.length >= 2, 'a fresh access token after the old one ran out')
    assert.equal(fake.sent.at(-1)!.auth, `QQBot ${fake.tokens.at(-1)}`)
    // the user switches active messages off on the bot's card
    fake.dispatch('C2C_MSG_REJECT', { openid: 'U1', timestamp: 1 })
    await until(() => /关了「主动消息」/.test(h.last().text))
    clock.t += 2 * 3600_000
    assert.equal(h.adapter.canSendNow!('U1'), false)
    await assert.rejects(h.adapter.sendText('U1', '在吗'), (e: unknown) => e instanceof ChannelError && /关了「主动消息」/.test(e.message))
    fake.dispatch('C2C_MSG_RECEIVE', { openid: 'U1', timestamp: 2 })
    await until(() => h.last().text === '已连上 QQ' || /不让她先发/.test(h.last().text))
    fake.activePolicy = 'allow'
    assert.equal(h.adapter.canSendNow!('U1'), true)
    await h.adapter.sendText('U1', '又能先找你啦')
    assert.equal(fake.sent.at(-1)!.ok, true)
    assert.equal(fake.sent.at(-1)!.body.is_wakeup, undefined)
    // the window state survives a restart (kept in ctx.state)
    assert.ok((h.state.get('peers') as Record<string, W.PeerState>).U1.lastUserAt)
  } finally {
    await h.stop()
    await fake.close()
  }
})

test('token refresh: renewed before it runs out, and once more after a 401', { timeout: 20_000 }, async () => {
  const clock = { t: Date.parse('2026-12-18T10:00:00+08:00') }
  const fake = await startFakeQQ({ now: () => clock.t })
  const h = harness(fake, clock)
  try {
    await h.adapter.start()
    await until(() => h.last()?.state === 'ok')
    fake.userSays('U2', 'hi')
    await until(() => h.events.length === 1)
    const before = fake.tokenRequests
    await h.adapter.sendText('U2', 'a')
    assert.equal(fake.tokenRequests, before, 'the cached token is reused')
    clock.t += 7200_000 - 50_000 // inside the last minute of its life
    await h.adapter.sendText('U2', 'b')
    assert.equal(fake.tokens.length, 2, 'a new token was fetched')
    assert.equal(fake.sent.at(-1)!.auth, `QQBot ${fake.tokens[1]}`)
    // the platform forgets the token early (401): one fresh token, one more try
    fake.revokeToken()
    await h.adapter.sendText('U2', 'c')
    assert.equal(fake.tokens.length, 3)
    assert.equal(fake.sent.at(-1)!.ok, true)
    assert.equal(fake.sent.at(-1)!.auth, `QQBot ${fake.tokens[2]}`)
  } finally {
    await h.stop()
    await fake.close()
  }
})

test('reconnects: a dropped line resumes the session (missed events come), op 7 resumes, op 9 identifies anew', { timeout: 40_000 }, async () => {
  const clock = { t: Date.parse('2026-12-18T10:00:00+08:00') }
  const fake = await startFakeQQ({ now: () => clock.t })
  const h = harness(fake, clock)
  try {
    await h.adapter.start()
    await until(() => fake.wsClients() === 1 && h.last()?.state === 'ok')
    fake.drop()
    fake.userSays('U3', '你断线的时候我说的') // queued: delivered on resume
    await until(() => fake.resumes.length === 1 && fake.wsClients() === 1, 10_000)
    assert.equal(fake.resumes[0].session_id, 'session-1')
    assert.ok(Number(fake.resumes[0].seq) >= 1)
    await until(() => h.events.length === 1)
    assert.equal((h.events[0] as any).text, '你断线的时候我说的')
    assert.equal(fake.identifies.length, 1, 'resumed, not identified again')
    await until(() => h.last()?.state === 'ok')
    fake.op(7)
    await until(() => fake.resumes.length === 2 && fake.wsClients() === 1, 10_000)
    fake.op(9, false)
    await until(() => fake.identifies.length === 2 && fake.wsClients() === 1, 10_000)
    await until(() => h.last()?.state === 'ok')
    // the network is gone for a while: error status in plain words, retries, then back
    fake.failToken = 'down'
    fake.tokenTtl = 1
    clock.t += 3 * 3600_000 // the token is stale, so the reconnect must fetch one
    fake.drop()
    await until(() => h.last()?.state === 'error' && /连不上 QQ/.test(h.last().text), 10_000)
    const tries = fake.tokenRequests
    fake.failToken = 0
    fake.tokenTtl = 7200
    await until(() => h.last()?.state === 'ok', 10_000) // it tried again by itself (back-off) and is back
    assert.ok(fake.tokenRequests > tries)
  } finally {
    await h.stop()
    await fake.close()
  }
})

test('a wrong AppSecret stops with plain words and no retrying; the IP allowlist gets its own hint; secrets never show', { timeout: 20_000 }, async () => {
  const clock = { t: Date.parse('2026-12-18T10:00:00+08:00') }
  const fake = await startFakeQQ({ now: () => clock.t })
  const wrong = 'WrongSecretValue0123456789abcdef'
  const h = harness(fake, clock, { appSecret: wrong })
  try {
    await h.adapter.start()
    await until(() => h.last()?.state === 'error')
    assert.match(h.last().text, /AppID 或 AppSecret 不对/)
    const n = fake.tokenRequests
    await new Promise((r) => setTimeout(r, 2500))
    assert.equal(fake.tokenRequests, n, 'no retrying with a wrong secret')
    await h.stop()

    const h2 = harness(fake, clock)
    fake.failToken = 'ipwall'
    await h2.adapter.start()
    await until(() => h2.last()?.state === 'error')
    assert.match(h2.last().text, /IP 白名单/)
    fake.failToken = 0
    await h2.stop()

    // a full run with a message each way, then look through everything the adapter said
    const h3 = harness(fake, clock)
    await h3.adapter.start()
    await until(() => h3.last()?.state === 'ok')
    fake.userSays('U4', 'hi')
    await until(() => h3.events.length === 1)
    await h3.adapter.sendText('U4', 'hello')
    fake.drop()
    await until(() => fake.wsClients() === 1 && h3.last()?.state === 'ok', 10_000)
    await h3.stop()
    const said = JSON.stringify([h.logs, h.statuses, h2.logs, h2.statuses, h3.logs, h3.statuses, h3.events.map((e) => ({ ...e, images: undefined }))])
    for (const s of [fake.secret, wrong, ...fake.tokens]) assert.ok(!said.includes(s), 'a secret or token leaked into logs/status/events')
    assert.ok(!said.includes(fake.url), 'no URL in logs')
  } finally {
    await fake.close()
  }
})

test('stop() is quick and leaves nothing running; missing fields say what to fill in', { timeout: 10_000 }, async () => {
  const clock = { t: Date.now() }
  const fake = await startFakeQQ({ now: () => clock.t })
  const h = harness(fake, clock)
  await h.adapter.start()
  await until(() => h.last()?.state === 'ok')
  const t0 = Date.now()
  await h.stop()
  assert.ok(Date.now() - t0 < 1000)
  await until(() => fake.wsClients() === 0)
  const n = fake.tokenRequests
  await new Promise((r) => setTimeout(r, 1500))
  assert.equal(fake.tokenRequests, n, 'no reconnect after stop')
  const empty = harness(fake, clock, { appId: '', appSecret: '' })
  await empty.adapter.start()
  assert.equal(empty.last().state, 'error')
  assert.match(empty.last().text, /先填好 AppID 和 AppSecret/)
  await empty.stop()
  await fake.close()
})

test('the proxy field: API calls and the gateway websocket both go through it', { timeout: 20_000 }, async () => {
  const clock = { t: Date.now() }
  const fake = await startFakeQQ({ now: () => clock.t })
  const proxy = await startCountingProxy()
  const h = harness(fake, clock, { proxy: proxy.url }, new URL(proxy.url))
  try {
    await h.adapter.start()
    await until(() => h.last()?.state === 'ok')
    assert.ok(proxy.forwards >= 2, 'token and gateway address through the proxy')
    assert.equal(proxy.tunnels, 1, 'the websocket through CONNECT')
    fake.userSays('U9', 'hi')
    await until(() => h.events.length === 1)
    const f = proxy.forwards
    await h.adapter.sendText('U9', 'hello')
    assert.ok(proxy.forwards > f)
  } finally {
    await h.stop()
    await proxy.close()
    await fake.close()
  }
})

test('QQ group @-messages: strip mention whitespace, route replies to /v2/groups, skip typing', { timeout: 20_000 }, async () => {
  const clock = { t: Date.parse('2026-12-18T10:00:00+08:00') }
  const fake = await startFakeQQ({ now: () => clock.t })
  const h = harness(fake, clock)
  try {
    await h.adapter.start()
    await until(() => h.last()?.state === 'ok')
    const gid = 'GRP_OPENID_ABC'
    const mid = fake.groupSays(gid, 'MEMBER_1', '   <@!6158788878435714165>  晚上吃什么  ', { username: '小红' })
    await until(() => h.events.length === 1)
    const ev = h.events[0] as Extract<InboundEvent, { type: 'message' }>
    assert.deepEqual(ev.chat, { id: 'group:' + gid, type: 'group', title: '一个 QQ 群' })
    assert.deepEqual(ev.from, { id: 'MEMBER_1', name: '小红' })
    assert.equal(ev.text, '晚上吃什么')

    // typing is skipped for group chats
    await h.adapter.sendTyping!('group:' + gid)
    assert.equal(fake.sent.length, 0, 'no msg_type 6 typing in groups')

    // text & image replies go to /v2/groups/{gid}/messages and /v2/groups/{gid}/files with msg_id
    await h.adapter.sendText('group:' + gid, '吃火锅吧')
    await h.adapter.sendImage('group:' + gid, { data: PNG, mime: 'image/png', name: 'hotpot.png' })
    assert.equal(fake.sent.length, 2)
    assert.equal(fake.sent[0].path, `/v2/groups/${gid}/messages`)
    assert.equal(fake.sent[0].body.content, '吃火锅吧')
    assert.equal(fake.sent[0].body.msg_id, mid)
    assert.equal(fake.sent[0].body.msg_seq, 1)
    assert.equal(fake.sent[1].path, `/v2/groups/${gid}/messages`)
    assert.equal(fake.sent[1].body.msg_type, 7)
    assert.equal(fake.sent[1].body.msg_id, mid)
    assert.equal(fake.sent[1].body.msg_seq, 2)
    assert.equal(fake.uploads.length, 1)
    assert.equal(fake.uploads[0].openid, 'group:' + gid)
  } finally {
    await h.stop()
    await fake.close()
  }
})
