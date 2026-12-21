import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'

// ---------- Minimal Browser / LocalStorage Mock with Fault Injection ----------
class QuotaMockStorage {
  data = new Map<string, string>()
  failSetKeys: Set<string> | 'all' | null = null

  get length(): number { return this.data.size }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null }
  getItem(key: string): string | null { return this.data.has(key) ? this.data.get(key)! : null }
  setItem(key: string, value: string): void {
    if (this.failSetKeys === 'all' || (this.failSetKeys instanceof Set && this.failSetKeys.has(key))) {
      const err = new Error(`QuotaExceededError: failed to persist ${key}`)
      err.name = 'QuotaExceededError'
      throw err
    }
    this.data.set(key, String(value))
  }
  removeItem(key: string): void { this.data.delete(key) }
  clear(): void { this.data.clear() }
}

const mockStorage = new QuotaMockStorage()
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
  const tag = `t=${Date.now()}_${++reloadSeq}`
  return import(`../../web/src/mobile/standalone.ts?${tag}`) as Promise<StandaloneMod>
}

function makeBackup(opts: {
  name: string
  persona: string
  syncId?: string
  memories?: Array<{ text: string; kind?: string; createdAt?: number }>
  messages?: Array<{ role: 'user' | 'assistant'; text: string; ts: number }>
}) {
  const now = 1730000000000
  return {
    format: 'openfish-save-v1' as const,
    exportedAt: now,
    appVersion: '0.7.1',
    pet: {
      ...(opts.syncId !== undefined ? { syncId: opts.syncId } : {}),
      profile: {
        name: opts.name,
        species: 'dafeifish',
        avatar: '/art/avatar.webp',
        tagline: `${opts.name} tagline`,
        userName: '测试用户',
        bornAt: now - 86_400_000,
      },
      persona: opts.persona,
      lang: 'zh-CN' as const,
      knowledge: 'normal' as const,
    },
    memories: (opts.memories ?? []).map((m, i) => ({
      kind: (m.kind ?? 'fact') as any,
      text: m.text,
      importance: 7,
      confidence: 0.95,
      pinned: false,
      createdAt: m.createdAt ?? (now + i * 1000),
      updatedAt: m.createdAt ?? (now + i * 1000),
    })),
    messages: opts.messages ?? [],
  }
}

async function seedMainPet(mod: StandaloneMod, opts: {
  name: string
  persona: string
  syncId?: string
  memoryText?: string
  messageText?: string
}) {
  const b = makeBackup({
    name: opts.name,
    persona: opts.persona,
    syncId: opts.syncId,
    memories: opts.memoryText ? [{ text: opts.memoryText, createdAt: 1730000001000 }] : [],
    messages: opts.messageText ? [{ role: 'user', text: opts.messageText, ts: 1730000002000 }] : [],
  })
  return mod.importStandaloneBackup(b, { createNew: false, petId: 'main' })
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

describe('Mobile Standalone A1: Storage Failure Atomicity', () => {
  beforeEach(() => {
    mockStorage.clear()
    mockStorage.failSetKeys = null
  })

  it('rejects overwrite import and createNew import on QuotaExceededError without mutating memory, localStorage, or emitting events', async () => {
    const mod = await loadFreshStandalone()
    await seedMainPet(mod, {
      name: '小蓝',
      persona: '原来的小蓝人设',
      syncId: 'uuid-a-1111',
      memoryText: 'A 的独家记忆',
      messageText: 'A 的原始聊天',
    })

    const rawBefore = mockStorage.getItem('openfish:sa:state:v1')
    assert.ok(rawBefore, 'initial state should be persisted')

    // Subscribe to standalone events via EventSource
    const es = mod.createStandaloneEventSource()
    const events: any[] = []
    es.onmessage = (ev: MessageEvent) => {
      events.push(JSON.parse(String(ev.data)))
    }
    await new Promise(r => setTimeout(r, 10))
    events.length = 0

    // Inject QuotaExceededError on state persistence
    mockStorage.failSetKeys = new Set(['openfish:sa:state:v1'])

    const incomingOverwrite = makeBackup({
      name: '被覆盖的新名字',
      persona: '被覆盖的新人设',
      syncId: 'uuid-a-1111',
      memories: [{ text: '不应该写入的记忆' }],
      messages: [{ role: 'user', text: '不应该写入的聊天', ts: 1730000099000 }],
    })

    await assert.rejects(
      () => mod.importStandaloneBackup(incomingOverwrite, { createNew: false, petId: 'main' }),
      (err: any) => err && (err.status === 507 || /存储空间|quota/i.test(err.message)),
      'overwrite import must reject when localStorage.setItem throws QuotaExceededError',
    )

    // Also test createNew: true under QuotaExceededError
    const incomingNew = makeBackup({
      name: '新建角色B',
      persona: '新建角色B人设',
      syncId: 'uuid-b-2222',
      memories: [{ text: 'B 的记忆' }],
      messages: [{ role: 'user', text: 'B 的聊天', ts: 1730000099500 }],
    })

    await assert.rejects(
      () => mod.importStandaloneBackup(incomingNew, { createNew: true }),
      (err: any) => err && (err.status === 507 || /存储空间|quota/i.test(err.message)),
      'createNew import must reject when localStorage.setItem throws QuotaExceededError',
    )

    await new Promise(r => setTimeout(r, 20))
    es.close()

    // 1. ZERO events emitted
    assert.equal(events.length, 0, `expected 0 events on failed imports, got ${JSON.stringify(events)}`)

    // 2. localStorage untouched
    assert.equal(mockStorage.getItem('openfish:sa:state:v1'), rawBefore, 'localStorage must remain byte-for-byte unchanged')

    // 3. In-memory state untouched (profile, persona, memories, messages, pet count)
    const petsRes = await readJson(await mod.standaloneFetch('/api/pets'))
    assert.equal(petsRes.length, 1, 'pet count must remain 1')
    assert.equal(petsRes[0].profile.name, '小蓝')

    const personaRes = await readJson(await mod.standaloneFetch('/api/persona?pet=main'))
    assert.equal(personaRes.text, '原来的小蓝人设')

    const memRes = await readJson(await mod.standaloneFetch('/api/memory?pet=main'))
    assert.deepEqual(memRes.map((m: any) => m.text), ['A 的独家记忆'])

    const msgRes = await readJson(await mod.standaloneFetch('/api/messages?pet=main'))
    assert.deepEqual(msgRes.map((m: any) => m.text), ['A 的原始聊天'])

    // 4. Reload with fresh module instance confirms persisted state matches
    const reloaded = await loadFreshStandalone()
    const reloadedPets = await readJson(await reloaded.standaloneFetch('/api/pets'))
    assert.equal(reloadedPets.length, 1)
    assert.equal(reloadedPets[0].profile.name, '小蓝')

    // 5. Clear fault and retry import -> succeeds with data appearing ONCE (no duplicates)
    mockStorage.failSetKeys = null
    const retried = await reloaded.importStandaloneBackup(incomingOverwrite, { createNew: false, petId: 'main' })
    assert.equal(retried.profile.name, '被覆盖的新名字')
    assert.equal(retried.importedMemories, 1)
    assert.equal(retried.importedMessages, 1)

    const reloaded2 = await loadFreshStandalone()
    const finalMems = await readJson(await reloaded2.standaloneFetch('/api/memory?pet=main'))
    assert.equal(finalMems.filter((m: any) => m.text === '不应该写入的记忆').length, 1, 'retried memory must appear once')
    const finalMsgs = await readJson(await reloaded2.standaloneFetch('/api/messages?pet=main'))
    assert.equal(finalMsgs.filter((m: any) => m.text === '不应该写入的聊天').length, 1, 'retried message must appear once')
  })

  it('returns HTTP 507 on POST /api/messages under QuotaExceededError without mutating state, and succeeds on retry', async () => {
    const mod = await loadFreshStandalone()
    await seedMainPet(mod, { name: '小蓝', persona: '人设', messageText: '第一条消息' })
    const rawBefore = mockStorage.getItem('openfish:sa:state:v1')

    mockStorage.failSetKeys = new Set(['openfish:sa:state:v1'])

    const failRes = await mod.standaloneFetch('/api/messages?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '这条会写入失败', clientId: 'cid-1' }),
    })
    assert.equal(failRes.status, 507, `expected 507 on storage failure, got ${failRes.status}`)
    const failBody = await readJson(failRes)
    assert.ok(typeof failBody?.error === 'string' && failBody.error.length > 0, 'error message must be non-empty')

    // State and localStorage unchanged
    assert.equal(mockStorage.getItem('openfish:sa:state:v1'), rawBefore)
    const msgsAfterFail = await readJson(await mod.standaloneFetch('/api/messages?pet=main'))
    assert.deepEqual(msgsAfterFail.map((m: any) => m.text), ['第一条消息'])

    // Clear fault and retry -> succeeds
    mockStorage.failSetKeys = null
    const okRes = await mod.standaloneFetch('/api/messages?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '这条重试成功', clientId: 'cid-1' }),
    })
    assert.equal(okRes.status, 200)
    const msgsAfterRetry = await readJson(await mod.standaloneFetch('/api/messages?pet=main'))
    assert.deepEqual(msgsAfterRetry.map((m: any) => m.text), ['第一条消息', '这条重试成功'])
  })

  it('returns HTTP 507 on Moments and Diaries writes under QuotaExceededError without mutating memory or storage', async () => {
    const mod = await loadFreshStandalone()
    await seedMainPet(mod, { name: '小蓝', persona: '人设' })

    // 1. POST /api/moments fails cleanly on quota error
    mockStorage.failSetKeys = new Set(['openfish_standalone_moments_v1'])
    const momFail = await mod.standaloneFetch('/api/moments?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ petId: 'main', prompt: '发一条动态' }),
    })
    assert.equal(momFail.status, 507, `expected 507 for POST /api/moments, got ${momFail.status}`)
    const momListAfterFail = await readJson(await mod.standaloneFetch('/api/moments'))
    assert.equal(momListAfterFail.length, 0, 'failed moment post must not remain in memory')
    assert.equal(mockStorage.getItem('openfish_standalone_moments_v1'), null)

    // Create one moment successfully, then fail like/comment/delete under quota error
    mockStorage.failSetKeys = null
    const momOk = await mod.standaloneFetch('/api/moments?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ petId: 'main', prompt: '正常动态' }),
    })
    assert.equal(momOk.status, 200)
    const createdMoment = await readJson(momOk)
    const momentsRawBefore = mockStorage.getItem('openfish_standalone_moments_v1')

    mockStorage.failSetKeys = new Set(['openfish_standalone_moments_v1'])
    const likeFail = await mod.standaloneFetch(`/api/moments/${encodeURIComponent(createdMoment.id)}/like`, { method: 'POST' })
    assert.equal(likeFail.status, 507)
    const commentFail = await mod.standaloneFetch(`/api/moments/${encodeURIComponent(createdMoment.id)}/comment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '写不进去的评论' }),
    })
    assert.equal(commentFail.status, 507)
    const delMomFail = await mod.standaloneFetch(`/api/moments/${encodeURIComponent(createdMoment.id)}`, { method: 'DELETE' })
    assert.equal(delMomFail.status, 507)

    assert.equal(mockStorage.getItem('openfish_standalone_moments_v1'), momentsRawBefore)
    const momListCheck = await readJson(await mod.standaloneFetch('/api/moments'))
    assert.equal(momListCheck.length, 1)
    assert.equal(momListCheck[0].likes.length, 0, 'failed like must not mutate in-memory moment')
    assert.equal(momListCheck[0].comments.length, 0, 'failed comment must not mutate in-memory moment')

    // 2. POST /api/diary/generate fails cleanly on quota error
    mockStorage.failSetKeys = new Set(['openfish_standalone_diary_v1'])
    const diaryFail = await mod.standaloneFetch('/api/diary/generate?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ day: '2026-12-21', force: true }),
    })
    assert.equal(diaryFail.status, 507, `expected 507 for POST /api/diary/generate, got ${diaryFail.status}`)
    const diaryListAfterFail = await readJson(await mod.standaloneFetch('/api/diary?pet=main'))
    assert.equal(diaryListAfterFail.length, 0, 'failed diary must not remain in memory')
    assert.equal(mockStorage.getItem('openfish_standalone_diary_v1'), null)
  })
})

describe('Mobile Standalone A2: Cross-Device Identity & Anti-Mis-Merge', () => {
  beforeEach(() => {
    mockStorage.clear()
    mockStorage.failSetKeys = null
  })

  it('never auto-merges same-name pets with different syncId or missing syncId (legacy)', async () => {
    const mod = await loadFreshStandalone()
    await seedMainPet(mod, {
      name: '小蓝',
      persona: '手机本地的小蓝 A 人设',
      syncId: 'sync-phone-aaa',
      memoryText: '小蓝 A 的记忆',
      messageText: '小蓝 A 的消息',
    })

    // 1. Legacy string call findStandalonePetSlotForBackup('小蓝') must NOT auto-merge into main!
    const slotByNameOnly = mod.findStandalonePetSlotForBackup('小蓝')
    assert.equal(slotByNameOnly.createNew, true, 'same-name lookup without syncId must createNew=true')
    assert.equal(slotByNameOnly.petId, undefined)

    // 2. Backup object with same name "小蓝" but DIFFERENT syncId must createNew=true
    const backupB = makeBackup({
      name: '小蓝',
      persona: '电脑端的小蓝 B 人设',
      syncId: 'sync-pc-bbb',
      memories: [{ text: '小蓝 B 的记忆' }],
      messages: [{ role: 'user', text: '小蓝 B 的消息', ts: 1730000050000 }],
    })
    const slotDiffId = mod.findStandalonePetSlotForBackup(backupB as any)
    assert.equal(slotDiffId.createNew, true, 'same-name backup with different syncId must createNew=true')

    // Import B using the resolved slot
    const importedB = await mod.importStandaloneBackup(backupB, slotDiffId)
    assert.notEqual(importedB.petId, 'main', 'B must land in an independent pet slot')

    // 3. Legacy backup without syncId also lands in an independent pet slot
    const legacyBackupC = makeBackup({
      name: '小蓝',
      persona: '旧版无 syncId 的小蓝 C 人设',
      memories: [{ text: '小蓝 C 的记忆' }],
      messages: [{ role: 'user', text: '小蓝 C 的消息', ts: 1730000060000 }],
    })
    const slotLegacy = mod.findStandalonePetSlotForBackup(legacyBackupC as any)
    assert.equal(slotLegacy.createNew, true, 'legacy backup without syncId must createNew=true when onboarded pet exists')
    const importedC = await mod.importStandaloneBackup(legacyBackupC, slotLegacy)
    assert.notEqual(importedC.petId, 'main')
    assert.notEqual(importedC.petId, importedB.petId)

    // Verify A is 100% untouched
    const personaA = await readJson(await mod.standaloneFetch('/api/persona?pet=main'))
    assert.equal(personaA.text, '手机本地的小蓝 A 人设')
    const memsA = await readJson(await mod.standaloneFetch('/api/memory?pet=main'))
    assert.deepEqual(memsA.map((m: any) => m.text), ['小蓝 A 的记忆'])
    const msgsA = await readJson(await mod.standaloneFetch('/api/messages?pet=main'))
    assert.deepEqual(msgsA.map((m: any) => m.text), ['小蓝 A 的消息'])

    // Verify B has its own data
    const personaB = await readJson(await mod.standaloneFetch(`/api/persona?pet=${encodeURIComponent(importedB.petId)}`))
    assert.equal(personaB.text, '电脑端的小蓝 B 人设')
  })

  it('matches same syncId even after renaming, updates in place, and deduplicates on repeated imports', async () => {
    const mod = await loadFreshStandalone()
    await seedMainPet(mod, {
      name: '小蓝',
      persona: '初版小蓝人设',
      syncId: 'sync-stable-999',
      memoryText: '共同记忆 1',
      messageText: '共同消息 1',
    })

    // Export twice -> must emit exact same stable pet.syncId
    const exp1 = await readJson(await mod.standaloneFetch('/api/backup?pet=main'))
    const exp2 = await readJson(await mod.standaloneFetch('/api/backup?pet=main'))
    assert.equal(exp1.pet.syncId, 'sync-stable-999')
    assert.equal(exp2.pet.syncId, 'sync-stable-999')

    // Incoming backup has SAME syncId, RENAMED to "小蓝改名", plus 1 duplicate memory & 1 new memory
    const renamedBackup = makeBackup({
      name: '小蓝改名',
      persona: '更新后的小蓝人设',
      syncId: 'sync-stable-999',
      memories: [
        { text: '共同记忆 1', createdAt: 1730000001000 },
        { text: '新增记忆 2', createdAt: 1730000003000 },
      ],
      messages: [
        { role: 'user', text: '共同消息 1', ts: 1730000002000 },
        { role: 'assistant', text: '新增回复 2', ts: 1730000004000 },
      ],
    })

    const slot = mod.findStandalonePetSlotForBackup(renamedBackup as any)
    assert.equal(slot.createNew, false, 'matching syncId must update in place even after rename')
    assert.equal(slot.petId, 'main')

    const res1: any = await mod.importStandaloneBackup(renamedBackup, slot)
    assert.equal(res1.petId, 'main')
    assert.equal(res1.profile.name, '小蓝改名')
    assert.equal(res1.importedMemories, 1)
    assert.equal(res1.duplicateMemories, 1)
    assert.equal(res1.importedMessages, 1)
    assert.equal(res1.duplicateMessages, 1)
    assert.equal(res1.syncId, 'sync-stable-999')

    // Repeat exact same import -> 0 new, 2 duplicate memories, 2 duplicate messages
    const res2: any = await mod.importStandaloneBackup(renamedBackup, slot)
    assert.equal(res2.importedMemories, 0)
    assert.equal(res2.duplicateMemories, 2)
    assert.equal(res2.importedMessages, 0)
    assert.equal(res2.duplicateMessages, 2)

    const pets = await readJson(await mod.standaloneFetch('/api/pets'))
    assert.equal(pets.length, 1, 'should still have only 1 pet')
    const mems = await readJson(await mod.standaloneFetch('/api/memory?pet=main'))
    assert.equal(mems.length, 2)
    const msgs = await readJson(await mod.standaloneFetch('/api/messages?pet=main'))
    assert.equal(msgs.length, 2)
  })

  it('keeps legacy backups readable, generates stable syncId on export, and fails cleanly when MAX_PETS is full', async () => {
    const mod = await loadFreshStandalone()

    // Import a legacy backup (no syncId) into empty main slot
    const legacy = makeBackup({
      name: '旧存档小鱼',
      persona: '旧版人设',
      memories: [{ text: '旧记忆' }],
    })
    const firstSlot = mod.findStandalonePetSlotForBackup(legacy as any)
    assert.equal(firstSlot.createNew, false)
    assert.equal(firstSlot.petId, 'main')
    await mod.importStandaloneBackup(legacy, firstSlot)

    // Exporting generates and persists a stable syncId
    const exp1 = await readJson(await mod.standaloneFetch('/api/backup?pet=main'))
    const exp2 = await readJson(await mod.standaloneFetch('/api/backup?pet=main'))
    assert.ok(typeof exp1.pet.syncId === 'string' && exp1.pet.syncId.length > 0, 'export must generate syncId for legacy pet')
    assert.equal(exp1.pet.syncId, exp2.pet.syncId, 'repeated exports must emit identical syncId')

    // Fill up remaining 11 slots to reach MAX_PETS (12)
    for (let i = 2; i <= 12; i++) {
      await mod.importStandaloneBackup(
        makeBackup({ name: `鱼${i}`, persona: `人设${i}`, syncId: `sync-${i}` }),
        { createNew: true },
      )
    }
    const petsFull = await readJson(await mod.standaloneFetch('/api/pets'))
    assert.equal(petsFull.length, 12)

    // Attempt to import a 13th pet with same name "旧存档小鱼" but different syncId -> must fail explicitly without overwriting main!
    const overflowBackup = makeBackup({
      name: '旧存档小鱼',
      persona: '试图覆盖的人设',
      syncId: 'sync-overflow-13',
    })
    const overflowSlot = mod.findStandalonePetSlotForBackup(overflowBackup as any)
    assert.equal(overflowSlot.createNew, true)

    await assert.rejects(
      () => mod.importStandaloneBackup(overflowBackup, overflowSlot),
      (err: any) => err && (err.status === 400 || /最多/.test(err.message)),
      'must fail with MAX_PETS error when slots are full',
    )

    // Verify main was NOT overwritten
    const mainPersona = await readJson(await mod.standaloneFetch('/api/persona?pet=main'))
    assert.equal(mainPersona.text, '旧版人设')
  })

  it('pullLanBackupToStandalone passes full backup (including syncId) so same-name different-syncId creates a separate pet', async () => {
    // Use the shared module instances of bridge.ts and standalone.ts
    const standalone = await import('../../web/src/mobile/standalone.ts')
    const bridge = await import('../../web/src/mobile/bridge.ts')

    // Seed phone standalone with 小蓝 A (sync-phone-1)
    await seedMainPet(standalone, {
      name: '小蓝',
      persona: '手机小蓝 A',
      syncId: 'sync-phone-1',
      memoryText: '手机记忆 A',
    })

    // Configure LAN mode pointing to mock PC server returning 小蓝 B (sync-pc-2)
    bridge.setLanConfig({ serverUrl: 'http://192.168.1.99:5210', token: 'tok-test' })
    bridge.setMobileMode('lan')

    const pcBackupB = makeBackup({
      name: '小蓝',
      persona: '电脑小蓝 B',
      syncId: 'sync-pc-2',
      memories: [{ text: '电脑记忆 B' }],
      messages: [{ role: 'user', text: '电脑消息 B', ts: 1730000088000 }],
    })

    mockFetchImpl = async () => new Response(JSON.stringify(pcBackupB), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })

    const pulled = await bridge.pullLanBackupToStandalone('main')
    assert.equal(pulled.name, '小蓝')
    assert.equal(pulled.importedMemories, 1)

    // Verify phone now has 2 separate pets and main (A) is untouched!
    const pets = await readJson(await standalone.standaloneFetch('/api/pets'))
    assert.equal(pets.length, 2, 'pullLanBackupToStandalone must create a second pet instead of overwriting same-name pet A')
    const mainPersona = await readJson(await standalone.standaloneFetch('/api/persona?pet=main'))
    assert.equal(mainPersona.text, '手机小蓝 A')
  })
})
