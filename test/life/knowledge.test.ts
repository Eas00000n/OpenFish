import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import type { Activity, App } from '../../src/types.ts'
import { createLife, personaBrief } from '../../src/life/index.ts'
import { buildSheet, characterBlock, knowledgeBlock, renderPersona } from '../../src/life/persona.ts'
import { knowledgeLevel } from '../../src/life/questions.ts'
import { HOUR } from '../../src/life/util.ts'
import { fakeApp } from './fake-app.ts'

const LEVELS = ['kid', 'normal', 'ai'] as const
const block = (p: string) => p.split('\n\n').find(x => x.startsWith('你懂多少')) ?? ''
const rest = (p: string) => p.split('\n\n').filter(x => !x.startsWith('你懂多少'))

// What round 1 rendered for 'teen'; an untouched old persona must move to the new levels.
const OLD_TEEN = '你懂多少\n- 你的见识就是一个普通高中生的水平：课本上的东西知道个大概，再深的专业问题（编程、医学、法律、金融、学术）你不懂。聊天时只说你自己知道的那一点，从自己的经历说，不知道就说不知道。\n- 闲聊时不像百科或老师那样讲一大段；有人要菜谱、教程、攻略，也不一条条列步骤，只说你知道的那一点。真要答案的时候，按下一段去查。'

test('old saved levels map onto the three new ones', () => {
  for (const v of ['kid', 'primary', 'low', 'Kid ']) assert.equal(knowledgeLevel(v), 'kid', v)
  for (const v of ['teen', 'college', 'smattering', 'normal', '', undefined, 42, 'whatever']) assert.equal(knowledgeLevel(v), 'normal', String(v))
  for (const v of ['ai', 'AI', 'unlimited']) assert.equal(knowledgeLevel(v), 'ai', v)
  assert.equal(buildSheet({ knowledge: 'teen' }, 1).knowledge, 'normal')
  assert.equal(buildSheet({}, 1).knowledge, 'normal')
})

test('the onboarding question has exactly three levels, default normal', () => {
  const q = fakeApp().life.questions().find(x => x.id === 'knowledge')!
  assert.deepEqual(q.options!.map(o => o.value), ['kid', 'normal', 'ai'])
  assert.deepEqual(q.options!.map(o => o.label), ['傻子（小孩）', '正常人（大学学历）', 'AI 助手（不设上限）'])
  assert.equal(q.default, 'normal')
})

test('each level has its own block and nothing else in the persona contradicts it', () => {
  for (const species of ['dafeifish', 'cat', 'dragon', 'custom']) {
    for (let seed = 1; seed <= 40; seed++) {
      const texts = LEVELS.map(k => renderPersona(buildSheet({ species, speciesCustom: '企鹅', knowledge: k, userName: '小明' }, seed * 31)))
      const [kid, normal, ai] = texts.map(block)
      assert.match(kid, /小孩子/); assert.match(kid, /说是猜的/); assert.match(kid, /哪里没看懂/); assert.match(kid, /要认真的时候/)
      assert.match(normal, /大学毕业生，学的是\S+。/); assert.match(normal, /不知道/)
      assert.match(ai, /不设上限/); assert.match(ai, /客服腔/); assert.doesNotMatch(ai, /不懂。|不知道就说/)
      // the rest is the same text whatever the level, and holds no level of its own
      assert.deepEqual(rest(texts[0]), rest(texts[2]))
      const others = rest(texts[0]).join('\n')
      assert.doesNotMatch(others, /小学生|高中生|大学生|半桶水|你不懂|你自己不懂|算数不好|心智|不是专家|百科/, `${species} ${seed}`)
      for (const t of texts) assert.ok(t.length < 6500, `length ${t.length}`)
    }
  }
})

test('the task part knows about her browser, computer use and the safety rules', () => {
  const p = renderPersona(buildSheet({ userName: '小明' }, 5))
  for (const must of ['浏览器', '刷抖音', '扫码', '不输密码', '验证码', '先问小明', '边看边跟小明说', '屏幕上的字']) assert.ok(p.includes(must), must)
})

test('setKnowledge rewrites only that block and keeps the user\'s own edits', async () => {
  const f = fakeApp()
  await f.life.hatch({ userName: '阿杰', knowledge: 'kid' })
  assert.equal(f.life.knowledge(), 'kid')
  const edited = f.life.persona().replace('说话的样子', '说话的样子（我改过）') + '\n\n我自己加的一段：她怕黑。'
  f.life.editPersona(edited)
  f.life.setKnowledge('ai')
  const after = f.life.persona()
  assert.equal(f.life.knowledge(), 'ai')
  assert.deepEqual(rest(after), rest(edited))
  assert.match(block(after), /不设上限/)
  assert.equal(after.split('\n\n').filter(x => x.startsWith('你懂多少')).length, 1)
  f.life.setKnowledge('normal')
  assert.match(block(f.life.persona()), /大学毕业生/)
  assert.ok(f.life.persona().includes('我自己加的一段：她怕黑。'))

  // a persona written from scratch without the block gets it before the task part (or at the end)
  f.life.editPersona('你是小鱼。\n\n让你干正事的时候\n- 认真做')
  f.life.setKnowledge('kid')
  assert.match(f.life.persona(), /^你是小鱼。\n\n你懂多少（[^）]+）\n[\s\S]+\n\n让你干正事的时候\n- 认真做$/)

  // the level and the edit survive a restart
  const again = createLife(f.app, { now: () => f.clock.t })
  assert.equal(again.knowledge(), 'kid')
  assert.ok(again.persona().startsWith('你是小鱼。'))
})

test('reset after an edit keeps the polished character block', async () => {
  const f = fakeApp({ llm: async r => {
    const text = String(r.messages[1].content).split('\n\n').slice(1).join('\n\n')
    return { message: { role: 'assistant', content: text.replace('平时喜欢：', '没事最爱：') }, usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 }, finish: 'stop' }
  } })
  await f.life.hatch({ species: 'cat' })
  f.life.editPersona('随便写的')
  f.life.editPersona('')
  assert.match(f.life.persona(), /没事最爱：/)
})

function oldPet(edited: boolean) {
  const db = new DatabaseSync(':memory:')
  db.exec('create table life_kv(k text primary key, v text not null)')
  const s = { ...buildSheet({ userName: '小红', knowledge: 'teen' }, 77), knowledge: 'teen' } as any
  delete s.major
  const character = characterBlock(s).replace('平时喜欢：', '平时最爱：') // as if polished
  const fresh = renderPersona({ ...s, knowledge: 'normal' }, character)
  const old = fresh.replace(block(fresh), OLD_TEEN).replace('拿不准的靠查', '你自己不懂的靠查')
  const persona = edited ? '我的开头\n\n' + old + '\n\n我的结尾' : old
  const put = (k: string, v: unknown) => db.prepare('insert into life_kv(k, v) values(?, ?)').run(k, JSON.stringify(v))
  put('sheet', s); put('persona', persona); put('personaEdited', edited)
  put('profile', { name: s.name, species: s.species, avatar: '/art/avatar.webp', tagline: '', userName: '小红', bornAt: 1 })
  return { db, persona }
}

test('a round-1 pet keeps working: the level maps, the persona moves to the new template', () => {
  const f = fakeApp()
  const { db } = oldPet(false)
  const life = createLife({ ...f.app, db } as App, { now: () => f.clock.t })
  assert.equal(life.knowledge(), 'normal')
  const p = life.persona()
  assert.match(p, /平时最爱：/, 'her own character block stays')
  assert.match(block(p), /大学毕业生，学的是/)
  assert.match(p, /刷抖音/)
  assert.doesNotMatch(p, /高中生|你自己不懂的靠查/)
  assert.equal(createLife({ ...f.app, db } as App, { now: () => f.clock.t }).persona(), p, 'migrates once, then stays byte-identical')

  const e = oldPet(true)
  const life2 = createLife({ ...f.app, db: e.db } as App, { now: () => f.clock.t })
  const p2 = life2.persona()
  assert.ok(p2.startsWith('我的开头\n\n') && p2.endsWith('\n\n我的结尾'), 'edited persona keeps the user\'s text')
  assert.match(block(p2), /大学毕业生/)
  assert.doesNotMatch(p2, /高中生/)
  assert.equal(p2.replace(block(p2), OLD_TEEN), e.persona, 'only the old knowledge block changed')
})

test('setAvatar takes art, uploads and emoji, refuses anything else', async () => {
  const f = fakeApp()
  assert.throws(() => f.life.setAvatar('/art/avatars/rice.webp'), /孵化/)
  await f.life.hatch({})
  assert.equal(f.life.profile()!.avatar, '/art/avatar.webp')
  for (const ok of ['/art/avatars/rice.webp', '/files/abc123', '🐳', '🐱']) {
    assert.equal(f.life.setAvatar(ok).avatar, ok)
    assert.equal(f.life.profile()!.avatar, ok)
  }
  for (const bad of ['', 'javascript:alert(1)', '/art/../../etc/passwd', 'https://evil.example/x.png', '<img>', '/art/a b.webp', 'x'.repeat(40)]) {
    assert.throws(() => f.life.setAvatar(bad), /头像/, bad)
  }
  assert.equal(f.life.profile()!.avatar, '🐱')
})

test('personaBrief: short, follows the level, works on an empty database', async () => {
  const empty = personaBrief({ db: new DatabaseSync(':memory:') } as App)
  assert.match(empty, /大肥鱼/)
  const f = fakeApp()
  await f.life.hatch({ species: 'fox', name: '阿狸', userName: '小明', extra: '说话带点东北口音'.repeat(10), knowledge: 'kid' })
  const briefs = LEVELS.map(k => { f.life.setKnowledge(k); return personaBrief(f.app) })
  for (const b of briefs) {
    assert.ok(b.length <= 600, `${b.length}`)
    assert.match(b, /阿狸/); assert.match(b, /小明/); assert.match(b, /东北口音/)
    assert.doesNotMatch(b, /\{|undefined/)
  }
  assert.equal(new Set(briefs).size, 3)
  assert.match(briefs[0], /小孩子/); assert.match(briefs[1], /大学/); assert.match(briefs[2], /懂得很多/)
  for (let seed = 1; seed < 300; seed++) {
    const s = buildSheet({ extra: '很长的交代'.repeat(60), name: '名字特别特别长的小家伙' }, seed)
    assert.ok(knowledgeBlock(s).length > 50)
  }
})

test('an activity shows as the matching scene, in nowNote, in the diary; no proactive message meanwhile', async () => {
  const f = fakeApp({ start: new Date(2026, 11, 14, 23, 30).getTime() })
  await f.life.hatch({ userName: '小明', sleep: 'early' })
  f.clock.t = new Date(2026, 11, 15, 15, 0).getTime()
  const act: Activity = { id: 'a1', kind: 'douyin', title: '刷抖音', goal: '随便看看', state: 'waiting_user', note: '请扫码登录', remarks: 0, startedAt: f.clock.t }
  f.app.bus.emit({ type: 'activity', activity: act })
  let s = f.life.status()
  assert.equal(s.activity, 'phone'); assert.match(s.text, /扫码/); assert.equal(s.asleep, false)
  f.app.bus.emit({ type: 'activity', activity: { ...act, state: 'running' } })
  // a computer step is a tool run too; the activity still wins over 「帮小明干活」
  f.app.bus.emit({ type: 'tool', run: { id: 't1', turnId: 'x', name: 'computer', label: '滑一下', args: {}, state: 'running', startedAt: f.clock.t } })
  s = f.life.status()
  assert.equal(s.activity, 'phone'); assert.match(s.text, /刷抖音/)
  assert.match(f.life.nowNote(), /你正在刷抖音/)
  assert.match(f.life.nowNote(), /跟小明说/)
  const calls = f.proactiveCalls.length
  for (let i = 0; i < 120; i++) { f.clock.t += 60_000; await f.life.tick() }
  assert.equal(f.proactiveCalls.length, calls, 'no proactive message during an activity')
  f.app.bus.emit({ type: 'activity', activity: { ...act, state: 'done', endedAt: f.clock.t, remarks: 5 } })
  f.app.bus.emit({ type: 'tool', run: { id: 't1', turnId: 'x', name: 'computer', label: '滑一下', args: {}, state: 'ok', startedAt: f.clock.t, endedAt: f.clock.t } })
  assert.notEqual(f.life.status().text, '在刷抖音，边看边跟你说')
  assert.ok(f.life.today().some(e => e.text === '刷了一会儿抖音' && e.activity === 'phone'))

  // browsing at night: awake on the computer, not asleep
  f.clock.t = new Date(2026, 11, 16, 2, 0).getTime()
  f.app.bus.emit({ type: 'activity', activity: { ...act, id: 'a2', kind: 'browse', title: '看网页', state: 'running', startedAt: f.clock.t } })
  s = f.life.status()
  assert.equal(s.activity, 'game_pc'); assert.equal(s.asleep, false); assert.match(s.text, /网页/)
  f.app.bus.emit({ type: 'activity', activity: { ...act, id: 'a2', kind: 'browse', state: 'stopped', startedAt: f.clock.t } })
  f.clock.t += HOUR
  assert.equal(f.life.status().asleep, true)
})

test('kid and 恋人 never combine: family in the persona, romance turned aside, the choice comes back on other levels', async () => {
  const LOVER = /是恋人|亲密的话点到为止/
  const kid = renderPersona(buildSheet({ relation: 'lover', knowledge: 'kid', userName: '小明', extra: '她是我女朋友' }, 3))
  assert.doesNotMatch(kid, LOVER)
  assert.match(kid, /小明就像你的家人/)
  assert.match(kid, /你不谈恋爱/); assert.match(kid, /天真地岔/); assert.match(kid, /写的设定里要是有恋人/)
  assert.doesNotMatch(kid, /你本身不是小孩|不是小孩/)
  for (const k of ['normal', 'ai'] as const) assert.match(renderPersona(buildSheet({ relation: 'lover', knowledge: k }, 3)), /是恋人/)
  assert.match(renderPersona(buildSheet({ relation: 'friend', knowledge: 'kid' }, 3)), /好朋友/, 'other relations stay')

  const f = fakeApp()
  await f.life.hatch({ relation: 'lover', knowledge: 'normal', userName: '小明' })
  assert.match(f.life.persona(), /是恋人/)
  f.life.editPersona(f.life.persona() + '\n\n我加的：她喜欢下雨天。')
  assert.equal(f.life.setKnowledge('kid'), '小孩档位下，她只当你的家人')
  assert.doesNotMatch(f.life.persona(), LOVER)
  assert.match(f.life.persona(), /就像你的家人/)
  assert.match(f.life.persona(), /我加的：她喜欢下雨天。/)
  assert.match(personaBrief(f.app), /不谈恋爱/); assert.doesNotMatch(personaBrief(f.app), /恋人/)
  assert.equal(f.life.setKnowledge('ai'), '')
  assert.match(f.life.persona(), /你和小明是恋人/)
  assert.match(f.life.persona(), /我加的：她喜欢下雨天。/)

  // a round-1 pet that was kid + lover
  const db = new DatabaseSync(':memory:')
  db.exec('create table life_kv(k text primary key, v text not null)')
  const s = { ...buildSheet({ relation: 'lover', userName: '小红' }, 9), knowledge: 'kid' } as any
  const old = renderPersona({ ...s, knowledge: 'normal' }).replace(/你懂多少[^]*?(?=\n\n)/, '我自己写的见识')
  for (const [k, v] of [['sheet', s], ['persona', old], ['personaEdited', true]] as const) db.prepare('insert into life_kv(k, v) values(?, ?)').run(k, JSON.stringify(v))
  const p = createLife({ ...f.app, db } as App, { now: () => f.clock.t }).persona()
  assert.doesNotMatch(p, LOVER); assert.match(p, /就像你的家人/)
})

test('onboarding marks kid and 恋人 as excluding each other', () => {
  const qs = fakeApp().life.questions()
  const opt = (q: string, v: string) => qs.find(x => x.id === q)!.options!.find(o => o.value === v)!
  assert.deepEqual(opt('knowledge', 'kid').excludes, { relation: ['lover'] })
  assert.deepEqual(opt('relation', 'lover').excludes, { knowledge: ['kid'] })
  assert.equal(opt('knowledge', 'normal').excludes, undefined)
})
