// WeChat end to end: the whole program over HTTP, a fake WeChat bot interface (test/channels/fake-wechat.ts) and the mock
// model. QR login, a stranger, pairing, a conversation with pictures both ways, approval without buttons, proactive within
// and outside WeChat's reply window, login expiry, secrets, restart. No real WeChat account.
process.env.OPENFISH_CHANNEL_RETRY_MS = '150'
process.env.OPENFISH_CHANNEL_RETRY_MAX_MS = '600'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMock } from '../mock-llm.ts'
import { PNG } from '../core/helpers.ts'
import { BOT_TOKEN, OWNER, dec, enc, fixtureConfirmed, fixtureText, startFakeWechat } from './fake-wechat.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor<T>(fn: () => Promise<T | false | undefined | null> | T | false | undefined | null, ms = 20_000, what = 'condition'): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v as T
    await sleep(80)
  }
  throw new Error('timed out waiting for ' + what)
}
const client = (base: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json().catch(() => null)) as any }
}
function events(url: string) {
  const raw: string[] = []
  const ac = new AbortController()
  void (async () => {
    try {
      const r = await fetch(url + '/api/events', { signal: ac.signal })
      const d = new TextDecoder()
      for await (const chunk of r.body as any) raw.push(d.decode(chunk))
    } catch {}
  })()
  return { raw, stop: () => ac.abort() }
}
function allLogs(home: string): string {
  let out = ''
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.log(\.\d+)?$/.test(f)) out += readFileSync(p, 'utf8')
    }
  }
  walk(home)
  return out
}
const STRANGER = 'o9cq80_stranger@im.wechat'
const textsTo = (f: { sent: any[] }, to: string) => f.sent.filter((m) => m.to_user_id === to).map((m) => m.item_list?.[0]?.text_item?.text ?? '[image]')

test('WeChat: scan, stranger, pairing, conversation with pictures both ways, approval in the app, reply window, expiry, secrets, restart', async () => {
  const mock = await startMock({ quiet: true })
  const fake = await startFakeWechat({ hold: 200 })
  process.env.OPENFISH_WECHAT_API = fake.url
  const home = mkdtempSync(join(tmpdir(), 'of-wx-'))
  const { startOpenFish } = await import('../../src/main.ts')
  let s = await startOpenFish({ home, port: 0, quiet: true })
  let api = client(s.url)
  let ev = events(s.url)
  let id = 100
  const say = (text: string, ct?: string) => fake.push(fixtureText(text, { id: String(++id), ...(ct ? { ct } : {}) }))
  try {
    assert.equal((await api('PATCH', '/api/settings', {
      provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' },
      human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 },
    })).status, 200)
    assert.equal((await api('POST', '/api/onboarding?pet=main', { answers: { name: '小蓝', userName: '阿明' } })).status, 200)

    // the settings list shows WeChat with a QR step and plain steps
    const w0 = (await api('GET', '/api/channels?pet=main&lang=zh-CN')).json.find((c: any) => c.kind === 'wechat')
    assert.ok(w0, 'wechat listed')
    assert.equal(w0.setup.login, 'qr')
    assert.match(w0.setup.intro, /试验功能/)
    const en = (await api('GET', '/api/channels?pet=main&lang=en')).json.find((c: any) => c.kind === 'wechat')
    assert.ok(!/[一-鿿]/.test(en.setup.intro + en.setup.steps.map((x: any) => x.text).join('')), en.setup.intro)

    // save (nothing to type) -> waits for a scan; scan -> connected
    assert.equal((await api('PUT', '/api/channels/wechat?pet=main', { config: {} })).status, 200)
    await waitFor(async () => (await api('GET', '/api/channels/wechat?pet=main')).json.state === 'login', 10_000, 'login state')
    fake.qrStatuses.push({ status: 'scaned' }, (u: string) => fixtureConfirmed(u))
    const li = await api('POST', '/api/channels/wechat/login?pet=main')
    assert.equal(li.status, 200, JSON.stringify(li.json))
    assert.match(li.json.qr.image, /^data:image\/svg\+xml;base64,/)
    let info = await waitFor(async () => { const j = (await api('GET', '/api/channels/wechat?pet=main')).json; return j.state === 'ok' ? j : null }, 10_000, 'connected')
    assert.match(info.text, /先在微信里给她发一句话/)

    // a stranger gets the one fixed line; the model hears nothing
    const llm0 = mock.requests.length
    fake.push(fixtureText('你好，你是谁', { id: String(++id), from: STRANGER }))
    await waitFor(() => textsTo(fake, STRANGER).length === 1, 10_000, 'stranger line')
    assert.match(textsTo(fake, STRANGER)[0], /私人账号/)
    assert.equal(mock.requests.length, llm0)

    // pairing: the owner sends the code in WeChat; she says hello there
    const code = (await api('POST', '/api/channels/wechat/pair?pet=main')).json.pairing.code
    say(code)
    info = await waitFor(async () => { const j = (await api('GET', '/api/channels/wechat?pet=main')).json; return j.owner ? j : null }, 10_000, 'owner')
    assert.equal(info.owner.id, OWNER)
    assert.equal(info.owner.name, '你的微信')
    await waitFor(() => textsTo(fake, OWNER).length >= 1, 20_000, 'hello')

    // a conversation: same history as the app, marked as WeChat, replies carry the user's context token
    say('你是谁', 'ct-talk')
    await waitFor(() => fake.sent.some((m) => m.context_token === 'ct-talk' && /不记得/.test(m.item_list[0].text_item?.text ?? '')), 20_000, 'her reply')
    const msgs = (await api('GET', '/api/messages?pet=main')).json
    assert.deepEqual(msgs.find((m: any) => m.role === 'user' && m.text === '你是谁').via, { channel: 'wechat', name: '你的微信' })
    assert.ok(fake.sent.filter((m) => m.context_token === 'ct-talk').length >= 2, 'several bubbles stay several messages')
    assert.ok(fake.reqs.some((r) => r.path === '/ilink/bot/sendtyping'))

    // a picture from WeChat reaches her as a picture
    const key = Buffer.from('a1b2c3d4e5f60718293a4b5c6d7e8f90', 'hex')
    fake.files.set('photo-1', enc(PNG, key))
    fake.push({ ...fixtureText('看我拍的', { id: String(++id), ct: 'ct-photo' }), item_list: [{ type: 1, text_item: { text: '看我拍的' } }, { type: 2, image_item: { aeskey: key.toString('hex'), media: { encrypt_query_param: 'photo-1' } } }] })
    await waitFor(async () => (await api('GET', '/api/messages?pet=main')).json.some((m: any) => m.role === 'user' && m.images.length === 1 && m.text === '看我拍的'), 15_000, 'photo bubble')
    await waitFor(() => fake.sent.some((m) => m.context_token === 'ct-photo' && /看到了/.test(m.item_list[0].text_item?.text ?? '')), 15_000, 'answer about the photo')

    // her sticker goes out as a picture, encrypted and uploaded to the CDN
    await sleep(1500)
    say('[mock:reply:给你{表情：抱抱}]', 'ct-sticker')
    const img = await waitFor(() => fake.sent.find((m) => m.context_token === 'ct-sticker' && m.item_list[0].type === 2), 15_000, 'sticker out')
    const up = fake.uploads.find((u) => u.param === img.item_list[0].image_item.media.encrypt_query_param)!
    const k = Buffer.from(Buffer.from(img.item_list[0].image_item.media.aes_key, 'base64').toString(), 'hex')
    assert.equal(dec(up.body, k).toString('latin1', 8, 12), 'WEBP')

    // approval: WeChat has no buttons, so she says it needs a click in the app; nothing is approved by itself
    await waitFor(async () => !(await api('GET', '/api/status?pet=main')).json.busyWith, 5000)
    await sleep(1500)
    say('帮我把颜色改成深色 [mock:tool:change_setting][mock:args:{"setting":"theme","value":"dark"}]', 'ct-approve')
    await waitFor(() => fake.sent.some((m) => m.context_token === 'ct-approve' && /OpenFish 里点一下同意/.test(m.item_list[0].text_item?.text ?? '')), 20_000, 'approval note')
    await sleep(500)
    assert.notEqual((await api('GET', '/api/settings')).json.ui.theme, 'dark')
    assert.equal(s.app.agent.pendingApprovals().length, 1)
    for (const p of s.app.agent.pendingApprovals()) assert.equal((await api('POST', `/api/approvals/${p.id}?pet=main`, { decision: 'deny' })).status, 200)
    await waitFor(async () => !(await api('GET', '/api/status?pet=main')).json.busyWith, 15_000)

    // proactive inside the window goes to WeChat ...
    await sleep(1500)
    let n = textsTo(fake, OWNER).length
    assert.ok((await s.app.agent.proactive('【提醒到点】该喝水了', { wait: true })).length > 0)
    await waitFor(() => textsTo(fake, OWNER).length > n, 5000, 'proactive out')
    // ... and once WeChat refuses (window used up), it stays in the app and the status says why
    fake.perToken = 0
    n = textsTo(fake, OWNER).length
    const a1 = await s.app.agent.proactive('【提醒到点】该吃饭了', { wait: true })
    assert.ok(a1.length > 0)
    await sleep(800)
    const a2 = await s.app.agent.proactive('【提醒到点】该睡觉了', { wait: true })
    assert.ok(a2.length > 0)
    await sleep(800)
    assert.equal(textsTo(fake, OWNER).length, n, 'nothing got through')
    info = (await api('GET', '/api/channels/wechat?pet=main')).json
    assert.match(info.text, /要等你再说一句/)
    const appMsgs = (await api('GET', '/api/messages?pet=main')).json
    assert.ok(a2.every((m) => appMsgs.some((x: any) => x.id === m.id)), 'still in the app')
    fake.perToken = 10

    // secrets: never in an API answer, an event or a log line; the file is private
    for (const p of ['/api/channels?pet=main', '/api/settings', '/api/boot']) assert.ok(!JSON.stringify((await api('GET', p)).json).includes(BOT_TOKEN), p)
    assert.ok(!ev.raw.join('').includes(BOT_TOKEN))
    assert.ok(!allLogs(home).includes(BOT_TOKEN))
    if (process.platform !== 'win32') assert.equal(statSync(join(home, 'channels.json')).mode & 0o077, 0)

    // restart: logged in and paired without a new scan, nothing answered twice
    ev.stop()
    const users = (await api('GET', '/api/messages?pet=main')).json.filter((m: any) => m.role === 'user').length
    await s.stop()
    s = await startOpenFish({ home, port: 0, quiet: true })
    api = client(s.url)
    ev = events(s.url)
    info = await waitFor(async () => { const j = (await api('GET', '/api/channels/wechat?pet=main')).json; return j.state === 'ok' ? j : null }, 10_000, 'back after restart')
    assert.equal(info.owner.id, OWNER)
    await sleep(600)
    assert.equal((await api('GET', '/api/messages?pet=main')).json.filter((m: any) => m.role === 'user').length, users)
    say('重启以后还在吗', 'ct-restart')
    await waitFor(async () => (await api('GET', '/api/messages?pet=main')).json.some((m: any) => m.text === '重启以后还在吗'), 10_000)

    // WeChat drops the login: a plain request to scan again
    fake.stale = true
    await waitFor(async () => /登录过期了/.test((await api('GET', '/api/channels/wechat?pet=main')).json.text), 10_000, 'expired login')
    assert.equal((await api('GET', '/api/channels/wechat?pet=main')).json.state, 'login')

    // delete: login and owner gone from the file
    assert.equal((await api('DELETE', '/api/channels/wechat?pet=main')).status, 200)
    assert.ok(!readFileSync(join(home, 'channels.json'), 'utf8').includes(BOT_TOKEN))
  } finally {
    ev.stop()
    await s.stop()
    await fake.close()
    await mock.close()
  }
})
