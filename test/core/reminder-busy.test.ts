// A reminder that comes due while she is in the middle of an answer is said right after it — it used to be marked
// done without ever being said (proactive() does nothing while she is busy).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMock } from '../mock-llm.ts'
import { startOpenFish } from '../../src/main.ts'
import { tick } from '../../src/tools/reminders.ts'
import type { CoreAgent } from '../../src/core/agent.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('a reminder due during a turn is said after that turn, not dropped', async () => {
  const mock = await startMock({ quiet: true })
  const home = mkdtempSync(join(tmpdir(), 'of-rem-busy-'))
  const s = await startOpenFish({ home, port: 0, quiet: true })
  try {
    const api = (m: string, p: string, b?: unknown) => fetch(s.url + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })
    await api('PATCH', '/api/settings', { provider: { baseUrl: mock.url, apiKey: 'test' }, human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 } })
    await api('POST', '/api/onboarding?pet=main', { answers: { name: '小蓝', userName: '阿明' } })
    const agent = s.app.agent as CoreAgent
    await agent.idle()
    const sent = await api('POST', '/api/messages', { text: '[mock:slow] 你在干嘛' })
    assert.ok(sent.ok, await sent.text())
    await sleep(800) // her answer is being written (the mock takes 3 s)
    assert.deepEqual(await s.app.agent.proactive('（测试）随便说一句'), [], 'she is busy: a plain proactive message does nothing')
    s.app.db.prepare('insert into reminders(id, due, text, created) values(?,?,?,?)').run('r_busy', Date.now() - 1000, '吃药', Date.now() - 60_000)
    await tick(s.app)
    assert.equal((s.app.db.prepare("select state from reminders where id = 'r_busy'").get() as { state: string }).state, 'done')
    const said = mock.requests.map((r) => JSON.stringify(r.body.messages ?? []))
    const slow = said.findIndex((x) => x.includes('你在干嘛'))
    const rem = said.findIndex((x, i) => i > slow && /【提醒到点】|\[Reminder due\]/.test(x) && x.includes('吃药'))
    assert.ok(slow >= 0 && rem > slow, `the reminder went to the model after her answer (${slow}, ${rem}, ${said.length})`)
    const pet = agent.history(undefined, 50).filter((m) => m.role === 'pet' && m.proactive)
    assert.ok(pet.length > 0, 'and she said it')
  } finally {
    await s.stop()
    await mock.close()
    rmSync(home, { recursive: true, force: true })
  }
})
