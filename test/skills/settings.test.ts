import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { makeApp } from './helpers.ts'

let t: ReturnType<typeof makeApp>
before(() => (t = makeApp()))
after(() => t.cleanup())

const change = (setting: string, value: unknown) => t.run('change_setting', { setting, value })
const lastAsk = () => t.asked[t.asked.length - 1]

test('「把你的上下文改成 512k」: a card old -> new, then it is saved and the agent adapts', async () => {
  assert.equal(t.app.config.get().context.maxTokens, 256_000)
  const n = t.asked.length
  const r = await change('context_length', '512k')
  assert.equal(t.asked.length, n + 1)
  assert.equal(lastAsk().risk, 'settings')
  assert.equal(lastAsk().title, '把脑容量从 256k 改成 512k')
  assert.match(lastAsk().detail, /慢一点、贵一点/)
  assert.match(r.text, /改好了.*256k.*512k/)
  assert.equal(t.app.config.get().context.maxTokens, 512_000)
  assert.ok(t.events.includes('settingsChanged'))
  assert.ok(t.events.some((e: any) => e?.type === 'settings' && e.patch.context?.maxTokens === 512_000))
  assert.match((await change('context_length', 'max')).text, /1M|1000k/)
  assert.match((await change('context_length', '5000k')).text, /最多只能/)
  await change('context_length', 256)
  assert.equal(t.app.config.get().context.maxTokens, 256_000)
})

test('a refusal is told truthfully and nothing changes', async () => {
  t.state.answer = 'deny'
  try {
    const r = await change('theme', '深色')
    assert.match(r.text, /没有同意.*颜色没有改，还是 跟随系统/)
    assert.equal(t.app.config.get().ui.theme, 'system')
  } finally {
    t.state.answer = 'allow'
  }
})

test('「字调大一点」「换成深色」「用英文界面」 and the other harmless ones', async () => {
  await change('font_size', '大一点')
  assert.equal(t.app.config.get().ui.fontScale, 1.1)
  assert.equal(lastAsk().title, '把字的大小从 100% 改成 110%')
  await change('font_size', '160%')
  assert.match((await change('font_size', 'bigger')).text, /已经是最大/)
  await change('font_size', 'default')
  await change('theme', 'dark')
  assert.equal(t.app.config.get().ui.theme, 'dark')
  assert.ok(t.events.some((e: any) => e?.type === 'settings' && e.patch.ui?.theme === 'dark'))
  await change('language', '英文')
  assert.equal(t.app.config.get().ui.language, 'en')
  assert.equal(lastAsk().title, '把界面语言从 跟随系统 改成 English')
  await change('language', 'system')
  await change('typing_speed', 'faster')
  assert.equal(t.app.config.get().human.typingSpeed, 12)
  await change('proactive', '粘人')
  assert.equal(t.app.config.get().human.proactive, 'high')
  await change('sleep', 'off')
  assert.equal(t.app.config.get().human.respectSleep, false)
  await change('thinking', 'high')
  assert.equal(t.app.config.get().human.thinking, 'high')
  await change('avatar', '干饭')
  assert.equal(t.app.life.profile()!.avatar, '/art/avatars/rice.webp')
  assert.match((await change('avatar', 'rice')).text, /本来就是/)
})

test('model: only one of the same provider', async () => {
  const bad = await change('model', 'gpt-5')
  assert.ok(bad.isError && /没有叫「gpt-5」的模型/.test(bad.text))
  assert.equal(t.app.config.get().provider.model, 'deepseek-flash')
})

test('never keys, addresses, LAN, computer use or approvals: she says where to click, nothing is asked', async () => {
  const n = t.asked.length
  for (const [s, where] of [['api_key', '模型 → 把 key 贴到这里'], ['base_url', '换接口地址'], ['lan', '手机配对 → 允许手机连接'], ['computer', '电脑操作'],
    ['desktop', '让她用你真正的屏幕'], ['approval', '动你电脑上的东西之前'], ['workspace', '工作文件夹'], ['knowledge', '她懂多少东西']] as const) {
    const r = await change(s, 'x')
    assert.ok(r.isError, s)
    assert.ok(r.text.includes(where), `${s}: ${r.text}`)
  }
  assert.equal(t.asked.length, n)
  assert.match((await change('context_length', 'lots')).text, /128k、256k、512k/)
})

test('she answers in her language, and openfish_settings never shows a key', async () => {
  t.app.config.patch({ provider: { apiKey: 'sk-secret-123456789' } })
  const r = await t.run('openfish_settings', {})
  assert.match(r.text, /脑容量（上下文长度）：256k（这个模型最多 1M）/)
  assert.match(r.text, /OpenFish .*服务版本/)
  assert.ok(!r.text.includes('sk-secret') && !r.text.includes('123456789'))
  t.state.lang = 'en'
  try {
    assert.match((await t.run('openfish_settings', {})).text, /Brain size|context/i)
    assert.match((await change('lan', 'on')).text, /Settings/)
  } finally {
    t.state.lang = 'zh-CN'
  }
})
