// The whole program with the mock model: two pets chat, a group chat, compaction (memory + tidy), one pet sent
// away, a restart; GET /api/stats/tokens shows each pet's calls on her own line, with the right kinds.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOpenFish } from '../../src/main.ts'
import { closeAllStats, tokensOf } from '../../src/stats/index.ts'
import type { TokenStats } from '../../src/types.ts'
import { startMock } from '../mock-llm.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn: () => Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error('timed out')
}
const client = (base: string) => async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: await r.json().catch(() => null) }
}

test('every pet\'s calls are counted on her own line: chat, group chat, memory, tidy; sent away; restart', async () => {
  const mock = await startMock({ quiet: true })
  const home = mkdtempSync(join(tmpdir(), 'of-stats-e2e-'))
  let s = await startOpenFish({ home, port: 0, quiet: true })
  let api = client(s.url)
  const stats = async (days = 1) => (await api('GET', `/api/stats/tokens?days=${days}`)).json as TokenStats
  try {
    await api('PATCH', '/api/settings', { provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' }, human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 } })
    const fresh = await stats()
    assert.equal(fresh.total.calls, 0, 'a fresh install: nothing yet')
    assert.equal(fresh.first, '')
    assert.equal(fresh.days.length, 1)

    const ids = ['main', (await api('POST', '/api/pets')).json.id]
    const names = ['小蓝', '阿紫']
    for (const [i, id] of ids.entries()) assert.equal((await api('POST', `/api/onboarding?pet=${id}`, { answers: { name: names[i], userName: '阿明' } })).status, 200)
    for (const [i, id] of ids.entries()) {
      // her first answer is the hatch greeting (life.persona, kind 'other'); the next one is a chat call
      await api('POST', `/api/messages?pet=${id}`, { text: '你是谁' })
      await waitFor(async () => (await api('GET', `/api/messages?pet=${id}`)).json.some((m: any) => m.role === 'pet' && m.text.includes(names[i])))
      await api('POST', `/api/messages?pet=${id}`, { text: '今天过得怎么样' })
      await waitFor(async () => (await stats()).pets.find((x) => x.petId === id)?.kinds.some((k) => k.kind === 'chat') ?? false)
    }
    let q = await stats()
    for (const [i, id] of ids.entries()) {
      const p = q.pets.find((x) => x.petId === id)!
      assert.equal(p.name, names[i])
      assert.ok(p.kinds.some((k) => k.kind === 'chat' && k.tokens > 0), `${id} chat counted`)
      assert.ok(p.total.hit + p.total.miss > 0 && p.total.unknown === 0, 'the mock says what hit the cache')
    }
    assert.equal(tokensOf(q.total), q.pets.reduce((a, p) => a + tokensOf(p.total), 0), 'pets add up to the total')

    // a group chat: the pet who answered pays for it
    const room = (await api('POST', '/api/rooms', { name: '鱼塘', members: ids })).json
    await api('POST', `/api/rooms/${room.id}/messages`, { text: '小蓝，阿紫，今天吃什么' })
    let spoke: string[] = []
    await waitFor(async () => (spoke = (await api('GET', `/api/rooms/${room.id}/messages`)).json.map((m: any) => m.from).filter((f: string) => ids.includes(f))).length > 0)
    q = await stats()
    for (const id of new Set(spoke)) assert.ok(q.pets.find((x) => x.petId === id)!.kinds.some((k) => k.kind === 'group'), `${id} group counted`)

    // compaction: the summary (tidy) and her memory extraction (memory)
    s.app.config.patch({ context: { keepRecentTokens: 20 } }) // so the few messages are enough to tidy up
    const c = await api('POST', '/api/context/compact?pet=main')
    assert.equal(c.status, 200, JSON.stringify(c.json))
    await waitFor(async () => {
      const k = (await stats()).pets.find((x) => x.petId === 'main')!.kinds.map((x) => x.kind)
      return k.includes('tidy') && k.includes('memory')
    })

    // one sent away: her use stays, with her name
    const before = (await stats()).pets.find((x) => x.petId === ids[1])!.total
    assert.equal((await api('DELETE', `/api/pets/${ids[1]}`)).status, 200)
    q = await stats()
    const gone = q.pets.find((x) => x.petId === ids[1])!
    assert.equal(gone.deleted, true)
    assert.equal(gone.name, '阿紫')
    assert.deepEqual(gone.total, before)

    // restart (the program, not only the server): same numbers, and new calls add up
    const total = (await stats()).total
    await s.stop()
    closeAllStats()
    s = await startOpenFish({ home, port: 0, quiet: true })
    api = client(s.url)
    assert.deepEqual((await stats()).total, total)
    await api('POST', '/api/messages', { text: '还在吗' })
    await waitFor(async () => (await stats()).total.calls > total.calls)
    assert.equal((await stats(30)).days.length, 30)
    assert.equal((await api('GET', '/api/stats/other')).status, 404)
  } finally {
    await s.stop()
    closeAllStats()
    await mock.close()
  }
})
