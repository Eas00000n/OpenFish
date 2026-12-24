import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { App, Tool } from '../../src/types.ts'
import type { CoreLlmRequest } from '../../src/core/llm.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { startServer } from '../../src/core/server.ts'
import { createTools } from '../../src/tools/index.ts'
import { createMemory, registerMemoryTools } from '../../src/memory/index.ts'
import { stubLife, stubMemory, stubRegistry, tmpHome } from './helpers.ts'

function setupAgentTest(opts: { approval?: 'ask' | 'auto' } = {}) {
  const home = tmpHome('of-loop-')
  const app = createBaseApp(home, { quiet: true }) as App & ReturnType<typeof createBaseApp>
  app.config.patch({
    human: { debounceMs: 10 },
    provider: { apiKey: 'sk-test-loop' },
    tools: { approval: opts.approval ?? 'auto' },
  })
  app.tools = stubRegistry()
  app.life = stubLife()
  app.memory = stubMemory(app)
  return app
}

test('duplicate identical tool call (echo 1) trips circuit breaker after 2 runs and forces plain-text exit even for rogue provider', async () => {
  const app = setupAgentTest({ approval: 'auto' })
  let runCount = 0
  const cmdTool: Tool = {
    name: 'run_command',
    description: '执行终端命令',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    label: (a) => `运行 ${a.command}`,
    run: async (a) => {
      runCount++
      return { text: `ok: ${a.command}` }
    },
  }
  app.tools.register(cmdTool)

  const seenRequests: CoreLlmRequest[] = []
  let callIdx = 0
  app.llm = {
    ...app.llm,
    hasKey: () => true,
    chat: async (req: CoreLlmRequest) => {
      seenRequests.push(req)
      callIdx++
      // Simulate Gemini looping on the exact same run_command("echo 1"), even ignoring toolChoice: 'none'
      // Vary whitespace/formatting in JSON args to verify canonical normalization.
      const args = callIdx % 2 === 0 ? '{ "command" : "echo 1" }' : '{"command":"echo 1"}'
      return {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: `tc_${callIdx}`, type: 'function', function: { name: 'run_command', arguments: args } }],
        },
        finish: 'tool_calls',
        usage: { prompt: 10, completion: 5, cacheHit: 0, cacheMiss: 10 },
      }
    },
  }

  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  try {
    agent.send({ text: '帮我记一下这件事', images: [] })
    await agent.idle()

    assert.equal(runCount, 2, 'identical tool call must execute at most 2 times')
    // 1st call: runs (1); 2nd call: runs (2); 3rd call: blocked by breaker -> forceNoTools; 4th call: noTools + hard guard stops
    assert.equal(seenRequests.length, 4)
    const lastReq = seenRequests.at(-1)!
    assert.equal(lastReq.tools, undefined, 'final request after breaker trip must omit tools')
    assert.equal(lastReq.toolChoice, 'none')
    assert.equal(agent.ctx.repair(), 0, 'archive history must remain valid without dangling tool_calls')

    const toolRows = app.db.prepare("SELECT text FROM archive WHERE role = 'tool' ORDER BY seq").all() as { text: string }[]
    assert.equal(toolRows.length, 3)
    assert.match(toolRows[2].text, /已停止重复调用相同工具（run_command）/)
  } finally {
    await agent.shutdown()
    app.db.close()
  }
})

test('distinct commands hitting MAX_STEPS are hard-capped and terminate cleanly even if provider ignores toolChoice none', async () => {
  const app = setupAgentTest({ approval: 'auto' })
  const executed: string[] = []
  app.tools.register({
    name: 'run_command',
    description: '执行终端命令',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    label: (a) => `运行 ${a.command}`,
    run: async (a) => {
      executed.push(String(a.command))
      return { text: `ran ${a.command}` }
    },
  })

  const seenRequests: CoreLlmRequest[] = []
  let callIdx = 0
  app.llm = {
    ...app.llm,
    hasKey: () => true,
    chat: async (req: CoreLlmRequest) => {
      seenRequests.push(req)
      callIdx++
      return {
        message: {
          role: 'assistant',
          content: callIdx >= 12 ? '好了，我停下来了' : null,
          tool_calls: [{ id: `tc_${callIdx}`, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: `echo ${callIdx}` }) } }],
        },
        finish: 'tool_calls',
        usage: { prompt: 10, completion: 5, cacheHit: 0, cacheMiss: 10 },
      }
    },
  }

  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  try {
    agent.send({ text: '跑一下测试', images: [] })
    await agent.idle()

    // MAX_STEPS is 12 -> steps 0..10 execute tools (11 executions), step 11 disables tools and hard-guards any tool_calls
    assert.equal(executed.length, 11, 'distinct tool steps must never exceed MAX_STEPS - 1')
    assert.equal(seenRequests.length, 12)
    assert.equal(seenRequests.at(-1)!.tools, undefined, 'MAX_STEPS boundary request must omit tools')
    assert.equal(seenRequests.at(-1)!.toolChoice, 'none')
    assert.equal(agent.ctx.repair(), 0, 'archive history must remain valid after hard cap')

    const petBubbles = agent.history(undefined, 50).filter((m) => m.role === 'pet')
    assert.ok(petBubbles.some((m) => m.text.includes('好了，我停下来了')), 'text accompanying capped tool_calls should still be spoken')
  } finally {
    await agent.shutdown()
    app.db.close()
  }
})

test('denied tool retry is blocked without triggering a second approval prompt', async () => {
  const app = setupAgentTest({ approval: 'ask' })
  let runCount = 0
  app.tools.register({
    name: 'run_command',
    description: '执行终端命令',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    label: (a) => `运行 ${a.command}`,
    approval: (a) => ({ title: '想运行命令', detail: String(a.command), risk: 'outside' }),
    run: async () => {
      runCount++
      return { text: 'ok' }
    },
  })

  let approvalPrompts = 0
  app.bus.on((e) => {
    if (e.type === 'approval') {
      approvalPrompts++
      setTimeout(() => agent.decide(e.approval.id, 'deny'), 5)
    }
  })

  const seenRequests: CoreLlmRequest[] = []
  let callIdx = 0
  app.llm = {
    ...app.llm,
    hasKey: () => true,
    chat: async (req: CoreLlmRequest) => {
      seenRequests.push(req)
      callIdx++
      if (callIdx <= 2) {
        // 1st attempt denied by user; 2nd attempt immediately retries the same tool name with different args
        return {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: `tc_${callIdx}`, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: `echo ${callIdx}` }) } }],
          },
          finish: 'tool_calls',
          usage: { prompt: 10, completion: 5, cacheHit: 0, cacheMiss: 10 },
        }
      }
      return {
        message: { role: 'assistant', content: '好吧，那我就不运行了。' },
        finish: 'stop',
        usage: { prompt: 10, completion: 5, cacheHit: 0, cacheMiss: 10 },
      }
    },
  }

  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  try {
    agent.send({ text: '帮我查一下', images: [] })
    await agent.idle()

    assert.equal(runCount, 0, 'denied tool must never execute')
    assert.equal(approvalPrompts, 1, 'must NOT show a second approval prompt after denial')
    assert.equal(seenRequests.length, 3)
    assert.equal(seenRequests[2].tools, undefined, 'request after denied-retry block must omit tools')
    assert.equal(seenRequests[2].toolChoice, 'none')
    assert.equal(agent.ctx.repair(), 0)

    const toolRows = app.db.prepare("SELECT text FROM archive WHERE role = 'tool' ORDER BY seq").all() as { text: string }[]
    assert.equal(toolRows.length, 2)
    assert.match(toolRows[1].text, /对方已经拒绝了这个操作/)

    const petBubbles = agent.history(undefined, 50).filter((m) => m.role === 'pet')
    assert.ok(petBubbles.some((m) => m.text.includes('好吧，那我就不运行了')))
  } finally {
    await agent.shutdown()
    app.db.close()
  }
})

test('legitimate multi-step turn (remember + read_file + text reply) is unaffected', async () => {
  const home = tmpHome('of-loop-legit-')
  const app = createBaseApp(home, { quiet: true }) as App & ReturnType<typeof createBaseApp>
  app.config.patch({ human: { debounceMs: 10 }, provider: { apiKey: 'sk-test-legit' } })
  app.tools = stubRegistry()
  app.life = stubLife()
  const mem = createMemory(app, { debounceMs: 60 * 60_000 })
  app.memory = mem
  registerMemoryTools(app, mem)

  let readCalls = 0
  app.tools.register({
    name: 'read_file',
    description: '读取文件',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    label: (a) => `读 ${a.path}`,
    run: async (a) => {
      readCalls++
      return { text: `内容来自 ${a.path}` }
    },
  })

  let step = 0
  const script = [
    {
      content: null,
      tool_calls: [{ id: 'tc1', type: 'function' as const, function: { name: 'remember', arguments: JSON.stringify({ text: 'TA喜欢喝乌龙茶', kind: 'preference' }) } }],
    },
    {
      content: null,
      tool_calls: [{ id: 'tc2', type: 'function' as const, function: { name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt' }) } }],
    },
    { content: '记下来啦，文件也看完了！' },
  ]
  app.llm = {
    ...app.llm,
    hasKey: () => true,
    chat: async () => {
      const next = script[step++] ?? { content: 'ok' }
      return {
        message: { role: 'assistant', content: next.content, ...(next.tool_calls ? { tool_calls: next.tool_calls } : {}) },
        finish: next.tool_calls ? 'tool_calls' : 'stop',
        usage: { prompt: 10, completion: 5, cacheHit: 0, cacheMiss: 10 },
      }
    },
  }

  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  try {
    agent.send({ text: '记住我喜欢喝乌龙茶，顺便帮我看看 notes.txt', images: [] })
    await agent.idle()

    assert.equal(step, 3)
    assert.equal(readCalls, 1)
    assert.ok(mem.store.all().some((m) => m.text.includes('乌龙茶')))
    const petBubbles = agent.history(undefined, 50).filter((m) => m.role === 'pet')
    assert.ok(petBubbles.some((m) => m.text.includes('记下来啦，文件也看完了')))
    assert.equal(agent.ctx.repair(), 0)
  } finally {
    await agent.shutdown()
    mem.close()
    app.db.close()
  }
})

test('PATCH /api/settings with tools.disabled persists cleanly, validates input, and removes run_command from tool defs', async () => {
  const home = mkdtempSync(join(tmpdir(), 'of-disabled-'))
  const ws = mkdtempSync(join(tmpdir(), 'of-disabled-ws-'))
  const app = createBaseApp(home, { quiet: true }) as App & ReturnType<typeof createBaseApp>
  app.config.patch({ tools: { workspace: ws } })
  app.tools = createTools(app)
  app.memory = stubMemory(app)
  app.life = stubLife()
  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  const srv = await startServer(app, { port: 0, host: '127.0.0.1' })
  const base = `http://127.0.0.1:${srv.port}`
  const patch = async (body: unknown) => {
    const r = await fetch(base + '/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: r.status, j: await r.json() as any }
  }

  try {
    assert.ok(app.tools.defs().some((d) => d.function.name === 'run_command'), 'run_command enabled by default')

    // Valid patch: trims and deduplicates
    const ok = await patch({ tools: { disabled: ['  run_command  ', 'run_command', ''] } })
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.j.tools.disabled, ['run_command'])
    assert.deepEqual(app.config.get().tools.disabled, ['run_command'])
    assert.equal(app.tools.defs().some((d) => d.function.name === 'run_command'), false, 'run_command removed from defs()')
    assert.equal(app.tools.get('run_command'), undefined, 'run_command removed from get()')

    // Re-enable
    const re = await patch({ tools: { disabled: [] } })
    assert.equal(re.status, 200)
    assert.deepEqual(re.j.tools.disabled, [])
    assert.ok(app.tools.defs().some((d) => d.function.name === 'run_command'), 'run_command restored to defs()')

    // Invalid inputs rejected with 400
    for (const bad of [
      { tools: { disabled: 'run_command' } },
      { tools: { disabled: [123] } },
      { tools: { disabled: ['a'.repeat(81)] } },
      { tools: { disabled: Array.from({ length: 51 }, (_, i) => `t${i}`) } },
    ]) {
      const r = await patch(bad)
      assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(bad)}`)
    }
  } finally {
    await agent.shutdown()
    await srv.close()
    app.db.close()
  }
})
