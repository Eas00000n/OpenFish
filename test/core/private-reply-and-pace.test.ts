import assert from 'node:assert/strict'
import { request } from 'node:http'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createHub } from '../../src/core/hub.ts'
import { startServer } from '../../src/core/server.ts'
import { defaultConfig, sanitizeConfig } from '../../src/core/config.ts'
import { BROWSE_PACE } from '../../src/activity/session.ts'
import { systemPrompt } from '../../src/activity/prompt.ts'
import { boot as bootActivity, J } from '../activity/helpers.ts'
import { startMock } from '../mock-llm.ts'
import { bootCore, tmpHome } from './helpers.ts'

function httpJson(port: number, method: string, path: string, body?: unknown) {
  return new Promise<{ status: number; json: any }>((ok, fail) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          host: `localhost:${port}`,
          ...(data ? { 'content-type': 'application/json', 'content-length': String(data.length) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          try {
            ok({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null })
          } catch {
            ok({ status: res.statusCode ?? 0, json: text })
          }
        })
      },
    )
    req.on('error', fail)
    req.end(data)
  })
}

test('private chat quote-reply: persists replyTo, ignores unknown id, passes quote context to LLM without polluting bubble text', async () => {
  const home = tmpHome()
  const mock = await startMock({ quiet: true })
  let agentRef: ReturnType<typeof bootCore>['agent'] | null = null
  const hub = createHub(home, {
    quiet: true,
    makePet: (o) => {
      const { app, agent } = bootCore(o.dir, mock.url, { onboarded: true, provider: { apiKey: 'sk-test-reply' } })
      agentRef = agent
      return { app, stop: async () => { await agent.shutdown() } }
    },
  })
  hub.start()
  const srv = await startServer(hub, { port: 0, host: '127.0.0.1' })
  try {
    // Seed a pet bubble and a user bubble via normal send
    const first = await httpJson(srv.port, 'POST', '/api/messages', { text: '晚上吃火锅吗？', clientId: 'c1' })
    assert.equal(first.status, 200)
    await agentRef!.idle()
    const afterFirst = await httpJson(srv.port, 'GET', '/api/messages?limit=10')
    assert.equal(afterFirst.status, 200)
    const petMsg = afterFirst.json.find((m: any) => m.role === 'pet')
    assert.ok(petMsg, 'pet replied')

    // Reply to the pet bubble
    const r1 = await httpJson(srv.port, 'POST', '/api/messages', { text: '行，七点见', clientId: 'c2', replyTo: petMsg.id })
    assert.equal(r1.status, 200)
    assert.equal(r1.json.replyTo, petMsg.id)
    assert.equal(r1.json.text, '行，七点见')

    // Unknown replyTo is ignored safely
    const rUnknown = await httpJson(srv.port, 'POST', '/api/messages', { text: '顺便带奶茶', clientId: 'c3', replyTo: 'does-not-exist' })
    assert.equal(rUnknown.status, 200)
    assert.equal(rUnknown.json.replyTo, undefined)
    await agentRef!.idle()

    // Check persistence via GET /api/messages
    const hist = await httpJson(srv.port, 'GET', '/api/messages?limit=20')
    const savedReply = hist.json.find((m: any) => m.id === r1.json.id)
    assert.equal(savedReply?.replyTo, petMsg.id)
    assert.equal(savedReply?.text, '行，七点见')

    // Check what the model received contains the quote annotation
    const petSnippet = String(petMsg.text).replace(/\s+/g, ' ').trim().slice(0, 80)
    const allUserTexts = mock.requests.flatMap((req) =>
      (req.body.messages ?? []).filter((m: any) => m.role === 'user').map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))),
    )
    assert.ok(allUserTexts.some((t) => t.includes(`（回复 你「${petSnippet}」） 行，七点见`)), 'model sees quoted pet message')
    assert.ok(allUserTexts.some((t) => t.includes('顺便带奶茶')), 'unknown replyTo still delivers message')

    // Reply to the user's own earlier bubble
    const rSelf = await httpJson(srv.port, 'POST', '/api/messages', { text: '改吃烤鱼吧', clientId: 'c4', replyTo: first.json.id })
    assert.equal(rSelf.status, 200)
    assert.equal(rSelf.json.replyTo, first.json.id)
    await agentRef!.idle()
    const lastUserTexts = (mock.requests.at(-1)!.body.messages ?? [])
      .filter((m: any) => m.role === 'user')
      .map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    assert.ok(lastUserTexts.some((t: string) => t.includes('晚上吃火锅吗？') && t.includes('改吃烤鱼吧')), 'model sees quoted user message')
  } finally {
    await srv.close()
    await hub.shutdown()
    await mock.close()
  }
})

test('computer.pace: defaults to normal, validates via PATCH /api/settings, sanitizes invalid config', async () => {
  const home = tmpHome()
  const def = defaultConfig(home)
  assert.equal(def.computer.pace, 'normal')
  const fixed = sanitizeConfig({ ...def, computer: { ...def.computer, pace: 'turbo' as any } }, def)
  assert.equal(fixed.computer.pace, 'normal')

  const mock = await startMock({ quiet: true })
  const hub = createHub(home, {
    quiet: true,
    makePet: (o) => {
      const { app, agent } = bootCore(o.dir, mock.url, { onboarded: true, provider: { apiKey: 'sk-test-pace' } })
      return { app, stop: async () => { await agent.shutdown() } }
    },
  })
  hub.start()
  const srv = await startServer(hub, { port: 0, host: '127.0.0.1' })
  try {
    const g0 = await httpJson(srv.port, 'GET', '/api/settings')
    assert.equal(g0.status, 200)
    assert.equal(g0.json.computer.pace, 'normal')

    for (const pace of ['fast', 'slow', 'normal'] as const) {
      const p = await httpJson(srv.port, 'PATCH', '/api/settings', { computer: { pace } })
      assert.equal(p.status, 200)
      assert.equal(p.json.computer.pace, pace)
    }

    const bad = await httpJson(srv.port, 'PATCH', '/api/settings', { computer: { pace: 'ultra' } })
    assert.equal(bad.status, 400)
    assert.equal(hub.pet('main')!.config.get().computer.pace, 'normal')
  } finally {
    await srv.close()
    await hub.shutdown()
    await mock.close()
  }
})

test('browse pace: slow throttles remarks and caps to 1 line per call; fast keeps original pace; prompts differ', async (t) => {
  assert.ok(BROWSE_PACE.slow.minStepGapMs > BROWSE_PACE.normal.minStepGapMs)
  assert.ok(BROWSE_PACE.normal.minStepGapMs > BROWSE_PACE.fast.minStepGapMs)
  assert.ok(BROWSE_PACE.slow.remarkMinGapMs > BROWSE_PACE.normal.remarkMinGapMs)

  const site = { id: 'x', name: 'X', url: 'https://x.com', host: /x\.com/, tips: 'tips' }
  const pFast = systemPrompt({ persona: 'p', user: '你', kind: 'browse', goal: '', site, width: 1280, height: 800, lang: 'zh-CN', pace: 'fast' })
  const pSlow = systemPrompt({ persona: 'p', user: '你', kind: 'browse', goal: '', site, width: 1280, height: 800, lang: 'zh-CN', pace: 'slow' })
  assert.match(pFast, /两三秒就划走/)
  assert.match(pSlow, /悠闲一点/)

  // Keep screenshot processing and CI scheduling delays out of the remark windows.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  async function finish(act: ReturnType<typeof bootActivity>['act']) {
    for (let seconds = 0; seconds < 120 && act.current()?.state !== 'done'; seconds++) {
      t.mock.timers.tick(1000)
      await setImmediate() // let the session finish the step and schedule its next wait
    }
    assert.equal(act.current()?.state, 'done')
    await act.session()!.done()
  }

  // slow: 3 quick steps trying to send 2 lines each -> only 1 line actually emitted on step 1
  let slowStep = 0
  const slow = bootActivity((r) => {
    if (r.purpose === 'activity.summary') return JSON.stringify({ summary: '看了三条', say: [] })
    slowStep++
    if (slowStep <= 3) return J({ seen: `内容${slowStep}`, say: [`第${slowStep}条A`, `第${slowStep}条B`], actions: [{ type: 'watch', seconds: 1 }] })
    return J({ seen: '完了', state: 'done' })
  }, { timeScale: 1 })
  slow.app.config.patch({ computer: { pace: 'slow' } })
  await slow.act.start({ kind: 'browse', goal: '慢慢看', url: 'https://x.com' })
  await finish(slow.act)
  assert.equal(slowStep, 4, 'all three remarks were attempted before finishing')
  assert.equal(slow.said.length, 1, 'slow mode throttles consecutive remarks')
  assert.equal(slow.said[0].text, '第1条A', 'slow mode caps to 1 line per remark')

  // fast: 3 quick steps within the 45s window -> all 3 emitted
  let fastStep = 0
  const fast = bootActivity((r) => {
    if (r.purpose === 'activity.summary') return JSON.stringify({ summary: '看了三条', say: [] })
    fastStep++
    if (fastStep <= 3) return J({ seen: `内容${fastStep}`, say: [`快${fastStep}`], actions: [{ type: 'watch', seconds: 1 }] })
    return J({ seen: '完了', state: 'done' })
  }, { timeScale: 1 })
  fast.app.config.patch({ computer: { pace: 'fast' } })
  await fast.act.start({ kind: 'browse', goal: '快点看', url: 'https://x.com' })
  await finish(fast.act)
  assert.equal(fast.said.length, 3, 'fast mode allows 3 remarks in 45s window')
})
