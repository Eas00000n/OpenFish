import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Lang, LlmMessage } from '../../src/types.ts'
import { saveFile } from '../../src/core/files.ts'
import { createRooms } from '../../src/rooms/index.ts'
import { imageNote, roomPrompt, type RoomMemberInfo } from '../../src/rooms/prompt.ts'
import { fakeClock, fakeHub, type PetSpec } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAJJRU5ErkJggg==', 'base64')
const msgText = (m: LlmMessage) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n') : '')

test('roomPrompt includes self/peer appearance, image identity rule, and anti-echo rule in all 4 languages', () => {
  const members: RoomMemberInfo[] = [
    { name: '大肥鱼', species: '鲸鱼', roomStyle: 'dafeifish', desc: '懒洋洋', self: false },
    { name: '哈基米', species: '哈基米', roomStyle: 'hakimi', desc: '毒舌猫娘', self: true },
    { name: '阿橘', species: '橘猫', desc: '爱晒太阳', self: false },
  ]

  const expectations: Record<Lang, { selfMark: RegExp; whaleLook: RegExp; hakimiLook: RegExp; imageRule: RegExp; antiEchoRule: RegExp; noteCheck: RegExp }> = {
    'zh-CN': {
      selfMark: /哈基米（你自己）/,
      whaleLook: /大肥鱼：鲸鱼，外观：蓝白胖鲸鱼/,
      hakimiLook: /外观：紫发猫娘/,
      imageRule: /绝不要默认图里的角色就是你自己[\s\S]*另一个人\/角色/,
      antiEchoRule: /绝不照抄、改写或复读别人的反应和句式[\s\S]*SKIP/,
      noteCheck: /对照你自己和群里其他成员的外观确认图里到底是谁/,
    },
    'zh-TW': {
      selfMark: /哈基米（你自己）/,
      whaleLook: /大肥鱼：鲸鱼，外觀：藍白胖鯨魚/,
      hakimiLook: /外觀：紫髮貓娘/,
      imageRule: /絕不要預設圖裡的角色就是你自己[\s\S]*另一個人\/角色/,
      antiEchoRule: /絕不照抄、改寫或複讀別人的反應和句式[\s\S]*SKIP/,
      noteCheck: /對照你自己和群裡其他成員的外觀確認圖裡到底是誰/,
    },
    en: {
      selfMark: /哈基米 \(you\)/,
      whaleLook: /大肥鱼: 鲸鱼; look: blue-and-white chubby whale/,
      hakimiLook: /look: purple-haired catgirl/,
      imageRule: /Never automatically assume a character in an image is yourself[\s\S]*another character/,
      antiEchoRule: /never copy, paraphrase, or echo another member's reaction or sentence pattern[\s\S]*SKIP/,
      noteCheck: /don't assume it's you, and don't echo/,
    },
    ja: {
      selfMark: /哈基米（あなた自身）/,
      whaleLook: /大肥鱼：鲸鱼、見た目：青と白のぽっちゃりクジラ/,
      hakimiLook: /見た目：紫髪の猫耳少女/,
      imageRule: /画像の中のキャラを勝手に自分だと思い込まないこと[\s\S]*別のメンバー/,
      antiEchoRule: /他の子の反応や言い回しを真似・言い換え・復唱しない[\s\S]*SKIP/,
      noteCheck: /自分だと思い込まない・他の子の反応を繰り返さない/,
    },
  }

  for (const lang of ['zh-CN', 'zh-TW', 'en', 'ja'] as const) {
    const out = roomPrompt(lang, {
      room: '鱼塘群',
      user: '阿星',
      me: '哈基米',
      kid: false,
      members,
    })
    const exp = expectations[lang]
    assert.match(out, exp.selfMark, `${lang}: marks self clearly`)
    assert.match(out, exp.whaleLook, `${lang}: includes peer whale appearance`)
    assert.match(out, exp.hakimiLook, `${lang}: includes self catgirl appearance`)
    assert.ok(out.includes('阿橘') && out.includes('橘猫'), `${lang}: includes custom peer species`)
    assert.match(out, exp.imageRule, `${lang}: includes image self-identity rule`)
    assert.match(out, exp.antiEchoRule, `${lang}: includes anti-echo rule`)
    assert.match(imageNote(lang), exp.noteCheck, `${lang}: imageNote reinforces identity and anti-echo`)
  }
})

test('multi-pet image turn runs sequentially so later speakers see earlier replies and member appearances', async () => {
  const specs: PetSpec[] = [
    { id: 'whale', name: '大肥鱼', species: '大肥鱼', tagline: '爱躺平', persona: '你是「大肥鱼」，一条蓝白胖鲸鱼。' },
    { id: 'catgirl', name: '哈基米', species: '哈基米', tagline: '毒舌', persona: '你是「哈基米」，一只紫发猫娘。' },
    { id: 'custom', name: '阿橘', species: '橘猫', tagline: '贪吃', persona: '你是「阿橘」，一只胖橘猫。' },
  ]
  const clock = fakeClock()
  const callOrder: { petId: string; startedAt: number; finishedAt: number; lastText: string; systemText: string }[] = []

  const h = fakeHub(clock, specs, async ({ petId, req, last, purpose }) => {
    if (purpose !== 'room') return '{"facts":[]}'
    const startedAt = clock.now()
    // Simulate a slow vision LLM response (8s) — longer than the gap between scheduled speaker delays.
    await clock.sleep(8_000, req.signal)
    const finishedAt = clock.now()
    callOrder.push({
      petId,
      startedAt,
      finishedAt,
      lastText: last,
      systemText: msgText(req.messages[1]),
    })
    return `${petId}的独特看法`
  })

  const rooms = createRooms(h.hub, { clock, seed: 7, autoStart: false })
  rooms.start()
  const room = rooms.create({ name: '群聊测试', members: ['whale', 'catgirl', 'custom'] })

  // Upload an image to one pet's file store and send it to all 3 members in the group.
  const img = saveFile(h.hub.pets.get('whale')!, PNG, 'image/png')
  rooms.send(room.id, { text: '@大肥鱼 @哈基米 @阿橘 大家快看这张图', images: [img.id] })

  await clock.advance(180_000)
  await rooms.idle()

  assert.ok(callOrder.length >= 3, `expected at least 3 room calls, got ${callOrder.length}`)
  const firstThree = callOrder.slice(0, 3)
  assert.deepEqual(new Set(firstThree.map((c) => c.petId)), new Set(['whale', 'catgirl', 'custom']), 'all 3 addressed pets should answer')

  // Verify strict non-overlapping sequential execution across all calls in the room.
  for (let i = 1; i < callOrder.length; i++) {
    assert.ok(
      callOrder[i].startedAt >= callOrder[i - 1].finishedAt,
      `speaker ${i} (${callOrder[i].petId}) started at ${callOrder[i].startedAt} before speaker ${i - 1} (${callOrder[i - 1].petId}) finished at ${callOrder[i - 1].finishedAt}`,
    )
  }

  // Verify 2nd speaker sees 1st speaker's posted reply in its LLM context, and 3rd sees both 1st and 2nd.
  assert.ok(
    firstThree[1].lastText.includes(`${firstThree[0].petId}的独特看法`),
    `2nd speaker (${firstThree[1].petId}) must see 1st speaker's reply in context, got:\n${firstThree[1].lastText}`,
  )
  assert.ok(
    firstThree[2].lastText.includes(`${firstThree[0].petId}的独特看法`) &&
      firstThree[2].lastText.includes(`${firstThree[1].petId}的独特看法`),
    `3rd speaker (${firstThree[2].petId}) must see both prior replies in context, got:\n${firstThree[2].lastText}`,
  )

  // Verify each speaker got appearance hints + image identity reminder on the image turn.
  for (const c of firstThree) {
    assert.match(c.systemText, /大肥鱼.*外观：蓝白胖鲸鱼/, 'whale appearance included in member list')
    assert.match(c.systemText, /哈基米.*外观：紫发猫娘/, 'hakimi appearance included in member list')
    assert.match(c.systemText, /阿橘.*橘猫/, 'custom pet species included in member list')
    assert.match(c.lastText, /对照你自己和群里其他成员的外观确认图里到底是谁/, 'imageNote present on image turn')
  }

  await rooms.shutdown()
})
