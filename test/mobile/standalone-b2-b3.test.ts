import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it, beforeEach } from 'node:test'

const rootPkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }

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
const { isHakimi, isWhale } = await import('../../web/src/util.ts')

type StandaloneMod = typeof import('../../web/src/mobile/standalone.ts')

let reloadSeq = 0
async function loadFreshStandalone(): Promise<StandaloneMod> {
  const tag = `reload=${Date.now()}_${++reloadSeq}`
  return import(`../../web/src/mobile/standalone.ts?${tag}`) as Promise<StandaloneMod>
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

function makeBackup(opts: {
  name: string
  species: string
  avatar: string
  persona: string
  roomStyle?: 'dafeifish' | 'hakimi' | 'none'
  syncId?: string
}) {
  const now = 1730000000000
  return {
    format: 'openfish-save-v1' as const,
    exportedAt: now,
    appVersion: rootPkg.version,
    pet: {
      ...(opts.syncId ? { syncId: opts.syncId } : {}),
      ...(opts.roomStyle ? { roomStyle: opts.roomStyle } : {}),
      profile: {
        name: opts.name,
        species: opts.species,
        avatar: opts.avatar,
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
    messages: [],
  }
}

describe('Mobile Standalone B2: Explicit roomStyle & Wardrobe Sync', () => {
  beforeEach(() => {
    mockStorage.clear()
    mockFetchImpl = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  })

  it('switches custom character to hakimi avatar and exposes hakimi wardrobe including starry', async () => {
    const mod = await loadFreshStandalone()
    await mod.importStandaloneBackup(
      makeBackup({
        name: '小蓝',
        species: '猫',
        avatar: '✨',
        persona: '一只傲娇的小猫，名字叫小蓝',
        syncId: 'sync-custom-cat',
      }),
      { createNew: false, petId: 'main' },
    )

    const avRes = await mod.standaloneFetch('/api/avatar?pet=main', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'classic', character: 'hakimi' }),
    })
    assert.equal(avRes.status, 200)
    const updatedProfile = await readJson(avRes)
    assert.equal(updatedProfile.avatar, '/art/hakimi/avatars/classic.webp')
    assert.equal(updatedProfile.roomStyle, 'hakimi')

    const wrRes = await mod.standaloneFetch('/api/wardrobe?pet=main')
    assert.equal(wrRes.status, 200)
    const wr = await readJson(wrRes)
    const ids = wr.choices.map((c: any) => c.id)
    assert.ok(ids.includes('starry'), `expected hakimi wardrobe to include 'starry', got ${JSON.stringify(ids)}`)
  })

  it('preserves whale roomStyle & wardrobe across backup export/import even when original pet was hakimi', async () => {
    const mod = await loadFreshStandalone()
    await mod.importStandaloneBackup(
      makeBackup({
        name: '哈基米',
        species: 'hakimi',
        avatar: '/art/hakimi/avatar.webp',
        persona: '我是软糯的哈基米猫娘',
        syncId: 'sync-hakimi-switch',
      }),
      { createNew: false, petId: 'main' },
    )

    const swRes = await mod.standaloneFetch('/api/avatar?pet=main', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'classic', character: 'whale' }),
    })
    assert.equal(swRes.status, 200)
    const swProfile = await readJson(swRes)
    assert.equal(swProfile.avatar, '/art/avatars/classic.webp')
    assert.equal(swProfile.roomStyle, 'dafeifish')

    const backup = await readJson(await mod.standaloneFetch('/api/backup?pet=main'))
    assert.equal(backup.pet.profile.roomStyle, 'dafeifish')
    assert.equal(backup.pet.roomStyle, 'dafeifish')

    const impRes = await mod.standaloneFetch('/api/backup/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ backup, createNew: true }),
    })
    assert.equal(impRes.status, 200)
    const imported = await readJson(impRes)
    assert.equal(imported.profile.avatar, '/art/avatars/classic.webp')
    assert.equal(imported.profile.roomStyle, 'dafeifish')

    const wr = await readJson(await mod.standaloneFetch(`/api/wardrobe?pet=${encodeURIComponent(imported.petId)}`))
    const ids = wr.choices.map((c: any) => c.id)
    assert.ok(ids.includes('whalehood'), `expected whale wardrobe, got ${JSON.stringify(ids)}`)
    assert.ok(!ids.includes('starry'), `whale wardrobe must not contain hakimi 'starry', got ${JSON.stringify(ids)}`)
  })

  it('keeps roomStyle=none OFF after fresh module reload via PUT /api/avatar and POST /api/onboarding/import', async () => {
    const mod1 = await loadFreshStandalone()
    await mod1.importStandaloneBackup(
      makeBackup({
        name: '大肥鱼',
        species: 'dafeifish',
        avatar: '/art/avatar.webp',
        persona: '我是一条大肥鱼',
        syncId: 'sync-whale-off',
      }),
      { createNew: false, petId: 'main' },
    )

    const offRes = await mod1.standaloneFetch('/api/avatar?pet=main', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emoji: '✨', roomStyle: 'none' }),
    })
    assert.equal(offRes.status, 200)
    const offProfile = await readJson(offRes)
    assert.equal(offProfile.roomStyle, 'none')
    assert.equal(isHakimi(offProfile), false)
    assert.equal(isWhale(offProfile), false)

    // Fresh reload: must remain OFF
    const mod2 = await loadFreshStandalone()
    const boot2 = await readJson(await mod2.standaloneFetch('/api/boot?pet=main'))
    assert.equal(boot2.profile.roomStyle, 'none')
    assert.equal(isHakimi(boot2.profile), false)
    assert.equal(isWhale(boot2.profile), false)
    const wr2 = await readJson(await mod2.standaloneFetch('/api/wardrobe?pet=main'))
    const ids2 = wr2.choices.map((c: any) => c.id)
    assert.ok(!ids2.includes('whalehood') && !ids2.includes('starry'), `expected non-room wardrobe, got ${JSON.stringify(ids2)}`)

    // Also test POST /api/onboarding/import with roomStyle: 'none' on a second pet
    const created = await readJson(await mod2.standaloneFetch('/api/pets', { method: 'POST', body: '{}' }))
    const impNone = await mod2.standaloneFetch(`/api/onboarding/import?pet=${encodeURIComponent(created.id)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        persona: '我是一条大肥鱼，但是不想开房间',
        name: '无房鱼',
        roomStyle: 'none',
      }),
    })
    assert.equal(impNone.status, 200)
    const impNoneBody = await readJson(impNone)
    assert.equal(impNoneBody.profile.roomStyle, 'none')
    assert.equal(isWhale(impNoneBody.profile), false)
    assert.equal(isHakimi(impNoneBody.profile), false)

    const mod3 = await loadFreshStandalone()
    const boot3 = await readJson(await mod3.standaloneFetch(`/api/boot?pet=${encodeURIComponent(created.id)}`))
    assert.equal(boot3.profile.roomStyle, 'none')
    assert.equal(isWhale(boot3.profile), false)
    assert.equal(isHakimi(boot3.profile), false)
  })

  it('applies roomStyle=hakimi in a single POST /api/onboarding/import request', async () => {
    const mod = await loadFreshStandalone()
    const res = await mod.standaloneFetch('/api/onboarding/import?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        persona: '温柔的二次元学姐，喜欢看书喝茶',
        name: '林雾',
        roomStyle: 'hakimi',
      }),
    })
    assert.equal(res.status, 200)
    const body = await readJson(res)
    assert.equal(body.profile.roomStyle, 'hakimi')
    assert.ok(body.profile.avatar.startsWith('/art/hakimi/'), `expected hakimi avatar, got ${body.profile.avatar}`)
    assert.equal(isHakimi(body.profile), true)
    assert.equal(isWhale(body.profile), false)

    const wr = await readJson(await mod.standaloneFetch('/api/wardrobe?pet=main'))
    const ids = wr.choices.map((c: any) => c.id)
    assert.ok(ids.includes('starry'), `expected hakimi wardrobe to include 'starry', got ${JSON.stringify(ids)}`)
  })

  it('util.ts isHakimi and isWhale obey explicit roomStyle over avatar and species', () => {
    const base = { name: '测试', species: 'dafeifish', avatar: '/art/avatar.webp', tagline: '', userName: '', bornAt: 1 }
    assert.equal(isWhale({ ...base, roomStyle: 'none' } as any), false)
    assert.equal(isHakimi({ ...base, roomStyle: 'none' } as any), false)
    assert.equal(isHakimi({ ...base, roomStyle: 'hakimi' } as any), true)
    assert.equal(isWhale({ ...base, roomStyle: 'hakimi' } as any), false)
    assert.equal(isWhale({ ...base, species: 'hakimi', avatar: '/art/hakimi/avatar.webp', roomStyle: 'dafeifish' } as any), true)
    assert.equal(isHakimi({ ...base, species: 'hakimi', avatar: '/art/hakimi/avatar.webp', roomStyle: 'dafeifish' } as any), false)
  })

  it('Issue #31: preserves chatting status & chat-scene continuity across app kill/relaunch within 45 min', async () => {
    const mod1 = await loadFreshStandalone()
    const recentTs = Date.now() - 8 * 60_000
    await mod1.importStandaloneBackup(
      {
        ...makeBackup({
          name: '小蓝',
          species: 'dafeifish',
          avatar: '/art/avatar.webp',
          persona: '你是大肥鱼',
          syncId: 'sync-issue-31',
        }),
        messages: [
          { role: 'user', text: '我们一起洗澡吧', ts: recentTs - 10_000 },
          { role: 'assistant', text: '好呀，水放热一点', ts: recentTs },
        ],
      },
      { createNew: false, petId: 'main' },
    )
    // Disable sleep so test is deterministic at any local hour
    await mod1.standaloneFetch('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        human: { respectSleep: false },
        provider: { id: 'deepseek', apiKey: 'test-key-31', model: 'deepseek-chat', baseUrl: 'https://example.invalid/v1' },
      }),
    })

    // Simulate process kill & fresh relaunch 8 minutes after chatting
    let capturedBody = ''
    mockFetchImpl = async (_url, init) => {
      capturedBody = String(init?.body ?? '')
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '回来啦！' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    const mod2 = await loadFreshStandalone()
    const boot2 = await readJson(await mod2.standaloneFetch('/api/boot?pet=main'))
    assert.equal(boot2.status.activity, 'phone')
    assert.match(boot2.status.text, /聊天/)

    // Send a follow-up message and verify the injected 【现在】 note keeps chat continuity instead of room hobby
    const sendRes = await mod2.standaloneFetch('/api/messages?pet=main', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '我回来了' }),
    })
    assert.equal(sendRes.status, 200)
    await new Promise(r => setTimeout(r, 80))
    assert.match(capturedBody, /延续刚才聊天里的场景/)
  })
})

describe('Mobile Standalone B3: Build-Time & Runtime App Version Injection', () => {
  beforeEach(() => {
    mockStorage.clear()
    mockFetchImpl = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  })

  it('GET /api/update uses root package.json version for up-to-date, update-available, and offline states', async () => {
    const mod = await loadFreshStandalone()

    // 1. Cached latest === currentVersion -> up_to_date, hasUpdate: false
    mockStorage.setItem('openfish_update_cache_v1', JSON.stringify({
      latestVersion: rootPkg.version,
      releaseUrl: 'https://github.com/Eas00000n/OpenFish/releases/latest',
      checkedAt: Date.now(),
      ok: true,
    }))
    const sameRes = await readJson(await mod.standaloneFetch('/api/update'))
    assert.equal(sameRes.currentVersion, rootPkg.version)
    assert.equal(sameRes.hasUpdate, false)
    assert.equal(sameRes.status, 'up_to_date')

    // 2. Cached latest higher ('9.9.9') -> update_available, hasUpdate: true
    mockStorage.setItem('openfish_update_cache_v1', JSON.stringify({
      latestVersion: '9.9.9',
      releaseUrl: 'https://github.com/Eas00000n/OpenFish/releases/latest',
      checkedAt: Date.now(),
      ok: true,
    }))
    const higherRes = await readJson(await mod.standaloneFetch('/api/update'))
    assert.equal(higherRes.currentVersion, rootPkg.version)
    assert.equal(higherRes.hasUpdate, true)
    assert.equal(higherRes.status, 'update_available')

    // 3. Offline with cache (force=1 triggers network fetch which fails)
    mockFetchImpl = async () => { throw new Error('offline') }
    const offlineWithCache = await readJson(await mod.standaloneFetch('/api/update?force=1'))
    assert.equal(offlineWithCache.currentVersion, rootPkg.version)
    assert.equal(offlineWithCache.status, 'offline')
    assert.equal(offlineWithCache.hasUpdate, false)
    assert.equal(offlineWithCache.latestVersion, '9.9.9')

    // 4. Offline without cache
    mockStorage.removeItem('openfish_update_cache_v1')
    const offlineNoCache = await readJson(await mod.standaloneFetch('/api/update'))
    assert.equal(offlineNoCache.currentVersion, rootPkg.version)
    assert.equal(offlineNoCache.status, 'offline')
    assert.equal(offlineNoCache.hasUpdate, false)
    assert.equal(offlineNoCache.latestVersion, null)
  })

  it('GET /api/backup emits appVersion matching root package.json version', async () => {
    const mod = await loadFreshStandalone()
    await mod.importStandaloneBackup(
      makeBackup({
        name: '小鱼',
        species: 'dafeifish',
        avatar: '/art/avatar.webp',
        persona: '大肥鱼',
        syncId: 'sync-ver-check',
      }),
      { createNew: false, petId: 'main' },
    )
    const backup = await readJson(await mod.standaloneFetch('/api/backup?pet=main'))
    assert.equal(backup.format, 'openfish-save-v1')
    assert.equal(backup.appVersion, rootPkg.version)
  })
})
