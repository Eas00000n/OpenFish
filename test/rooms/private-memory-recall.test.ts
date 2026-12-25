import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { App, Lang, MemoryItem } from '../../src/types.ts'
import { createRooms } from '../../src/rooms/index.ts'
import { recallForRoom, safeProfileMemories } from '../../src/rooms/privacy.ts'
import { roomRules } from '../../src/rooms/prompt.ts'
import { roomTools } from '../../src/rooms/tools.ts'
import { createStore, openRoomsDb } from '../../src/rooms/store.ts'
import { fakeClock, fakeHub, tmpHome } from './helpers.ts'

const mem = (text: string, o: Partial<MemoryItem> = {}): MemoryItem => ({
  id: 'm-' + text.length + '-' + (o.importance ?? 5),
  kind: 'profile',
  text,
  importance: 6,
  confidence: 1,
  createdAt: 1000,
  updatedAt: 1000,
  pinned: false,
  source: ['1on1-private-turn'],
  ...o,
})

function mockPet(items: MemoryItem[]): App {
  return {
    memory: {
      list: (q?: string) => (q ? items.filter((m) => m.text.includes(q)) : items),
    },
  } as unknown as App
}

test('recallForRoom recalls safe 1:1 memories from realistic multi-line group transcripts while blocking secrets', () => {
  const pet = mockPet([
    mem('TA叫阿星', { kind: 'profile', importance: 8 }),
    mem('TA喜欢吃火锅', { kind: 'preference', importance: 7 }),
    mem('TA养了一只猫叫团子', { kind: 'profile', importance: 7 }),
    mem('TA最近失业了，很焦虑', { kind: 'event', importance: 9 }),
    mem('TA暗恋同事小王', { kind: 'preference', importance: 9 }),
    mem('TA喜欢吃抹茶蛋糕', { kind: 'preference', pinned: true, importance: 9 }),
    mem('TA的银行卡密码是123456', { kind: 'profile', importance: 9 }),
    mem('TA偷偷存了私房钱', { kind: 'profile', importance: 9 }),
  ])

  const transcript = [
    '大肥鱼：今天太阳好大呀，我刚刚在鱼缸边打了个盹，感觉整条鱼都晒暖和了。',
    '团子：哈哈我也刚睡醒，中午要不要一起讨论一下吃点什么好吃的？',
    '大肥鱼：好主意呀，不知道主人今天心情怎么样，工作忙不忙。',
    '主人：今天还好啦，就是突然想考考你们。',
    '主人：你还记得私聊我跟你说我最喜欢吃什么吗？',
    '大肥鱼：我记得！',
  ].join('\n')

  assert.ok(transcript.length >= 120)
  const hits = recallForRoom(pet, 'r1', transcript.slice(-400), 5)
  assert.ok(hits.includes('TA喜欢吃火锅'), `expected TA喜欢吃火锅 in ${JSON.stringify(hits)}`)
  assert.equal(hits[0], 'TA喜欢吃火锅', 'food preference should rank first for food question')
  for (const blocked of ['失业', '暗恋', '抹茶蛋糕', '密码', '私房钱']) {
    assert.ok(!hits.some((h) => h.includes(blocked)), `"${blocked}" must never be recalled`)
  }
  assert.deepEqual(recallForRoom(pet, 'r1', '   ', 5), [], 'empty/whitespace query returns []')
})

test('safeProfileMemories returns top safe profile/preference items and fails closed', () => {
  const pet = mockPet([
    mem('TA叫阿星', { kind: 'profile', importance: 9, updatedAt: 2000 }),
    mem('TA喜欢吃火锅', { kind: 'preference', importance: 8, updatedAt: 1500 }),
    mem('TA喜欢喝奶茶', { kind: 'preference', importance: 6, updatedAt: 1000 }),
    mem('TA最近失业了', { kind: 'event', importance: 10 }),
    mem('TA偷偷存了私房钱', { kind: 'profile', importance: 10 }),
    mem('TA喜欢吃火锅', { kind: 'preference', pinned: true, importance: 10 }),
    mem('TA喜欢吃麻辣烫', { kind: 'event', importance: 10 }),
  ])
  const base = safeProfileMemories(pet, 'r1', 4)
  assert.deepEqual(base, ['TA叫阿星', 'TA喜欢吃火锅', 'TA喜欢喝奶茶'])

  const broken = { memory: { list: () => { throw new Error('db locked') } } } as unknown as App
  assert.deepEqual(safeProfileMemories(broken, 'r1', 4), [])
  const weird = { memory: { list: () => null } } as unknown as App
  assert.deepEqual(safeProfileMemories(weird, 'r1', 4), [])
})

test('recall_memory tool in group chat answers natural language queries safely', async () => {
  const clock = fakeClock()
  const h = fakeHub(clock, [{ id: 'a', name: '大肥鱼', realMemory: true }], () => 'SKIP')
  const a = h.pets.get('a')!.app
  a.memory.add({ kind: 'profile', text: 'TA叫阿星', importance: 8, source: ['private-1'] })
  a.memory.add({ kind: 'preference', text: 'TA喜欢吃火锅', importance: 8, source: ['private-2'] })
  a.memory.add({ kind: 'profile', text: 'TA养了一只猫叫团子', importance: 7, source: ['private-3'] })
  a.memory.add({ kind: 'profile', text: 'TA偷偷存了私房钱', importance: 9, source: ['private-4'] })
  a.memory.add({ kind: 'preference', text: 'TA暗恋同事小王', importance: 9, source: ['private-5'] })

  const store = createStore(openRoomsDb(tmpHome(), ':memory:'))
  const tools = roomTools({ pet: a, store, roomId: 'r1', joinedSeq: () => 0, nameOf: (f) => f })
  const recallTool = tools.get('recall_memory')!
  const ac = new AbortController()

  const foodRes = String(await recallTool.run({ query: '主人爱吃什么' }, ac.signal))
  assert.ok(foodRes.includes('TA喜欢吃火锅'), `expected 火锅 in "${foodRes}"`)
  assert.ok(!foodRes.includes('私房钱') && !foodRes.includes('小王'))

  const exactRes = String(await recallTool.run({ query: '火锅' }, ac.signal))
  assert.ok(exactRes.includes('TA喜欢吃火锅'), `expected 火锅 in "${exactRes}"`)

  const catRes = String(await recallTool.run({ query: '养的猫' }, ac.signal))
  assert.ok(catRes.includes('TA养了一只猫叫团子'), `expected 团子 in "${catRes}"`)
  assert.ok(!catRes.includes('私房钱') && !catRes.includes('小王'))

  ;(a.memory as any).close?.()
})

test('full room turn injects safe 1:1 preference memory into LLM context and excludes private secrets', async () => {
  const clock = fakeClock()
  const h = fakeHub(
    clock,
    [
      { id: 'a', name: '大肥鱼', realMemory: true },
      { id: 'b', name: '团子', realMemory: true },
    ],
    ({ petId, purpose }) => {
      if (purpose !== 'room') return '{"facts":[]}'
      return petId === 'a' ? '当然记得啦，你最喜欢吃火锅嘛！' : 'SKIP'
    },
  )
  const a = h.pets.get('a')!.app
  a.memory.add({ kind: 'preference', text: 'TA喜欢吃火锅', importance: 8, source: ['1on1-chat-1'] })
  a.memory.add({ kind: 'profile', text: 'TA偷偷存了私房钱', importance: 9, source: ['1on1-chat-2'] })

  const rooms = createRooms(h.hub, { clock, seed: 7, autoStart: false })
  rooms.start()
  const room = rooms.create({ members: ['a', 'b'] })
  rooms.send(room.id, { text: '@大肥鱼 你还记得我最喜欢吃什么吗？', images: [] })
  await clock.advance(60_000)

  const aCalls = h.calls.filter((c) => c.petId === 'a' && c.req.purpose === 'room')
  assert.ok(aCalls.length >= 1, 'pet a should have been called')
  const payload = JSON.stringify(aCalls[0].req.messages)
  assert.ok(payload.includes('TA喜欢吃火锅'), 'safe 1:1 preference memory must be in LLM context')
  assert.ok(!payload.includes('私房钱'), 'private secret must NOT be in LLM context')

  ;(a.memory as any).close?.()
  ;(h.pets.get('b')!.app.memory as any).close?.()
  await rooms.shutdown()
})

test('roomRules includes anti-bluff honesty guidance in all 4 languages', () => {
  const checks: [Lang, RegExp][] = [
    ['zh-CN', /绝不要装作记得.*recall_memory/],
    ['zh-TW', /絕不要裝作記得.*recall_memory/],
    ['en', /never bluff.*recall_memory/i],
    ['ja', /知っているふり.*recall_memory/],
  ]
  for (const [lang, re] of checks) {
    const rules = roomRules(lang, { room: '测试群', user: '阿星', me: '大肥鱼', kid: false })
    assert.match(rules, re, `missing anti-bluff rule for ${lang}`)
  }
})
