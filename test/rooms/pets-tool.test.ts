import { test } from 'node:test'
import assert from 'node:assert/strict'
import { petTools, resetPetMessageGuards } from '../../src/tools/pets.ts'
import type { PokeReport } from '../../src/types.ts'
import { fakeClock, fakeHub, type PetSpec } from './helpers.ts'

const SPECS: PetSpec[] = [
  { id: 'main', name: '大肥鱼', species: '鲸鱼' },
  { id: 'b', name: '团子', species: '猫' },
  { id: 'c', name: '小咪', species: '仓鼠', onboarded: false },
]

function makeSetup() {
  resetPetMessageGuards()
  const clock = fakeClock()
  const h = fakeHub(clock, SPECS, () => 'ok')
  const sent: Record<string, { text: string; images: string[] }[]> = { main: [], b: [], c: [] }
  const pokes: Record<string, PokeReport[]> = { main: [], b: [], c: [] }
  for (const [id, entry] of h.pets) {
    entry.app.hub = h.hub
    entry.app.agent = {
      send(m) {
        sent[id].push({ text: m.text, images: m.images })
        return { id: 'm-' + sent[id].length, role: 'user', text: m.text, images: [], ts: Date.now(), turnId: '' }
      },
      userTyping: () => {},
      proactive: async () => [],
      stop: () => {},
      decide: () => {},
      pendingApprovals: () => [],
      compact: async () => {},
      context: () => ({ max: 0, used: 0, segment: 0, parts: { persona: 0, tools: 0, misc: 0, messages: 0, reserve: 0 }, cacheHitRate: 0, tokensTotal: 0, compactions: 0 }),
    }
    entry.app.life.poke = (r) => void pokes[id].push(r)
  }
  const getTool = (petId: string, name: string) => petTools(h.pets.get(petId)!.app).find((t) => t.name === name)!
  const ctx = (petId: string) => ({ app: h.pets.get(petId)!.app, turnId: 't1', signal: new AbortController().signal })
  return { h, sent, pokes, getTool, ctx }
}

test('list_pets returns other onboarded housemates with status', async () => {
  const { getTool, ctx } = makeSetup()
  const res = await getTool('main', 'list_pets').run({}, ctx('main'))
  assert.ok(!res.isError)
  assert.match(res.text, /团子/)
  assert.match(res.text, /id: b/)
  assert.match(res.text, /猫/)
  assert.ok(!res.text.includes('大肥鱼'), 'excludes self')
  assert.ok(!res.text.includes('小咪'), 'excludes unhatched egg')
})

test('message_pet delivers real chat message and optional poke, rejects self/unhatched', async () => {
  const { sent, pokes, getTool, ctx } = makeSetup()
  const msgTool = getTool('main', 'message_pet')

  const selfRes = await msgTool.run({ target: '大肥鱼', message: '嗨' }, ctx('main'))
  assert.equal(selfRes.isError, true)

  const eggRes = await msgTool.run({ target: '小咪', message: '醒醒' }, ctx('main'))
  assert.equal(eggRes.isError, true)

  const okRes = await msgTool.run({ target: '团子', message: '晚上吃海苔吗？', poke: true }, ctx('main'))
  assert.ok(!okRes.isError)
  assert.match(okRes.text, /团子/)
  assert.equal(sent.b.length, 1)
  assert.equal(sent.b[0].text, '（大肥鱼过来找你）晚上吃海苔吗？')
  assert.equal(pokes.b.length, 1)
  assert.equal(pokes.b[0].pokes[0].part, 'body')
})

test('message_pet anti-loop guard caps ping-pong chain depth at 2 and enforces cooldown', async () => {
  const { sent, getTool, ctx } = makeSetup()

  // Step 1: main -> b (depth 1, allowed)
  const r1 = await getTool('main', 'message_pet').run({ target: 'b', message: '第一句' }, ctx('main'))
  assert.ok(!r1.isError)
  assert.equal(sent.b.length, 1)

  // Immediate duplicate main -> b hits cooldown
  const dup = await getTool('main', 'message_pet').run({ target: 'b', message: '连发' }, ctx('main'))
  assert.equal(dup.isError, true)

  // Step 2: b -> main (depth 2, allowed)
  const r2 = await getTool('b', 'message_pet').run({ target: '大肥鱼', message: '收到啦' }, ctx('b'))
  assert.ok(!r2.isError)
  assert.equal(sent.main.length, 1)
  assert.equal(sent.main[0].text, '（团子过来找你）收到啦')

  // Step 3: main -> b (depth 3 > MAX_CHAIN_DEPTH=2, blocked!)
  const r3 = await getTool('main', 'message_pet').run({ target: 'b', message: '继续 ping pong' }, ctx('main'))
  assert.equal(r3.isError, true)
  assert.equal(sent.b.length, 1, 'blocked message is never delivered')
})
