import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import type { App, AppEvent, Config, LlmRequest, LlmResult } from '../../src/types.ts'
import { createLife } from '../../src/life/index.ts'
import { createMemory } from '../../src/memory/index.ts'
import { rng } from '../../src/life/util.ts'

function makeApp(opts: {
  llm?: (r: LlmRequest) => Promise<LlmResult>
  hasKey?: () => boolean
  seed?: number
} = {}) {
  const clock = { t: new Date(2026, 11, 19, 14, 0).getTime() }
  const events: AppEvent[] = []
  const listeners: ((e: AppEvent) => void)[] = []
  const config = {
    provider: { id: 'custom', baseUrl: '', apiKey: '', model: 'm', utilityModel: 'm', vision: false, keys: {} },
    context: { maxTokens: 256000, reserveTokens: 24000, keepRecentTokens: 32000 },
    human: { typingSpeed: 9, debounceMs: 1500, proactive: 'normal', respectSleep: true },
    tools: { workspace: '', approval: 'ask', disabled: [], searchProvider: '', searchKey: '' },
    ui: { fontScale: 1, sound: true, notifications: true, theme: 'system', showThinking: true, language: 'zh-CN' },
    computer: { enabled: true, desktop: false, maxMinutes: 30 },
    server: { port: 0, lan: false },
    onboarded: false,
  } as Config

  const llmObj: any = {
    chat: opts.llm ?? (async () => { throw new Error('llm failed') }),
    countTokens: (m: any) => Math.ceil(JSON.stringify(m).length / 2),
  }
  if (opts.hasKey) llmObj.hasKey = opts.hasKey

  const app = {
    home: '/nonexistent',
    db: new DatabaseSync(':memory:'),
    config: {
      get: () => config,
      patch: (p: any) => {
        Object.assign(config, p)
        if (p.human) config.human = { ...config.human, ...p.human }
        return config
      },
    },
    bus: {
      emit: (e: AppEvent) => { events.push(e); listeners.forEach(f => f(e)) },
      on: (f: (e: AppEvent) => void) => { listeners.push(f); return () => {} },
    },
    llm: llmObj,
    agent: { proactive: async () => [] },
    log: () => {},
  } as unknown as App

  const memory = createMemory(app, { now: () => clock.t })
  app.memory = memory
  const life = createLife(app, { now: () => clock.t, random: rng(opts.seed ?? 42) })
  app.life = life
  return { app, life, memory, config, events, close: () => memory.close() }
}

const usage = { prompt: 100, completion: 80, cacheHit: 0, cacheMiss: 100 }

test('importOnboarding rejects empty persona', async () => {
  const { life, close } = makeApp()
  try {
    await assert.rejects(() => life.importOnboarding({ persona: '   \n\t  ' }), /请先填写之前的人设内容/)
  } finally {
    close()
  }
})

test('LLM-powered import saves verbatim persona, profile, memories, and warm affection', async () => {
  const pastedPersona = [
    '你是「雾岛铃」，一只嘴硬心软的银发猫娘，平时爱泡在书房里陪林深写代码。',
    '说话简短、偶尔吐槽，不许用客服腔。',
  ].join('\n')

  const llmCalls: LlmRequest[] = []
  const { life, memory, config, close } = makeApp({
    llm: async (req) => {
      llmCalls.push(req)
      return {
        message: {
          role: 'assistant',
          content: JSON.stringify({
            name: '雾岛铃',
            userName: '林深',
            species: '猫娘',
            tagline: '爱窝在书房陪你熬夜的银发猫娘',
            intro: '林深，我把旧书桌上的杯子都一起搬来新家啦……快来看看这边顺不顺手。',
            memories: [
              { kind: 'profile', text: '林深是一名后端工程师，平时住在杭州', importance: 9 },
              { kind: 'preference', text: '林深喜欢喝无糖冰美式，讨厌香菜', importance: 8 },
              { kind: 'promise', text: '两人约定秋天一起去京都看红叶', importance: 9 },
              { kind: 'fact', text: '林深养了一只叫汤圆的布偶猫', importance: 7 }, // alias -> profile
              { kind: 'relation', text: '雾岛铃和林深已经相伴两年，习惯互相吐槽', importance: 8 }, // alias -> relationship
            ],
          }),
        },
        usage,
        finish: 'stop',
      }
    },
  })

  try {
    const res = await life.importOnboarding({
      persona: pastedPersona,
      rawMemory: '林深在杭州做后端，爱喝无糖美式不吃香菜，养了布偶猫汤圆，说好秋天去京都。',
      lang: 'zh-CN',
    })

    assert.equal(llmCalls.length, 1)
    assert.equal(llmCalls[0].purpose, 'life.import')
    assert.equal(llmCalls[0].json, true)

    assert.equal(life.persona(), pastedPersona, 'persona must be saved verbatim')
    assert.equal(res.profile.name, '雾岛铃')
    assert.equal(res.profile.userName, '林深')
    assert.equal(res.profile.species, '猫娘')
    assert.equal(res.profile.avatar, '✨')
    assert.equal(res.profile.tagline, '爱窝在书房陪你熬夜的银发猫娘')
    assert.equal(res.intro, '林深，我把旧书桌上的杯子都一起搬来新家啦……快来看看这边顺不顺手。')

    const stored = memory.list()
    assert.equal(res.importedMemories, 5)
    assert.equal(stored.length, 5)
    assert.ok(stored.some(m => m.kind === 'profile' && m.text.includes('汤圆')), 'fact alias normalized to profile')
    assert.ok(stored.some(m => m.kind === 'relationship' && m.text.includes('相伴两年')), 'relation alias normalized to relationship')
    assert.ok(stored.some(m => m.kind === 'promise' && m.text.includes('京都')))

    assert.ok(life.status().affection >= 70, `expected warm affection >= 70, got ${life.status().affection}`)
    assert.equal(config.onboarded, true)
  } finally {
    close()
  }
})

test('whale avatar is granted ONLY when persona explicitly identifies as 大肥鱼 / 鲸鱼女孩', async () => {
  // 1. Explicit whale persona -> whale avatar
  const a = makeApp({
    llm: async () => ({
      message: {
        role: 'assistant',
        content: JSON.stringify({
          name: '胖鱼',
          userName: '阿明',
          species: 'dafeifish',
          tagline: '爱吃饭的大肥鱼',
          intro: '阿明，我搬到新鱼缸啦！',
          memories: [],
        }),
      },
      usage,
      finish: 'stop',
    }),
  })
  try {
    const r = await a.life.importOnboarding({ persona: '你是「胖鱼」，一只懒洋洋的鲸鱼女孩大肥鱼。' })
    assert.equal(r.profile.avatar, '/art/avatar.webp')
    assert.equal(r.profile.species, '大肥鱼')
  } finally {
    a.close()
  }

  // 2. Non-whale persona even if LLM mistakenly outputs species: 'dafeifish'
  const b = makeApp({
    llm: async () => ({
      message: {
        role: 'assistant',
        content: JSON.stringify({
          name: '夏目',
          userName: '',
          species: 'dafeifish',
          tagline: '温柔的大学学姐',
          intro: '搬过来啦。',
          memories: [],
        }),
      },
      usage,
      finish: 'stop',
    }),
  })
  try {
    const r = await b.life.importOnboarding({ persona: '你是「夏目」，身份：学姐，温柔体贴的图书馆常客。' })
    assert.equal(r.profile.avatar, '✨')
    assert.equal(r.profile.species, '学姐')
  } finally {
    b.close()
  }
})

test('fallback import extracts raw memories deterministically when LLM throws', async () => {
  const pastedPersona = '你是「林浅」，性格沉稳又会逗人笑的青梅竹马。\n称呼用户为：小陆。'
  const rawMemory = `
# 长期记忆
---
- 喜欢吃芒果班戟，对海鲜过敏
- 喜欢吃芒果班戟，对海鲜过敏
* 去年冬天在北海道一起看了初雪
1. 约定今年生日一起去海边露营
2. 用户住在上海浦东，平时习惯凌晨一点睡
> 经常半夜一起连麦打双人成行
  `

  const { life, memory, close } = makeApp({
    llm: async () => { throw new Error('network down') },
  })

  try {
    const res = await life.importOnboarding({
      persona: pastedPersona,
      rawMemory,
      lang: 'zh-CN',
    })

    assert.equal(life.persona(), pastedPersona)
    assert.equal(res.profile.name, '林浅')
    assert.equal(res.profile.userName, '小陆')
    assert.equal(res.profile.avatar, '✨')
    assert.ok(res.intro.includes('小陆') && res.intro.length > 5)
    assert.ok(life.status().affection >= 70)

    const stored = memory.list()
    assert.equal(res.importedMemories, 5, 'deduplicates exact duplicate bullet and skips heading/divider')
    assert.equal(stored.length, 5)
    assert.ok(stored.some(m => m.text.includes('芒果班戟') && !m.text.startsWith('-')))
    assert.ok(stored.some(m => m.text.includes('北海道')))
    assert.ok(stored.some(m => m.kind === 'promise' && m.text.includes('海边露营')))
  } finally {
    close()
  }
})

test('fallback import runs cleanly without calling LLM when hasKey() is false', async () => {
  let called = false
  const { life, memory, close } = makeApp({
    hasKey: () => false,
    llm: async () => {
      called = true
      throw new Error('should not be called')
    },
  })

  try {
    const res = await life.importOnboarding({
      persona: '你是我的专属陪聊伙伴，总是温和地倾听。',
      name: '晴空',
      userName: '阿泽',
      rawMemory: '- 喜欢爵士乐和雨天\n- 最近在学弹吉他',
      lang: 'zh-CN',
    })

    assert.equal(called, false)
    assert.equal(res.profile.name, '晴空')
    assert.equal(res.profile.userName, '阿泽')
    assert.equal(res.importedMemories, 2)
    assert.equal(memory.list().length, 2)
  } finally {
    close()
  }
})

test('long rawMemory (> 10,000 chars) chunks across multiple LLM calls and caps total memories at 45', async () => {
  // Build > 12,000 chars of raw memory
  const lines = Array.from({ length: 260 }, (_, i) => `- 第 ${i + 1} 条回忆：我们在第 ${i + 1} 天聊了关于旅行、美食、电影和生活的小故事，非常开心难忘的瞬间记录。`)
  const bigMemory = lines.join('\n')
  assert.ok(bigMemory.length > 10_000)

  let callCount = 0
  const { life, memory, close } = makeApp({
    llm: async () => {
      callCount++
      const batch = Array.from({ length: 30 }, (_, j) => ({
        kind: 'event',
        text: `批次 ${callCount} 的重要共同记忆 #${j + 1}`,
        importance: (j % 10) + 1,
      }))
      return {
        message: {
          role: 'assistant',
          content: JSON.stringify(
            callCount === 1
              ? { name: '星野', userName: '小羽', species: '同桌', tagline: '记性超好的老同桌', intro: '小羽，新地方我收拾好啦！', memories: batch }
              : { memories: batch },
          ),
        },
        usage,
        finish: 'stop',
      }
    },
  })

  try {
    const res = await life.importOnboarding({
      persona: '你是「星野」，以前的高中同桌。',
      rawMemory: bigMemory,
      lang: 'zh-CN',
    })

    assert.ok(callCount >= 2, `expected chunked calls >= 2, got ${callCount}`)
    assert.equal(res.importedMemories, 45, 'should cap total imported memories at 45')
    assert.equal(memory.list().length, 45)
  } finally {
    close()
  }
})
