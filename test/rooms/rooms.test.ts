import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LlmMessage } from '../../src/types.ts'
import { LlmError } from '../../src/core/llm.ts'
import { saveFile, fileInfo } from '../../src/core/files.ts'
import { createRooms, type RoomsOptions } from '../../src/rooms/index.ts'
import { fakeClock, fakeHub, type PetSpec, type Script } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAJJRU5ErkJggg==', 'base64')
const PETS: PetSpec[] = [
  { id: 'a', name: '大肥鱼', persona: '你是「大肥鱼」，一条懒懒的鲸鱼。最爱吃海苔，平时喜欢睡觉、看动漫。' },
  { id: 'b', name: '团子', species: '猫', persona: '你是「团子」，一只话多的猫。最爱吃小鱼干，平时喜欢打游戏、晒太阳。' },
  { id: 'c', name: '小咪', species: '仓鼠', persona: '你是「小咪」，一只安静的仓鼠。最爱吃瓜子，平时喜欢看书。' },
]
const text = (m: LlmMessage) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
const say: Script = ({ petId, n }) => `${petId}-说话${n}`

function setup(script: Script = say, specs = PETS, o: RoomsOptions = {}) {
  const clock = fakeClock()
  const h = fakeHub(clock, specs, script)
  const rooms = createRooms(h.hub, { clock, seed: 7, autoStart: false, ...o })
  rooms.start()
  const room = rooms.create({ name: '小窝', members: specs.map((s) => s.id) })
  const pet = (id: string) => rooms.messages(room.id, { limit: 200 }).filter((m) => m.from === id)
  const roomCalls = (id?: string) => h.calls.filter((c) => c.req.purpose === 'room' && (!id || c.petId === id))
  return { clock, h, rooms, room, pet, roomCalls }
}

test('a mention gets an answer from her, with typing shown, through her own model call', async () => {
  const { clock, h, rooms, room, pet, roomCalls } = setup()
  rooms.send(room.id, { text: '@团子 你在干嘛', images: [] })
  await clock.advance(60_000)
  assert.equal(pet('b').length, 1)
  assert.equal(roomCalls('b').length, 1)
  const typing = h.events.filter((e) => e.type === 'room_typing' && e.petId === 'b').map((e: any) => e.active)
  assert.ok(typing.includes(true) && typing.at(-1) === false)
  const req = roomCalls('b')[0].req
  assert.match(text(req.messages[0]), /^你是「团子」/, 'her own persona first')
  assert.match(text(req.messages[1]), /群聊规则[\s\S]*小窝[\s\S]*群里的人[\s\S]*团子（你自己）/)
  assert.match(text(req.messages.at(-1)!), /\[阿星\] @团子 你在干嘛[\s\S]*<备注>[\s\S]*有人 @ 了你/)
  const names = (req.tools ?? []).map((t) => t.function.name)
  assert.deepEqual(names, ['recall_memory', 'room_history'], 'read-only tools only')
  await rooms.shutdown()
})

test('her context is append-only, so the provider cache hits', async () => {
  const { clock, rooms, room, roomCalls } = setup()
  for (const t of ['@团子 在吗', '@团子 晚上吃啥', '@团子 那就这么定了']) {
    rooms.send(room.id, { text: t, images: [] })
    await clock.advance(120_000)
  }
  const reqs = roomCalls('b').map((c) => c.req.messages)
  assert.ok(reqs.length >= 3)
  for (let i = 1; i < reqs.length; i++) assert.deepEqual(reqs[i].slice(0, reqs[i - 1].length), reqs[i - 1], 'earlier request is a prefix of the next one')
  assert.ok(reqs.at(-1)!.some((m) => m.role === 'assistant' && /^b-说话/.test(text(m))), 'her replies are in the log')
  const cost = rooms.cost(room.id)
  assert.ok(cost.calls >= 3 && cost.hitRate > 0.5, JSON.stringify(cost))
  await rooms.shutdown()
})

test('a new message from the user changes the plan: she reads both and answers once', async () => {
  const clock0 = { c: null as any }
  const { clock, rooms, room, pet, roomCalls } = setup(async ({ petId, req, n }) => {
    await clock0.c.sleep(10_000, req.signal)
    return `${petId}-回${n}`
  })
  clock0.c = clock
  rooms.send(room.id, { text: '@团子 你看到我的耳机了吗', images: [] })
  await clock.advance(8000)
  rooms.send(room.id, { text: '@团子 算了找到了', images: [] })
  await clock.advance(120_000)
  assert.equal(pet('b').length, 1, 'one answer, not two')
  const last = roomCalls('b').at(-1)!.req.messages.at(-1)!
  assert.match(text(last), /耳机[\s\S]*找到了/)
  await rooms.shutdown()
})

test('stop ends it at once: no more bubbles, no reactions', async () => {
  const { clock, rooms, room, pet } = setup(({ petId }) => (petId === 'b' ? '第一句\n//\n第二句\n//\n第三句\n//\n第四句' : '@团子 哈哈'))
  rooms.send(room.id, { text: '@团子 讲个故事', images: [] })
  await clock.advance(5000)
  while (pet('b').length < 1) await clock.advance(200)
  rooms.stop(room.id)
  await clock.advance(120_000)
  assert.ok(pet('b').length < 4)
  assert.equal(pet('a').length + pet('c').length, 0)
  await rooms.shutdown()
})

test('a failing model is retried once, then a plain message says so', async () => {
  const { clock, rooms, room, pet, roomCalls } = setup(({ petId }) => (petId === 'b' ? new LlmError('server') : 'SKIP'))
  rooms.send(room.id, { text: '@团子 在吗', images: [] })
  await clock.advance(120_000)
  assert.equal(roomCalls('b').length, 2)
  const sys = pet('system').at(-1)!
  assert.match(sys.text, /团子 没能回复：模型服务器那边出问题了/)
  await rooms.shutdown()
})

test('joining, leaving, a removed pet', async () => {
  const specs: PetSpec[] = [...PETS, { id: 'd', name: 'Mochi', species: 'dog', lang: 'en' }]
  const clock = fakeClock()
  const h = fakeHub(clock, specs, say)
  const rooms = createRooms(h.hub, { clock, seed: 3, autoStart: false })
  rooms.start()
  const room = rooms.create({ members: ['a', 'b'] })
  assert.equal(room.name, '大肥鱼、团子')
  rooms.send(room.id, { text: '@团子 我的暗号是蓝莓', images: [] })
  await clock.advance(60_000)
  rooms.patch(room.id, { members: ['a', 'b', 'd'] })
  rooms.send(room.id, { text: '@Mochi hi! what did I just tell 团子?', images: [] })
  await clock.advance(60_000)
  const dReq = h.calls.find((c) => c.petId === 'd' && c.req.purpose === 'room')!.req
  const seen = dReq.messages.map(text).join('\n')
  assert.ok(!seen.includes('蓝莓'), 'nothing from before she joined')
  assert.match(seen, /\(system\) Mochi joined the group|Mochi 加入了群聊/)
  assert.match(text(dReq.messages[1]), /Group chat rules/, 'an English pet reads English rules')
  assert.match(seen, /<note>/)
  rooms.patch(room.id, { members: ['a', 'd'] })
  const before = h.calls.filter((c) => c.petId === 'b').length
  rooms.send(room.id, { text: '团子 你还在吗', images: [] })
  await clock.advance(60_000)
  assert.equal(h.calls.filter((c) => c.petId === 'b').length, before, 'b left: no calls')
  await h.hub.pets.remove('d')
  await clock.advance(10)
  assert.deepEqual(rooms.get(room.id)!.members, ['a'])
  const sys = rooms.messages(room.id, { limit: 100 }).filter((m) => m.from === 'system').map((m) => m.text)
  assert.ok(sys.some((t) => /团子 离开了群聊/.test(t)) && sys.some((t) => /Mochi 已经不在了/.test(t)), sys.join(' | '))
  await rooms.shutdown()
})

test('a restart in the middle of a round finishes it without answering twice', async () => {
  const clock = fakeClock()
  const h = fakeHub(clock, PETS, ({ petId, n }) => `${petId}-想吃${n}`)
  const r1 = createRooms(h.hub, { clock, seed: 11, autoStart: false, dbFile: 'rooms.db' })
  r1.start()
  const room = r1.create({ members: ['a', 'b', 'c'] })
  r1.send(room.id, { text: '@大肥鱼 @团子 @小咪 晚上吃啥', images: [] })
  // let exactly one of them answer, then "crash": the first instance is never advanced again
  for (let i = 0; i < 400 && !r1.messages(room.id, { limit: 50 }).some((m) => m.from !== 'user' && m.from !== 'system'); i++) await clock.advance(250)
  const answered = r1.messages(room.id, { limit: 50 }).filter((m) => m.from !== 'user' && m.from !== 'system').map((m) => m.from)
  assert.equal(new Set(answered).size, 1)
  const clock2 = fakeClock(clock.now() + 1000)
  const r2 = createRooms(h.hub, { clock: clock2, seed: 12, autoStart: false, dbFile: 'rooms.db' })
  r2.start()
  await clock2.advance(180_000)
  const all = r2.messages(room.id, { limit: 50 }).filter((m) => m.from !== 'user' && m.from !== 'system')
  const firsts = new Map<string, number>()
  for (const m of all) if (!m.text.startsWith('@')) firsts.set(m.from, (firsts.get(m.from) ?? 0) + 1)
  assert.deepEqual([...firsts.keys()].sort(), ['a', 'b', 'c'], 'everyone who was asked answered')
  assert.equal(firsts.get(answered[0]), 1, 'the one who had answered did not answer again')
  await r2.shutdown()
})

test('a picture reaches pets that see, copied into their own files', async () => {
  const { clock, h, rooms, room, roomCalls } = setup()
  const img = saveFile(h.pets.get('a')!.app, PNG, 'image/png')
  rooms.send(room.id, { text: '@团子 看我的猫', images: [img.id] })
  await clock.advance(60_000)
  const last = roomCalls('b')[0].req.messages.at(-1)!
  assert.ok(Array.isArray(last.content) && last.content.some((p) => p.type === 'image_url' && p.image_url.url === `/files/${img.id}`))
  assert.ok(fileInfo(h.pets.get('b')!.app, img.id), 'the file is in her own store')
  assert.equal(rooms.messages(room.id, { limit: 5 }).find((m) => m.from === 'user')!.images[0].id, img.id)
  await rooms.shutdown()
})

test('with a kid in the room: never in romantic talk, the others keep it clean', async () => {
  const specs: PetSpec[] = [{ id: 'k', name: '豆豆', knowledge: 'kid', persona: '你是豆豆，话很多很多很多，话痨。' }, PETS[0], PETS[1]]
  const { clock, rooms, room, roomCalls } = setup(say, specs)
  for (const t of ['我好想谈恋爱啊', '豆豆你有男朋友吗', '你们谁想约会']) {
    rooms.send(room.id, { text: t, images: [] })
    await clock.advance(90_000)
  }
  assert.equal(roomCalls('k').length, 0)
  const others = roomCalls().filter((c) => c.petId !== 'k')
  assert.ok(others.length > 0 && others.every((c) => /群里有小孩（豆豆）/.test(text(c.req.messages.at(-1)!))))
  await rooms.shutdown()
})

test('"be quiet" from the user ends the chatter and nobody answers', async () => {
  const { clock, rooms, room, roomCalls } = setup()
  rooms.send(room.id, { text: '你们别吵了', images: [] })
  await clock.advance(120_000)
  assert.equal(roomCalls().length, 0)
  await rooms.shutdown()
})

test('a long room log is compacted per pet; every word stays searchable', async () => {
  const long = '今天我们聊了很多关于海苔和小鱼干的事情，'.repeat(25)
  const { clock, rooms, room, h } = setup(({ petId, purpose, n }) => (purpose === 'room.compact' ? `## 群里每个人\n- 阿星说了海苔 ${n}` : purpose === 'room.facts' ? '{"facts":[]}' : `${petId}-${long}${n}`), PETS, { compactAt: 4000, keepTokens: 900 })
  for (let i = 0; i < 12; i++) {
    rooms.send(room.id, { text: `@团子 第${i}句：${long}`, images: [] })
    await clock.advance(120_000)
  }
  const compacts = h.calls.filter((c) => c.petId === 'b' && c.req.purpose === 'room.compact')
  assert.ok(compacts.length >= 1)
  const lastReq = h.calls.filter((c) => c.petId === 'b' && c.req.purpose === 'room').at(-1)!.req
  assert.match(text(lastReq.messages[1]), /群里之前聊过的事[\s\S]*阿星说了海苔/)
  assert.ok(!lastReq.messages.map(text).join().includes('第0句'), 'old raw lines left the context')
  assert.equal(rooms.search(room.id, '第0句').length, 1, 'but are still in the room log')
  await rooms.shutdown()
})

test('facts go into each member’s memory, from the right speaker, only for who was there', async () => {
  const { clock, rooms, room, h } = setup(({ petId, purpose, last, req }) => {
    if (purpose === 'room.facts') {
      const body = text(req.messages[1])
      const seq = (s: string) => Number(body.match(new RegExp(`#(\\d+) \\[[^\\]]+\\]：[^\\n]*${s}`))?.[1])
      return JSON.stringify({ facts: [
        { about: 'user', kind: 'event', text: 'TA下周三要去北京出差', importance: 6, lines: [seq('北京出差')] },
        { about: '团子', kind: 'preference', text: '团子最爱吃小鱼干', importance: 5, lines: [seq('小鱼干')] },
        { about: 'user', kind: 'preference', text: 'TA喜欢榴莲', importance: 5, lines: [seq('榴莲')] }, // a pet said it, not the user
        { about: 'user', kind: 'profile', text: 'TA的银行卡密码是123456', importance: 9, lines: [seq('北京出差')] },
      ] })
    }
    if (purpose !== 'room') return 'SKIP'
    if (petId === 'b' && /北京/.test(last)) return '我最爱吃小鱼干了\n//\n阿星喜欢榴莲你们知道吗'
    return 'SKIP'
  }, PETS, { factsQuietMs: 60_000 })
  rooms.patch(room.id, { members: ['a', 'b'] })
  rooms.send(room.id, { text: '@团子 我下周三要去北京出差', images: [] })
  await clock.advance(30_000)
  rooms.patch(room.id, { members: ['a', 'b', 'c'] })
  await clock.advance(5 * 60_000)
  const mem = (id: string) => h.pets.get(id)!.added
  assert.ok(mem('a').some((m) => m.text === 'TA下周三要去北京出差' && m.source[0].startsWith(`room:${room.id}:`)))
  assert.ok(mem('a').some((m) => m.text === '团子最爱吃小鱼干' && m.kind === 'relationship'))
  assert.equal(mem('c').length, 0, 'she joined later: none of it is hers')
  assert.ok(mem('b').some((m) => m.text === '我最爱吃小鱼干' && m.kind === 'self'))
  for (const id of ['a', 'b', 'c']) {
    assert.ok(!mem(id).some((m) => /榴莲/.test(m.text)), 'what a pet says about the user is no fact about the user')
    assert.ok(!mem(id).some((m) => /密码/.test(m.text)), 'no secrets')
  }
  await rooms.shutdown()
})

test('chatter: only when the user is away, within daily limits, never at night, and not if the user didn’t look', async () => {
  const { clock, rooms, room, h } = setup(({ petId, purpose, n }) => (purpose === 'room' ? `${petId}-冒泡${n}` : '{"facts":[]}'))
  rooms.patch(room.id, { chatter: 'normal' })
  rooms.send(room.id, { text: '我去上班啦', images: [] })
  await clock.advance(60_000)
  rooms.read(room.id)
  const startCalls = h.calls.length
  const chatterMsgs = () => rooms.store.lastMsgs(room.id, 500).filter((m) => m.meta.kind === 'chatter')
  await clock.advance(24 * 3_600_000)
  const day1 = chatterMsgs()
  assert.ok(day1.length >= 1 && day1.length <= 3, `chatter starts on day 1: ${day1.length}`)
  for (const m of day1) {
    const hr = new Date(m.ts).getHours()
    assert.ok(hr >= 9 && hr < 23, `quiet hours respected (${hr})`)
  }
  // the user never opened the room since: the second day stays silent
  const before = chatterMsgs().length
  await clock.advance(24 * 3_600_000)
  assert.equal(chatterMsgs().length, before, 'no chatter on top of unread chatter')
  rooms.read(room.id)
  await clock.advance(24 * 3_600_000)
  assert.ok(chatterMsgs().length > before, 'after reading, it may go on')
  // three days without the user: nothing in the background any more
  await clock.advance(3 * 24 * 3_600_000)
  rooms.read(room.id)
  const n = h.calls.length
  await clock.advance(2 * 24 * 3_600_000)
  assert.equal(h.calls.length, n, 'no background calls for a room the user left alone')
  assert.ok(h.calls.length > startCalls)
  await rooms.shutdown()
})

test('lively spectator banter mode and spark() chain up to 8 replies and respect stop()', async () => {
  const lines = [
    '火锅才是冬天灵魂，清汤党退散',
    '烧烤滋滋冒油完胜，你不服来辩',
    '你们俩别吵了，配海苔泡面最香',
    '小鱼干蘸辣酱才是隐藏王者吧',
    '那我投铜锅涮肉一票，芝麻酱拉满',
    '半夜聊吃的太犯规了，肚子都叫了',
    '烤五花肉卷生菜难道不比涮菜香',
    '切，等下谁请客我就站谁那边',
    '行啊那明天抽签决定吃什么好了',
    '抽签也行，但绝对不能选轻食沙拉',
  ]
  const { clock, rooms, room, roomCalls } = setup(({ purpose, n }) => {
    if (purpose !== 'room') return '{"facts":[]}'
    return lines[n % lines.length]
  })
  const patched = rooms.patch(room.id, { chatter: 'lively' })
  assert.equal(patched.chatter, 'lively')
  assert.equal(rooms.get(room.id)?.chatter, 'lively')

  await rooms.spark!(room.id, '火锅还是烧烤更香')
  await clock.advance(120_000)

  const msgs = rooms.messages(room.id, { limit: 50 }).filter((m) => m.from !== 'system' && m.from !== 'user')
  assert.ok(msgs.length >= 4 && msgs.length <= 9, `expected multi-turn banter chain (got ${msgs.length})`)
  assert.ok(new Set(msgs.map((m) => m.from)).size >= 2, 'at least two pets bantered with each other')

  const calls = roomCalls()
  assert.match(text(calls[0].req.messages.at(-1)!), /火锅还是烧烤更香/, 'first sparked prompt carries the user topic')
  assert.ok(calls.slice(1).some((c) => /围观互聊/.test(text(c.req.messages.at(-1)!))), 'reactions receive the lively spectator prompt nudge')

  // stop() immediately halts a sparked banter chain
  const beforeStop = rooms.messages(room.id, { limit: 100 }).filter((m) => m.from !== 'system').length
  await rooms.spark!(room.id, '谁最能熬夜')
  await clock.advance(500)
  rooms.stop(room.id)
  await clock.advance(120_000)
  const afterStop = rooms.messages(room.id, { limit: 100 }).filter((m) => m.from !== 'system').length
  assert.ok(afterStop - beforeStop <= 2, `stop() should halt banter promptly (added ${afterStop - beforeStop})`)
  await rooms.shutdown()
})
