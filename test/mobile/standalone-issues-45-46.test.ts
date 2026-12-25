import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'
import type { MemoryItem } from '../../src/types.ts'

// ---------- Minimal Browser / LocalStorage Mock ----------
class MockStorage {
  data = new Map<string, string>()
  get length(): number { return this.data.size }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null }
  getItem(key: string): string | null { return this.data.has(key) ? this.data.get(key)! : null }
  setItem(key: string, value: string): void { this.data.set(key, String(value)) }
  removeItem(key: string): void { this.data.delete(key) }
  clear(): void { this.data.clear() }
}

const mockStorage = new MockStorage()
let mockFetchImpl: typeof fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })

function installBrowserEnv(): void {
  const g = globalThis as any
  g.localStorage = mockStorage
  g.document = {
    hidden: false,
    documentElement: {
      lang: 'zh-CN',
      dataset: { shell: 'mobile' },
      style: { setProperty() {} },
    },
    getElementById() { return null },
    addEventListener() {},
    removeEventListener() {},
  }
  g.location = {
    origin: 'http://localhost',
    search: '?mobile=1',
    href: 'http://localhost/?mobile=1',
  }
  if (!g.navigator) {
    Object.defineProperty(g, 'navigator', {
      value: { language: 'zh-CN', languages: ['zh-CN'] },
      configurable: true,
    })
  }
  g.addEventListener = () => {}
  g.removeEventListener = () => {}
  g.window = g
  g.fetch = ((input: RequestInfo | URL, init?: RequestInit) => mockFetchImpl(input, init)) as typeof fetch
}

installBrowserEnv()

type StandaloneMod = typeof import('../../web/src/mobile/standalone.ts')

let reloadSeq = 0
async function loadFreshStandalone(): Promise<StandaloneMod> {
  const tag = `issues4546=${Date.now()}_${++reloadSeq}`
  return import(`../../web/src/mobile/standalone.ts?${tag}`) as Promise<StandaloneMod>
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

function makeMem(overrides: Partial<MemoryItem> & { id: string; text: string }): MemoryItem {
  const now = 1730000000000
  return {
    kind: 'preference',
    importance: 7,
    confidence: 0.9,
    source: ['m-1'],
    createdAt: now,
    updatedAt: now,
    pinned: false,
    ...overrides,
  }
}

function makeBackup(opts: {
  name: string
  persona: string
  memories?: MemoryItem[]
}) {
  const now = 1730000000000
  return {
    format: 'openfish-save-v1' as const,
    exportedAt: now,
    appVersion: '0.7.2',
    pet: {
      profile: {
        name: opts.name,
        species: 'dafeifish',
        avatar: '/art/avatar.webp',
        tagline: `${opts.name} tagline`,
        userName: '小明',
        bornAt: now - 86_400_000,
      },
      persona: opts.persona,
      lang: 'zh-CN' as const,
      knowledge: 'normal' as const,
    },
    memories: opts.memories ?? [],
    messages: [],
  }
}

async function configureProvider(mod: StandaloneMod): Promise<void> {
  const res = await mod.standaloneFetch('/api/settings?pet=main', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      provider: {
        id: 'openai',
        baseUrl: 'https://mock.llm.local/v1',
        apiKey: 'sk-test-key-123456',
        model: 'gpt-4o',
        vision: false,
      },
      human: { typingSpeed: 1000 },
      sleep: { enabled: false },
    }),
  })
  assert.equal(res.status, 200)
}

async function waitFor(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise(r => setTimeout(r, 20))
  }
}

describe('Mobile Standalone Issues #45 & #46', () => {
  beforeEach(() => {
    mockStorage.clear()
    mockFetchImpl = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  })

  it('#45-unit: isRoomSafeMemory & recallStandaloneRoomMemories allow harmless general 1:1 facts and block sensitive/pinned/superseded memories', async () => {
    const mod = await loadFreshStandalone()
    const roomId = 'room-alpha'

    const safeFood = makeMem({ id: 'm1', kind: 'preference', text: 'TA喜欢吃火锅', importance: 6 })
    const safeName = makeMem({ id: 'm2', kind: 'profile', text: 'TA叫小明，养了一只猫', importance: 8 })
    const safeRoom = makeMem({ id: 'm3', kind: 'event', text: '刚才在群里约好周末去爬山', source: [`room:${roomId}:rm-1`] })
    const otherRoom = makeMem({ id: 'm4', kind: 'event', text: '别的群里聊的八卦', source: ['room:room-other:rm-2'] })
    const roomSecret = makeMem({ id: 'm5', kind: 'event', text: 'TA的银行卡密码是123456', source: [`room:${roomId}:rm-3`] })
    const workTrouble = makeMem({ id: 'm6', kind: 'preference', text: 'TA最近失业了，喜欢吃火锅解压' })
    const secretCard = makeMem({ id: 'm7', kind: 'profile', text: 'TA的银行卡密码是123456' })
    const pinnedPref = makeMem({ id: 'm8', kind: 'preference', text: 'TA喜欢喝冰美式', pinned: true })
    const superseded = makeMem({ id: 'm9', kind: 'preference', text: 'TA喜欢吃香菜', supersededBy: 'm1' })
    const lovePerson = makeMem({ id: 'm10', kind: 'preference', text: 'TA喜欢同事小王' })

    assert.equal(mod.isRoomSafeMemory(safeFood, roomId), true)
    assert.equal(mod.isRoomSafeMemory(safeName, roomId), true)
    assert.equal(mod.isRoomSafeMemory(safeRoom, roomId), true)
    assert.equal(mod.isRoomSafeMemory(otherRoom, roomId), false)
    assert.equal(mod.isRoomSafeMemory(roomSecret, roomId), false)
    assert.equal(mod.isRoomSafeMemory(workTrouble, roomId), false)
    assert.equal(mod.isRoomSafeMemory(secretCard, roomId), false)
    assert.equal(mod.isRoomSafeMemory(pinnedPref, roomId), false)
    assert.equal(mod.isRoomSafeMemory(superseded, roomId), false)
    assert.equal(mod.isRoomSafeMemory(lovePerson, roomId), false)

    const recalled = mod.recallStandaloneRoomMemories(
      { memories: [safeName, safeFood, workTrouble, secretCard, pinnedPref, superseded, lovePerson] },
      roomId,
      '你还记得我最喜欢吃什么吗？',
      6,
    )
    assert.deepEqual(recalled, ['TA喜欢吃火锅', 'TA叫小明，养了一只猫'])
  })

  it('#45-e2e: group chat injects safe 1:1 memory into system prompt and excludes sensitive/pinned memories', async () => {
    const mod = await loadFreshStandalone()
    await configureProvider(mod)

    await mod.importStandaloneBackup(
      makeBackup({
        name: '大肥鱼',
        persona: '你是大肥鱼，爱吃大白饭的鲸鱼女孩。',
        memories: [
          makeMem({ id: 'safe-1', kind: 'preference', text: 'TA喜欢吃火锅', pinned: false }),
          makeMem({ id: 'sens-1', kind: 'event', text: 'TA最近失业了', pinned: false }),
          makeMem({ id: 'sens-2', kind: 'profile', text: 'TA的银行卡密码是123456', pinned: false }),
          makeMem({ id: 'pin-1', kind: 'preference', text: 'TA喜欢喝冰美式', pinned: true }),
        ],
      }),
      { createNew: false, petId: 'main' },
    )

    const pet2 = await mod.importStandaloneBackup(
      makeBackup({
        name: '哈基米',
        persona: '你是哈基米，软软黏人的猫娘。',
      }),
      { createNew: true },
    )

    const roomRes = await mod.standaloneFetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '海底小屋', members: ['main', pet2.petId] }),
    })
    assert.equal(roomRes.status, 200)
    const room = await readJson(roomRes)

    const capturedSystemPrompts = new Map<string, string>()
    mockFetchImpl = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      const sysMsg = (body.messages ?? []).find((m: any) => m.role === 'system')
      const content = String(sysMsg?.content ?? '')
      if (content.includes('你是「大肥鱼」')) capturedSystemPrompts.set('main', content)
      else capturedSystemPrompts.set(pet2.petId, content)
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '当然记得呀，你最喜欢吃火锅啦！' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const sendRes = await mod.standaloneFetch(`/api/rooms/${encodeURIComponent(room.id)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '你还记得我最喜欢吃什么吗？' }),
    })
    assert.equal(sendRes.status, 200)

    let roomMessages: any[] = []
    await waitFor(() => capturedSystemPrompts.has('main'))
    await waitFor(() => {
      const raw = mockStorage.getItem('openfish:sa:state:v1')
      if (!raw) return false
      const parsed = JSON.parse(raw)
      roomMessages = parsed.rooms?.[room.id]?.messages ?? []
      return roomMessages.some((m: any) => m.from === 'main')
    })

    const sysPrompt = capturedSystemPrompts.get('main')!
    assert.ok(sysPrompt.includes('TA喜欢吃火锅'), 'group system prompt must include safe 1:1 preference memory')
    assert.ok(!sysPrompt.includes('TA最近失业了'), 'group system prompt must NOT leak work-trouble sensitive memory')
    assert.ok(!sysPrompt.includes('123456') && !sysPrompt.includes('银行卡密码'), 'group system prompt must NOT leak secret memory')
    assert.ok(!sysPrompt.includes('TA喜欢喝冰美式'), 'group system prompt must NOT leak pinned private memory')
  })

  it('#46-unit: stripDsmlMarkup & shapeReply remove leaked DSML tags while preserving code-fenced discussions', async () => {
    const mod = await loadFreshStandalone()

    // 1) ASCII double-pipe DSML function_calls leaked alongside normal reply
    const leakedAscii = '好的我帮你看下~\n<||DSML||function_calls><||DSML|| invoke name="run_command"><||DSML|| parameter name="cmd">ls -la</||DSML|| parameter></||DSML|| invoke></||DSML||function_calls>\n搞定啦！'
    const shapedAscii = mod.shapeReply(leakedAscii, 100)
    const joinedAscii = shapedAscii.bubbles.map(b => b.text).join('\n')
    assert.ok(joinedAscii.includes('好的我帮你看下~'))
    assert.ok(joinedAscii.includes('搞定啦！'))
    assert.ok(!joinedAscii.includes('DSML'))
    assert.ok(!joinedAscii.includes('run_command'))

    // 2) Full-width pipe DSML & unclosed invoke tag
    const leakedFullWidth = '稍等一下<｜DSML｜function_calls><｜DSML｜invoke name="read_file">secret'
    const shapedFullWidth = mod.shapeReply(leakedFullWidth, 100)
    assert.equal(shapedFullWidth.bubbles.length, 1)
    assert.equal(shapedFullWidth.bubbles[0].text, '稍等一下')

    // 3) Standalone invoke and residual closing tag
    const residual = '嗯嗯<||DSML|| invoke name="foo">bar</||DSML|| invoke>好呀</｜DSML｜function_calls>'
    const shapedResidual = mod.shapeReply(residual, 100)
    assert.equal(shapedResidual.bubbles[0].text, '嗯嗯好呀')

    // 4) Pure DSML produces empty bubbles
    const pureDsml = '<||DSML||function_calls><||DSML|| invoke name="run_command">ls</||DSML|| invoke></||DSML||function_calls>'
    assert.equal(mod.shapeReply(pureDsml, 100).bubbles.length, 0)

    // 5) Fenced code block & inline code discussing DSML are preserved, while raw DSML outside is stripped
    const withCodeFence = [
      '这是 DeepSeek 标签示例：',
      '```xml',
      '<||DSML||function_calls><||DSML|| invoke name="demo"></||DSML||function_calls>',
      '```',
      '行内 `<｜DSML｜invoke>` 也保留。',
      '<||DSML||function_calls><||DSML|| invoke name="leaked_tool">rm -rf</||DSML||function_calls>',
    ].join('\n')
    const shapedCode = mod.shapeReply(withCodeFence, 100)
    const joinedCode = shapedCode.bubbles.map(b => b.text).join('\n')
    assert.ok(joinedCode.includes('name="demo"'), 'fenced code block DSML example must be preserved')
    assert.ok(joinedCode.includes('`<｜DSML｜invoke>`'), 'inline code DSML example must be preserved')
    assert.ok(!joinedCode.includes('leaked_tool'), 'raw leaked DSML outside code fence must be stripped')
  })

  it('#46-e2e: persisted 1:1 and group chat bubbles strip leaked DSML markup cleanly', async () => {
    const mod = await loadFreshStandalone()
    await configureProvider(mod)

    await mod.importStandaloneBackup(
      makeBackup({
        name: '大肥鱼',
        persona: '你是大肥鱼，爱吃大白饭的鲸鱼女孩。',
      }),
      { createNew: false, petId: 'main' },
    )

    // 1:1 chat with leaked DSML
    mockFetchImpl = async () =>
      new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: '今天想吃火锅！\n<||DSML||function_calls><||DSML|| invoke name="run_command"><||DSML|| parameter name="cmd">ls</||DSML|| parameter></||DSML|| invoke></||DSML||function_calls>\n一起去吧~',
            },
          }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )

    const chatRes = await mod.standaloneFetch('/api/messages?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '今晚吃啥？' }),
    })
    assert.equal(chatRes.status, 200)

    let petMsgs: any[] = []
    await waitFor(() => {
      const raw = mockStorage.getItem('openfish:sa:state:v1')
      if (!raw) return false
      const parsed = JSON.parse(raw)
      petMsgs = (parsed.pets?.main?.messages ?? []).filter((m: any) => m.role === 'pet')
      return petMsgs.length >= 1
    })

    const combined1to1 = petMsgs.map((m: any) => m.text).join('\n')
    assert.ok(combined1to1.includes('今天想吃火锅！'))
    assert.ok(combined1to1.includes('一起去吧~'))
    assert.ok(!combined1to1.includes('<||DSML||'), 'persisted 1:1 bubble must not contain <||DSML||')
    assert.ok(!combined1to1.includes('run_command'), 'persisted 1:1 bubble must not contain leaked tool name')

    // Group chat with leaked DSML
    const pet2 = await mod.importStandaloneBackup(
      makeBackup({
        name: '哈基米',
        persona: '你是哈基米，软软黏人的猫娘。',
      }),
      { createNew: true },
    )
    const roomRes = await mod.standaloneFetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '测试群', members: ['main', pet2.petId] }),
    })
    assert.equal(roomRes.status, 200)
    const room = await readJson(roomRes)

    mockFetchImpl = async () =>
      new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: '我也想吃火锅！<｜DSML｜function_calls><｜DSML｜invoke name="run_command">echo hi</｜DSML｜invoke></｜DSML｜function_calls>',
            },
          }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )

    const groupRes = await mod.standaloneFetch(`/api/rooms/${encodeURIComponent(room.id)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '大家晚上吃什么？' }),
    })
    assert.equal(groupRes.status, 200)

    let groupPetMsgs: any[] = []
    await waitFor(() => {
      const raw = mockStorage.getItem('openfish:sa:state:v1')
      if (!raw) return false
      const parsed = JSON.parse(raw)
      groupPetMsgs = (parsed.rooms?.[room.id]?.messages ?? []).filter((m: any) => m.from === 'main')
      return groupPetMsgs.length >= 1
    })

    assert.equal(groupPetMsgs[0].text, '我也想吃火锅！')
    assert.ok(!groupPetMsgs[0].text.includes('DSML'))
  })
})
