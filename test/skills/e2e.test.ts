// Question about herself -> use_skill opens the help -> the answer names the right place in the interface (mock LLM).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMock } from '../mock-llm.ts'
import { bootCore, tmpHome } from '../core/helpers.ts'
import { selfTools } from '../../src/tools/settings.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('「你知道怎么修改你的上下文长度吗」 is looked up, not guessed', async () => {
  const mock = await startMock({ quiet: true })
  const { app, agent } = bootCore(tmpHome('of-skill-e2e-'), mock.url, { ui: { language: 'zh-CN' } })
  try {
    for (const t of selfTools(app)) app.tools.register(t)
    agent.send({ text: '你知道怎么修改你的上下文长度吗', images: [] })
    await sleep(100)
    await agent.idle()
    const calls = mock.requests.flatMap((r) => (r.body.messages as any[]).flatMap((m) => m.tool_calls ?? []))
    assert.ok(calls.some((c) => c.function.name === 'use_skill' && JSON.parse(c.function.arguments).name === 'openfish-help'), 'opened the help')
    const tool = (mock.requests.at(-1)!.body.messages as any[]).filter((m) => m.role === 'tool').at(-1)
    assert.match(String(tool.content), /^\[openfish-help\/context\.md\]/, 'the right page')
    const reply = agent.history().filter((m) => m.role !== 'user').map((m) => m.text).join('\n')
    assert.match(reply, /设置 → 脑容量/, reply)
  } finally {
    await agent.shutdown()
    await mock.close()
  }
})
