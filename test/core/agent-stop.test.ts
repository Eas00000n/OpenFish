import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMock } from '../mock-llm.ts'
import { bootCore, tmpHome } from './helpers.ts'
import { createAgent } from '../../src/core/agent.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('stop right after sending: no reply, the message stays in the chat and reaches the model next time', async () => {
  const mock = await startMock({ quiet: true })
  const { app, agent } = bootCore(tmpHome(), mock.url, { human: { debounceMs: 800 } })
  try {
    const m = agent.send({ text: '帮我查一下明天的天气', images: [] })
    await sleep(100) // still in the debounce
    agent.stop()
    await sleep(1200)
    await agent.idle()
    assert.equal(mock.requests.length, 0, 'no model call after stop')
    const hist = agent.history()
    assert.deepEqual(hist.map((x) => x.role), ['user'])
    assert.equal(hist[0].id, m.id)
    const rows = app.db.prepare('SELECT role, text, hidden FROM archive ORDER BY seq').all() as any[]
    assert.deepEqual(rows.map((r) => [r.role, r.hidden]), [['user', 0], ['assistant', 1]])
    // after a restart it is not answered either
    await agent.shutdown()
    const again = createAgent(app)
    app.agent = again
    again.start()
    await sleep(300)
    await again.idle()
    assert.equal(mock.requests.length, 0)
    // the next message is answered, and the model sees the stopped one before it
    app.config.patch({ human: { debounceMs: 30 } })
    again.send({ text: '算了，你好', images: [] })
    await sleep(100)
    await again.idle()
    assert.equal(mock.requests.length, 1)
    const sent = JSON.stringify(mock.requests[0].body.messages)
    assert.ok(sent.includes('帮我查一下明天的天气') && sent.indexOf('帮我查一下明天的天气') < sent.indexOf('算了，你好'))
    await again.shutdown()
  } finally {
    await mock.close()
  }
})

test('stop while she answers also drops what was sent meanwhile', async () => {
  const mock = await startMock({ quiet: true, delayMs: 400 })
  const { agent } = bootCore(tmpHome(), mock.url)
  try {
    agent.send({ text: '讲个故事', images: [] })
    await sleep(150) // the first turn is thinking
    agent.send({ text: '要长一点的', images: [] })
    agent.stop()
    await sleep(800)
    await agent.idle()
    assert.ok(mock.requests.length <= 1, 'the second message started no new turn')
    assert.ok(!agent.history().some((m) => m.role === 'pet'))
  } finally {
    await agent.shutdown()
    await mock.close()
  }
})

test('an approval still open when the program closes is stored as interrupted, not as a refusal', async () => {
  const mock = await startMock({ quiet: true })
  const { app, agent } = bootCore(tmpHome(), mock.url)
  try {
    const asked = new Promise<void>((ok) => app.bus.on((e) => e.type === 'approval' && ok()))
    agent.send({ text: '[mock:tool:danger] 做吧', images: [] })
    await asked
    await agent.shutdown()
    const tool = app.db.prepare("SELECT llm_json FROM archive WHERE role = 'tool'").get() as any
    const content = JSON.parse(tool.llm_json).content as string
    assert.match(content, /程序就关掉了/)
    assert.doesNotMatch(content, /没有同意/)
  } finally {
    await mock.close()
  }
})
