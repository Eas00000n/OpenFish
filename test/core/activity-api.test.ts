import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Activity, AppEvent } from '../../src/types.ts'
import { startServer } from '../../src/core/server.ts'
import { startMock } from '../mock-llm.ts'
import { bootCore, messagesRaw, PNG, tmpHome } from './helpers.ts'
import { saveFile } from '../../src/core/files.ts'

test('activity remarks: shown at once, recorded at the next turn boundary without touching what was sent; endpoints delegate', async () => {
  const mock = await startMock({ quiet: true })
  const b = bootCore(tmpHome(), mock.url)
  const act: Activity = { id: 'a1', kind: 'douyin', title: '刷抖音', goal: '随便看看', state: 'running', note: '在看', remarks: 0, startedAt: Date.now() }
  const heard: string[] = []
  b.app.activity = {
    current: () => act, start: async (a) => ({ ...act, goal: a.goal }), stop: async () => { act.state = 'stopped' }, resume: async () => {},
    onUserMessage: (t) => void heard.push(t), brief: () => '你正在刷抖音，刚看到一只猫', recent: () => [act], frame: () => ({ data: PNG, mime: 'image/png' }),
    computerStatus: async () => ({ browser: { ok: true }, desktop: { ok: false, why: '没打开' } }),
  }
  const srv = await startServer(b.app, { port: 0, host: '127.0.0.1' })
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers: { host: `localhost:${srv.port}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, headers: r.headers, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.arrayBuffer() }
  }
  const events: AppEvent[] = []
  b.app.bus.on((e) => events.push(e))
  try {
    b.agent.send({ text: '你好', images: [] })
    await b.agent.idle()
    const before = mock.requests.length
    const shot = saveFile(b.app, PNG, 'image/png')
    const said = await b.agent.say!('哈哈这只猫\n//\n好胖', { activityId: 'a1', images: [shot.id] })
    assert.equal(said.length, 2)
    assert.ok(said.every((m) => m.activityId === 'a1' && m.role === 'pet'))
    assert.equal(said[1].images[0].id, shot.id)
    assert.equal(mock.requests.length, before, 'no model turn')
    b.agent.send({ text: '你在看什么', images: [] })
    await b.agent.idle()
    assert.deepEqual(heard, ['你好', '你在看什么'])
    const last = mock.requests[mock.requests.length - 1].raw
    assert.ok(last.includes('哈哈这只猫') && last.includes('你正在刷抖音'))
    assert.ok(messagesRaw(last).startsWith(messagesRaw(mock.requests[before - 1].raw).slice(0, -1)), 'prefix kept')
    assert.ok(b.agent.history().some((m) => m.activityId === 'a1'))

    // approval outside a chat turn
    const off = b.app.bus.on((e) => e.type === 'approval' && setTimeout(() => b.agent.decide(e.approval.id, 'allow'), 5))
    assert.equal(await b.agent.requestApproval!({ tool: 'douyin_like', title: '点个赞', detail: '给这条视频点赞', risk: 'public' }), 'allow')
    off()

    assert.deepEqual((await api('GET', '/api/activity')).body, { current: act, recent: [act], window: null })
    assert.equal((await api('POST', '/api/activity', { kind: 'douyin', goal: '看猫' })).body.goal, '看猫')
    assert.equal((await api('POST', '/api/activity', { kind: 'hack', goal: '' })).status, 400)
    const f = await api('GET', '/api/activity/frame/3')
    assert.equal(f.headers.get('cache-control'), 'no-store')
    assert.equal(f.headers.get('content-type'), 'image/png')
    assert.deepEqual((await api('GET', '/api/computer')).body, { browser: { ok: true }, desktop: { ok: false, why: '没打开' } })
    assert.equal((await api('POST', '/api/activity/a1/stop')).body.current.state, 'stopped')
    assert.ok(!events.some((e) => e.type === 'error'))
  } finally {
    await srv.close()
    await b.agent.shutdown()
    await mock.close()
  }
})
