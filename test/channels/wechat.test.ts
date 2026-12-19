// WeChat adapter (package K) against a fake iLink server: QR login, long polling, images both ways, reply windows on a
// fake clock, session expiry, reconnect, secrets. No real WeChat account is involved.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { channelHttp, parseProxy } from '../../src/channels/net.ts'
import { startFakeProxy } from './fake-telegram.ts'
import type { ChannelContext, ChannelQr, ChannelState, InboundEvent } from '../../src/channels/types.ts'
import { ChannelError } from '../../src/channels/types.ts'
import { createWechat, PER_TOKEN, WINDOW_MS } from '../../src/channels/wechat/adapter.ts'
import type { WechatOpts } from '../../src/channels/wechat/adapter.ts'
import wechat from '../../src/channels/wechat/index.ts'
import { parseJson, readKey } from '../../src/channels/wechat/ilink.ts'
import { BOT_TOKEN, OWNER, dec, enc, fixtureConfirmed, fixtureText, startFakeWechat } from './fake-wechat.ts'
import type { FakeWechat } from './fake-wechat.ts'

const FAST: WechatOpts = { backoff: [50, 100, 200], pollMs: 300, qrPollMs: 300, staleRetryMs: 200, loginMs: 60_000 }
// a tiny real PNG (1×1)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

interface Harness {
  ctx: ChannelContext; f: FakeWechat; events: InboundEvent[]; statuses: { state: ChannelState; text: string }[]; qrs: (ChannelQr | null)[]
  logs: string[]; state: Map<string, unknown>; clock: { t: number }; ac: AbortController
  waitFor(pred: () => boolean, ms?: number): Promise<void>
  last(): { state: ChannelState; text: string }
}
const open: (() => Promise<void>)[] = []
after(async () => { for (const c of open) await c() })

async function harness(f?: FakeWechat, proxy?: string): Promise<Harness> {
  f ??= await startFakeWechat({ hold: 150 })
  const ac = new AbortController()
  const state = new Map<string, unknown>()
  const h: Harness = {
    f, events: [], statuses: [], qrs: [], logs: [], state, clock: { t: Date.parse('2026-12-18T10:00:00Z') }, ac,
    ctx: null as unknown as ChannelContext,
    async waitFor(pred, ms = 5000) {
      const end = Date.now() + ms
      while (!pred()) {
        if (Date.now() > end) throw new Error('timed out; last status: ' + JSON.stringify(h.statuses.at(-1)))
        await new Promise((r) => setTimeout(r, 15))
      }
    },
    last: () => h.statuses.at(-1)!,
  }
  h.ctx = {
    kind: 'wechat', petId: 'main', config: {},
    state: { get: <T>(k: string) => state.get(k) as T | undefined, set: (k, v) => { if (v === undefined) state.delete(k); else state.set(k, JSON.parse(JSON.stringify(v))) } },
    setStatus: (s, text) => { h.statuses.push({ state: s, text: text ?? '' }) },
    setQr: (q) => { h.qrs.push(q) },
    emit: (e) => { h.events.push(e) },
    http: (url, o) => channelHttp(url, { ...o, signal: o?.signal ? AbortSignal.any([o.signal, ac.signal]) : ac.signal }, proxy ? parseProxy(proxy) : null),
    proxy: () => (proxy ? parseProxy(proxy) : null),
    log: (msg, extra) => { h.logs.push(msg + ' ' + (extra === undefined ? '' : JSON.stringify(extra))) },
    lang: () => 'zh-CN',
    endpoint: f.url,
    signal: ac.signal,
    now: () => h.clock.t,
  }
  open.push(async () => { ac.abort(); await f!.close() })
  return h
}
/** A harness that is already logged in. */
async function loggedIn(o: WechatOpts = FAST) {
  const h = await harness()
  h.state.set('session', { token: BOT_TOKEN, base: h.f.url, botId: 'b', owner: OWNER })
  const ad = createWechat(h.ctx, o)
  await ad.start()
  await h.waitFor(() => h.last()?.state === 'ok')
  return { h, ad }
}

test('setup form: QR login, proxy only under advanced, plain steps, experimental said out loud, three languages', () => {
  for (const lang of ['zh-CN', 'zh-TW', 'en'] as const) {
    const s = wechat.describe(lang)
    assert.equal(s.login, 'qr')
    assert.equal(s.unavailable, undefined)
    assert.deepEqual(s.fields.map((x) => [x.key, x.advanced]), [['proxy', true]])
    assert.ok(s.steps.length >= 3 && s.pairHint)
    assert.match(s.intro, lang === 'en' ? /Experimental/ : /(试验|實驗)功能/)
  }
  assert.equal(wechat.validate!({ proxy: 'socks5://x' }, 'zh-CN') !== null, true)
  assert.equal(wechat.validate!({ proxy: '127.0.0.1:7890' }, 'zh-CN'), null)
  assert.equal(wechat.validate!({}, 'en'), null)
})

test('uint64 message ids survive JSON; keys in every form WeChat uses', () => {
  assert.equal(parseJson('{"message_id": 7401234567890123456, "seq": 3}').message_id, '7401234567890123456')
  assert.equal(parseJson('{"a":[12345678901234567890]}').a[0], '12345678901234567890')
  const k = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
  assert.deepEqual(readKey('00112233445566778899aabbccddeeff'), k)
  assert.deepEqual(readKey(undefined, k.toString('base64')), k)
  assert.deepEqual(readKey(undefined, Buffer.from(k.toString('hex')).toString('base64')), k)
  assert.equal(readKey('nothex'), null)
})

test('QR login: wait → scanned → confirmed, token saved, polling starts, headers as documented', async () => {
  const h = await harness()
  const ad = createWechat(h.ctx, FAST)
  await ad.start()
  assert.equal(h.last().state, 'login')
  assert.match(h.last().text, /扫码登录/)
  h.f.qrStatuses.push({ status: 'wait' }, { status: 'scaned' }, (u: string) => fixtureConfirmed(u))
  await ad.startLogin!()
  assert.equal(h.qrs[0]?.state, 'wait')
  assert.match(h.qrs[0]!.image, /^data:image\/svg\+xml;base64,/)
  assert.match(Buffer.from(h.qrs[0]!.image.split(',')[1], 'base64').toString(), /<svg/)
  const qrReq = h.f.reqs.find((r) => r.path === '/ilink/bot/get_bot_qrcode')!
  assert.equal(qrReq.query.get('bot_type'), '3')
  assert.deepEqual(qrReq.body, { local_token_list: [] })
  assert.equal(qrReq.headers.authorization, undefined)
  await h.waitFor(() => h.last()?.state === 'ok')
  assert.deepEqual(h.qrs.map((q) => q?.state), ['wait', 'scanned', 'done'])
  assert.ok(h.statuses.some((s) => s.state === 'login' && /手机上点「确认」/.test(s.text)))
  assert.equal((h.state.get('session') as any).token, BOT_TOKEN)
  const poll = h.f.reqs.find((r) => r.path === '/ilink/bot/getupdates')!
  assert.equal(poll.headers.authorization, `Bearer ${BOT_TOKEN}`)
  assert.equal(poll.headers.authorizationtype, 'ilink_bot_token')
  assert.equal(poll.headers['ilink-app-id'], 'bot')
  assert.equal(poll.headers['ilink-app-clientversion'], String(0x00020408))
  assert.ok(Buffer.from(String(poll.headers['x-wechat-uin']), 'base64').toString().match(/^\d+$/))
  assert.match(poll.body.base_info.channel_version, /^2\.4\.8\/openfish/)
  assert.ok(h.f.reqs.some((r) => r.path === '/ilink/bot/msg/notifystart'))
  await ad.stop()
})

test('QR login: expired codes are refreshed 3 times, then the user is asked to start again', async () => {
  const h = await harness()
  const ad = createWechat(h.ctx, FAST)
  await ad.start()
  h.f.qrStatuses.push(...Array(4).fill({ status: 'expired' }))
  await ad.startLogin!()
  await h.waitFor(() => h.qrs.at(-1)?.state === 'expired')
  assert.equal(h.f.qrCount, 4) // the first + 3 refreshes
  assert.equal(h.last().state, 'login')
  assert.match(h.last().text, /二维码过期了/)
  assert.equal(h.state.get('session'), undefined)
  await ad.stop()
})

test('QR login: the whole login times out on the clock; a redirect to a foreign host is ignored', async () => {
  const h = await harness()
  const ad = createWechat(h.ctx, FAST)
  await ad.start()
  h.f.qrStatuses.push({ status: 'scaned_but_redirect', redirect_host: 'evil.example.com' })
  await ad.startLogin!()
  await h.waitFor(() => h.qrs.at(-1)?.state === 'scanned')
  h.clock.t += 61_000
  await h.waitFor(() => h.qrs.at(-1)?.state === 'expired')
  const polls = h.f.reqs.filter((r) => r.path === '/ilink/bot/get_qrcode_status')
  assert.ok(polls.length >= 2) // kept polling our (fake) official host, never the foreign one
  await ad.stop()
})

test('QR login: without a box for the digits, such a login ends with a plain sentence', async () => {
  const h = await harness()
  const ad = createWechat(h.ctx, { ...FAST, codeInput: false })
  await ad.start()
  h.f.qrStatuses.push({ status: 'need_verifycode' })
  await ad.startLogin!()
  await h.waitFor(() => h.qrs.at(-1)?.state === 'expired')
  assert.match(h.last().text, /几位数字.*还不能输入/)
  assert.equal(h.last().state, 'login')
  await ad.stop()
})

test('QR login: the page asks for the digits; they go with the next poll only; wrong ones are asked again', async () => {
  const h = await harness()
  const ad = createWechat(h.ctx, FAST)
  await ad.start()
  h.f.qrStatuses.push({ status: 'need_verifycode' })
  await ad.startLogin!()
  await h.waitFor(() => h.qrs.at(-1)?.askCode === true)
  assert.match(h.last().text, /把它填进来/)
  const polls = () => h.f.reqs.filter((r) => r.path === '/ilink/bot/get_qrcode_status')
  const n = polls().length
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(polls().length, n) // waits for the digits instead of polling on
  h.f.qrStatuses.push({ status: 'need_verifycode' }) // the answer to the wrong digits
  ad.submitLoginCode('9999')
  await h.waitFor(() => /数字不对/.test(h.last().text))
  assert.equal(h.qrs.at(-1)?.askCode, true)
  h.f.qrStatuses.push({ status: 'scaned' }, (u: string) => fixtureConfirmed(u))
  ad.submitLoginCode('12 34')
  await h.waitFor(() => h.last()?.state === 'ok')
  const sent = polls().map((r) => r.query.get('verify_code'))
  assert.deepEqual(sent.filter(Boolean), ['9999', '1234']) // each set of digits once
  assert.ok(h.qrs.some((q) => q?.state === 'scanned' && !q.askCode))
  await ad.stop()
})

test('long polling: text arrives as an event, cursor kept, echoes and duplicates dropped, groups marked, voice text used', async () => {
  const { h, ad } = await loggedIn()
  h.f.push(fixtureText('你好呀', { id: '7401234567890123456' }), fixtureText('你好呀', { id: '7401234567890123456' }), { ...fixtureText('我自己'), message_id: '1', message_type: 2 })
  await h.waitFor(() => h.events.length >= 1)
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(h.events.length, 1)
  const e = h.events[0] as Extract<InboundEvent, { type: 'message' }>
  assert.equal(e.text, '你好呀')
  assert.equal(e.messageId, '7401234567890123456')
  assert.deepEqual(e.chat, { id: OWNER, type: 'direct' })
  assert.equal(e.from.id, OWNER)
  assert.equal(e.from.name, '你的微信')
  const polls = h.f.reqs.filter((r) => r.path === '/ilink/bot/getupdates')
  assert.equal(polls[0].body.get_updates_buf, '')
  assert.match(polls.at(-1)!.body.get_updates_buf, /^cur-/)
  h.f.push(fixtureText('大家好', { id: '2', group: 'g1@chatroom', from: 'someone' }))
  h.f.push({ ...fixtureText('', { id: '3' }), item_list: [{ type: 3, voice_item: { text: '语音转的字' } }] })
  h.f.push({ ...fixtureText('', { id: '4' }), item_list: [{ type: 3, voice_item: {} }, { type: 4, file_item: { file_name: 'a.pdf' } }] })
  h.f.push({ ...fixtureText('对的', { id: '5' }), item_list: [{ type: 1, text_item: { text: '对的' }, ref_msg: { title: '明天去吗', message_item: { type: 1, text_item: { text: '明天去吗' } } } }] })
  await h.waitFor(() => h.events.length >= 5)
  const [g, v, u, q] = h.events.slice(1) as Extract<InboundEvent, { type: 'message' }>[]
  assert.deepEqual(g.chat, { id: 'g1@chatroom', type: 'group' })
  assert.equal(v.text, '语音转的字')
  assert.equal(u.text, '')
  assert.equal(u.unsupported, '一段语音')
  assert.equal(q.replyTo?.text, '明天去吗')
  await ad.stop()
})

test('a picture from WeChat is downloaded from the CDN and decrypted; a picture to WeChat is encrypted and uploaded', async () => {
  const { h, ad } = await loggedIn()
  const key = Buffer.from('0f1e2d3c4b5a69788796a5b4c3d2e1f0', 'hex')
  h.f.files.set('img-1', enc(PNG, key))
  h.f.files.set('img-2', enc(PNG, key))
  h.f.push({ ...fixtureText('', { id: '10' }), item_list: [{ type: 2, image_item: { aeskey: key.toString('hex'), media: { encrypt_query_param: 'img-1', aes_key: 'ignored', encrypt_type: 1 } } }] })
  h.f.push({ ...fixtureText('看', { id: '11' }), item_list: [{ type: 1, text_item: { text: '看' } }, { type: 2, image_item: { media: { encrypt_query_param: 'img-2', aes_key: Buffer.from(key.toString('hex')).toString('base64') } } }] })
  await h.waitFor(() => h.events.length >= 2)
  for (const e of h.events as Extract<InboundEvent, { type: 'message' }>[]) {
    assert.equal(e.images?.length, 1)
    assert.equal(e.images![0].mime, 'image/png')
    assert.deepEqual(e.images![0].data, PNG)
  }
  assert.equal((h.events[1] as any).text, '看')
  // and back
  const sent = await ad.sendImage(OWNER, { data: PNG, mime: 'image/png', name: 'a.png' }, { caption: '给你看' })
  assert.ok(sent.messageId)
  const ask = h.f.reqs.find((r) => r.path === '/ilink/bot/getuploadurl')!.body
  assert.equal(ask.media_type, 1)
  assert.equal(ask.to_user_id, OWNER)
  assert.equal(ask.rawsize, PNG.length)
  assert.equal(ask.filesize, (Math.floor(PNG.length / 16) + 1) * 16)
  assert.equal(ask.no_need_thumb, true)
  assert.match(ask.aeskey, /^[0-9a-f]{32}$/)
  const up = h.f.uploads[0]
  assert.equal(up.filekey, ask.filekey)
  assert.deepEqual(dec(up.body, Buffer.from(ask.aeskey, 'hex')), PNG)
  const [cap, img] = h.f.sent.slice(-2)
  assert.equal(cap.item_list[0].text_item.text, '给你看')
  const it = img.item_list[0]
  assert.equal(it.type, 2)
  assert.equal(it.image_item.media.encrypt_query_param, up.param)
  assert.equal(Buffer.from(it.image_item.media.aes_key, 'base64').toString(), ask.aeskey)
  assert.equal(it.image_item.mid_size, ask.filesize)
  assert.equal(img.context_token, (h.state.get('peers') as any)[OWNER].ct)
  await ad.stop()
})

test('reply window on a fake clock: 10 messages per user message, nothing after a day, status says what WeChat allows', async () => {
  const { h, ad } = await loggedIn()
  assert.match(h.last().text, /先在微信里给她发一句话/)
  assert.equal(ad.canSendNow!(OWNER), false)
  await assert.rejects(ad.sendText(OWNER, '在吗'), (e: unknown) => e instanceof ChannelError && e.code === 'blocked')
  h.f.push(fixtureText('嗨', { id: '20', ct: 'ct-A' }))
  await h.waitFor(() => h.events.length === 1 && ad.canSendNow!(OWNER))
  await h.waitFor(() => /一天内回你/.test(h.last().text))
  for (let i = 0; i < PER_TOKEN; i++) await ad.sendText(OWNER, '第' + i + '条')
  assert.equal(h.f.sent.length, PER_TOKEN)
  assert.ok(h.f.sent.every((m) => m.context_token === 'ct-A' && m.message_type === 2 && m.message_state === 2 && m.to_user_id === OWNER))
  assert.equal(ad.canSendNow!(OWNER), false)
  assert.match(h.last().text, /已经发了 10 条/)
  await assert.rejects(ad.sendText(OWNER, '还有'), (e: unknown) => e instanceof ChannelError && e.code === 'rate')
  assert.equal(h.f.sent.length, PER_TOKEN) // refused before asking WeChat
  h.f.push(fixtureText('继续', { id: '21', ct: 'ct-B' }))
  await h.waitFor(() => ad.canSendNow!(OWNER))
  await ad.sendText(OWNER, '好')
  assert.equal(h.f.sent.at(-1).context_token, 'ct-B')
  h.clock.t += WINDOW_MS - 60_000
  assert.equal(ad.canSendNow!(OWNER), true)
  h.clock.t += 61_000
  assert.equal(ad.canSendNow!(OWNER), false)
  await assert.rejects(ad.sendText(OWNER, '早安'), (e: unknown) => e instanceof ChannelError && e.code === 'blocked')
  await h.waitFor(() => /超过一天没在微信里找她/.test(h.last().text))
  assert.equal(h.last().state, 'ok')
  await ad.stop()
})

test('WeChat refusing a message (ret -2) closes the window until the user writes again', async () => {
  const { h, ad } = await loggedIn()
  h.f.perToken = 2
  h.f.push(fixtureText('嗨', { id: '30', ct: 'ct-C' }))
  await h.waitFor(() => ad.canSendNow!(OWNER))
  await ad.sendText(OWNER, '1')
  await ad.sendText(OWNER, '2')
  await assert.rejects(ad.sendText(OWNER, '3'), (e: unknown) => e instanceof ChannelError && e.code === 'rate')
  assert.equal(ad.canSendNow!(OWNER), false)
  await ad.stop()
})

test('typing: asks for a typing ticket once, then sends status 1 with it', async () => {
  const { h, ad } = await loggedIn()
  await ad.sendTyping!(OWNER) // no context token yet: silently nothing
  assert.equal(h.f.reqs.filter((r) => r.path === '/ilink/bot/getconfig').length, 0)
  h.f.push(fixtureText('嗨', { id: '40', ct: 'ct-T' }))
  await h.waitFor(() => ad.canSendNow!(OWNER))
  await ad.sendTyping!(OWNER)
  await ad.sendTyping!(OWNER)
  const cfg = h.f.reqs.filter((r) => r.path === '/ilink/bot/getconfig')
  assert.equal(cfg.length, 1)
  assert.deepEqual([cfg[0].body.ilink_user_id, cfg[0].body.context_token], [OWNER, 'ct-T'])
  const t = h.f.reqs.filter((r) => r.path === '/ilink/bot/sendtyping')
  assert.equal(t.length, 2)
  assert.equal(t[0].body.status, 1)
  assert.equal(Buffer.from(t[0].body.typing_ticket, 'base64').toString(), 'ticket-' + OWNER)
  await ad.stop()
})

test('session expiry (-14): asks for a new scan, tries the old token again later, resumes when it works', async () => {
  const { h, ad } = await loggedIn()
  h.f.stale = true
  await h.waitFor(() => h.last().state === 'login')
  assert.match(h.last().text, /登录过期了/)
  h.f.push(fixtureText('嗨', { id: '50', ct: 'ct-S' }))
  await assert.rejects(ad.sendText(OWNER, 'x'), (e: unknown) => e instanceof ChannelError)
  const before = h.f.reqs.filter((r) => r.path === '/ilink/bot/getupdates').length
  await new Promise((r) => setTimeout(r, 450))
  const during = h.f.reqs.filter((r) => r.path === '/ilink/bot/getupdates').length - before
  assert.ok(during <= 3, 'waits between retries, got ' + during) // staleRetryMs 200 ms here (an hour for real)
  h.f.stale = false
  await h.waitFor(() => h.last().state === 'ok')
  await h.waitFor(() => h.events.length === 1)
  await ad.stop()
})

test('network down and back: error status with back-off, then connected again without a new scan', async () => {
  const { h, ad } = await loggedIn()
  h.f.down = true
  await h.waitFor(() => h.last().state === 'error')
  assert.match(h.last().text, /连不上微信的服务器/)
  const t0 = Date.now()
  const n0 = h.f.reqs.length
  await new Promise((r) => setTimeout(r, 500))
  assert.ok(h.f.reqs.length - n0 <= 5, 'backs off') // 50, 100, 200, 200… ms here (2 s to 5 min for real)
  void t0
  h.f.down = false
  await h.waitFor(() => h.last().state === 'ok')
  h.f.push(fixtureText('回来了', { id: '60' }))
  await h.waitFor(() => h.events.length === 1)
  assert.equal(h.logs.filter((l) => l.startsWith('微信收消息失败')).length <= 2, true) // not one line per retry
  await ad.stop()
})

test('logout forgets the login; stop ends the loop fast', async () => {
  const { h, ad } = await loggedIn()
  await ad.logout!()
  assert.equal(h.state.get('session'), undefined)
  assert.equal(h.last().state, 'login')
  const n = h.f.reqs.filter((r) => r.path === '/ilink/bot/getupdates').length
  await new Promise((r) => setTimeout(r, 400))
  assert.ok(h.f.reqs.filter((r) => r.path === '/ilink/bot/getupdates').length <= n + 1)
  const t = Date.now()
  await ad.stop()
  assert.ok(Date.now() - t < 3000)
})

test('the bot token never shows up in logs, statuses, QR pictures, events or errors', async () => {
  const { h, ad } = await loggedIn()
  h.f.push(fixtureText('嗨', { id: '70', ct: 'ct-Z' }))
  await h.waitFor(() => h.events.length === 1)
  h.f.stale = true
  await h.waitFor(() => h.last().state === 'login')
  const errs: string[] = []
  try { await ad.sendText(OWNER, 'x') } catch (e) { errs.push(String((e as Error).message)) }
  h.f.stale = false
  h.f.down = true
  try { await ad.sendText(OWNER, 'y') } catch (e) { errs.push(String((e as Error).message)) }
  await ad.stop()
  const all = JSON.stringify([h.logs, h.statuses, h.qrs, h.events, errs])
  assert.ok(!all.includes(BOT_TOKEN))
  assert.ok(!all.includes('S3cr3t'))
})

test('the proxy field carries every request: login, polling, pictures both ways', async () => {
  const proxy = await startFakeProxy()
  open.push(() => proxy.close())
  const h = await harness(undefined, proxy.url)
  const ad = createWechat(h.ctx, FAST)
  await ad.start()
  h.f.qrStatuses.push((u: string) => fixtureConfirmed(u))
  await ad.startLogin!()
  await h.waitFor(() => h.last()?.state === 'ok')
  const key = Buffer.from('0f1e2d3c4b5a69788796a5b4c3d2e1f0', 'hex')
  h.f.files.set('p', enc(PNG, key))
  h.f.push({ ...fixtureText('', { id: '80' }), item_list: [{ type: 2, image_item: { aeskey: key.toString('hex'), media: { encrypt_query_param: 'p' } } }] })
  await h.waitFor(() => h.events.length === 1)
  await ad.sendImage(OWNER, { data: PNG, mime: 'image/png', name: 'a.png' })
  await ad.stop()
  await new Promise((r) => setTimeout(r, 50))
  assert.ok(h.f.reqs.length > 5)
  assert.equal(proxy.count, h.f.reqs.length) // nothing went around it
  for (const p of ['/ilink/bot/get_bot_qrcode', '/ilink/bot/get_qrcode_status', '/ilink/bot/getupdates', '/c2c/download', '/ilink/bot/getuploadurl', '/c2c/upload', '/ilink/bot/sendmessage'])
    assert.ok(h.f.reqs.some((r) => r.path === p), p)
})

test('stability: stable X-WECHAT-UIN per session, transient -14 absorbed, transient net error absorbed, re-notify on recovery, sleep clock jump resets backoff', async () => {
  const { h, ad } = await loggedIn()
  // 1. stable X-WECHAT-UIN across multiple requests
  await h.waitFor(() => h.f.reqs.filter((r) => r.path === '/ilink/bot/getupdates').length >= 2)
  const uins = new Set(h.f.reqs.filter((r) => r.path === '/ilink/bot/getupdates').map((r) => r.headers['x-wechat-uin']))
  assert.equal(uins.size, 1, 'X-WECHAT-UIN stays constant within a session')

  // 2. transient -14 hiccup is absorbed by 1 verification retry without switching to login state
  const notifBefore = h.f.reqs.filter((r) => r.path === '/ilink/bot/msg/notifystart').length
  h.f.stale = true
  await h.waitFor(() => h.logs.some((l) => l.includes('微信返回登录过期（-14）')))
  assert.equal(h.last().state, 'ok', 'single -14 does not immediately declare login expired')
  h.f.stale = false
  await h.waitFor(() => h.f.reqs.filter((r) => r.path === '/ilink/bot/msg/notifystart').length > notifBefore)
  assert.equal(h.last().state, 'ok')

  // 3. single network blip keeps ok status (no error flash) and re-notifies on recovery
  const errCountBefore = h.statuses.filter((s) => s.state === 'error').length
  const notifBefore2 = h.f.reqs.filter((r) => r.path === '/ilink/bot/msg/notifystart').length
  h.f.down = true
  await h.waitFor(() => h.logs.some((l) => l.startsWith('微信收消息失败')))
  h.f.down = false
  await h.waitFor(() => h.f.reqs.filter((r) => r.path === '/ilink/bot/msg/notifystart').length > notifBefore2)
  assert.equal(h.statuses.filter((s) => s.state === 'error').length, errCountBefore, 'single blip does not flash error')
  assert.equal(h.last().state, 'ok')

  // 4. clock jump / system sleep during error backoff resets fails and reconnects cleanly
  const failLogsBefore = h.logs.filter((l) => l.startsWith('微信收消息失败')).length
  h.f.down = true
  await h.waitFor(() => h.logs.filter((l) => l.startsWith('微信收消息失败')).length > failLogsBefore)
  h.clock.t += 120_000
  await h.waitFor(() => h.logs.some((l) => l.includes('休眠')))
  h.f.down = false
  await h.waitFor(() => h.last().state === 'ok')
  await ad.stop()
})
