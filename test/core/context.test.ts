import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AppEvent, LlmMessage } from '../../src/types.ts'
import { saveFile } from '../../src/core/files.ts'
import { findCut } from '../../src/core/compact.ts'
import { startMock } from '../mock-llm.ts'
import { bootCore, messagesRaw, PNG, tmpHome } from './helpers.ts'

const chatReqs = (reqs: { body: any; raw: string }[]) => reqs.filter((r) => r.body.tools?.some((t: any) => t.function.name === 'echo'))

test('every request starts with the byte-exact previous request (turns, tools, images, recall, approvals, stop, restart)', async () => {
  const mock = await startMock({ quiet: true })
  const home = tmpHome()
  try {
    let { app, agent, memory } = bootCore(home, mock.url)
    const events: AppEvent[] = []
    app.bus.on((e) => events.push(e))
    const say = async (text: string, images: string[] = []) => {
      agent.send({ text, images })
      await agent.idle()
    }
    await say('你好')
    await say('[mock:tool:echo] 测试一下')
    assert.ok(events.some((e) => e.type === 'tool' && e.run.state === 'ok'))
    // thinking switched off and on again in the middle of a segment: history already sent stays as it was
    app.config.patch({ human: { thinking: 'off' } })
    await say('[mock:tool:echo] 不想了')
    await say('随便聊聊')
    app.config.patch({ human: { thinking: 'low' } })
    await say('[mock:tool:echo] 又想了')
    memory.recallText = '【你想起来的事】小明上周说想养猫'
    await say('你还记得我想养什么')
    memory.recallText = ''
    const img = saveFile(app, PNG, 'image/png')
    await say('看看这张', [img.id])
    await say('翻翻聊天记录 以前我说过猫吗')
    agent.send({ text: '第一句', images: [] })
    agent.send({ text: '第二句', images: [] })
    await agent.idle()
    // approval: deny through the bus
    const off = app.bus.on((e) => e.type === 'approval' && setTimeout(() => agent.decide(e.approval.id, 'deny'), 10))
    await say('[mock:tool:danger] 做吧')
    off()
    assert.ok(events.some((e) => e.type === 'approval_done' && e.decision === 'deny'))
    // stop in the middle of thinking
    agent.send({ text: '[mock:slow] 慢慢想', images: [] })
    await new Promise((r) => setTimeout(r, 400))
    agent.stop()
    await agent.idle()
    // restart
    await agent.shutdown()
    app.db.close()
    ;({ app, agent, memory } = bootCore(home, mock.url))
    await say('我回来了')
    await say('[mock:tool:echo] 再来一次')

    const reqs = chatReqs(mock.requests)
    assert.ok(reqs.length >= 12, `only ${reqs.length} chat requests`)
    for (let i = 1; i < reqs.length; i++) {
      const prev = messagesRaw(reqs[i - 1].raw)
      assert.ok(reqs[i].raw.startsWith(prev), `request ${i} does not start with request ${i - 1}`)
    }
    assert.ok(mock.requests[mock.requests.length - 1].hit > 0)
    // reasoning is stored and replayed exactly; every assistant message carries the field
    const asst = (app.db.prepare("SELECT llm_json FROM archive WHERE role = 'assistant'").all() as { llm_json: string }[]).map((r) => JSON.parse(r.llm_json))
    assert.ok(asst.every((m) => typeof m.reasoning_content === 'string'))
    assert.ok(asst.some((m) => m.reasoning_content.length > 0) && asst.some((m) => m.reasoning_content === ''))
    assert.ok(reqs.some((r) => r.body.thinking.type === 'disabled') && reqs.some((r) => r.body.thinking.type === 'enabled' && r.body.reasoning_effort === 'low'))
    const withR = app.llm.countTokens([{ role: 'assistant', content: 'a', reasoning_content: '我想想'.repeat(100) }])
    assert.ok(withR > app.llm.countTokens([{ role: 'assistant', content: 'a' }]) + 100, 'reasoning counts in the context stats')
    // the recalled memory and the note sit at the end of the user message, stored exactly as sent
    const userRows = app.db.prepare("SELECT text, llm_json FROM archive WHERE role = 'user' AND hidden = 0").all() as { text: string; llm_json: string }[]
    const recalled = userRows.find((r) => r.llm_json.includes('小明上周说想养猫'))!
    assert.equal(recalled.text, '你还记得我想养什么')
    assert.ok(userRows.some((r) => r.text === '第一句\n第二句'))
    assert.ok(userRows.some((r) => r.llm_json.includes(`/files/${img.id}`)))
    assert.ok(reqs.some((r) => r.raw.includes('data:image/png;base64,')))
    // the stopped turn was closed and the rest of the history is valid (the mock validates tool pairs)
    assert.ok((app.db.prepare("SELECT COUNT(*) AS n FROM archive WHERE llm_json LIKE '%被主人叫停%'").get() as { n: number }).n === 1)

    // ---- compaction ----
    const before = (app.db.prepare('SELECT COUNT(*) AS n FROM archive').get() as { n: number }).n
    app.config.patch({ context: { keepRecentTokens: 150 } })
    mock.failNext(400, 1)
    await assert.rejects(agent.compact())
    assert.equal(agent.context().segment, 1, 'a failed compaction keeps the old context')
    const n0 = mock.requests.length
    await agent.compact()
    const summaryReq = mock.requests[n0]
    assert.ok(summaryReq.raw.startsWith(messagesRaw(reqs[reqs.length - 1].raw)), 'summary request appends to the cached prefix')
    assert.ok(summaryReq.hit > 0)
    assert.ok(memory.flushed.length >= 1, 'memory.flush ran before messages left the context')
    const ctx = agent.ctx
    assert.equal(ctx.segment().id, 2)
    assert.match(ctx.segment().misc, /之前聊过的事/)
    assert.match(ctx.segment().misc, /关于主人/)
    assert.doesNotMatch(ctx.segment().misc, /让我想想怎么回/, 'reasoning is not carried into the summary')
    const kept = ctx.messages()
    assert.equal(kept[0].role, 'user')
    assert.equal((app.db.prepare('SELECT COUNT(*) AS n FROM archive').get() as { n: number }).n, before, 'archive keeps everything')
    await say('压缩之后')
    const after = chatReqs(mock.requests).at(-1)!
    assert.match(after.raw, /之前聊过的事/)
    await say('[mock:tool:echo] 压缩后用工具')
    const r2 = chatReqs(mock.requests)
    assert.ok(r2.at(-1)!.raw.startsWith(messagesRaw(r2.at(-2)!.raw)))
    // a second compaction keeps the first section and adds one
    await say('再说点什么让它变长一点')
    await agent.compact()
    assert.equal(agent.ctx.segment().sections.length, 2)
    await agent.shutdown()
  } finally {
    await mock.close()
  }
})

test('emergency compaction before an overflowing call, cut never splits a tool call from its result', async () => {
  const mock = await startMock({ quiet: true })
  try {
    const { app, agent } = bootCore(tmpHome(), mock.url, { context: { maxTokens: 16_000, reserveTokens: 3000, keepRecentTokens: 1200 } })
    const long = '今天发生了好多事情，我从早上一直忙到晚上，'.repeat(130)
    for (let i = 0; i < 8; i++) {
      agent.send({ text: `${i} ${long}`, images: [] })
      await agent.idle()
      if (i === 3) {
        agent.send({ text: '[mock:tool:echo] 中间用一次工具', images: [] })
        await agent.idle()
      }
    }
    const segs = app.db.prepare('SELECT reason FROM segments').all() as { reason: string }[]
    assert.ok(segs.some((s) => s.reason === 'emergency'), JSON.stringify(segs))
    const msgs = agent.ctx.messages()
    assert.equal(msgs[0].role, 'user')
    for (let i = 0; i < msgs.length; i++) if (msgs[i].role === 'tool') assert.ok(msgs.slice(0, i).some((m: LlmMessage) => m.tool_calls?.some((c) => c.id === msgs[i].tool_call_id)))
    assert.ok(mock.requests.every((r) => r.prompt < 16_000 * 1.5))
    await agent.shutdown()
  } finally {
    await mock.close()
  }
})

test('findCut keeps a tail that starts at a user message', () => {
  const row = (seq: number, role: string) => ({ seq, id: String(seq), turnId: '', ts: 0, role, text: '', json: '{}', hidden: 0 })
  const rows = [row(1, 'user'), row(2, 'assistant'), row(3, 'tool'), row(4, 'assistant'), row(5, 'user'), row(6, 'assistant'), row(7, 'tool'), row(8, 'assistant')]
  assert.equal(findCut(rows, 25, () => 10), 4) // the newest turn is kept even if it alone is too big
  assert.equal(findCut(rows, 45, () => 10), 4)
  assert.equal(findCut(rows, 1000, () => 10), 0)
})

test('proactive: SKIP leaves nothing, a normal one sends pet bubbles', async () => {
  const mock = await startMock({ quiet: true })
  try {
    const { app, agent } = bootCore(tmpHome(), mock.url)
    const n = (app.db.prepare('SELECT COUNT(*) AS n FROM archive').get() as { n: number }).n
    assert.deepEqual(await agent.proactive('想找他聊天就说，不想就 SKIP [mock:skip]'), [])
    assert.equal((app.db.prepare('SELECT COUNT(*) AS n FROM archive').get() as { n: number }).n, n)
    const out = await agent.proactive('主动打个招呼')
    assert.ok(out.length >= 1 && out.every((m) => m.proactive && m.role === 'pet'))
    await agent.shutdown()
  } finally {
    await mock.close()
  }
})
