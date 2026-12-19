import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBaseApp } from '../../src/core/app.ts'
import { cleanPetProvider, createConfig, maskedConfig, withPetProvider } from '../../src/core/config.ts'
import { headersFor, LlmError, mergePresetHeaders, resolveTarget, type CoreLlm } from '../../src/core/llm.ts'
import { kvGet } from '../../src/core/db.ts'
import { flavorOf, keySlot, presetOf } from '../../src/core/providers.ts'
import { updateSettings } from '../../src/core/settings.ts'
import { createTools, handleMcpApi, mcpToolName } from '../../src/tools/index.ts'
import type { App } from '../../src/types.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'of-issue1-'))

test('1. StepFun built-in presets & improved 402 balance error message', () => {
  const sf = presetOf('stepfun')
  const sfPlan = presetOf('stepfun-plan')
  assert.ok(sf && sfPlan)
  assert.equal(sf.baseUrl, 'https://api.stepfun.com/v1')
  assert.equal(sfPlan.baseUrl, 'https://api.stepfun.com/step_plan/v1')
  assert.equal(sf.models[0].id, 'step-5')
  assert.equal(sfPlan.models[0].id, 'step-5')
  assert.notEqual(keySlot('stepfun', sf.baseUrl), keySlot('stepfun-plan', sfPlan.baseUrl))
  assert.equal(flavorOf('stepfun').api, 'openai')
  assert.equal(flavorOf('stepfun-plan').api, 'openai')

  const err = new LlmError('balance', 'insufficient balance', 402)
  assert.match(err.message, /Step Plan/)
})

test('2. Custom HTTP headers: sanitization, {{uuid}} expansion, masking, and LLM calls', async () => {
  const fl = flavorOf('openai')
  const h1 = headersFor(fl, 'sk-123', {
    'content-type': 'text/plain',
    'x-opencode-session': 'ses_{{uuid}}',
    'X-Static': 'hello',
  })
  assert.equal(h1['content-type'], 'application/json')
  assert.equal(h1['X-Static'], 'hello')
  assert.match(h1['x-opencode-session'], /^ses_[0-9a-f-]{36}$/)
  const h2 = headersFor(fl, 'sk-123', { 'x-opencode-session': 'ses_{{uuid}}' })
  assert.notEqual(h1['x-opencode-session'], h2['x-opencode-session'])

  const store = createConfig(tmp())
  store.patch({
    provider: {
      headers: {
        'x-opencode-session': 'ses_fixed_123',
        'x-secret-token': 'supersecretvalue1234',
      },
    },
  })
  const masked = maskedConfig(store.get())
  assert.equal(masked.provider.headers?.['x-opencode-session'], 'ses_fixed_123')
  assert.ok(masked.provider.headers?.['x-secret-token']?.includes('•'))
  assert.ok(!masked.provider.headers?.['x-secret-token']?.includes('supersecret'))

  // Never leak stored secret headers to a foreign host in resolveTarget
  const tgSame = resolveTarget(store.get().provider, {
    providerId: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    headers: masked.provider.headers,
  })
  assert.equal(tgSame.headers?.['x-secret-token'], 'supersecretvalue1234')
  const tgForeign = resolveTarget(store.get().provider, {
    providerId: 'custom',
    baseUrl: 'https://evil.example.com/v1',
    headers: masked.provider.headers,
  })
  assert.equal(tgForeign.headers?.['x-secret-token'], undefined)
})

test('3. Multi-provider profiles: activeProfile, utilityProfile, PetProvider.profileId, and ja lang', async () => {
  const home = tmp()
  const app = createBaseApp(home, { quiet: true }) as App
  app.tools = createTools(app)

  await updateSettings(app, {
    ui: { language: 'ja' },
    provider: {
      profiles: [
        {
          id: 'main-gw',
          name: 'Main Gateway',
          providerId: 'custom',
          baseUrl: 'https://main-gw.example.com/v1',
          apiKey: 'sk-main-secret-1111',
          headers: { 'x-opencode-session': 'main-ses', 'x-gw-key': 'gw-secret-key-9999' },
        },
        {
          id: 'bg-step',
          name: 'Step Plan Utility',
          providerId: 'stepfun-plan',
          baseUrl: 'https://api.stepfun.com/step_plan/v1',
          apiKey: 'sk-step-secret-2222',
          headers: { 'x-bg': 'yes' },
        },
      ],
      activeProfile: 'main-gw',
      model: 'custom-chat-v1',
      utilityProfile: 'bg-step',
      utilityModel: 'step-3',
    },
  })

  const cfg = app.config.get()
  assert.equal(cfg.ui.language, 'ja')
  const mc = maskedConfig(cfg)
  assert.ok(mc.provider.profiles?.[0].apiKey.includes('•'))
  assert.equal(mc.provider.profiles?.[0].headers?.['x-opencode-session'], 'main-ses')
  assert.ok(mc.provider.profiles?.[0].headers?.['x-gw-key']?.includes('•'))

  // PetProvider resolution from profileId
  const petProv = cleanPetProvider({ id: 'stepfun-plan', profileId: 'bg-step', model: 'step-5', thinking: 'high' })
  assert.ok(petProv)
  assert.equal(petProv.profileId, 'bg-step')
  const petCfg = withPetProvider(cfg, petProv)
  assert.equal(petCfg.provider.baseUrl, 'https://api.stepfun.com/step_plan/v1')
  assert.equal(petCfg.provider.apiKey, 'sk-step-secret-2222')
  assert.equal(petCfg.provider.headers?.['x-bg'], 'yes')
  assert.equal(petCfg.provider.model, 'step-5')

  // Verify LLM routes chat to activeProfile and background utility to utilityProfile
  const seenCalls: { url: string; headers: Record<string, string>; body: any }[] = []
  const origFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>))
    const body = init?.body ? JSON.parse(String(init.body)) : null
    seenCalls.push({ url, headers, body })
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
  try {
    const llm = app.llm as CoreLlm
    await llm.chat({ purpose: 'chat', messages: [{ role: 'user', content: 'hi' }] })
    await llm.chat({ purpose: 'memory.extract', model: 'step-3', messages: [{ role: 'user', content: 'extract' }] })
    assert.equal(seenCalls.length, 2)
    assert.equal(seenCalls[0].url, 'https://main-gw.example.com/v1/chat/completions')
    assert.equal(seenCalls[0].headers.authorization, 'Bearer sk-main-secret-1111')
    assert.equal(seenCalls[0].headers['x-opencode-session'], 'main-ses')
    assert.equal(seenCalls[0].headers['x-gw-key'], 'gw-secret-key-9999')
    assert.equal(seenCalls[0].body.model, 'custom-chat-v1')

    assert.equal(seenCalls[1].url, 'https://api.stepfun.com/step_plan/v1/chat/completions')
    assert.equal(seenCalls[1].headers.authorization, 'Bearer sk-step-secret-2222')
    assert.equal(seenCalls[1].headers['x-bg'], 'yes')
    assert.equal(seenCalls[1].body.model, 'step-3')
  } finally {
    globalThis.fetch = origFetch
    app.tools.stop?.()
    app.db.close()
  }
})

test('4. MCP servers: stdio & Streamable HTTP (SSE + Mcp-Session-Id), tool registration, approval card, handleMcpApi', async () => {
  const home = tmp()
  const app = createBaseApp(home, { quiet: true }) as App
  app.config.patch({ tools: { workspace: tmp(), approval: 'ask' } })
  app.tools = createTools(app)

  // Tiny inline Node stdio MCP server
  const stdioScript = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const m = JSON.parse(line);
      if (m.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'demo-stdio', version: '1.0' } } }) + '\\n');
      } else if (m.method === 'tools/list') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'add.nums', description: 'Add two numbers', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } } }] } }) + '\\n');
      } else if (m.method === 'tools/call') {
        const sum = Number(m.params.arguments.a || 0) + Number(m.params.arguments.b || 0);
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'sum=' + sum + ';env=' + (process.env.DEMO_FLAG || '') }] } }) + '\\n');
      }
    });
  `

  // Mock Streamable HTTP MCP server over fetch (returns SSE frames + Mcp-Session-Id)
  const httpSessions: (string | null)[] = []
  const origFetch = globalThis.fetch
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const hdrs = new Headers(init?.headers)
    assert.match(hdrs.get('accept') ?? '', /text\/event-stream/)
    httpSessions.push(hdrs.get('mcp-session-id'))
    const msg = JSON.parse(String(init?.body ?? '{}'))
    if (msg.method === 'initialize') {
      const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'demo-http', version: '1.0' } } })}\n\n`
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-abc-99' } })
    }
    if (msg.method === 'notifications/initialized') {
      return new Response('', { status: 202 })
    }
    if (msg.method === 'tools/list') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping_remote', description: 'Remote ping', inputSchema: { type: 'object', properties: { msg: { type: 'string' } } } }] } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (msg.method === 'tools/call') {
      const sse = `event: notification\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `pong:${msg.params.arguments.msg}:${hdrs.get('x-custom')}` }] } })}\n\n`
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  try {
    // Test via handleMcpApi
    const testStdio = (await handleMcpApi(app, {
      method: 'POST',
      seg: ['test'],
      body: { id: 'calc', name: 'Calc', transport: 'stdio', command: process.execPath, args: ['-e', stdioScript], env: { DEMO_FLAG: 'ok' } },
    })) as any
    assert.equal(testStdio.ok, true)
    assert.equal(testStdio.tools.length, 1)

    // Add both stdio and http servers via handleMcpApi
    await handleMcpApi(app, {
      method: 'POST',
      seg: [],
      body: { id: 'calc', name: 'Calc', transport: 'stdio', command: process.execPath, args: ['-e', stdioScript], env: { DEMO_FLAG: 'yes', API_SECRET: 'topsecret1234' }, enabled: true },
    })
    const added = (await handleMcpApi(app, {
      method: 'POST',
      seg: [],
      body: { id: 'remote', name: 'Remote', transport: 'http', url: 'https://mcp.example.com/mcp', headers: { 'x-custom': 'hi', Authorization: 'Bearer secret-http-tok' }, enabled: true },
    })) as any
    assert.equal(added.servers.length, 2)
    assert.equal(added.servers[0].state, 'ok')
    assert.equal(added.servers[1].state, 'ok')
    // Secrets masked in status response
    assert.ok(added.servers[0].config.env.API_SECRET.includes('•'))
    assert.ok(added.servers[1].config.headers.Authorization.includes('•'))

    // Verify tool names, approval(), and run()
    const stdioToolName = mcpToolName('calc', 'add.nums')
    assert.equal(stdioToolName, 'mcp__calc__add_nums')
    const tStdio = app.tools.get(stdioToolName)
    const tHttp = app.tools.get('mcp__remote__ping_remote')
    assert.ok(tStdio && tHttp)

    const approval = tStdio.approval!({ a: 3, b: 4 }, app)
    assert.ok(approval)
    assert.equal(approval.risk, 'outside')
    assert.match(approval.title, /MCP/)

    const ctl = new AbortController()
    const r1 = await tStdio.run({ a: 7, b: 8 }, { app, turnId: 't1', signal: ctl.signal })
    assert.equal(r1.text, 'sum=15;env=yes')

    const r2 = await tHttp.run({ msg: 'fish' }, { app, turnId: 't2', signal: ctl.signal })
    assert.equal(r2.text, 'pong:fish:hi')
    // Verify Mcp-Session-Id was persisted after initialize
    assert.equal(httpSessions[0], null)
    assert.ok(httpSessions.slice(1).every((s) => s === 'sess-abc-99'))

    // Delete server unregisters its tools
    await handleMcpApi(app, { method: 'DELETE', seg: ['calc'], body: {} })
    assert.equal(app.tools.get(stdioToolName), undefined)
    assert.ok(app.tools.get('mcp__remote__ping_remote'))
  } finally {
    globalThis.fetch = origFetch
    app.tools.stop?.()
    app.db.close()
  }
})

test('5. OpenCode Go / Command Code / OpenDesign presets, defaultHeaders merge, and stable {{session}} expansion', async () => {
  const og = presetOf('opencode-go')
  const cc = presetOf('command-code')
  const od = presetOf('open-design')
  assert.ok(og && cc && od)
  assert.equal(og.baseUrl, 'https://opencode.ai/zen/go/v1')
  assert.deepEqual(og.defaultHeaders, { 'x-opencode-session': '{{session}}' })
  assert.equal(og.models[0].id, 'deepseek-v4-flash')
  assert.equal(cc.baseUrl, 'https://api.commandcode.ai/provider/v1')
  assert.equal(od.baseUrl, 'https://amr-link.open-design.ai/v1')
  assert.equal(flavorOf('opencode-go').api, 'openai')
  assert.deepEqual(flavorOf('opencode-go').thinking('high', 'deepseek-v4-flash'), { thinking: { type: 'enabled' }, reasoning_effort: 'high' })

  // mergePresetHeaders: defaults applied, user headers override case-insensitively
  assert.deepEqual(mergePresetHeaders('opencode-go'), { 'x-opencode-session': '{{session}}' })
  assert.deepEqual(mergePresetHeaders('opencode-go', { 'X-OpenCode-Session': 'custom-sid', 'X-Extra': '1' }), {
    'X-OpenCode-Session': 'custom-sid',
    'X-Extra': '1',
  })

  // headersFor: {{session}} is stable for a given sessionId, while {{uuid}} changes every call
  const fl = flavorOf('opencode-go')
  const a = headersFor(fl, 'sk-go', { 'x-opencode-session': '{{session}}', 'x-req': '{{uuid}}' }, 'ses_stable_1')
  const b = headersFor(fl, 'sk-go', { 'x-opencode-session': '{{session}}', 'x-req': '{{uuid}}' }, 'ses_stable_1')
  assert.equal(a['x-opencode-session'], 'ses_stable_1')
  assert.equal(b['x-opencode-session'], 'ses_stable_1')
  assert.notEqual(a['x-req'], b['x-req'])

  // End-to-end LLM chat with opencode-go automatically sends persisted stable x-opencode-session
  const home = tmp()
  const app = createBaseApp(home, { quiet: true }) as App
  const seen: Record<string, string>[] = []
  const origFetch = globalThis.fetch
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)))
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
  try {
    await updateSettings(app, {
      provider: { id: 'opencode-go', apiKey: 'sk-go-1234', model: 'deepseek-v4-flash' },
    })
    const llm = app.llm as CoreLlm
    await llm.chat({ purpose: 'chat', messages: [{ role: 'user', content: 'one' }] })
    await llm.chat({ purpose: 'chat', messages: [{ role: 'user', content: 'two' }] })
    assert.equal(seen.length, 2)
    const persisted = kvGet(app.db, 'llm.session_id')
    assert.ok(persisted && persisted.startsWith('ses_'))
    assert.equal(seen[0]['x-opencode-session'], persisted)
    assert.equal(seen[1]['x-opencode-session'], persisted)
  } finally {
    globalThis.fetch = origFetch
    app.db.close()
  }
})

test('6. Computer config & settings: allowAll, browserSound, and maxMinutes 0 (unlimited) .. 1440', async () => {
  const home = tmp()
  const app = createBaseApp(home, { quiet: true }) as App
  try {
    const def = app.config.get()
    assert.equal(def.computer.allowAll, false)
    assert.equal(def.computer.browserSound, false)
    assert.equal(def.computer.maxMinutes, 30)

    const r1 = await updateSettings(app, {
      computer: { allowAll: true, browserSound: true, maxMinutes: 0 },
    })
    assert.equal(r1.next.computer.allowAll, true)
    assert.equal(r1.next.computer.browserSound, true)
    assert.equal(r1.next.computer.maxMinutes, 0)

    const r2 = await updateSettings(app, {
      computer: { maxMinutes: 2000 },
    })
    assert.equal(r2.next.computer.maxMinutes, 1440)
  } finally {
    app.db.close()
  }
})
