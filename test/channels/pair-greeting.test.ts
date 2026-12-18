// After pairing Telegram she says hello there in her own words — also when she had just written to the owner
// (her own proactive messages are spaced 20 minutes apart; the hello used to fall under that rule and only a canned
// line went to Telegram, nothing in the app), and also when she is in the middle of an answer. The hello is kept in
// the history, so the app shows it too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { startMock } from '../mock-llm.ts'
import { startFakeTelegram, type FakeUser } from './fake-telegram.ts'
import type { CoreAgent } from '../../src/core/agent.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ME: FakeUser = { id: 4343, first_name: '阿明' }
const CANNED = '配对好了！以后在这里也能找我聊天～'

test('the hello after pairing: her own words, in the app history and on Telegram, right after a proactive message and mid-answer', async () => {
  const mock = await startMock({ quiet: true })
  const fake = await startFakeTelegram()
  process.env.OPENFISH_TELEGRAM_API = fake.url
  const home = mkdtempSync(join(tmpdir(), 'of-tg-hello-'))
  const { startOpenFish } = await import('../../src/main.ts')
  const s = await startOpenFish({ home, port: 0, quiet: true })
  const api = async (m: string, p: string, b?: unknown) => {
    const r = await fetch(s.url + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined })
    return (await r.json().catch(() => null)) as any
  }
  try {
    await api('PATCH', '/api/settings', { provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' }, human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 } })
    await api('POST', '/api/onboarding?pet=main', { answers: { name: '小蓝', userName: '阿明' } })
    const agent = s.app.agent as CoreAgent
    await agent.idle()
    // she has just written to the owner by herself
    assert.ok((await agent.proactive('（测试）随便找阿明说一句')).length > 0)

    for (const [i, busy] of [[0, false], [1, true]] as const) {
      const token = `${200000 + i}:${randomBytes(27).toString('base64url')}`
      fake.bot(token, 'hello_bot_' + i)
      if (i) await api('DELETE', '/api/channels/telegram?pet=main')
      await api('PUT', '/api/channels/telegram?pet=main', { config: { token } })
      for (let k = 0; k < 40 && (await api('GET', '/api/channels/telegram?pet=main')).state !== 'ok'; k++) await sleep(250)
      const code = (await api('POST', '/api/channels/telegram/pair?pet=main')).pairing.code
      const n = agent.history(undefined, 200).length
      if (busy) { await api('POST', '/api/messages', { text: '[mock:slow] 你在干嘛' }); await sleep(600) }
      fake.send(token, ME, { text: `/start ${code}` })
      let hello: ReturnType<CoreAgent['history']> = []
      for (let k = 0; k < 100 && !hello.length; k++) {
        await sleep(200)
        hello = agent.history(undefined, 200).slice(n).filter((m) => m.role === 'pet' && m.proactive)
      }
      assert.ok(hello.length > 0, `${busy ? 'mid-answer' : 'after a proactive message'}: her hello is in the history`)
      const out = await fake.waitCall(token, 'sendMessage', (c) => Number(c.params.chat_id) === ME.id && String(c.params.text).includes(hello[0].text.slice(0, 6)), 10_000)
      assert.ok(out, 'the same words went to Telegram')
      assert.ok(!fake.calls(token, 'sendMessage').some((c) => c.params.text === CANNED), 'her own words, not the canned line')
      // the app gets it like any message of hers
      assert.ok((await api('GET', '/api/messages?limit=50')).some((m: any) => m.id === hello[0].id))
    }
  } finally {
    await s.stop()
    await fake.close()
    await mock.close()
    rmSync(home, { recursive: true, force: true })
  }
})
