// Telegram end to end against a fake Bot API (test/channels/fake-telegram.ts) and the mock model: the whole program over HTTP,
// as the settings page and a phone with Telegram would use it. No real token, no real network.
process.env.OPENFISH_CHANNEL_RETRY_MS = '150'
process.env.OPENFISH_CHANNEL_RETRY_MAX_MS = '600'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { startMock } from '../mock-llm.ts'
import { startFakeTelegram, startFakeProxy, type FakeUser } from './fake-telegram.ts'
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
  return { status: r.status, json: await r.json().catch(() => null) as any }
}
const makeToken = () => `${100000 + Math.floor(Math.random() * 800000)}:${randomBytes(27).toString('base64url')}`
function events(url: string) {
  const list: any[] = []
  const raw: string[] = []
  const ac = new AbortController()
  void (async () => {
    try {
      const r = await fetch(url + '/api/events', { signal: ac.signal })
      const dec = new TextDecoder()
      for await (const chunk of r.body as any) {
        const s = dec.decode(chunk)
        raw.push(s)
        for (const line of s.split('\n')) if (line.startsWith('data: ')) try { list.push(JSON.parse(line.slice(6))) } catch {}
      }
    } catch {}
  })()
  return { list, raw, stop: () => ac.abort() }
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

const ME: FakeUser = { id: 4242, first_name: '阿明', username: 'aming' }
const STRANGER: FakeUser = { id: 777, first_name: 'Eve' }

async function boot(home: string, mockUrl: string) {
  process.env.OPENFISH_TELEGRAM_API = fake!.url
  const { startOpenFish } = await import('../../src/main.ts')
  const s = await startOpenFish({ home, port: 0, quiet: true })
  return { s, api: client(s.url) }
}
let fake: Awaited<ReturnType<typeof startFakeTelegram>> | null = null

test('Telegram: pairing, a stranger, a conversation with pictures both ways, approval by button, proactive, secrets, proxy, network, restart, two pets', async () => {
  const mock = await startMock({ quiet: true })
  fake = await startFakeTelegram()
  const proxy = await startFakeProxy()
  const home = mkdtempSync(join(tmpdir(), 'of-tg-'))
  const token = makeToken()
  fake.bot(token, 'xiaolan_bot')
  let { s, api } = await boot(home, mock.url)
  let ev = events(s.url)
  try {
    assert.equal((await api('PATCH', '/api/settings', {
      provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' },
      human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 },
    })).status, 200)
    assert.equal((await api('POST', '/api/onboarding?pet=main', { answers: { name: '小蓝', userName: '阿明' } })).status, 200)

    // the settings list: Telegram is there, not set up, with steps a person can follow
    let list = (await api('GET', '/api/channels?pet=main&lang=zh-CN')).json
    const tg0 = list.find((c: any) => c.kind === 'telegram')
    assert.ok(tg0 && !tg0.configured && tg0.state === 'off')
    assert.ok(tg0.setup.steps.length >= 4 && tg0.setup.steps[0].link.url === 'https://t.me/BotFather')
    assert.ok(tg0.setup.fields.some((f: any) => f.key === 'token' && f.kind === 'secret'))
    const en = (await api('GET', '/api/channels?pet=main&lang=en')).json.find((c: any) => c.kind === 'telegram')
    assert.ok(/BotFather/.test(en.setup.steps[0].text) && !/[一-鿿]/.test(en.setup.intro), en.setup.intro)

    // a bad token is refused in plain words; pairing before setup is refused
    const bad = await api('PUT', '/api/channels/telegram?pet=main', { config: { token: 'hello' } })
    assert.equal(bad.status, 400)
    assert.match(bad.json.error, /token/)
    assert.equal((await api('POST', '/api/channels/telegram/pair?pet=main')).status, 400)

    // save -> connected, bot name shown, token masked everywhere
    const put = await api('PUT', '/api/channels/telegram?pet=main', { config: { token } })
    assert.equal(put.status, 200, JSON.stringify(put.json))
    await waitFor(async () => (await api('GET', '/api/channels/telegram?pet=main')).json.state === 'ok', 10_000, 'connected')
    let info = (await api('GET', '/api/channels/telegram?pet=main')).json
    assert.equal(info.botName, '@xiaolan_bot')
    assert.ok(!JSON.stringify(info).includes(token) && String(info.config.token).includes('•'))
    // saving again with the masked value keeps the token
    assert.equal((await api('PUT', '/api/channels/telegram?pet=main', { config: { token: info.config.token }, proactive: true })).status, 200)
    assert.equal(fake.calls(token, 'getMe').length >= 1, true)

    // nobody may talk to her yet: a stranger gets one fixed line, then nothing, and the model never hears of it
    const llmBefore = mock.requests.length
    fake.send(token, STRANGER, { text: '你好，你是谁' })
    const st = await fake.waitCall(token, 'sendMessage', (c) => Number(c.params.chat_id) === STRANGER.id)
    assert.match(st.params.text, /私人账号/)
    assert.ok(!st.params.text.includes('小蓝'))
    fake.send(token, STRANGER, { text: '在吗' })
    fake.send(token, STRANGER, { text: '123456' })
    await sleep(800)
    assert.equal(fake.calls(token, 'sendMessage').filter((c) => Number(c.params.chat_id) === STRANGER.id).length, 1)
    assert.equal(mock.requests.length, llmBefore)
    assert.equal((await api('GET', '/api/messages?pet=main')).json.filter((m: any) => m.role === 'user').length, 0)

    // pairing: a code (and a t.me link); the owner sends it as /start <code>; she says hello there
    const paired = (await api('POST', '/api/channels/telegram/pair?pet=main')).json
    assert.match(paired.pairing.code, /^\d{6}$/)
    assert.equal(paired.pairing.link, `https://t.me/xiaolan_bot?start=${paired.pairing.code}`)
    fake.send(token, ME, { text: `/start ${paired.pairing.code}` })
    info = await waitFor(async () => { const j = (await api('GET', '/api/channels/telegram?pet=main')).json; return j.owner ? j : null }, 10_000, 'owner')
    assert.equal(info.owner.name, '阿明')
    assert.equal(info.pairing, null)
    await fake.waitCall(token, 'sendMessage', (c) => Number(c.params.chat_id) === ME.id)
    assert.ok(ev.list.some((e) => e.type === 'channel' && e.petId === 'main' && e.channel.owner?.name === '阿明'))
    // the code was one-time: the stranger can't use it any more
    fake.send(token, STRANGER, { text: paired.pairing.code })
    await sleep(500)
    assert.equal((await api('GET', '/api/channels/telegram?pet=main')).json.owner.id, String(ME.id))

    // a conversation: same chat history as the app, marked as coming from Telegram, typing shown, her answer goes back
    const sentBefore = fake.calls(token, 'sendMessage').length
    fake.send(token, ME, { text: '你是谁' })
    await waitFor(async () => (await api('GET', '/api/messages?pet=main')).json.some((m: any) => m.role === 'pet' && m.text.includes('小蓝')), 20_000, 'her reply')
    let msgs = (await api('GET', '/api/messages?pet=main')).json
    const mine = msgs.find((m: any) => m.role === 'user' && m.text === '你是谁')
    assert.deepEqual(mine.via, { channel: 'telegram', name: '阿明' })
    await fake.waitCall(token, 'sendMessage', (c) => Number(c.params.chat_id) === ME.id && /小蓝/.test(c.params.text))
    await fake.waitCall(token, 'sendMessage', (c) => Number(c.params.chat_id) === ME.id && /不记得/.test(c.params.text))
    assert.ok(fake.calls(token, 'sendMessage').length - sentBefore >= 2, 'several bubbles stay several messages')
    assert.ok(fake.calls(token, 'sendChatAction').some((c) => c.params.action === 'typing'))

    // a picture from Telegram reaches her as a picture; she answers about it
    fake.send(token, ME, { photo: PNG, text: '看我拍的' })
    await waitFor(async () => (await api('GET', '/api/messages?pet=main')).json.some((m: any) => m.role === 'user' && m.images.length === 1 && m.text === '看我拍的'), 15_000, 'photo bubble')
    await fake.waitCall(token, 'sendMessage', (c) => /看到了/.test(c.params.text))
    const lastLlm = mock.requests[mock.requests.length - 1].body
    assert.ok(JSON.stringify(lastLlm.messages).includes('image_url'))

    // her sticker goes out as a picture (a Telegram sticker)
    fake.send(token, ME, { text: '[mock:reply:给你{表情：抱抱}]' })
    const stk = await fake.waitCall(token, 'sendSticker')
    assert.equal(stk.files.sticker.mime, 'image/webp')
    assert.ok(stk.files.sticker.data.length > 100)

    // a sticker, a voice note, an edit and a reply from Telegram turn into words she understands
    fake.send(token, ME, { sticker: { emoji: '😂', data: PNG } })
    fake.send(token, ME, { voice: true })
    const editedId = fake.send(token, ME, { text: '明天去爬山' })
    fake.send(token, ME, { text: '明天去爬山吧', editOf: editedId })
    fake.send(token, ME, { text: '对', replyTo: { message_id: 5, text: '你要吃饭吗', fromBot: true } })
    msgs = await waitFor(async () => { const j = (await api('GET', '/api/messages?pet=main')).json; return j.some((m: any) => m.text?.startsWith('（回复「你要吃饭吗」）')) ? j : null }, 15_000, 'reply bubble')
    assert.ok(msgs.some((m: any) => m.role === 'user' && m.images.length === 1 && m.text.includes('😂')), 'sticker as a picture')
    assert.ok(msgs.some((m: any) => m.role === 'user' && /语音/.test(m.text)), 'voice note as words')
    assert.ok(msgs.some((m: any) => m.role === 'user' && m.text === '（改了刚才那条）明天去爬山吧'), 'edited message')

    // a tool that needs approval: buttons in Telegram, only the owner's press counts
    await waitFor(async () => !(await api('GET', '/api/status?pet=main')).json.busyWith, 5000)
    await sleep(1500)
    fake.send(token, ME, { text: '帮我把颜色改成深色 [mock:tool:change_setting][mock:args:{"setting":"theme","value":"dark"}]' })
    const card = await fake.waitCall(token, 'sendMessage', (c) => !!c.params.reply_markup?.inline_keyboard?.length, 20_000)
    const [yes, no] = card.params.reply_markup.inline_keyboard[0]
    assert.equal(yes.text, '同意')
    assert.equal(no.text, '不行')
    assert.match(card.params.text, /小蓝/)
    fake.press(token, STRANGER, 1, yes.callback_data)
    await fake.waitCall(token, 'answerCallbackQuery', (c) => /主人/.test(c.params.text ?? ''))
    assert.notEqual((await api('GET', '/api/settings')).json.ui.theme, 'dark')
    fake.press(token, ME, 1, yes.callback_data)
    await waitFor(async () => (await api('GET', '/api/settings')).json.ui.theme === 'dark', 10_000, 'theme changed')
    await fake.waitCall(token, 'editMessageText', (c) => /已同意/.test(c.params.text))
    await fake.waitCall(token, 'sendMessage', (c) => /弄好啦/.test(c.params.text))

    // a proactive message (a reminder) goes out to Telegram ...
    await waitFor(async () => !(await api('GET', '/api/status?pet=main')).json.busyWith, 5000)
    await sleep(1500)
    let n = fake.calls(token, 'sendMessage').length
    const out = await s.app.agent.proactive('【提醒到点】该喝水了', { wait: true })
    assert.ok(out.length > 0)
    await waitFor(() => fake!.calls(token, 'sendMessage').length > n, 5000, 'proactive out')
    // ... but while the user is writing in the app, she stays in the app
    await api('POST', '/api/messages?pet=main', { text: '我在电脑上呢' })
    await waitFor(async () => (await api('GET', '/api/messages?pet=main')).json.at(-1)?.role === 'pet', 15_000)
    await sleep(1500)
    n = fake.calls(token, 'sendMessage').length
    assert.ok((await s.app.agent.proactive('【提醒到点】该睡觉了', { wait: true })).length > 0)
    await sleep(800)
    assert.equal(fake.calls(token, 'sendMessage').length, n, 'no proactive to Telegram while the app is in use')

    // flood limit: Telegram says "retry after 1 s", the message still arrives
    fake.floodNext('sendMessage', 1, 1)
    fake.send(token, ME, { text: '你是谁' })
    const t0 = Date.now()
    n = fake.calls(token, 'sendMessage').length
    await waitFor(() => fake!.calls(token, 'sendMessage').length > n, 20_000, 'after flood wait')
    assert.ok(Date.now() - t0 >= 900)

    // added to a group: silent there, the app hears about it
    fake.addToGroup(token, ME, { id: -100123, title: '鱼塘' })
    fake.send(token, ME, { text: '大家好', chat: { id: -100123, type: 'group', title: '鱼塘' } })
    await waitFor(async () => (await api('GET', '/api/channels/telegram?pet=main')).json.groups.some((g: any) => g.title === '鱼塘'), 5000, 'group listed')
    await sleep(600)
    assert.ok(!fake.calls(token).some((c) => Number(c.params.chat_id) === -100123))

    // network down: a plain status, retries without spamming the log; back up: works again
    fake.down()
    await waitFor(async () => /连不上 Telegram/.test((await api('GET', '/api/channels/telegram?pet=main')).json.text), 10_000, 'offline status')
    await sleep(1500)
    fake.up()
    await waitFor(async () => (await api('GET', '/api/channels/telegram?pet=main')).json.state === 'ok', 10_000, 'back online')
    const downLines = allLogs(home).split('\n').filter((l) => /连不上 Telegram/.test(l)).length
    assert.ok(downLines <= 3, `offline logged ${downLines} times`)

    // the proxy field: every request goes through it
    assert.equal(proxy.count, 0)
    assert.equal((await api('PUT', '/api/channels/telegram?pet=main', { config: { proxy: 'not a proxy :::' } })).status, 400)
    assert.equal((await api('PUT', '/api/channels/telegram?pet=main', { config: { proxy: proxy.url } })).status, 200)
    await waitFor(async () => (await api('GET', '/api/channels/telegram?pet=main')).json.state === 'ok' && proxy.count > 0, 10_000, 'via proxy')
    const viaProxy = proxy.count
    fake.send(token, ME, { text: '走代理了吗' })
    await waitFor(() => proxy.count > viaProxy + 2, 10_000, 'more via proxy')

    // two pets, two bots; the same bot can't serve two pets
    const pet2 = (await api('POST', '/api/pets')).json.id
    assert.equal((await api('POST', `/api/onboarding?pet=${pet2}`, { answers: { name: '阿紫', userName: '阿明' } })).status, 200)
    assert.equal((await api('PUT', `/api/channels/telegram?pet=${pet2}`, { config: { token } })).status, 409)
    const token2 = makeToken()
    fake.bot(token2, 'azi_bot')
    assert.equal((await api('PUT', `/api/channels/telegram?pet=${pet2}`, { config: { token: token2 } })).status, 200)
    await waitFor(async () => (await api('GET', `/api/channels/telegram?pet=${pet2}`)).json.state === 'ok', 10_000)
    const code2 = (await api('POST', `/api/channels/telegram/pair?pet=${pet2}`)).json.pairing.code
    fake.send(token2, ME, { text: code2 })
    await waitFor(async () => (await api('GET', `/api/channels/telegram?pet=${pet2}`)).json.owner, 10_000)
    fake.send(token2, ME, { text: '你是谁' })
    await fake.waitCall(token2, 'sendMessage', (c) => /阿紫/.test(c.params.text), 20_000)
    assert.ok(!fake.calls(token, 'sendMessage').some((c) => /阿紫/.test(c.params.text)))
    // (her hello after pairing is a real turn now, so 「你是谁」 may land a moment after the first words with her name)
    await waitFor(async () => (await api('GET', `/api/messages?pet=${pet2}`)).json.some((m: any) => m.via?.channel === 'telegram'), 20_000, 'the Telegram message in the app')

    // secrets: never in an API answer, an event or a log line; the file holding them is private
    for (const p of ['/api/channels?pet=main', `/api/channels?pet=${pet2}`, '/api/settings', '/api/boot']) {
      const body = JSON.stringify((await api('GET', p)).json)
      assert.ok(!body.includes(token) && !body.includes(token2), p)
    }
    assert.ok(!ev.raw.join('').includes(token) && !ev.raw.join('').includes(token.split(':')[1]))
    const logs = allLogs(home)
    assert.ok(logs.length > 0)
    assert.ok(!logs.includes(token.split(':')[1]) && !logs.includes(token2.split(':')[1]), 'token in a log')
    if (process.platform !== 'win32') assert.equal(statSync(join(home, 'channels.json')).mode & 0o077, 0)

    // restart: bindings, owner and offset survive; nothing is answered twice
    ev.stop()
    const userBubbles = (await api('GET', '/api/messages?pet=main')).json.filter((m: any) => m.role === 'user').length
    await s.stop()
    ;({ s, api } = await boot(home, mock.url))
    ev = events(s.url)
    await waitFor(async () => (await api('GET', '/api/channels/telegram?pet=main')).json.state === 'ok', 10_000, 'reconnected after restart')
    info = (await api('GET', '/api/channels/telegram?pet=main')).json
    assert.equal(info.owner.name, '阿明')
    await sleep(800)
    assert.equal((await api('GET', '/api/messages?pet=main')).json.filter((m: any) => m.role === 'user').length, userBubbles, 'old updates not replayed')
    fake.send(token, ME, { text: '重启以后还在吗' })
    await waitFor(async () => (await api('GET', '/api/messages?pet=main')).json.some((m: any) => m.text === '重启以后还在吗'), 10_000)

    // unpair: the owner becomes a stranger again; delete: everything of Telegram for this pet is gone
    assert.equal((await api('DELETE', '/api/channels/telegram/owner?pet=main')).json.owner, null)
    const before = fake.calls(token, 'sendMessage').length
    fake.send(token, ME, { text: '还认识我吗' })
    await fake.waitCall(token, 'sendMessage', (c) => /私人账号/.test(c.params.text) && Number(c.params.chat_id) === ME.id)
    assert.equal(fake.calls(token, 'sendMessage').length, before + 1)
    assert.equal((await api('DELETE', '/api/channels/telegram?pet=main')).json.configured, false)
    assert.ok(!readFileSync(join(home, 'channels.json'), 'utf8').includes(token))
    assert.ok(readFileSync(join(home, 'channels.json'), 'utf8').includes(token2))
  } finally {
    ev.stop()
    await s.stop()
    await fake.close()
    await proxy.close()
    await mock.close()
  }
})

test('Telegram: a wrong token shows a plain status and is not retried in a tight loop', async () => {
  const mock = await startMock({ quiet: true })
  fake = await startFakeTelegram()
  const home = mkdtempSync(join(tmpdir(), 'of-tg2-'))
  const { s, api } = await boot(home, mock.url)
  try {
    await api('PATCH', '/api/settings', { ui: { language: 'zh-CN' } })
    const token = makeToken() // the fake does not know this bot: 401 like the real API
    assert.equal((await api('PUT', '/api/channels/telegram?pet=main', { config: { token } })).status, 200)
    const info = await waitFor(async () => { const j = (await api('GET', '/api/channels/telegram?pet=main')).json; return j.state === 'error' ? j : null }, 10_000)
    assert.match(info.text, /token 不对/)
    // read after a language switch: the status in the page's language now, not the one it had when it happened
    assert.match((await api('GET', '/api/channels/telegram?pet=main&lang=en')).json.text, /^Telegram says this token is wrong/)
    assert.match((await api('GET', '/api/channels/telegram?pet=main&lang=zh-TW')).json.text, /token 不對/)
    const n = fake.requests
    await sleep(1500)
    assert.ok(fake.requests - n <= 4, `retried ${fake.requests - n} times`)
    assert.ok(!allLogs(home).includes(token.split(':')[1]))
    assert.ok(existsSync(join(home, 'channels.json')))
  } finally {
    await s.stop()
    await fake.close()
    await mock.close()
  }
})
