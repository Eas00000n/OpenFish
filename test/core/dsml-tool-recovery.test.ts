import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import type { App } from '../../src/types.ts'
import type { CoreLlmRequest } from '../../src/core/llm.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent } from '../../src/core/agent.ts'
import { DSML_TAG_RE, extractLeakedToolCalls, hasLeakedToolMarkup, stripLeakedToolMarkup } from '../../src/core/llm.ts'
import { shape } from '../../src/life/shape.ts'
import { rng } from '../../src/life/util.ts'
import { stubLife, stubMemory, stubRegistry, tmpHome } from './helpers.ts'

function setupAgentTest() {
  const home = tmpHome('of-dsml-')
  const app = createBaseApp(home, { quiet: true }) as App & ReturnType<typeof createBaseApp>
  app.config.patch({
    human: { debounceMs: 10 },
    provider: { apiKey: 'sk-test-dsml' },
    tools: { approval: 'auto' },
  })
  app.tools = stubRegistry()
  app.life = stubLife()
  app.memory = stubMemory(app)
  return app
}

async function startCustomOpenAiMock(responses: Array<(body: any) => any>) {
  let idx = 0
  const seenBodies: any[] = []
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      seenBodies.push(body)
      const fn = responses[Math.min(idx++, responses.length - 1)]
      const payload = fn(body)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    })
  })
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const addr = srv.address() as { port: number }
  return {
    url: `http://127.0.0.1:${addr.port}/v1`,
    seenBodies,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  }
}

test('extractLeakedToolCalls parses full-width DSML write_file with multiline Python script and typed string="false" params', () => {
  const script = [
    'import math',
    '',
    'def area(r: float) -> float:',
    '    """Compute circle area."""',
    '    return math.pi * r * r',
    '',
    'if __name__ == "__main__":',
    '    print(f"area={area(3):.2f}")',
  ].join('\n')

  const raw = [
    '我先帮你把脚本写好：',
    '<｜DSML｜function_calls>',
    '<｜DSML｜invoke name="write_file">',
    '<｜DSML｜parameter name="path" string="true">calc.py</｜DSML｜parameter>',
    `<｜DSML｜parameter name="content" string="true">${script}</｜DSML｜parameter>`,
    '<｜DSML｜parameter name="line" string="false">42</｜DSML｜parameter>',
    '<｜DSML｜parameter name="overwrite" string="false">true</｜DSML｜parameter>',
    '<｜DSML｜parameter name="tags" string="false">["math","demo"]</｜DSML｜parameter>',
    '</｜DSML｜invoke>',
    '</｜DSML｜function_calls>',
  ].join('\n')

  assert.equal(DSML_TAG_RE.test(raw), true)
  assert.equal(hasLeakedToolMarkup(raw), true)

  const { calls, text } = extractLeakedToolCalls(raw)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].id, 'dsml_call_0')
  assert.equal(calls[0].function.name, 'write_file')
  const parsed = JSON.parse(calls[0].function.arguments)
  assert.deepEqual(parsed, {
    path: 'calc.py',
    content: script,
    line: 42,
    overwrite: true,
    tags: ['math', 'demo'],
  })
  assert.equal(text, '我先帮你把脚本写好：')
  assert.equal(hasLeakedToolMarkup(text), false)
})

test('half-width DSML with space (<||DSML|| invoke name="run_command">) is recovered and executed end-to-end through createAgent', async () => {
  const mock = await startCustomOpenAiMock([
    () => ({
      choices: [{
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: [
            '<||DSML||function_calls>',
            '<||DSML|| invoke name="run_command">',
            '<||DSML||parameter name="command" string="true">echo hi</||DSML||parameter>',
            '</||DSML||invoke>',
            '</||DSML||function_calls>',
          ].join('\n'),
        },
      }],
      usage: { prompt_tokens: 20, completion_tokens: 15 },
    }),
    () => ({
      choices: [{
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: '命令跑完啦，输出是 hi！',
        },
      }],
      usage: { prompt_tokens: 30, completion_tokens: 10 },
    }),
  ])

  const app = setupAgentTest()
  app.config.patch({ provider: { id: 'deepseek', baseUrl: mock.url, apiKey: 'sk-test', model: 'deepseek-chat' } })

  const ran: string[] = []
  app.tools.register({
    name: 'run_command',
    description: '执行终端命令',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    label: (a) => `运行 ${a.command}`,
    run: async (a) => {
      ran.push(String(a.command))
      return { text: 'hi' }
    },
  })

  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  try {
    agent.send({ text: '帮我跑一下 echo hi', images: [] })
    await agent.idle()

    assert.deepEqual(ran, ['echo hi'], 'recovered DSML tool call must execute')
    assert.equal(mock.seenBodies.length, 2, 'should make follow-up LLM call after executing recovered tool')

    const petBubbles = agent.history(undefined, 50).filter((m) => m.role === 'pet')
    assert.ok(petBubbles.some((m) => m.text.includes('命令跑完啦，输出是 hi')))
    for (const b of petBubbles) {
      assert.equal(b.text.includes('DSML'), false, `raw DSML leaked to bubble: ${b.text}`)
    }
    assert.equal(agent.ctx.repair(), 0)
  } finally {
    await agent.shutdown()
    await mock.close()
    app.db.close()
  }
})

test('multiple DSML invokes in one block preserve preamble text and generate sequential call IDs', () => {
  const raw = [
    '好，我同时查一下这两个文件。',
    '<||DSML||function_calls>',
    '<||DSML||invoke name="read_file">',
    '<||DSML||parameter name="path" string="true">a.ts</||DSML||parameter>',
    '</||DSML||invoke>',
    '<||DSML|| invoke name=\'read_file\'>',
    '<||DSML||parameter name=\'path\' string=\'true\'>b.ts</||DSML||parameter>',
    '</||DSML||invoke>',
    '</||DSML||function_calls>',
  ].join('\n')

  const { calls, text } = extractLeakedToolCalls(raw)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map((c) => c.id), ['dsml_call_0', 'dsml_call_1'])
  assert.deepEqual(calls.map((c) => JSON.parse(c.function.arguments)), [{ path: 'a.ts' }, { path: 'b.ts' }])
  assert.equal(text, '好，我同时查一下这两个文件。')
})

test('truncated/unparseable DSML triggers 1 automatic retry in createAgent and emits clean retried reply', async () => {
  const app = setupAgentTest()
  const truncated = '<||DSML||function_calls>\n<||DSML|| invoke name="write_file">\n<||DSML||parameter name="content">unclosed...'
  assert.equal(extractLeakedToolCalls(truncated).calls.length, 0)
  assert.equal(hasLeakedToolMarkup(truncated), true)

  const seenRequests: CoreLlmRequest[] = []
  let calls = 0
  app.llm = {
    ...app.llm,
    hasKey: () => true,
    chat: async (req: CoreLlmRequest) => {
      seenRequests.push(req)
      calls++
      if (calls === 1) {
        return {
          message: { role: 'assistant', content: truncated },
          finish: 'length',
          usage: { prompt: 10, completion: 10, cacheHit: 0, cacheMiss: 10 },
        }
      }
      return {
        message: { role: 'assistant', content: '不好意思刚才卡了一下，现在帮你整理好了！' },
        finish: 'stop',
        usage: { prompt: 20, completion: 12, cacheHit: 0, cacheMiss: 20 },
      }
    },
  }

  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  try {
    agent.send({ text: '帮我写个脚本', images: [] })
    await agent.idle()

    assert.equal(calls, 2, 'must retry exactly once on unparseable DSML')
    const secondMsgs = seenRequests[1].messages
    const lastUser = secondMsgs.at(-1)
    assert.equal(lastUser?.role, 'user')
    assert.match(String(lastUser?.content), /DSML/)

    const petBubbles = agent.history(undefined, 50).filter((m) => m.role === 'pet')
    assert.equal(petBubbles.length, 1)
    assert.match(petBubbles[0].text, /现在帮你整理好了/)
    assert.equal(petBubbles.some((b) => b.text.includes('DSML')), false)
    assert.equal(agent.ctx.repair(), 0)
  } finally {
    await agent.shutdown()
    app.db.close()
  }
})

test('if model still outputs unparseable DSML after retry, agent strips it cleanly with zero leaked tags', async () => {
  const app = setupAgentTest()
  let calls = 0
  app.llm = {
    ...app.llm,
    hasKey: () => true,
    chat: async () => {
      calls++
      if (calls === 1) {
        return {
          message: { role: 'assistant', content: '<||DSML||function_calls>\n<||DSML||invoke name="write_file">\n<||DSML||parameter name="content">half' },
          finish: 'length',
          usage: { prompt: 10, completion: 10, cacheHit: 0, cacheMiss: 10 },
        }
      }
      if (calls === 2) {
        return {
          message: { role: 'assistant', content: '前面这段是正常回复。\n<||DSML||invoke name="broken">\n<||DSML||parameter name="x">unclosed' },
          finish: 'stop',
          usage: { prompt: 10, completion: 10, cacheHit: 0, cacheMiss: 10 },
        }
      }
      // Second turn: both attempts return ONLY unparseable DSML -> empty after strip -> no broken bubble
      return {
        message: { role: 'assistant', content: '<｜DSML｜function_calls>\n<｜DSML｜invoke name="broken">truncated' },
        finish: 'length',
        usage: { prompt: 10, completion: 10, cacheHit: 0, cacheMiss: 10 },
      }
    },
  }

  const agent = createAgent(app)
  app.agent = agent
  agent.start()
  try {
    agent.send({ text: '第一次', images: [] })
    await agent.idle()

    assert.equal(calls, 2)
    let petBubbles = agent.history(undefined, 50).filter((m) => m.role === 'pet')
    assert.equal(petBubbles.length, 1)
    assert.equal(petBubbles[0].text, '前面这段是正常回复。')
    assert.equal(petBubbles[0].text.includes('DSML'), false)

    // Turn 2: pure unparseable DSML even after retry -> stripped to empty, no empty bubble emitted
    agent.send({ text: '第二次', images: [] })
    await agent.idle()

    assert.equal(calls, 4)
    petBubbles = agent.history(undefined, 50).filter((m) => m.role === 'pet')
    assert.equal(petBubbles.length, 1, 'empty stripped DSML must not emit a broken empty bubble')
    assert.equal(agent.ctx.repair(), 0)
  } finally {
    await agent.shutdown()
    app.db.close()
  }
})

test('DSML inside backticks or fenced code blocks is NOT treated as tool markup and NOT stripped by shape()', () => {
  const fenced = 'DeepSeek 有时会把工具调用漏成这样：\n```\n<||DSML||invoke name="run_command">\n<||DSML||parameter name="command">echo hi</||DSML||parameter>\n</||DSML||invoke>\n```\n这就是 issue #46。'
  const inline = '别直接输出 `<||DSML||invoke>` 标签就行。'

  assert.equal(hasLeakedToolMarkup(fenced), false)
  assert.equal(hasLeakedToolMarkup(inline), false)
  assert.deepEqual(extractLeakedToolCalls(fenced).calls, [])
  assert.deepEqual(extractLeakedToolCalls(inline).calls, [])
  assert.equal(stripLeakedToolMarkup(fenced), fenced)
  assert.equal(stripLeakedToolMarkup(inline), inline)

  const opts = { typingSpeed: 9, rand: rng(1), serious: false, drowsy: false }
  const shapedFenced = shape(fenced, opts).bubbles.map((b) => b.text).join('\n')
  assert.ok(shapedFenced.includes('<||DSML||invoke name="run_command">'), 'fenced code block DSML must survive shape()')

  const shapedInline = shape(inline, opts).bubbles.map((b) => b.text).join('\n')
  assert.ok(shapedInline.includes('`<||DSML||invoke>`'), 'inline code DSML must survive shape()')

  // Meanwhile, raw leaked DSML outside code IS stripped by shape() as defense-in-depth
  const rawLeak = '马上好<||DSML||function_calls><||DSML||invoke name="x"></||DSML||invoke></||DSML||function_calls>'
  const shapedRaw = shape(rawLeak, opts).bubbles.map((b) => b.text)
  assert.deepEqual(shapedRaw, ['马上好'])
})
