// Dev-only: several pets and group chats on top of the single-pet mock in api.ts. The first pet ('main') stays in api.ts.
// MOCK_PETS=0 turns it off (one pet, no groups), MOCK_PETS=many adds a pile of pets with long names for layout checks.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChatMessage, PetProfile, PetStatus, PetSummary, Room, RoomMessage, WireEvent } from '../../src/types.ts'
import { avatarPicked, onUserText, sync } from './r4.ts'

type Ctx = {
  emit(e: WireEvent): void
  json(res: ServerResponse, data: unknown, code?: number): void
  fail(res: ServerResponse, code: number, error: string): void
  read(): Promise<any>
  main(): { profile: PetProfile | null; status: PetStatus; messages: ChatMessage[]; config: any; onboarded: boolean }
}
const now = () => Date.now()
let n = 0
const id = (p: string) => p + (++n).toString(36) + Math.random().toString(36).slice(2, 6)
const mode = process.env.MOCK_PETS ?? '1'
export const hubOn = mode !== '0'

interface Pet { id: string; profile: PetProfile | null; status: PetStatus; messages: ChatMessage[]; muted: boolean; unread: number; order: number; createdAt: number; lang: string; onboarded: boolean; provider?: PetSummary['provider'] }
const st = (activity: string, text: string, asleep = false): PetStatus => ({ activity, text, mood: '还行', moodEmoji: '', energy: 60, hunger: 40, fullness: 60, affection: 50, asleep, since: now() - 30 * 60_000 })
const prof = (name: string, avatar: string, tagline: string): PetProfile => ({ name, species: avatar.startsWith('/') ? 'dafeifish' : 'cat', avatar, tagline, userName: '你', bornAt: now() - 3 * 86400_000 })

const pets: Pet[] = []
const add = (name: string, avatar: string, status: PetStatus, lines: [ChatMessage['role'], string][], unread = 0, muted = false) => {
  let t = now() - 2 * 3600_000
  const p: Pet = { id: id('pet'), profile: prof(name, avatar, ''), status, messages: [], muted, unread, order: pets.length + 1, createdAt: now() - 86400_000, lang: 'zh-CN', onboarded: true }
  for (const [role, text] of lines) p.messages.push({ id: id('m'), role, text, images: [], ts: (t += 90_000), turnId: 't' })
  pets.push(p)
}
if (hubOn) {
  add('小黑', '🐱', st('window', '趴在窗台上晒太阳'), [['user', '小黑在干嘛'], ['pet', '晒太阳'], ['pet', '别吵']], 2)
  add('团子', '/art/avatars/sleepy.webp', st('sleep', '', true), [['pet', '今天好困'], ['user', '那就睡吧']], 0, true)
  if (mode === 'many') {
    add('Montgomery Featherstonehaugh', '🦉', st('read', 'Reading an extraordinarily long encyclopaedia entry about cephalopods'), [['pet', 'Supercalifragilisticexpialidocious notwithstanding, I remain unconvinced']], 12)
    add('蘑菇精灵小可爱今天也要加油鸭', '🍄', st('walk', '在森林里散步，顺便数一数今天长出来的新蘑菇'), [['pet', '我又长高了一毫米！']], 120)
    for (const nm of ['阿布', 'Pip', '豆豆', 'Kiwi']) add(nm, '🐧', st('daydream', '发呆'), [['pet', '嗨']])
  }
}

const rooms: Room[] = []
const roomMsgs = new Map<string, RoomMessage[]>()
const typingIn = new Map<string, Set<string>>()
if (hubOn && pets.length) {
  const r: Room = { id: id('room'), name: '', members: ['main', pets[0].id, pets[1].id], createdAt: now() - 86400_000, muted: false, chatter: 'low', unread: 3 }
  rooms.push(r)
  let t = now() - 3600_000
  const msgs: RoomMessage[] = []
  const say = (from: string, text: string, extra: Partial<RoomMessage> = {}) => { const m: RoomMessage = { id: id('rm'), roomId: r.id, from, text, images: [], ts: (t += 70_000), ...extra }; msgs.push(m); return m }
  say('system', '你建了这个群')
  say('user', '大家晚上吃什么')
  const a = say('main', '白饭', { thinking: '又问吃什么。我当然是吃白饭，这还用问吗。\n小黑肯定又要说鱼。' })
  say('main', '配海苔')
  say(pets[0].id, '鱼')
  say(pets[0].id, '你们谁有鱼', { replyTo: a.id })
  say('main', '@小黑 你自己就是猫你不会抓吗', { mentions: [pets[0].id] })
  say(pets[0].id, '', { sticker: 'meh' })
  say('user', '哈哈哈哈')
  say(pets[1].id, 'zzz…谁叫我')
  roomMsgs.set(r.id, msgs)
  r.lastMessage = { text: 'zzz…谁叫我', ts: t, from: pets[1].id }
}

/** Round 4 (r4.ts) reads and changes the other pets through these. */
export const hubPet = (pid: string) => pets.find(p => p.id === pid && p.onboarded) ?? null
export const hubPetIds = () => pets.filter(p => p.onboarded).map(p => p.id)
const summary = (p: Pet): PetSummary => (sync(p.id, p as any), {
  id: p.id, profile: p.profile, status: p.onboarded ? p.status : null, onboarded: p.onboarded, createdAt: p.createdAt, order: p.order, muted: p.muted, unread: p.unread,
  lastMessage: p.messages.length ? { text: p.messages[p.messages.length - 1].text || '[表情]', ts: p.messages[p.messages.length - 1].ts, role: p.messages[p.messages.length - 1].role } : undefined,
  lang: p.lang as PetSummary['lang'], provider: p.provider ?? null, awake: true,
})
let mainState = { muted: false, unread: 0, order: 0 }
export function list(ctx: Ctx): PetSummary[] {
  const m = ctx.main()
  const last = m.messages[m.messages.length - 1]
  const main: PetSummary = { id: 'main', profile: m.profile, status: m.profile ? m.status : null, onboarded: m.onboarded, createdAt: m.profile?.bornAt ?? 0, ...mainState,
    lastMessage: last ? { text: last.text || '[表情]', ts: last.ts, role: last.role } : undefined, lang: m.config.lang ?? 'zh-CN', provider: m.config.petProvider ?? null, awake: true }
  return [main, ...pets.map(summary)].sort((a, b) => a.order - b.order)
}
export const roomList = () => rooms
const petById = (pid: string) => pets.find(p => p.id === pid)
const nameOf = (ctx: Ctx, pid: string) => pid === 'main' ? ctx.main().profile?.name ?? '大肥鱼' : petById(pid)?.profile?.name ?? '?'

const later = (ms: number, f: () => void) => setTimeout(f, ms)
function petReply(ctx: Ctx, p: Pet, text: string) {
  later(700, () => ctx.emit({ type: 'typing', active: true, petId: p.id }))
  later(2200, () => {
    const m: ChatMessage = { id: id('m'), role: 'pet', text: /\?|？|吗/.test(text) ? '不知道' : p.profile?.name === '小黑' ? '喵' : '嗯嗯', images: [], ts: now(), turnId: id('t'),
      thinking: '他说「' + text.slice(0, 12) + '」。随便回一句吧。' }
    p.messages.push(m)
    ctx.emit({ type: 'typing', active: false, petId: p.id })
    ctx.emit({ type: 'message', message: m, petId: p.id })
    p.unread++; ctx.emit({ type: 'pets', pets: list(ctx) })
  })
}

function roomReply(ctx: Ctx, r: Room, user: RoomMessage) {
  const speakers = r.members.filter(m => user.text.includes('@' + nameOf(ctx, m)))
  const who = speakers.length ? speakers : r.members.slice(0, 2)
  who.forEach((pid, i) => {
    const set = typingIn.get(r.id) ?? new Set(); typingIn.set(r.id, set)
    later(600 + i * 300, () => ctx.emit({ type: 'room_typing', roomId: r.id, petId: pid, active: true }))
    later(2600 + i * 1700, () => {
      ctx.emit({ type: 'room_typing', roomId: r.id, petId: pid, active: false })
      const m: RoomMessage = { id: id('rm'), roomId: r.id, from: pid, text: i === 0 ? '我觉得可以' : '+1', images: [], ts: now(),
        ...(i === 0 ? { thinking: '大家在说「' + user.text.slice(0, 12) + '」。我接一句。', replyTo: user.id } : {}) }
      roomMsgs.get(r.id)!.push(m)
      r.lastMessage = { text: m.text, ts: m.ts, from: pid }
      ctx.emit({ type: 'room_message', message: m })
    })
  })
}

/** Handles pets/rooms endpoints and pet endpoints with ?pet=<id other than main>. false: not ours. */
export async function hubHandle(req: IncomingMessage, res: ServerResponse, url: URL, ctx: Ctx): Promise<boolean> {
  if (!hubOn) return false
  const p = url.pathname, m = req.method
  const seg = p.split('/').filter(Boolean)
  if (p === '/api/pets' && m === 'GET') return ctx.json(res, list(ctx)), true
  if (p === '/api/pets' && m === 'POST') {
    const b = await ctx.read()
    const egg: Pet = { id: id('pet'), profile: null, status: st('sleep', ''), messages: [], muted: false, unread: 0, order: 99, createdAt: now(), lang: b.lang ?? 'zh-CN', onboarded: false }
    pets.push(egg)
    ctx.emit({ type: 'pets', pets: list(ctx) })
    return ctx.json(res, summary(egg)), true
  }
  if (seg[1] === 'pets' && seg[2]) {
    const pid = decodeURIComponent(seg[2])
    const pet = petById(pid)
    if (pid !== 'main' && !pet) return ctx.fail(res, 404, '没有这条鱼'), true
    if (m === 'DELETE') {
      if (pid === 'main') return ctx.fail(res, 400, '模拟服务器里第一条不能送走'), true
      pets.splice(pets.indexOf(pet!), 1)
      for (const r of rooms) r.members = r.members.filter(x => x !== pid)
      ctx.emit({ type: 'pets', pets: list(ctx) }); ctx.emit({ type: 'rooms', rooms })
      return ctx.json(res, { ok: true, pets: list(ctx) }), true
    }
    if (m === 'PATCH') {
      const b = await ctx.read()
      const tgt = pid === 'main' ? mainState : pet!
      if (typeof b.muted === 'boolean') tgt.muted = b.muted
      if (typeof b.order === 'number') {
        const all = list(ctx).map(x => x.id).filter(x => x !== pid)
        all.splice(b.order, 0, pid)
        all.forEach((x, i) => { if (x === 'main') mainState.order = i; else petById(x)!.order = i })
      }
      if (b.lang) { if (pid === 'main') ctx.main().config.lang = b.lang; else pet!.lang = b.lang }
      if (b.provider !== undefined) { if (pid === 'main') ctx.main().config.petProvider = b.provider; else pet!.provider = b.provider }
      if (b.name) { const pr = pid === 'main' ? ctx.main().profile : pet!.profile; if (pr) pr.name = b.name }
      ctx.emit({ type: 'pets', pets: list(ctx) })
      return ctx.json(res, list(ctx).find(x => x.id === pid)), true
    }
    if (seg[3] === 'read') {
      if (pid === 'main') mainState.unread = 0; else pet!.unread = 0
      return ctx.json(res, { ok: true }), true
    }
  }
  if (p === '/api/rooms' && m === 'GET') return ctx.json(res, rooms), true
  if (p === '/api/rooms' && m === 'POST') {
    const b = await ctx.read()
    const r: Room = { id: id('room'), name: b.name ?? '', members: b.members ?? [], createdAt: now(), muted: false, chatter: 'low', unread: 0 }
    rooms.push(r); roomMsgs.set(r.id, [{ id: id('rm'), roomId: r.id, from: 'system', text: '你建了这个群', images: [], ts: now() }])
    ctx.emit({ type: 'rooms', rooms })
    return ctx.json(res, r), true
  }
  if (seg[1] === 'rooms' && seg[2]) {
    const r = rooms.find(x => x.id === decodeURIComponent(seg[2]))
    if (!r) return ctx.fail(res, 404, '这个群已经不在了'), true
    if (m === 'PATCH') {
      const b = await ctx.read()
      const before = r.members
      Object.assign(r, Object.fromEntries(Object.entries(b).filter(([k]) => ['name', 'members', 'muted', 'chatter'].includes(k))))
      const msgs = roomMsgs.get(r.id)!
      for (const x of r.members.filter(x => !before.includes(x))) msgs.push({ id: id('rm'), roomId: r.id, from: 'system', text: `${nameOf(ctx, x)} 进群了`, images: [], ts: now() })
      for (const x of before.filter(x => !r.members.includes(x))) msgs.push({ id: id('rm'), roomId: r.id, from: 'system', text: `${nameOf(ctx, x)} 退出了群聊`, images: [], ts: now() })
      ctx.emit({ type: 'rooms', rooms })
      return ctx.json(res, r), true
    }
    if (m === 'DELETE') { rooms.splice(rooms.indexOf(r), 1); ctx.emit({ type: 'rooms', rooms }); return ctx.json(res, { ok: true }), true }
    if (seg[3] === 'messages' && m === 'GET') {
      const all = roomMsgs.get(r.id) ?? []
      const before = url.searchParams.get('before'), limit = Number(url.searchParams.get('limit')) || 50
      const end = before ? all.findIndex(x => x.id === before) : all.length
      return ctx.json(res, all.slice(Math.max(0, end - limit), end < 0 ? 0 : end)), true
    }
    if (seg[3] === 'messages' && m === 'POST') {
      const b = await ctx.read()
      const msg: RoomMessage = { id: id('rm'), roomId: r.id, from: 'user', text: b.text ?? '', images: (b.images ?? []).map((i: string) => ({ id: i, url: '/files/' + i })),
        sticker: b.sticker, ts: now(), clientId: b.clientId, replyTo: b.replyTo }
      roomMsgs.get(r.id)!.push(msg)
      r.lastMessage = { text: msg.text, ts: msg.ts, from: 'user' }
      ctx.emit({ type: 'room_message', message: msg })
      roomReply(ctx, r, msg)
      return ctx.json(res, msg), true
    }
    if (seg[3] === 'read') { r.unread = 0; return ctx.json(res, { ok: true }), true }
    return ctx.json(res, { ok: true }), true
  }

  // pet endpoints for the other pets
  const pid = url.searchParams.get('pet')
  if (!pid || pid === 'main') return false
  const pet = petById(pid)
  if (!pet) return ctx.fail(res, 404, '没有这条鱼'), true
  if (p === '/api/boot') {
    const mm = ctx.main()
    return ctx.json(res, { onboarded: pet.onboarded, hasKey: true, profile: pet.profile, status: pet.onboarded ? pet.status : null, config: { ...mm.config, lang: pet.lang, onboarded: pet.onboarded }, context: null, approvals: [], local: true, knowledge: 'normal', pets: list(ctx), rooms }), true
  }
  if (p === '/api/messages' && m === 'GET') {
    const before = Number(url.searchParams.get('before')) || Infinity, limit = Number(url.searchParams.get('limit')) || 50
    return ctx.json(res, pet.messages.filter(x => x.ts < before).slice(-limit)), true
  }
  if (p === '/api/messages' && m === 'POST') {
    const b = await ctx.read()
    const msg: ChatMessage = { id: id('m'), role: 'user', text: b.text ?? '', images: (b.images ?? []).map((i: string) => ({ id: i, url: '/files/' + i })), sticker: b.sticker, ts: now(), turnId: id('t'), clientId: b.clientId }
    pet.messages.push(msg)
    ctx.emit({ type: 'message', message: msg, petId: pet.id })
    petReply(ctx, pet, msg.text)
    onUserText(pet.id, msg.text)
    return ctx.json(res, msg), true
  }
  if (p === '/api/status') return sync(pet.id, pet as any), ctx.json(res, pet.status), true
  if (p === '/api/life/today') return ctx.json(res, [{ ts: now() - 3600_000, text: pet.status.text || '睡觉', activity: pet.status.activity }]), true
  if (p === '/api/activity' && m === 'GET') return ctx.json(res, { current: null, recent: [] }), true
  if (p === '/api/onboarding' && m === 'POST') {
    const { answers } = await ctx.read()
    await new Promise(r => setTimeout(r, 900))
    pet.profile = prof(answers.name || '新来的', !answers.species || answers.species === 'dafeifish' ? '/art/avatars/rice.webp' : '🥚', '')
    pet.onboarded = true; pet.order = list(ctx).length
    ctx.emit({ type: 'pets', pets: list(ctx) })
    return ctx.json(res, { profile: pet.profile, intro: `我是${pet.profile.name}。刚出来，有点晕。` }), true
  }
  if (p === '/api/avatar' && m === 'PUT') {
    const b = await ctx.read()
    if (!pet.profile) return ctx.fail(res, 400, '她还没出生'), true
    pet.profile.avatar = b.id ? `/art/avatars/${b.id}.webp` : b.fileId ? '/files/' + b.fileId : b.emoji ?? pet.profile.avatar
    avatarPicked(pet.id)
    ctx.emit({ type: 'pets', pets: list(ctx) })
    return ctx.json(res, pet.profile), true
  }
  if (p === '/api/settings' && m === 'PATCH') {
    const b = await ctx.read()
    if (b.lang) pet.lang = b.lang
    return ctx.json(res, { ...ctx.main().config, lang: pet.lang }), true
  }
  if (p === '/api/typing' || p === '/api/stop') return ctx.json(res, { ok: true }), true
  return false // everything else: the main pet's answer is good enough for a mock
}

/** Now and then something happens in the other pets' lives. */
export function tick(ctx: Ctx) {
  if (!hubOn || !pets.length) return
  const p = pets[0]
  p.status = { ...p.status, text: p.status.text === '趴在窗台上晒太阳' ? '在纸箱里打滚' : '趴在窗台上晒太阳', since: now() }
  sync(p.id, p as any)
  ctx.emit({ type: 'status', status: p.status, petId: p.id })
}
