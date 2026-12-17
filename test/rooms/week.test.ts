// A simulated week: the user and four pets in one group, scripted model, fake clock.
// Measures how many pets answer a user message, how long pet-to-pet chains get, and model calls per user message.
// Set ROOMS_TRANSCRIPT=1 to print a few sessions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRooms } from '../../src/rooms/index.ts'
import { rng } from '../../src/life/util.ts'
import { fakeClock, fakeHub, type PetSpec, type Script } from './helpers.ts'

const PETS: PetSpec[] = [
  { id: 'fish', name: '大肥鱼', species: '鲸鱼', persona: '你是「大肥鱼」，一条懒洋洋的鲸鱼，话少。最爱吃海苔，平时喜欢睡觉、看动漫。', sleep: [0, 9] },
  { id: 'tuan', name: '团子', species: '猫', persona: '你是「团子」，一只话多的猫，活泼，爱抬杠。最爱吃小鱼干，平时喜欢打游戏、晒太阳。', sleep: [2, 10] },
  { id: 'mi', name: '小咪', species: '仓鼠', persona: '你是「小咪」，一只安静内向的仓鼠。最爱吃瓜子，平时喜欢看书、做手工。', sleep: [23, 7] },
  { id: 'mochi', name: 'Mochi', species: 'dog', lang: 'en', persona: 'You are Mochi, an outgoing dog. Loves sausages, likes running and books.', sleep: [1, 8] },
]
const NAME: Record<string, string> = { fish: '大肥鱼', tuan: '团子', mi: '小咪', mochi: 'Mochi', user: '阿星', system: '系统' }

const BANK: Record<string, Record<string, string[]>> = {
  fish: { food: ['海苔泡面了解一下', '我只想吃海苔'], game: ['你们玩吧我看着', '游戏好累'], work: ['上班好惨，抱抱', '下班了没'], sleep: ['我已经在床上了', '困死了'], any: ['嗯…', '我刚醒', '有点道理', '[表情包:sleepy]'] },
  tuan: { food: ['小鱼干天下第一', '火锅！火锅！', '@大肥鱼 你又只吃海苔'], game: ['来来来开黑', '我昨天又输了，气死'], work: ['老板都一个样', '摸鱼才是正经事'], sleep: ['才几点就睡？', '我还能再玩三把'], any: ['哈哈哈哈', '真的假的', '@小咪 你怎么看', '我不信', '你们都好无聊'] },
  mi: { food: ['我吃瓜子就行', '想喝热的'], game: ['我不太会玩', '看你们玩'], work: ['辛苦了', '早点休息'], sleep: ['晚安', '我也睡了'], any: ['嗯嗯', '我在看书', '…', '好像是'] },
  mochi: { food: ['sausage time!!', 'can we get takeout'], game: ['I suck at this game lol', 'teach me'], work: ['ugh work', 'go home already'], sleep: ['night night', 'nap squad'], any: ['lol', 'wait what', 'same', 'that sounds fun', '@团子 you again?'] },
}
const topicOf = (s: string) => (/吃|火锅|饭|饿|food|eat/.test(s) ? 'food' : /游戏|玩|开黑|game/.test(s) ? 'game' : /上班|老板|加班|work/.test(s) ? 'work' : /睡|困|晚安|night/.test(s) ? 'sleep' : 'any')

const USER_LINES = [
  '今天好冷啊', '晚上吃啥', '你们晚上吃啥', '我刚下班', '老板又让我加班', '@团子 今晚开黑吗', '小咪在干嘛', '哈哈', '嗯', '好困',
  '有人想吃火锅吗', '@大肥鱼 醒了没', '今天发生了个好玩的事', '我买了个新键盘', 'Mochi what are you up to', '晚安', '你们都好吵', '好的', '这游戏好难',
  '周末去哪玩', '大家觉得我该不该换工作', '@小咪 在看什么书', '笑死', '今天下雨了', '刚吃完饭',
]

test('a simulated week with four pets', async () => {
  const clock = fakeClock(new Date(2026, 11, 14, 8, 0).getTime())
  const r = rng(2026)
  const script: Script = ({ petId, req, last, why, purpose }) => {
    if (purpose === 'room.facts') return '{"facts":[]}'
    if (purpose === 'room.compact') return '## 群里每个人\n- 阿星常加班'
    const lines = last.split(/<备注>|<note>/)[0].trim().split('\n').filter((l) => /^\[/.test(l))
    const lastLine = lines.at(-1) ?? ''
    const optional = /SKIP/.test(why) && !/@ 了你|@-ed you/.test(why)
    if (optional && r() < (petId === 'mi' ? 0.6 : 0.4)) return 'SKIP'
    // now and then a model echoes the one before it or opens with "as X said": the room must catch that
    const other = lines.filter((l) => !l.startsWith('[你自己]') && !l.startsWith('[you]') && !l.startsWith('[阿星]')).at(-1)
    if (other && r() < 0.08) return other.replace(/^\[[^\]]+\]\s*/, '')
    const bank = BANK[petId][topicOf(lastLine)] ?? BANK[petId].any
    const pick = (xs: string[]) => xs[Math.floor(r() * xs.length)]
    const first = (r() < 0.05 ? '同意楼上，' : '') + pick(bank)
    void req
    return r() < 0.3 ? `${first}\n//\n${pick(BANK[petId].any)}` : first
  }
  const h = fakeHub(clock, PETS, script)
  const rooms = createRooms(h.hub, { clock, seed: 99, autoStart: false })
  rooms.start()
  const room = rooms.create({ name: '一家子', members: PETS.map((p) => p.id) })
  rooms.patch(room.id, { chatter: 'normal' })

  const sessions: { from: number; to: number }[] = []
  for (let day = 0; day < 7; day++) {
    const base = new Date(2026, 11, 14 + day, 0, 0).getTime()
    for (const [hh, mm] of [[12, 20], [19, 30], [22, 10]]) {
      if (r() < 0.2) continue
      await clock.set(base + (hh * 60 + mm + Math.floor(r() * 30)) * 60_000)
      const from = clock.now()
      rooms.read(room.id)
      const n = 4 + Math.floor(r() * 5)
      for (let i = 0; i < n; i++) {
        rooms.userTyping(room.id, true)
        await clock.advance(3000 + r() * 5000)
        rooms.send(room.id, { text: USER_LINES[Math.floor(r() * USER_LINES.length)], images: [] })
        await clock.advance(20_000 + r() * 100_000)
        rooms.read(room.id)
      }
      await clock.advance(5 * 60_000)
      sessions.push({ from, to: clock.now() })
    }
  }
  await clock.advance(3_600_000)

  // ---- metrics ----
  const all = rooms.store.lastMsgs(room.id, 100_000)
  // per user message: who answered before the user wrote again (what the user sees)
  const dist = [0, 0, 0, 0]
  let longest = 0, stickerOnly = 0
  const userIdx = all.map((m, i) => (m.from === 'user' ? i : -1)).filter((i) => i >= 0)
  for (let k = 0; k < userIdx.length; k++) {
    const after = all.slice(userIdx[k] + 1, userIdx[k + 1] ?? all.length).filter((m) => m.from !== 'system' && !m.meta.chatter)
    const answers = new Set(after.filter((m) => m.meta.kind === 'answer').map((m) => m.from))
    dist[Math.min(3, answers.size)]++
    if (after.length && after.every((m) => m.sticker && !m.text)) stickerOnly++
    let chain = 0
    for (let i = 0; i < after.length; i++) if (after[i].meta.kind === 'react' && (i === 0 || after[i - 1].from !== after[i].from)) chain++
    longest = Math.max(longest, chain)
  }
  const windows = userIdx
  const userMsgs = all.filter((m) => m.from === 'user').length
  const chatterStarts = all.filter((m) => m.meta.kind === 'chatter').length
  const roomCalls = h.calls.filter((c) => c.req.purpose === 'room')
  const chatterCalls = roomCalls.filter((c) => /群里安静了一阵|quiet for a while/.test(JSON.stringify(c.req.messages.at(-1)))).length
  const share = dist.map((d) => Math.round((d / windows.length) * 100))
  const cost = rooms.cost(room.id)
  const dupDropped = all.filter((m, i) => m.from !== 'user' && m.text && !/^(?:哈+|lol)$/.test(m.text) && all.slice(Math.max(0, i - 3), i).some((o) => o.from !== 'user' && o.from !== m.from && o.text === m.text)).length
  console.log(`# week: ${userMsgs} user messages; answered by 0/1/2/3+ pets: ${share.join('% / ')}% (sticker only: ${stickerOnly})`)
  console.log(`# longest pet-to-pet chain: ${longest}; room calls ${roomCalls.length} (${(roomCalls.length - chatterCalls) / userMsgs} per user message, chatter ${chatterCalls}); chatter starts ${chatterStarts}`)
  console.log(`# cache hit rate ${Math.round(cost.hitRate * 100)}%, all calls incl. facts ${cost.calls}; echoed lines left in the room: ${dupDropped}`)

  if (process.env.ROOMS_TRANSCRIPT) {
    for (const s of [sessions[1], sessions[6], sessions.at(-1)!]) {
      console.log('\n# ----', new Date(s.from).toLocaleString('zh-CN', { hour12: false }))
      for (const m of all.filter((x) => x.ts >= s.from && x.ts <= s.to))
        console.log(`# ${new Date(m.ts).toTimeString().slice(0, 8)} ${NAME[m.from]}${m.meta.kind ? `(${m.meta.kind})` : ''}: ${m.text}${m.sticker ? ` [${m.sticker}]` : ''}`)
    }
    const chat = all.filter((m) => m.meta.chatter)
    console.log('\n# ---- chatter while the user was away')
    for (const m of chat.slice(0, 12)) console.log(`# ${new Date(m.ts).toLocaleString('zh-CN', { hour12: false })} ${NAME[m.from]}: ${m.text}${m.sticker ? ` [${m.sticker}]` : ''}`)
  }

  assert.ok(share[1] >= 40, 'one pet answering is the usual case')
  assert.ok(share[0] >= 3 && share[0] <= 30, 'some messages get no answer (or only a sticker)')
  assert.ok(share[2] >= 8 && share[2] <= 45)
  assert.ok(share[3] <= 15, 'everybody answering is rare')
  assert.ok(longest <= 3, 'pet-to-pet chains stay short')
  assert.ok((roomCalls.length - chatterCalls) / userMsgs < 3, 'calls per user message stay low')
  assert.ok(chatterStarts <= 7 * 3)
  assert.equal(dupDropped, 0, 'echoes are dropped')
  for (const m of all) if (m.meta.chatter) assert.ok(new Date(m.ts).getHours() >= 9 && new Date(m.ts).getHours() < 24)
  await rooms.shutdown()
})
