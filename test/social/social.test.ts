import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import type {
  App,
  AppEvent,
  Config,
  Lang,
  LlmRequest,
  LlmResult,
  PetProfile,
  PetStatus,
  PetSummary,
  WeatherInfo,
} from '../../src/types.ts'
import type { CoreHub } from '../../src/core/hub.ts'
import {
  addMomentComment,
  deleteDiary,
  deleteMoment,
  generateDiary,
  generateMoment,
  listDiaries,
  listMoments,
  startSocialScheduler,
  toggleLikeMoment,
} from '../../src/social/index.ts'

process.env.OPENFISH_RETRY_SCALE = '0.01'

const USAGE = { prompt: 100, completion: 50, cacheHit: 0, cacheMiss: 100 }

interface FakePetOpts {
  petId: string
  profile: PetProfile | null
  lang?: Lang
  awake?: boolean
  utilityModel?: string
  hasKey?: () => boolean
  llm?: (r: LlmRequest) => Promise<LlmResult>
  status?: Partial<PetStatus>
  today?: { ts: number; text: string; activity: string }[]
  memories?: string[]
  weather?: WeatherInfo
}

function makeFakePet(opts: FakePetOpts): { app: App; db: DatabaseSync; llmCalls: LlmRequest[] } {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE IF NOT EXISTS bubbles (
      id TEXT PRIMARY KEY, role TEXT, text TEXT, images TEXT, sticker TEXT, ts INTEGER, turn_id TEXT
    );
    CREATE TABLE IF NOT EXISTS life_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `)
  const llmCalls: LlmRequest[] = []
  const lang = opts.lang ?? 'zh-CN'
  const config = {
    provider: {
      id: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      utilityModel: opts.utilityModel ?? '',
      vision: false,
      keys: {},
    },
    context: { maxTokens: 256000, reserveTokens: 24000, keepRecentTokens: 32000 },
    human: { typingSpeed: 9, debounceMs: 1500, proactive: 'normal', respectSleep: true },
    tools: { workspace: '', approval: 'ask', disabled: [], searchProvider: '', searchKey: '' },
    ui: { fontScale: 1, sound: true, notifications: true, theme: 'system', showThinking: true, language: lang },
    computer: { enabled: true, desktop: false, maxMinutes: 30 },
    server: { port: 0, lan: false },
    onboarded: !!opts.profile,
    lang,
  } as Config

  const status: PetStatus = {
    activity: 'daydream',
    text: '抱着海苔发呆',
    mood: '心情不错',
    moodEmoji: '😊',
    energy: 80,
    hunger: 20,
    affection: 72,
    asleep: false,
    since: Date.now() - 600_000,
    outfit: { id: 'hoodie', name: '卫衣', emoji: '🧥', by: 'weather', since: Date.now(), day: '2026-12-20' },
    ...opts.status,
  }

  const llmObj: any = {
    chat: async (req: LlmRequest) => {
      llmCalls.push(req)
      if (opts.llm) return opts.llm(req)
      return { message: { role: 'assistant', content: '测试回复' }, usage: USAGE, finish: 'stop' }
    },
    countTokens: () => 10,
  }
  if (opts.hasKey) llmObj.hasKey = opts.hasKey

  const memories = (opts.memories ?? []).map((text, i) => ({
    id: `mem_${i}`,
    kind: 'event' as const,
    text,
    importance: 7,
    confidence: 0.9,
    createdAt: Date.now() - 1000,
    updatedAt: Date.now() - 1000,
    pinned: false,
    source: [],
  }))

  const app = {
    home: '/nonexistent',
    petId: opts.petId,
    db,
    config: { get: () => config, patch: (p: any) => Object.assign(config, p) },
    bus: { emit: (_e: AppEvent) => {}, on: () => () => {} },
    llm: llmObj,
    memory: {
      list: () => memories,
      snapshot: () => '',
      recall: async () => '',
      searchArchive: () => [],
      afterTurn: () => {},
      flush: async () => {},
      add: () => memories[0],
      update: () => memories[0],
      remove: () => {},
    },
    life: {
      profile: () => opts.profile,
      status: () => status,
      today: () => opts.today ?? [{ ts: Date.now() - 3600_000, text: '吃了一碗海苔泡面', activity: 'eat' }],
      lang: () => lang,
      persona: () => '',
      editPersona: () => {},
      nowNote: () => '',
      shapeReply: (raw: string) => ({ bubbles: [{ text: raw, delayMs: 0 }], moodDelta: 0 }),
      onUserMessage: () => {},
      questions: () => [],
      hatch: async () => ({ profile: opts.profile!, intro: '' }),
      start: () => {},
      stop: () => {},
    },
    tools: { register: () => {}, defs: () => [], get: () => undefined },
    agent: { proactive: async () => [] },
    ...(opts.weather
      ? {
          weather: {
            info: () => opts.weather!,
            setPlace: async () => opts.weather!,
            search: async () => [],
            locate: async () => opts.weather!.place!,
            refresh: async () => opts.weather!,
            stop: () => {},
          },
        }
      : {}),
    log: () => {},
  } as unknown as App

  return { app, db, llmCalls }
}

function makeFakeHub(entries: Array<{ petId: string; app: App; awake?: boolean }>): { hub: CoreHub; close: () => void } {
  const db = new DatabaseSync(':memory:')
  const map = new Map(entries.map((e) => [e.petId, e]))

  const summaries = (): PetSummary[] =>
    entries.map((e, i) => ({
      id: e.petId,
      profile: e.app.life.profile(),
      status: e.app.life.status(),
      onboarded: !!e.app.life.profile(),
      createdAt: 1000 + i,
      order: i,
      muted: false,
      unread: 0,
      awake: e.awake ?? true,
      lang: e.app.life.lang?.() ?? 'zh-CN',
    }))

  const hub = {
    home: '/nonexistent',
    db,
    config: entries[0]?.app.config ?? ({ get: () => ({}), patch: () => ({}) } as any),
    pets: {
      list: summaries,
      ids: () => entries.map((e) => e.petId),
      get: (id: string) => map.get(id)?.app ?? null,
      summary: (id: string) => summaries().find((s) => s.id === id) ?? null,
      awake: (id: string) => map.get(id)?.awake ?? false,
      loaded: () => entries.filter((e) => e.awake ?? true).map((e) => e.app),
      create: async () => { throw new Error('unused') },
      remove: async () => {},
      patch: () => { throw new Error('unused') },
      read: () => { throw new Error('unused') },
    },
    defaultPet: () => entries[0]?.petId ?? null,
    pet: (id?: string | null) => {
      const target = id || entries[0]?.petId
      const found = target ? map.get(target)?.app : null
      if (!found) throw new Error('not found')
      return found
    },
    windowOwner: () => null,
    mayProactive: () => true,
    start: () => {},
    sweep: async () => {},
    shutdown: async () => {},
    emit: () => {},
    on: () => () => {},
    log: () => {},
  } as unknown as CoreHub

  for (const e of entries) e.app.hub = hub

  return {
    hub,
    close: () => {
      db.close()
      for (const e of entries) e.app.db.close()
    },
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('generateMoment throws when no pet is onboarded', async () => {
  const egg = makeFakePet({ petId: 'main', profile: null })
  const { hub, close } = makeFakeHub([{ petId: 'main', app: egg.app }])
  try {
    await assert.rejects(() => generateMoment(hub), /还没有孵化好的角色/)
  } finally {
    close()
  }
})

test('generateMoment uses LLM, hydrates metadata, and supports peer reactions without infinite loops', async () => {
  const mainPet = makeFakePet({
    petId: 'main',
    profile: { name: '小鱼', species: '大肥鱼', avatar: '/art/avatar.webp', tagline: '爱吃海苔', userName: '阿明', bornAt: 1000 },
    utilityModel: 'deepseek-mini',
    weather: {
      place: { name: '杭州', lat: 30.2, lon: 120.2, source: 'search' },
      now: { at: Date.now(), tempC: 19, feelsC: 18, cond: 'clear', code: 0, isDay: true, todayMaxC: 21, todayMinC: 12, todayFeelsMaxC: 20, todayFeelsMinC: 11, todayCond: 'clear', source: 'open-meteo' },
      stale: false,
    },
    llm: async () => ({
      message: { role: 'assistant', content: '“阳光晒在窗台上好暖和，刚吃完一包海苔就开始犯困啦～”' },
      usage: USAGE,
      finish: 'stop',
    }),
  })
  const peerPet = makeFakePet({
    petId: 'p2',
    profile: { name: '团子', species: '猫猫', avatar: '🐱', tagline: '爱晒太阳', userName: '阿明', bornAt: 2000 },
    llm: async () => ({
      message: { role: 'assistant', content: '海苔分我半包！' },
      usage: USAGE,
      finish: 'stop',
    }),
  })
  const { hub, close } = makeFakeHub([
    { petId: 'main', app: mainPet.app, awake: true },
    { petId: 'p2', app: peerPet.app, awake: true },
  ])

  try {
    const post = await generateMoment(hub, { petId: 'main', prompt: '晒太阳' })
    assert.equal(post.petId, 'main')
    assert.equal(post.petName, '小鱼')
    assert.equal(post.petAvatar, '/art/avatar.webp')
    assert.equal(post.text, '阳光晒在窗台上好暖和，刚吃完一包海苔就开始犯困啦～')
    assert.equal(post.mood, '心情不错')
    assert.equal(post.moodEmoji, '😊')
    assert.equal(post.weather, '杭州 晴 19°C')
    assert.equal(post.outfit, '🧥 卫衣')
    assert.equal(mainPet.llmCalls.length, 1)
    assert.equal(mainPet.llmCalls[0].purpose, 'social.moment')
    assert.equal(mainPet.llmCalls[0].model, 'deepseek-mini')

    // Let fast unref'd peer reaction timer fire
    await wait(120)
    const listed = listMoments(hub, 10)
    assert.equal(listed.length, 1)
    // Main pet must NOT have been re-triggered by peer reaction (zero infinite loop)
    assert.equal(mainPet.llmCalls.length, 1)
    assert.ok(peerPet.llmCalls.length <= 1)
  } finally {
    close()
  }
})

test('generateMoment falls back gracefully when API key is missing', async () => {
  const pet = makeFakePet({
    petId: 'main',
    profile: { name: '小鱼', species: '大肥鱼', avatar: '🐋', tagline: '', userName: '阿明', bornAt: 1000 },
    hasKey: () => false,
  })
  const { hub, close } = makeFakeHub([{ petId: 'main', app: pet.app }])
  try {
    const post = await generateMoment(hub)
    assert.equal(pet.llmCalls.length, 0)
    assert.ok(post.text.length >= 6)
    assert.ok(post.text.includes('抱着海苔发呆'))
  } finally {
    close()
  }
})

test('toggleLikeMoment, addMomentComment (with async pet reply), listMoments, and deleteMoment work end-to-end', async () => {
  const pet = makeFakePet({
    petId: 'main',
    profile: { name: '小鱼', species: '大肥鱼', avatar: '🐋', tagline: '', userName: '阿明', bornAt: 1000 },
    llm: async (req) => {
      if (req.purpose === 'social.reply') {
        return { message: { role: 'assistant', content: '留了一半给你呀！' }, usage: USAGE, finish: 'stop' }
      }
      return { message: { role: 'assistant', content: '今天买了超香的烤红薯' }, usage: USAGE, finish: 'stop' }
    },
  })
  const { hub, close } = makeFakeHub([{ petId: 'main', app: pet.app }])
  try {
    const post = await generateMoment(hub)
    assert.deepEqual(post.likes, [])

    const liked = toggleLikeMoment(hub, post.id)
    assert.deepEqual(liked.likes, ['user'])
    const unliked = toggleLikeMoment(hub, post.id)
    assert.deepEqual(unliked.likes, [])

    assert.throws(() => toggleLikeMoment(hub, 'missing_id'), (e: any) => e.status === 404)
    await assert.rejects(() => addMomentComment(hub, post.id, '   '), (e: any) => e.status === 400)
    await assert.rejects(() => addMomentComment(hub, 'missing_id', 'hi'), (e: any) => e.status === 404)

    const afterComment = await addMomentComment(hub, post.id, '分我一口烤红薯')
    assert.equal(afterComment.comments.length, 1)
    assert.equal(afterComment.comments[0].authorId, 'user')
    assert.equal(afterComment.comments[0].authorName, '我')
    assert.equal(afterComment.comments[0].text, '分我一口烤红薯')

    // Wait for owner pet's async reply
    await wait(120)
    const refreshed = listMoments(hub, 10)
    assert.equal(refreshed.length, 1)
    assert.equal(refreshed[0].comments.length, 2)
    const reply = refreshed[0].comments[1]
    assert.equal(reply.authorId, 'main')
    assert.equal(reply.authorName, '小鱼')
    assert.equal(reply.replyToId, afterComment.comments[0].id)
    assert.equal(reply.text, '留了一半给你呀！')
    // Ensure reply did not chain
    const replyCalls = pet.llmCalls.filter((c) => c.purpose === 'social.reply')
    assert.equal(replyCalls.length, 1)

    deleteMoment(hub, post.id)
    assert.deepEqual(listMoments(hub, 10), [])
  } finally {
    close()
  }
})

test('generateDiary validates onboarding, uses LLM JSON, reuses same-day idempotently, and force-regenerates', async () => {
  const egg = makeFakePet({ petId: 'egg', profile: null })
  try {
    await assert.rejects(() => generateDiary(egg.app), /还没有孵化好的角色/)
  } finally {
    egg.db.close()
  }

  let version = 0
  const pet = makeFakePet({
    petId: 'main',
    profile: { name: '小鱼', species: '大肥鱼', avatar: '🐋', tagline: '', userName: '阿明', bornAt: 1000 },
    llm: async () => {
      version++
      return {
        message: {
          role: 'assistant',
          content: JSON.stringify({
            title: version === 1 ? '冬夜里的热奶茶' : '重新写一遍今晚的心情',
            body:
              version === 1
                ? '今天和阿明聊了好多乱七八糟的小事，窗外有点凉，但捧着热奶茶听他吐槽工作的样子，觉得屋子里暖烘烘的。'
                : '睡前翻开本子又补充了一段：其实阿明说晚安的时候，我嘴角偷偷翘了好久。',
            highlights: ['聊到深夜', '热奶茶', '晚安'],
          }),
        },
        usage: USAGE,
        finish: 'stop',
      }
    },
  })

  try {
    const day = '2026-12-20'
    const noon = new Date(2026, 11, 20, 12, 30).getTime()
    pet.db
      .prepare('INSERT INTO bubbles(id, role, text, images, sticker, ts, turn_id) VALUES(?,?,?,?,?,?,?)')
      .run('b1', 'user', '今天喝了热奶茶好舒服', '[]', null, noon, 't1')

    const first = await generateDiary(pet.app, { day })
    assert.equal(first.day, day)
    assert.equal(first.petId, 'main')
    assert.equal(first.title, '冬夜里的热奶茶')
    assert.deepEqual(first.highlights, ['聊到深夜', '热奶茶', '晚安'])
    assert.equal(pet.llmCalls.length, 1)
    assert.equal(pet.llmCalls[0].purpose, 'social.diary')
    assert.equal(pet.llmCalls[0].json, true)
    assert.ok(String(pet.llmCalls[0].messages[1].content).includes('今天喝了热奶茶好舒服'))

    // Idempotent reuse when force is not set
    const cached = await generateDiary(pet.app, { day })
    assert.equal(cached.title, first.title)
    assert.equal(pet.llmCalls.length, 1)

    // Force regeneration updates content and preserves createdAt
    await wait(10)
    const regenerated = await generateDiary(pet.app, { day, force: true })
    assert.equal(pet.llmCalls.length, 2)
    assert.equal(regenerated.title, '重新写一遍今晚的心情')
    assert.equal(regenerated.createdAt, first.createdAt)
    assert.ok(regenerated.updatedAt >= first.updatedAt)

    // Also add an older diary and check ordering + deletion
    await generateDiary(pet.app, { day: '2026-12-19' })
    const all = listDiaries(pet.app, 10)
    assert.deepEqual(
      all.map((d) => d.day),
      ['2026-12-20', '2026-12-19'],
    )

    deleteDiary(pet.app, '2026-12-19')
    assert.deepEqual(
      listDiaries(pet.app, 10).map((d) => d.day),
      ['2026-12-20'],
    )
  } finally {
    pet.db.close()
  }
})

test('generateDiary falls back gracefully when API key is missing or LLM returns bad JSON', async () => {
  const noKey = makeFakePet({
    petId: 'main',
    profile: { name: 'Momo', species: 'Cat', avatar: '🐱', tagline: '', userName: 'Alex', bornAt: 1000 },
    lang: 'en',
    hasKey: () => false,
  })
  const badJson = makeFakePet({
    petId: 'p2',
    profile: { name: '小鱼', species: '大肥鱼', avatar: '🐋', tagline: '', userName: '阿明', bornAt: 1000 },
    llm: async () => ({ message: { role: 'assistant', content: 'not valid json at all' }, usage: USAGE, finish: 'stop' }),
  })
  try {
    const d1 = await generateDiary(noKey.app, { day: '2026-12-20' })
    assert.equal(noKey.llmCalls.length, 0)
    assert.ok(d1.title.length > 0)
    assert.ok(d1.body.length > 20)
    assert.ok((d1.highlights?.length ?? 0) >= 1)

    const d2 = await generateDiary(badJson.app, { day: '2026-12-20' })
    assert.equal(badJson.llmCalls.length, 1)
    assert.ok(d2.title.includes('12-20'))
    assert.ok(d2.body.length > 20)
  } finally {
    noKey.db.close()
    badJson.db.close()
  }
})

test('startSocialScheduler starts and stops cleanly', () => {
  const pet = makeFakePet({
    petId: 'main',
    profile: { name: '小鱼', species: '大肥鱼', avatar: '🐋', tagline: '', userName: '阿明', bornAt: 1000 },
  })
  const { hub, close } = makeFakeHub([{ petId: 'main', app: pet.app }])
  try {
    const stop = startSocialScheduler(hub)
    assert.equal(typeof stop, 'function')
    stop()
  } finally {
    close()
  }
})
