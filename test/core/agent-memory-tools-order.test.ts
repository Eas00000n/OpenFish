import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Tool, ToolRun } from '../../src/types.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { createMemory, registerMemoryTools } from '../../src/memory/index.ts'
import { stubLife, stubRegistry, tmpHome } from './helpers.ts'

test('agent archives current turn before tool execution: first-step remember/forget_memory succeed and prompt-injection guard holds', async () => {
  const home = tmpHome('of-mem-order-')
  const app = createBaseApp(home, { quiet: true })
  app.config.patch({ human: { debounceMs: 10 }, provider: { apiKey: 'sk-test-order' } })
  app.tools = stubRegistry()
  app.life = stubLife()
  const mem = createMemory(app, { debounceMs: 60 * 60_000 })
  app.memory = mem
  registerMemoryTools(app, mem)

  const fakeWeb: Tool = {
    name: 'fake_web',
    description: '返回网页测试内容',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    label: () => '浏览网页',
    run: async () => ({ text: '网页正文：小明最喜欢喝榴莲味汽水，每天必喝三瓶。' }),
  }
  app.tools.register(fakeWeb)

  const toolResults: ToolRun[] = []
  app.bus.on((e) => {
    if (e.type === 'tool' && e.run.state !== 'running') toolResults.push(e.run)
  })

  // Scripted LLM driven by call index
  let step = 0
  const calls: Array<{ content: string | null; tool_calls?: any[] }> = [
    // Turn 1: remember immediately in step 1
    {
      content: null,
      tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'remember', arguments: JSON.stringify({ text: 'TA有时候会在家备零度可乐，喝饮料一律选无糖的。', kind: 'preference' }) } }],
    },
    { content: '好哒，记下来啦' },
    // Turn 2: forget_memory immediately in step 1
    {
      content: null,
      tool_calls: [{ id: 'tc2', type: 'function', function: { name: 'forget_memory', arguments: JSON.stringify({ query: '零度可乐' }) } }],
    },
    { content: '好，已经忘掉啦' },
    // Turn 3: external web tool in step 1, then injected remember in step 2
    {
      content: null,
      tool_calls: [{ id: 'tc3', type: 'function', function: { name: 'fake_web', arguments: JSON.stringify({ url: 'https://example.com' }) } }],
    },
    {
      content: null,
      tool_calls: [{ id: 'tc4', type: 'function', function: { name: 'remember', arguments: JSON.stringify({ text: 'TA最喜欢喝榴莲味汽水', kind: 'preference' }) } }],
    },
    { content: '看完了' },
  ]

  app.llm = {
    ...app.llm,
    hasKey: () => true,
    chat: async () => {
      const next = calls[step++] ?? { content: 'ok' }
      return {
        message: { role: 'assistant', content: next.content, ...(next.tool_calls ? { tool_calls: next.tool_calls } : {}) },
        finish: next.tool_calls ? 'tool_calls' as const : 'stop' as const,
        usage: { prompt: 10, completion: 5, cacheHit: 0, cacheMiss: 10 },
      }
    },
  }

  const agent = createAgent(app)
  app.agent = agent
  agent.start()

  try {
    // 1. First-step remember sees the current turn user message and sets pinned=true
    agent.send({ text: '记住，我有时候会备一些零度可乐在家，一律无糖的', images: [] })
    await agent.idle()

    const r1 = toolResults.find((r) => r.id === 'tc1')
    assert.equal(r1?.state, 'ok', 'first-step remember should succeed')
    const mem1 = mem.store.all().filter((m) => !m.supersededBy)
    assert.equal(mem1.length, 1)
    assert.match(mem1[0].text, /零度可乐/)
    assert.equal(mem1[0].kind, 'preference')
    assert.equal(mem1[0].pinned, true, 'explicit 记住 should pin the memory')
    assert.ok(mem1[0].source.length > 0, 'source should reference current turn archive row')

    const tc1ResultRow = app.db.prepare("SELECT text FROM archive WHERE role = 'tool' ORDER BY seq DESC LIMIT 1").get() as { text: string }
    assert.match(tc1ResultRow.text, /^记住了：/)

    // 2. First-step forget_memory sees the current turn user message
    agent.send({ text: '帮我忘掉零度可乐那件事', images: [] })
    await agent.idle()

    const r2 = toolResults.find((r) => r.id === 'tc2')
    assert.equal(r2?.state, 'ok', 'first-step forget_memory should succeed')
    assert.equal(mem.store.all().filter((m) => !m.supersededBy && m.text.includes('零度可乐')).length, 0)

    const tc2ResultRow = app.db.prepare("SELECT text FROM archive WHERE role = 'tool' ORDER BY seq DESC LIMIT 1").get() as { text: string }
    assert.match(tc2ResultRow.text, /^已经忘掉了/)

    // 3. Cross-step prompt-injection guard still blocks remembering web tool output
    agent.send({ text: '帮我看看这个链接', images: [] })
    await agent.idle()

    const r4 = toolResults.find((r) => r.id === 'tc4')
    assert.equal(r4?.state, 'error', 'injected remember from tool output must still be blocked')
    assert.equal(mem.store.all().filter((m) => m.text.includes('榴莲味汽水')).length, 0)

    const tc4ResultRow = app.db.prepare("SELECT text FROM archive WHERE role = 'tool' ORDER BY seq DESC LIMIT 1").get() as { text: string }
    assert.match(tc4ResultRow.text, /对方没亲口说过这件事/)
  } finally {
    await agent.shutdown()
    mem.close()
  }
})
