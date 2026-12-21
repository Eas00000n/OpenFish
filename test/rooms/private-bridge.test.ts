import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRooms } from '../../src/rooms/index.ts'
import { roomTools } from '../../src/rooms/tools.ts'
import { petTools } from '../../src/tools/pets.ts'
import { Recaller } from '../../src/memory/recall.ts'
import { Store } from '../../src/memory/store.ts'
import { fakeClock, fakeHub, type PetSpec } from './helpers.ts'

const SPECS: PetSpec[] = [
  { id: 'main', name: '大肥鱼', species: '鲸鱼' },
  { id: 'b', name: '团子', species: '猫' },
  { id: 'c', name: '小咪', species: '仓鼠' },
]

function makeSetup() {
  const clock = fakeClock()
  const h = fakeHub(clock, SPECS, () => 'ok')
  const rooms = createRooms(h.hub, { clock, dbFile: ':memory:', autoStart: false, seed: 1, factsQuietMs: 60 * 60_000 })
  h.hub.rooms = rooms
  for (const [, entry] of h.pets) {
    entry.app.hub = h.hub
  }
  const getTool = (petId: string, name: string) => petTools(h.pets.get(petId)!.app).find((t) => t.name === name)!
  const ctx = (petId: string) => ({ app: h.pets.get(petId)!.app, turnId: 't1', signal: new AbortController().signal })
  return { clock, h, rooms, getTool, ctx }
}

test('briefFor returns empty when pet is not in any room and includes immediate messages once joined', async () => {
  const { clock, rooms } = makeSetup()
  assert.equal(rooms.briefFor!('main'), '')

  const room = rooms.create({ name: '摸鱼小分队', members: ['main', 'b'] })
  rooms.send(room.id, { text: '今晚吃火锅还是烧烤？', images: [] })
  // Not waiting for fact extraction (3 min quiet delay): briefFor sees it right away.
  const brief = rooms.briefFor!('main')
  assert.match(brief, /摸鱼小分队/)
  assert.match(brief, /团子/)
  assert.match(brief, /今晚吃火锅还是烧烤/)

  // Pet c is not in the room and sees nothing.
  assert.equal(rooms.briefFor!('c'), '')

  // After c joins, c still cannot see what was said before joining.
  await clock.advance(1000)
  rooms.patch(room.id, { members: ['main', 'b', 'c'] })
  rooms.send(room.id, { text: '新成员进来了，聊聊奶茶', images: [] })
  const briefC = rooms.briefFor!('c')
  assert.match(briefC, /聊聊奶茶/)
  assert.ok(!briefC.includes('今晚吃火锅还是烧烤'), 'must not leak messages sent before c joined')

  // After main leaves, main does not see messages sent after leaving.
  await clock.advance(1000)
  rooms.patch(room.id, { members: ['b', 'c'] })
  rooms.send(room.id, { text: '大肥鱼退群后才说的秘密', images: [] })
  assert.equal(rooms.briefFor!('main'), '')
  const histMain = rooms.historyFor!('main', { room: room.id, limit: 20 })
  assert.ok(histMain.some((m) => m.text.includes('今晚吃火锅还是烧烤')))
  assert.ok(!histMain.some((m) => m.text.includes('大肥鱼退群后才说的秘密')), 'must not leak messages after leaving')

  await rooms.shutdown()
})

test('list_rooms and room_history tools obey membership and stay boundaries', async () => {
  const { clock, rooms, getTool, ctx } = makeSetup()
  const emptyRes = await getTool('main', 'list_rooms').run({}, ctx('main'))
  assert.match(emptyRes.text, /还没有加入任何群聊/)

  const r1 = rooms.create({ name: '夜宵群', members: ['main', 'b'] })
  const r2 = rooms.create({ name: '秘密基地', members: ['b', 'c'] })
  rooms.send(r1.id, { text: '我想吃螺蛳粉', images: [] })
  await clock.advance(1000)
  rooms.send(r2.id, { text: '小咪的悄悄话', images: [] })
  await clock.advance(1000)
  rooms.send(r1.id, { text: '明天一起早起', images: [] })

  const listRes = await getTool('main', 'list_rooms').run({}, ctx('main'))
  assert.match(listRes.text, /夜宵群/)
  assert.ok(!listRes.text.includes('秘密基地'), 'must not list rooms main did not join')

  const recentRes = await getTool('main', 'room_history').run({}, ctx('main'))
  assert.match(recentRes.text, /螺蛳粉/)
  assert.match(recentRes.text, /早起/)
  assert.ok(!recentRes.text.includes('悄悄话'), 'must not read rooms main did not join')

  const searchRes = await getTool('main', 'room_history').run({ query: '螺蛳粉', room: '夜宵群' }, ctx('main'))
  assert.match(searchRes.text, /螺蛳粉/)
  assert.ok(!searchRes.text.includes('早起'))

  // Room tools still do NOT expose private recall_history.
  const rtools = roomTools({ pet: ctx('main').app, store: rooms.store, roomId: r1.id, joinedSeq: () => 0, nameOf: (f) => f })
  assert.ok(!rtools.has('recall_history'), 'private recall_history must remain excluded from group chats')

  await rooms.shutdown()
})

test('Recaller.say formats room-sourced memories with room name and relative day', async () => {
  const { clock, h, rooms } = makeSetup()
  const room = rooms.create({ name: '火锅研究会', members: ['main', 'b'] })
  const app = h.pets.get('main')!.app
  const store = new Store(app.db)
  const recaller = new Recaller(app, store, () => 0.5, () => '主人', () => 'zh-CN')
  const now = clock.now()

  const selfItem = store.insert({
    kind: 'self',
    text: '我最爱吃清汤锅',
    importance: 7,
    confidence: 1,
    pinned: false,
    source: [`room:${room.id}:msg-1`],
    ts: now,
  })
  const userItem = store.insert({
    kind: 'preference',
    text: 'TA不吃香菜',
    importance: 7,
    confidence: 1,
    pinned: false,
    source: [`room:${room.id}:msg-2`],
    ts: now,
  })
  const unknownRoomItem = store.insert({
    kind: 'event',
    text: 'TA说过周末去爬山',
    importance: 6,
    confidence: 1,
    pinned: false,
    source: ['room:missing-room-id:msg-3'],
    ts: now,
  })

  assert.match(recaller.say(selfItem, now), /在群聊「火锅研究会」说过自己：我最爱吃清汤锅/)
  assert.match(recaller.say(userItem, now), /在群聊「火锅研究会」聊到的：TA不吃香菜/)
  assert.match(recaller.say(unknownRoomItem, now), /在群聊里聊到的：TA说过周末去爬山/)

  await rooms.shutdown()
})
