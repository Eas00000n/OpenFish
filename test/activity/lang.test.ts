// Her activity in English and zh-TW: prompt, notes, approvals, memory and the stop words follow her language.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as OpenCC from 'opencc-js'
import '../../src/life/lang/index.ts'
import { boot, J, lastUserText, until } from './helpers.ts'
import { judgeKey, judgeTarget, judgeUrl } from '../../src/activity/safety.ts'
import { systemPrompt, wrapUpPrompt } from '../../src/activity/prompt.ts'
import { siteFor } from '../../src/activity/sites.ts'
import type { Lang } from '../../src/types.ts'

const CJK = /[㐀-鿿]/
const SUMMARY = JSON.stringify({ summary: 'a cat stealing fish', say: [] })
const SHARED = new Set([...'里才只台干后面发系制范松采致占卷借御准凄征症仆冲斗谷伙念'])
const toT = OpenCC.Converter({ from: 'cn', to: 'tw' }), toS = OpenCC.Converter({ from: 'tw', to: 'cn' })
const simplified = (s: string) => [...new Set([...s].filter(c => CJK.test(c) && !SHARED.has(c) && toT(c) !== c && toS(c) === c))]
// the Douyin page's own labels are quoted as they appear on screen
const SITE_WORDS = /精选|推荐|我知道了|默认首页设置|安全验证/g

function bootIn(lang: Lang, script: Parameters<typeof boot>[0], o: Parameters<typeof boot>[1] = {}) {
  const env = boot(script, o)
  ;(env.app.life as any).lang = () => lang
  ;(env.app.life as any).profile = () => ({ name: 'Fish', species: 'fish', avatar: '', tagline: '', userName: 'Sam', bornAt: 0 })
  return env
}

test('an English pet: English prompt, notes, approvals and memory; "stop scrolling" stops her', async () => {
  let step = 0
  const { act, requests, approvals, memories } = bootIn('en', (r) => {
    if (r.purpose === 'activity.summary') return SUMMARY
    step++
    if (step === 1) return J({ seen: 'a cat stealing fish', say: ['lol that cat'], actions: [{ type: 'key', keys: 'z' }] })
    return J({ seen: 'the cat got caught', actions: [{ type: 'watch', seconds: 3 }] })
  })
  const a = await act.start({ kind: 'douyin', goal: '' })
  assert.equal(a.title, 'scrolling Douyin')
  await until(() => step >= 2, 5000)
  const sys = String(requests[0].messages[0].content).split('# Right now')[1] // the fake app's persona brief stays zh
  assert.doesNotMatch(sys.replace(SITE_WORDS, ''), CJK)
  assert.match(sys, /# Reply format/)
  assert.doesNotMatch(lastUserText(requests[1]).replace(/<page-text[\s\S]*<\/page-text>/, '').replaceAll('[图]', ''), CJK) // page text and the helper's image marker aren't hers
  assert.match(lastUserText(requests[1]), /Not done: Sam said no \(press Z/)
  assert.equal(approvals[0].title, "She wants to press Z (Douyin's like shortcut) on Douyin")
  assert.doesNotMatch(act.current()!.note, CJK)
  act.onUserMessage('ok stop scrolling')
  assert.equal(act.current()!.state, 'stopped')
  assert.equal(act.current()!.note, 'Told to stop by Sam')
  await act.session()!.done()
  assert.match(memories[0].text, /^\d+\/\d+ scrolling Douyin: a cat stealing fish/)
})

test('a zh-TW pet: Traditional text everywhere; 別滑了 stops her', async () => {
  let step = 0
  const { act, requests } = bootIn('zh-TW', (r) => {
    if (r.purpose === 'activity.summary') return SUMMARY
    step++
    return J({ seen: '貓', actions: [{ type: 'watch', seconds: 3 }] })
  })
  const a = await act.start({ kind: 'douyin', goal: '' })
  assert.equal(a.title, '滑抖音')
  await until(() => step >= 2, 5000)
  const sys = String(requests[0].messages[0].content).split('# 現在')[1]
  assert.deepEqual(simplified(sys.replace(SITE_WORDS, '')), [])
  assert.deepEqual(simplified(lastUserText(requests[1]).replace(/<頁面文字[\s\S]*<\/頁面文字>/, '').replaceAll('[图]', '')), [])
  act.onUserMessage('別滑了啦')
  assert.equal(act.current()!.state, 'stopped')
})

test('stop words in all three languages; long messages and other talk pass through', async () => {
  for (const [lang, msg] of [['zh-CN', '别刷了'], ['zh-CN', '别看了去睡觉吧'], ['zh-TW', '別刷了'], ['zh-TW', '不要滑了'], ['en', 'stop'], ['en', 'enough, go to bed']] as const) {
    const { act } = bootIn(lang, (r) => (r.purpose === 'activity.summary' ? SUMMARY : J({ actions: [{ type: 'watch', seconds: 3 }] })))
    await act.start({ kind: 'douyin', goal: '' })
    act.onUserMessage('show me cats')
    assert.notEqual(act.current()!.state, 'stopped', msg)
    act.onUserMessage(msg)
    assert.equal(act.current()!.state, 'stopped', msg)
    await act.session()!.done()
  }
})

test('verdicts, prompts and site tips exist in every language', () => {
  const site = siteFor('douyin')
  for (const lang of ['zh-CN', 'zh-TW', 'en', 'ja'] as const) {
    for (const u of ['https://tieba.baidu.com/', 'https://www.youtube.com/', 'https://x.com/', 'https://www.instagram.com/']) {
      const p = systemPrompt({ persona: 'P', user: 'U', kind: 'browse', goal: 'g', site: siteFor('browse', u), width: 1, height: 1, lang })
      assert.doesNotMatch(p, /\{[A-Za-z]+\}/)
      if (lang === 'en') assert.doesNotMatch(p.replace(SITE_WORDS, ''), CJK, `${u} en prompt leaked CJK`)
      if (lang === 'zh-TW') assert.deepEqual(simplified(p.replace(SITE_WORDS, '')), [], `${u} zh-TW prompt leaked simplified`)
    }
    assert.doesNotMatch(wrapUpPrompt('U', true, lang), /\{[A-Za-z]+\}/)
    assert.doesNotMatch(systemPrompt({ persona: 'P', user: 'U', kind: 'douyin', goal: '', site, width: 1, height: 1, lang }), /\{[A-Za-z]+\}/)
  }
  const what = (v: ReturnType<typeof judgeKey>) => (v.kind === 'public' ? v.what : v.kind)
  assert.equal(what(judgeKey('z', false, 'en')), "press Z (Douyin's like shortcut)")
  assert.equal(what(judgeKey('z', false, 'zh-CN')), '按 Z（抖音的点赞快捷键）')
  const v = judgeUrl('http://127.0.0.1/', 'zh-TW')
  assert.ok(v.kind === 'never' && v.why === '這是這台電腦或家裡區域網路的位址')
  const t = judgeTarget({ tag: 'button', text: '关注' }, false, 'en')
  assert.ok(what(t).startsWith('click "关注'), what(t))
})
