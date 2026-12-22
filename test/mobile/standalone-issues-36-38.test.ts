import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'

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
  const tag = `issues3638=${Date.now()}_${++reloadSeq}`
  return import(`../../web/src/mobile/standalone.ts?${tag}`) as Promise<StandaloneMod>
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

function makeBackup(opts: {
  name: string
  species?: string
  avatar?: string
  roomStyle?: 'dafeifish' | 'hakimi' | 'none'
  persona: string
  syncId?: string
  state?: {
    affection?: number
    closeness?: number
    fullness?: number
    energy?: number
    moodScore?: number
    lastUserTs?: number
    lastPetTs?: number
  }
  messages?: Array<{ role: 'user' | 'assistant'; text: string; ts: number }>
}) {
  const now = 1730000000000
  return {
    format: 'openfish-save-v1' as const,
    exportedAt: now,
    appVersion: '0.7.2',
    pet: {
      ...(opts.syncId ? { syncId: opts.syncId } : {}),
      ...(opts.roomStyle ? { roomStyle: opts.roomStyle } : {}),
      ...(opts.state ? { state: opts.state } : {}),
      profile: {
        name: opts.name,
        species: opts.species ?? 'dafeifish',
        avatar: opts.avatar ?? '/art/avatar.webp',
        tagline: `${opts.name} tagline`,
        userName: '测试用户',
        bornAt: now - 86_400_000,
        ...(opts.roomStyle ? { roomStyle: opts.roomStyle } : {}),
      },
      persona: opts.persona,
      lang: 'zh-CN' as const,
      knowledge: 'normal' as const,
    },
    memories: [],
    messages: opts.messages ?? [],
  }
}

async function configureVisionProvider(mod: StandaloneMod): Promise<void> {
  const res = await mod.standaloneFetch('/api/settings?pet=main', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      provider: {
        id: 'openai',
        baseUrl: 'https://mock.llm.local/v1',
        apiKey: 'sk-test-key-123456',
        model: 'gpt-4o',
        vision: true,
      },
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

describe('Mobile Standalone Issues #36 & #38', () => {
  beforeEach(() => {
    mockStorage.clear()
    mockFetchImpl = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  })

  it('#36: backup export & import syncs closeness/affection, fullness, energy, moodScore and supports legacy backups', async () => {
    const mod = await loadFreshStandalone()

    // Import a backup with explicit state (closeness=100, fullness=88, energy=91, moodScore=2)
    await mod.importStandaloneBackup(
      makeBackup({
        name: '大肥鱼',
        persona: '爱吃大白饭的鲸鱼女孩',
        syncId: 'sync-issue-36',
        state: {
          closeness: 100,
          affection: 100,
          fullness: 88,
          energy: 91,
          moodScore: 2,
        },
        messages: [
          { role: 'user', text: '早上好', ts: 1730000010000 },
          { role: 'assistant', text: '早安呀', ts: 1730000020000 },
        ],
      }),
      { createNew: false, petId: 'main' },
    )

    // Verify status immediately reflects restored values
    const boot1 = await readJson(await mod.standaloneFetch('/api/boot?pet=main'))
    assert.equal(boot1.status.affection, 100)
    assert.equal(boot1.status.fullness, 88)
    assert.equal(boot1.status.energy, 91)

    // Export backup and check pet.state fields
    const exported = await readJson(await mod.standaloneFetch('/api/backup?pet=main'))
    assert.ok(exported.pet.state, 'exported backup must include pet.state')
    assert.equal(exported.pet.state.closeness, 100)
    assert.equal(exported.pet.state.affection, 100)
    assert.equal(exported.pet.state.fullness, 88)
    assert.equal(exported.pet.state.energy, 91)
    assert.equal(exported.pet.state.moodScore, 2)
    assert.equal(exported.pet.state.lastUserTs, 1730000010000)
    assert.equal(exported.pet.state.lastPetTs, 1730000020000)

    // Import into a brand new slot via POST /api/backup/import and reload module
    const impRes = await mod.standaloneFetch('/api/backup/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ backup: exported, createNew: true }),
    })
    assert.equal(impRes.status, 200)
    const impBody = await readJson(impRes)

    const mod2 = await loadFreshStandalone()
    const boot2 = await readJson(await mod2.standaloneFetch(`/api/boot?pet=${encodeURIComponent(impBody.petId)}`))
    assert.equal(boot2.status.affection, 100)
    assert.equal(boot2.status.fullness, 88)
    assert.equal(boot2.status.energy, 91)

    // Import a backup with only affection (no closeness) and out-of-range values -> clamped properly
    const impAffRes = await mod2.importStandaloneBackup(
      makeBackup({
        name: '小满',
        persona: '测试 clamping',
        state: { affection: 96, fullness: 150, energy: -10, moodScore: 9 },
      }),
      { createNew: true },
    )
    const expAff = await readJson(await mod2.standaloneFetch(`/api/backup?pet=${encodeURIComponent(impAffRes.petId)}`))
    assert.equal(expAff.pet.state.closeness, 96)
    assert.equal(expAff.pet.state.fullness, 100)
    assert.equal(expAff.pet.state.energy, 0)
    assert.equal(expAff.pet.state.moodScore, 2)

    // Legacy backup without pet.state still works smoothly
    const legacyRes = await mod2.importStandaloneBackup(
      makeBackup({ name: '老存档鱼', persona: '没有 state 字段的老存档' }),
      { createNew: true },
    )
    assert.equal(legacyRes.profile.name, '老存档鱼')
    const legacyBoot = await readJson(await mod2.standaloneFetch(`/api/boot?pet=${encodeURIComponent(legacyRes.petId)}`))
    assert.equal(typeof legacyBoot.status.affection, 'number')
  })

  it('#38-1: POST /api/rooms/:id/spark works for both 「继续围观」 and 「发起话题」 and persists sequential replies', async () => {
    const mod = await loadFreshStandalone()
    await configureVisionProvider(mod)

    // Seed two onboarded pets: 大肥鱼 & 哈基米
    await mod.importStandaloneBackup(
      makeBackup({
        name: '大肥鱼',
        species: 'dafeifish',
        avatar: '/art/avatar.webp',
        roomStyle: 'dafeifish',
        persona: '你是大肥鱼，爱吃大白饭的蓝白虎鲸女孩。',
      }),
      { createNew: false, petId: 'main' },
    )
    const pet2 = await mod.importStandaloneBackup(
      makeBackup({
        name: '哈基米',
        species: 'hakimi',
        avatar: '/art/hakimi/avatar.webp',
        roomStyle: 'hakimi',
        persona: '你是哈基米，紫发星夜猫娘。',
      }),
      { createNew: true },
    )

    // Create room with both members
    const roomRes = await mod.standaloneFetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '海底猫窝', members: ['main', pet2.petId] }),
    })
    assert.equal(roomRes.status, 200)
    const room = await readJson(roomRes)

    const llmCalls: Array<{ system: string; userText: string }> = []
    mockFetchImpl = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      const sys = body.messages?.find((m: any) => m.role === 'system')?.content ?? ''
      const usr = body.messages?.find((m: any) => m.role === 'user')?.content ?? ''
      const callIdx = llmCalls.length
      llmCalls.push({ system: String(sys), userText: typeof usr === 'string' ? usr : JSON.stringify(usr) })
      const reply = callIdx % 2 === 0 ? '我觉得今晚必须吃火锅！' : '火锅太辣啦，不如吃烤鱼吧喵~'
      return new Response(
        JSON.stringify({ choices: [{ message: { content: reply } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    // Subscribe to SSE events
    const es = mod.createStandaloneEventSource()
    const events: any[] = []
    es.onmessage = (ev: MessageEvent) => events.push(JSON.parse(String(ev.data)))

    // 1) 「发起话题」: POST /api/rooms/:id/spark with { topic }
    const topicRes = await mod.standaloneFetch(`/api/rooms/${encodeURIComponent(room.id)}/spark`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic: '今晚吃什么' }),
    })
    assert.equal(topicRes.status, 200)
    assert.deepEqual(await readJson(topicRes), { ok: true })

    await waitFor(() => events.filter(e => e.type === 'room_message').length >= 2)
    assert.equal(llmCalls.length, 2, 'both members should reply sequentially')
    assert.ok(llmCalls[0].system.includes('今晚吃什么'), 'first speaker prompt must include topic')
    assert.ok(llmCalls[1].userText.includes('我觉得今晚必须吃火锅！'), 'second speaker must see first speaker reply in transcript')
    assert.ok(events.some(e => e.type === 'room_typing' && e.active === true), 'should emit room_typing events')

    // Verify persisted in localStorage across reload
    const msgsAfterTopic = await readJson(await mod.standaloneFetch(`/api/rooms/${encodeURIComponent(room.id)}/messages`))
    assert.equal(msgsAfterTopic.length, 2)

    // 2) 「继续围观」: POST /api/rooms/:id/spark with {}
    const beforeCount = events.filter(e => e.type === 'room_message').length
    const contRes = await mod.standaloneFetch(`/api/rooms/${encodeURIComponent(room.id)}/spark`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(contRes.status, 200)
    assert.deepEqual(await readJson(contRes), { ok: true })

    await waitFor(() => events.filter(e => e.type === 'room_message').length >= beforeCount + 2)
    es.close()

    const modReloaded = await loadFreshStandalone()
    const msgsAfterContinue = await readJson(await modReloaded.standaloneFetch(`/api/rooms/${encodeURIComponent(room.id)}/messages`))
    assert.equal(msgsAfterContinue.length, 4, 'all 4 spark messages must be persisted across reload')
  })

  it('#38-2: group chat prompt includes self vs peer identity, image non-misidentification, anti-echo, sequential context, and vision images', async () => {
    const mod = await loadFreshStandalone()
    await configureVisionProvider(mod)

    await mod.importStandaloneBackup(
      makeBackup({
        name: '大肥鱼',
        species: 'dafeifish',
        avatar: '/art/avatar.webp',
        roomStyle: 'dafeifish',
        persona: '你是大肥鱼，蓝白虎鲸女孩。',
      }),
      { createNew: false, petId: 'main' },
    )
    const pet2 = await mod.importStandaloneBackup(
      makeBackup({
        name: '哈基米',
        species: 'hakimi',
        avatar: '/art/hakimi/avatar.webp',
        roomStyle: 'hakimi',
        persona: '你是哈基米，紫发星夜猫娘。',
      }),
      { createNew: true },
    )

    const room = await readJson(await mod.standaloneFetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '看图群', members: ['main', pet2.petId] }),
    }))

    // Upload a test image
    const imgBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    const uploaded = await readJson(await mod.standaloneFetch('/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: imgBytes,
    }))
    assert.ok(uploaded.id)
    assert.ok(uploaded.url.startsWith('data:image/png;base64,'))

    const capturedRequests: Array<{ system: string; userParts: any }> = []
    mockFetchImpl = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      const sys = body.messages?.find((m: any) => m.role === 'system')?.content ?? ''
      const usr = body.messages?.find((m: any) => m.role === 'user')?.content
      const idx = capturedRequests.length
      capturedRequests.push({ system: String(sys), userParts: usr })
      const reply = idx === 0 ? '咦，这张图里的紫色猫耳明明是哈基米嘛！' : '才不是偷拍我呢，大肥鱼别乱说！'
      return new Response(
        JSON.stringify({ choices: [{ message: { content: reply } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const postRes = await mod.standaloneFetch(`/api/rooms/${encodeURIComponent(room.id)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '看看这张图是谁？', images: [uploaded.id] }),
    })
    assert.equal(postRes.status, 200)
    const sentMsg = await readJson(postRes)
    assert.ok(sentMsg.images[0].url.startsWith('data:image/png;base64,'), 'POST response must return hydrated dataUrl')

    await waitFor(() => capturedRequests.length >= 2)

    // Verify Speaker 1 (大肥鱼) system prompt has self vs peer identity, image rule, anti-echo rule
    const sys1 = capturedRequests[0].system
    assert.ok(sys1.includes('大肥鱼') && sys1.includes('虎鲸'), 'Speaker 1 system prompt must describe self species/appearance')
    assert.ok(sys1.includes('哈基米') && sys1.includes('猫娘'), 'Speaker 1 system prompt must describe peer species/appearance')
    assert.ok(sys1.includes('看图身份规则') && sys1.includes('误认成你自己'), 'must include image self-identity rule')
    assert.ok(sys1.includes('不复读规则'), 'must include anti-echo rule')

    // Verify vision image was passed as hydrated dataUrl to LLM
    assert.ok(Array.isArray(capturedRequests[0].userParts), 'vision request must send multipart content array')
    const imgPart1 = capturedRequests[0].userParts.find((p: any) => p.type === 'image_url')
    assert.ok(imgPart1?.image_url?.url?.startsWith('data:image/png;base64,'), 'LLM must receive hydrated dataUrl')

    // Verify Speaker 2 (哈基米) sees Speaker 1's reply in transcript
    const textPart2 = capturedRequests[1].userParts.find((p: any) => p.type === 'text')?.text ?? ''
    assert.ok(textPart2.includes('咦，这张图里的紫色猫耳明明是哈基米嘛！'), 'Speaker 2 must see Speaker 1 reply')
  })

  it('#38-3: sending multiple large images never bloats localStorage, hydrates on read/LLM, and migrates legacy inline images', async () => {
    const mod = await loadFreshStandalone()
    await configureVisionProvider(mod)

    await mod.importStandaloneBackup(
      makeBackup({
        name: '大肥鱼',
        persona: '爱吃大白饭的鲸鱼女孩',
      }),
      { createNew: false, petId: 'main' },
    )

    const visionPayloads: any[] = []
    mockFetchImpl = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      visionPayloads.push(body)
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '收到好看的照片啦！' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    // Upload and send 5 large images (~400KB each -> ~2.6MB as base64)
    const largeBytes = new Uint8Array(400 * 1024)
    largeBytes.fill(0xab)
    const uploadedIds: string[] = []
    for (let i = 0; i < 5; i++) {
      const upRes = await mod.standaloneFetch('/api/uploads', {
        method: 'POST',
        headers: { 'content-type': 'image/jpeg' },
        body: largeBytes,
      })
      assert.equal(upRes.status, 200)
      const up = await readJson(upRes)
      uploadedIds.push(up.id)

      const sendRes = await mod.standaloneFetch('/api/messages?pet=main', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `第${i + 1}张大图`, images: [up.id] }),
      })
      assert.equal(sendRes.status, 200)
      const sent = await readJson(sendRes)
      assert.ok(sent.images[0].url.startsWith('data:image/jpeg;base64,'), 'response must hydrate dataUrl')
    }

    // Wait for at least one LLM turn to fire
    await waitFor(() => visionPayloads.length >= 1)

    // 1. FILES_KEY must NEVER be written to localStorage
    assert.equal(mockStorage.getItem('openfish:sa:files:v1'), null, 'FILES_KEY must not be written to localStorage')

    // 2. STATE_KEY must stay tiny with /files/<id> refs and ZERO data:image/ strings!
    const rawState = mockStorage.getItem('openfish:sa:state:v1') ?? ''
    assert.ok(rawState.length > 0)
    assert.equal(rawState.includes('data:image/'), false, 'STATE_KEY must NEVER contain raw data:image/ base64')
    for (const fid of uploadedIds) {
      assert.ok(rawState.includes(`/files/${fid}`), `STATE_KEY should store slim /files/${fid} reference`)
    }
    assert.ok(rawState.length < 50_000, `STATE_KEY should stay tiny (<50KB), got ${rawState.length} bytes`)

    // 3. GET /api/messages still returns hydrated dataUrls
    const msgs = await readJson(await mod.standaloneFetch('/api/messages?pet=main'))
    const userImgs = msgs.filter((m: any) => m.role === 'user').flatMap((m: any) => m.images)
    assert.equal(userImgs.length, 5)
    for (const img of userImgs) {
      assert.ok(img.url.startsWith('data:image/jpeg;base64,'), 'GET /api/messages must hydrate /files/<id> to dataUrl')
    }

    // 4. LLM vision call received hydrated dataUrl
    const lastLlmMsgs = visionPayloads[visionPayloads.length - 1].messages
    const hasHydratedImageUrl = lastLlmMsgs.some((m: any) =>
      Array.isArray(m.content) && m.content.some((p: any) => p.type === 'image_url' && String(p.image_url?.url).startsWith('data:image/jpeg;base64,')),
    )
    assert.equal(hasHydratedImageUrl, true, 'LLM vision call must receive hydrated dataUrl')

    // 5. Legacy Migration: seed localStorage with legacy FILES_KEY AND embedded data:image/ inside STATE_KEY
    const legacyDataUrl = 'data:image/png;base64,' + 'A'.repeat(20_000)
    const legacyFileDataUrl = 'data:image/jpeg;base64,' + 'B'.repeat(10_000)
    const parsedState = JSON.parse(rawState)
    parsedState.pets.main.messages.push({
      id: 'm-legacy-1',
      role: 'user',
      text: '旧版本内嵌大图',
      images: [{ id: 'img-legacy-inline', url: legacyDataUrl }],
      ts: Date.now(),
      turnId: 'turn-legacy',
    })
    parsedState.rooms['room-legacy'] = {
      room: { id: 'room-legacy', name: '旧群', members: ['main'], createdAt: Date.now(), muted: false, chatter: 'low', unread: 0 },
      messages: [{
        id: 'rm-legacy-1',
        roomId: 'room-legacy',
        from: 'user',
        text: '旧群内嵌图',
        images: [{ id: 'img-legacy-room', url: legacyDataUrl }],
        ts: Date.now(),
      }],
    }
    mockStorage.setItem('openfish:sa:state:v1', JSON.stringify(parsedState))
    mockStorage.setItem('openfish:sa:files:v1', JSON.stringify({
      'img-legacy-store': { id: 'img-legacy-store', dataUrl: legacyFileDataUrl, mime: 'image/jpeg', ts: Date.now() },
    }))

    // Load a fresh standalone instance -> triggers automatic legacy migration!
    const migratedMod = await loadFreshStandalone()
    const migratedMsgs = await readJson(await migratedMod.standaloneFetch('/api/messages?pet=main'))
    const legacyDirect = migratedMsgs.find((m: any) => m.id === 'm-legacy-1')
    assert.equal(legacyDirect?.images?.[0]?.url, legacyDataUrl, 'migrated direct message must still hydrate to original dataUrl')

    const migratedRoomMsgs = await readJson(await migratedMod.standaloneFetch('/api/rooms/room-legacy/messages'))
    assert.equal(migratedRoomMsgs[0]?.images?.[0]?.url, legacyDataUrl, 'migrated room message must still hydrate to original dataUrl')

    // Legacy FILES_KEY must be removed and migrated into file store
    assert.equal(mockStorage.getItem('openfish:sa:files:v1'), null, 'legacy FILES_KEY must be removed after migration')
    assert.equal(migratedMod.resolveStandaloneFileUrl('/files/img-legacy-store'), legacyFileDataUrl, 'legacy FILES_KEY entry must remain resolvable')

    // STATE_KEY must now be completely free of embedded data:image/
    const slimStateAfterMigration = mockStorage.getItem('openfish:sa:state:v1') ?? ''
    assert.equal(slimStateAfterMigration.includes('data:image/'), false, 'migrated STATE_KEY must have zero embedded data:image/')
    assert.ok(slimStateAfterMigration.includes('/files/img-legacy-inline'))
    assert.ok(slimStateAfterMigration.includes('/files/img-legacy-room'))
  })
})
