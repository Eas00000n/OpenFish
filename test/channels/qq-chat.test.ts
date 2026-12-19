// QQ end to end: the whole program over HTTP (as the settings page uses it), a fake QQ bot platform (test/channels/qq-fake.ts)
// and the mock model. Pairing, a stranger, a conversation with a picture each way, her hello and proactive messages within
// QQ's rules, groups, secrets, restart. No real AppID, no real network.
process.env.OPENFISH_CHANNEL_RETRY_MS = '150'
process.env.OPENFISH_CHANNEL_RETRY_MAX_MS = '600'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMock } from '../mock-llm.ts'
import { startFakeQQ, type FakeQQ } from './qq-fake.ts'
import { PNG } from '../core/helpers.ts'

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
function events(url: string) {
  const raw: string[] = []
  const ac = new AbortController()
  void (async () => {
    try {
      const r = await fetch(url + '/api/events', { signal: ac.signal })
      const dec = new TextDecoder()
      for await (const chunk of r.body as any) raw.push(dec.decode(chunk))
    } catch {}
  })()
  return { raw, stop: () => ac.abort() }
}

const ME = 'OPENID_ME_0123456789ABCDEF0123'
const STRANGER = 'OPENID_EVE_0123456789ABCDEF012'
const textsTo = (fake: FakeQQ, openid: string) => fake.sent.filter((s) => s.ok && s.openid === openid && s.body.msg_type === 0).map((s) => String(s.body.content))

async function boot(home: string, fake: FakeQQ) {
  process.env.OPENFISH_QQ_API = fake.url
  const { startOpenFish } = await import('../../src/main.ts')
  const s = await startOpenFish({ home, port: 0, quiet: true })
  return { s, api: client(s.url) }
}

test('QQ: setup, a stranger, pairing, a conversation with pictures both ways, proactive within QQ\'s rules, groups, secrets, restart', { timeout: 180_000 }, async () => {
  const mock = await startMock({ quiet: true })
  const fake = await startFakeQQ({ now: Date.now, botName: '小蓝' })
  const home = mkdtempSync(join(tmpdir(), 'of-qq-'))
  let { s, api } = await boot(home, fake)
  let ev = events(s.url)
  try {
    assert.equal((await api('PATCH', '/api/settings', {
      provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' },
      human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 },
    })).status, 200)
    assert.equal((await api('POST', '/api/onboarding?pet=main', { answers: { name: '小蓝', userName: '阿明' } })).status, 200)

    // the settings list shows QQ with steps a person can follow, in the asked language
    const q0 = (await api('GET', '/api/channels?pet=main&lang=zh-CN')).json.find((c: any) => c.kind === 'qq')
    assert.ok(q0 && !q0.configured && q0.state === 'off', JSON.stringify(q0))
    assert.equal(q0.setup.steps[0].link.url, 'https://q.qq.com/')
    assert.deepEqual(q0.setup.fields.map((f: any) => f.key), ['appId', 'appSecret', 'proxy'])
    const en = (await api('GET', '/api/channels?pet=main&lang=en')).json.find((c: any) => c.kind === 'qq')
    assert.ok(!/[一-鿿]/.test(en.setup.intro) && /official QQ bot/.test(en.setup.intro), en.setup.intro)

    // a wrong AppID is refused in plain words; then save → connected, the bot's name shown, the secret masked
    const bad = await api('PUT', '/api/channels/qq?pet=main', { config: { appId: 'abc', appSecret: fake.secret } })
    assert.equal(bad.status, 400)
    assert.match(bad.json.error, /AppID/)
    assert.equal((await api('PUT', '/api/channels/qq?pet=main', { config: { appId: fake.appId, appSecret: fake.secret } })).status, 200)
    let info = await waitFor(async () => { const j = (await api('GET', '/api/channels/qq?pet=main')).json; return j.state === 'ok' ? j : null }, 10_000, 'connected')
    assert.equal(info.botName, '小蓝')
    assert.equal(info.text, '已连上 QQ')
    assert.ok(String(info.config.appSecret).includes('•') && !JSON.stringify(info).includes(fake.secret))

    // a stranger: one fixed line (as a reply, the only kind QQ surely allows), the model hears nothing
    const llmBefore = mock.requests.length
    fake.userSays(STRANGER, '你好，你是谁')
    await waitFor(() => textsTo(fake, STRANGER).length === 1, 10_000, 'stranger line')
    assert.match(textsTo(fake, STRANGER)[0], /私人账号/)
    assert.ok(fake.sent.find((x) => x.openid === STRANGER)!.body.msg_id, 'sent as a reply to his message')
    fake.userSays(STRANGER, '在吗')
    await sleep(600)
    assert.equal(textsTo(fake, STRANGER).length, 1)
    assert.equal(mock.requests.length, llmBefore)

    // pairing: the owner sends the code; she says hello there (as a reply: the window is open)
    const code = (await api('POST', '/api/channels/qq/pair?pet=main')).json.pairing.code
    assert.match(code, /^\d{6}$/)
    fake.userSays(ME, code, { username: '阿明' })
    info = await waitFor(async () => { const j = (await api('GET', '/api/channels/qq?pet=main')).json; return j.owner ? j : null }, 10_000, 'owner')
    assert.equal(info.owner.name, '阿明')
    await waitFor(() => textsTo(fake, ME).length >= 1, 20_000, 'hello')
    assert.ok(fake.sent.filter((x) => x.openid === ME).every((x) => x.body.msg_id), 'her hello went as replies to the code message')

    // a conversation: the same chat as the app, marked as from QQ, "typing" shown once, her bubbles as replies
    let n = textsTo(fake, ME).length
    fake.userSays(ME, '你是谁', { username: '阿明' })
    await waitFor(() => textsTo(fake, ME).slice(n).some((t) => /小蓝/.test(t)), 20_000, 'her answer')
    const msgs = (await api('GET', '/api/messages?pet=main')).json
    assert.deepEqual(msgs.find((m: any) => m.role === 'user' && m.text === '你是谁').via, { channel: 'qq', name: '阿明' })
    assert.ok(fake.sent.some((x) => x.openid === ME && x.body.msg_type === 6 && x.ok), 'typing notice')

    // a picture from QQ reaches her as a picture
    fake.images.set('photo.png', PNG)
    n = textsTo(fake, ME).length
    fake.userSays(ME, '看我拍的', { image: 'photo.png' })
    await waitFor(async () => (await api('GET', '/api/messages?pet=main')).json.some((m: any) => m.role === 'user' && m.images.length === 1 && m.text === '看我拍的'), 15_000, 'photo bubble')
    await waitFor(() => textsTo(fake, ME).slice(n).some((t) => /看到了/.test(t)), 20_000, 'answer about the photo')
    assert.ok(JSON.stringify(mock.requests.at(-1)!.body.messages).includes('image_url'))

    // her sticker goes to QQ as a picture: uploaded, then sent as rich media
    await sleep(1200)
    fake.userSays(ME, '[mock:reply:给你{表情：抱抱}]')
    await waitFor(() => fake.sent.some((x) => x.ok && x.openid === ME && x.body.msg_type === 7), 20_000, 'sticker out')
    assert.ok(fake.uploads.at(-1)!.data.length > 100)
    assert.equal(fake.uploads.at(-1)!.openid, ME)

    // proactive (a reminder) while the reply window is open → a reply; it carries the user's last msg_id
    await waitFor(async () => !(await api('GET', '/api/status?pet=main')).json.busyWith, 5000)
    await sleep(1500)
    let count = fake.sent.filter((x) => x.ok && x.openid === ME).length
    assert.ok((await s.app.agent.proactive('【提醒到点】该喝水了', { wait: true })).length > 0)
    await waitFor(() => fake.sent.filter((x) => x.ok && x.openid === ME).length > count, 8000, 'proactive out')

    // the hour is over and QQ refuses active messages: one recall message goes out, after that QQ is honestly said to refuse
    fake.expireAll()
    fake.activePolicy = 'deny'
    count = fake.sent.filter((x) => x.ok && x.openid === ME).length
    assert.ok((await s.app.agent.proactive('【提醒到点】该睡觉了', { wait: true })).length > 0)
    await waitFor(() => fake.sent.some((x) => x.ok && x.openid === ME && x.body.is_wakeup), 10_000, 'recall message')
    await waitFor(async () => /QQ 现在不让她先发消息/.test((await api('GET', '/api/channels/qq?pet=main')).json.text), 8000, 'status says so')
    await sleep(1000)
    count = fake.sent.filter((x) => x.ok && x.openid === ME).length
    const inApp = (await s.app.agent.proactive('【提醒到点】明天早点起', { wait: true })).length
    assert.ok(inApp > 0, 'she still says it in the app')
    await sleep(1200)
    assert.equal(fake.sent.filter((x) => x.ok && x.openid === ME).length, count, 'nothing more gets through QQ now')
    // the user writes again: answers flow again
    fake.activePolicy = 'allow'
    n = textsTo(fake, ME).length
    fake.userSays(ME, '你是谁')
    await waitFor(() => textsTo(fake, ME).length > n, 20_000, 'answer after the user wrote again')

    // put into a group: listed, enabled by default; @-messages from owner or group members reply BACK to the group
    fake.dispatch('GROUP_ADD_ROBOT', { group_openid: 'GROUP_OPENID_1', op_member_openid: ME, timestamp: 1 })
    await waitFor(async () => (await api('GET', '/api/channels/qq?pet=main')).json.groups.some((g: any) => g.id === 'group:GROUP_OPENID_1'), 5000, 'group listed')
    const grpKey = 'group:GROUP_OPENID_1'
    const meCountBefore = textsTo(fake, ME).length
    fake.groupSays('GROUP_OPENID_1', 'GROUP_FRIEND_1', ' 你是谁', { username: '小红' })
    await waitFor(() => textsTo(fake, grpKey).some((t) => /小蓝/.test(t)), 20_000, 'group reply')
    assert.equal(textsTo(fake, ME).length, meCountBefore, 'group reply stays in group, not sent to private chat')
    assert.ok(fake.sent.some((x) => x.path === '/v2/groups/GROUP_OPENID_1/messages' && x.ok))
    const grpMsgs = (await api('GET', '/api/messages?pet=main')).json
    assert.ok(grpMsgs.some((m: any) => m.role === 'user' && m.text === '[QQ群消息 · 小红] 你是谁' && m.via?.channel === 'qq'))

    // per-group toggle silences that group; allowGroups toggle works too
    await sleep(1200) // let all bubbles of the previous reply finish
    assert.equal((await api('PUT', '/api/channels/qq?pet=main', { groupToggle: { id: grpKey, enabled: false } })).status, 200)
    const grpCountMuted = textsTo(fake, grpKey).length
    const llmBeforeMuted = mock.requests.length
    fake.groupSays('GROUP_OPENID_1', 'GROUP_FRIEND_1', ' 静音了还能听到吗', { username: '小红' })
    await sleep(600)
    assert.equal(textsTo(fake, grpKey).length, grpCountMuted)
    assert.equal(mock.requests.length, llmBeforeMuted)
    // re-enable group, then disable allowGroups globally
    assert.equal((await api('PUT', '/api/channels/qq?pet=main', { groupToggle: { id: grpKey, enabled: true }, allowGroups: false })).status, 200)
    fake.groupSays('GROUP_OPENID_1', ME, ' 关掉群聊总开关', { username: '阿明' })
    await sleep(600)
    assert.equal(textsTo(fake, grpKey).length, grpCountMuted)
    assert.equal(mock.requests.length, llmBeforeMuted)
    // private chat still replies to private chat!
    assert.equal((await api('PUT', '/api/channels/qq?pet=main', { allowGroups: true })).status, 200)
    n = textsTo(fake, ME).length
    fake.userSays(ME, '私聊还在吗', { username: '阿明' })
    await waitFor(() => textsTo(fake, ME).length > n, 20_000, 'private reply after group')

    // one bot per pet: the same AppID on a second pet is refused
    const pet2 = (await api('POST', '/api/pets')).json.id
    assert.equal((await api('POST', `/api/onboarding?pet=${pet2}`, { answers: { name: '阿紫', userName: '阿明' } })).status, 200)
    const dup = await api('PUT', `/api/channels/qq?pet=${pet2}`, { config: { appId: fake.appId, appSecret: fake.secret } })
    assert.equal(dup.status, 409)
    assert.match(dup.json.error, /小蓝/)

    // network drop: it resumes by itself
    fake.drop()
    await waitFor(() => fake.resumes.length >= 1 && fake.wsClients() === 1, 10_000, 'resumed')

    // secrets: never in an API answer, an event or a log line; the secret file is private
    for (const p of ['/api/channels?pet=main', '/api/channels/qq?pet=main', '/api/settings', '/api/boot']) {
      const body = JSON.stringify((await api('GET', p)).json)
      assert.ok(!body.includes(fake.secret) && !fake.tokens.some((t) => body.includes(t)), p)
    }
    const evs = ev.raw.join('')
    assert.ok(!evs.includes(fake.secret) && !fake.tokens.some((t) => evs.includes(t)), 'secret in an event')
    const logs = allLogs(home)
    assert.ok(logs.length > 0)
    assert.ok(!logs.includes(fake.secret) && !fake.tokens.some((t) => logs.includes(t)), 'secret in a log')
    if (process.platform !== 'win32') assert.equal(statSync(join(home, 'channels.json')).mode & 0o077, 0)

    // restart: owner kept, the connection comes back, a message after it is answered
    ev.stop()
    await s.stop()
    ;({ s, api } = await boot(home, fake))
    ev = events(s.url)
    await waitFor(async () => (await api('GET', '/api/channels/qq?pet=main')).json.state === 'ok', 10_000, 'reconnected after restart')
    assert.equal((await api('GET', '/api/channels/qq?pet=main')).json.owner.name, '阿明')
    fake.userSays(ME, '重启以后还在吗')
    await waitFor(async () => (await api('GET', '/api/messages?pet=main')).json.some((m: any) => m.text === '重启以后还在吗'), 10_000)
  } finally {
    ev.stop()
    await s.stop()
    await fake.close()
    await mock.close()
  }
})
