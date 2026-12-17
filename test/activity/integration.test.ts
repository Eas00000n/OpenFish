// The whole app (core, life, memory, tools) with a fake browser screen and a scripted model: remarks reach the chat,
// what she sees reaches the main reply, 别刷了 stops it, the summary lands in memory.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOpenFish } from '../../src/main.ts'
import type { LlmRequest } from '../../src/types.ts'
import { fakeDriver, J, until } from './helpers.ts'

test('whole app: start over HTTP, live remarks in chat, main reply knows what is on screen, 别刷了 stops, memory keeps it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'of-act-int-'))
  const drv = fakeDriver()
  const s = await startOpenFish({ home, port: 0, quiet: true, screens: { browser: drv } })
  const { app } = s
  try {
    app.config.patch({ ui: { language: 'zh-CN' }, provider: { apiKey: 'sk-test-not-real', vision: true }, human: { debounceMs: 50, typingSpeed: 1000 } }) // an unhatched pet follows the UI language; this test reads her Chinese
    const chats: LlmRequest[] = []
    let step = 0
    ;(app.llm as any).chat = async (r: LlmRequest) => {
      const reply = (content: string) => ({ message: { role: 'assistant', content }, usage: { prompt: 10, completion: 5, cacheHit: 0, cacheMiss: 10 }, finish: 'stop' })
      if (r.purpose === 'activity.summary') return reply(JSON.stringify({ summary: '刷到一只偷鱼干的橘猫，还有番茄炒蛋教程', say: [] }))
      if (r.purpose === 'activity') {
        step++
        if (step === 1) return reply(J({ seen: '橘猫阿黄在偷鱼干', say: ['这只猫偷得好熟练'], actions: [{ type: 'watch', seconds: 30 }] }))
        return reply(J({ seen: '橘猫阿黄被主人抓到', actions: [{ type: 'watch', seconds: 30 }] }))
      }
      if (r.purpose === 'chat') {
        chats.push(r)
        return reply('在看一只偷鱼干的猫')
      }
      return reply('{}')
    }
    const base = `http://127.0.0.1:${s.port}`
    const post = (p: string, body: object) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const started = await post('/api/activity', { kind: 'douyin', goal: '' })
    assert.equal(started.status, 200, await started.clone().text())
    const a = await started.json()
    await until(() => step >= 1, 10000, '第一步')
    // a live remark shows up in the chat with the activity id
    let msgs: any[] = []
    for (let i = 0; i < 200 && !msgs.some((m) => m.activityId === a.id); i++) {
      msgs = await (await fetch(`${base}/api/messages`)).json()
      await new Promise((r) => setTimeout(r, 25))
    }
    const remark = msgs.find((m) => m.activityId === a.id)
    assert.equal(remark?.text, '这只猫偷得好熟练')
    const cur = (await (await fetch(`${base}/api/activity`)).json()).current
    assert.equal(cur.state, 'running')
    const frame = await fetch(base + cur.frame)
    assert.equal(frame.headers.get('content-type'), 'image/jpeg')
    // the user asks; the main reply gets what is on screen in its note
    await post('/api/messages', { text: '你在看啥', images: [] })
    await until(() => chats.length > 0, 10000, '主聊天回复')
    assert.match(JSON.stringify(chats[0].messages.at(-1)), /你正在刷抖音[\s\S]*橘猫阿黄/)
    // 别刷了 stops at once
    await post('/api/messages', { text: '别刷了', images: [] })
    await until(() => app.activity!.current()?.state === 'stopped', 3000, '停下')
    await until(() => app.memory.list('橘猫').length > 0, 5000, '记住')
    const st = await (await fetch(`${base}/api/computer`)).json()
    assert.equal(st.browser.ok, true)
    assert.equal(st.desktop.ok, false)
    assert.ok(app.tools.get('start_activity') && app.tools.get('stop_activity') && app.tools.get('computer'))
  } finally {
    await s.stop()
  }
})
