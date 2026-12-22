import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { readFileSync } from 'node:fs'
import { startServer } from '../../src/core/server.ts'
import { startMock } from '../mock-llm.ts'
import { bootCore, tmpHome } from './helpers.ts'
import type { MemoryItem } from '../../src/types.ts'

function call(port: number, method: string, path: string, body?: unknown) {
  return new Promise<{ status: number; json: any; text: string }>((ok, fail) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : undefined
    const headers: Record<string, string> = { host: `localhost:${port}` }
    if (data) headers['content-type'] = 'application/json'
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString()
        let json: any
        try {
          json = JSON.parse(text)
        } catch {}
        ok({ status: res.statusCode!, json, text })
      })
    })
    req.on('error', fail)
    req.end(data)
  })
}

describe('HTTP Server: POST /api/memory/:id/restore', () => {
  it('restores a superseded memory, URL-decodes :id, supports /api/memories alias, and returns 404 when missing', async () => {
    const mock = await startMock({ quiet: true })
    const { app, agent } = bootCore(tmpHome(), mock.url, { provider: { apiKey: 'sk-test-123456789' } })

    const calls: string[] = []
    const restoredById = new Map<string, MemoryItem>([
      [
        'mem/with space+1',
        {
          id: 'mem/with space+1',
          kind: 'preference',
          text: '喜欢喝冰美式',
          importance: 7,
          confidence: 1,
          createdAt: 1700000000000,
          updatedAt: 1700000005000,
          pinned: false,
          source: [],
        },
      ],
    ])
    const origMemory = app.memory
    const patchCalls: Array<{ id: string; patch: Partial<MemoryItem> }> = []
    const removeCalls: string[] = []
    app.memory = {
      ...origMemory,
      restoreSuperseded(id: string) {
        calls.push(id)
        return restoredById.get(id) ?? null
      },
      update(id: string, patch: Partial<MemoryItem>) {
        patchCalls.push({ id, patch })
        return {
          ...(restoredById.get(id) ?? {
            id,
            kind: 'event',
            text: patch.text ?? 'updated',
            importance: 5,
            confidence: 1,
            createdAt: 1700000000000,
            updatedAt: 1700000006000,
            pinned: false,
            source: [],
          }),
          ...patch,
        }
      },
      remove(id: string) {
        removeCalls.push(id)
      },
    }

    const srv = await startServer(app, { port: 0, host: '127.0.0.1' })
    try {
      const encoded = encodeURIComponent('mem/with space+1')

      // Primary route: POST /api/memory/:id/restore
      const ok1 = await call(srv.port, 'POST', `/api/memory/${encoded}/restore`, {})
      assert.equal(ok1.status, 200)
      assert.equal(ok1.json.id, 'mem/with space+1')
      assert.equal(ok1.json.text, '喜欢喝冰美式')
      assert.equal(ok1.json.supersededBy, undefined)
      assert.deepEqual(calls, ['mem/with space+1'])

      // Plural alias: POST /api/memories/:id/restore
      const ok2 = await call(srv.port, 'POST', `/api/memories/${encoded}/restore`, {})
      assert.equal(ok2.status, 200)
      assert.equal(ok2.json.id, 'mem/with space+1')
      assert.deepEqual(calls, ['mem/with space+1', 'mem/with space+1'])

      // Missing memory -> 404
      const miss = await call(srv.port, 'POST', '/api/memory/non-existent-id/restore', {})
      assert.equal(miss.status, 404)
      assert.equal(typeof miss.json?.error, 'string')
      assert.ok(miss.json.error.length > 0)

      // Does not collide with PATCH / DELETE /api/memory/:id
      const badPatch = await call(srv.port, 'PATCH', `/api/memory/${encoded}/restore`, { text: 'nope' })
      assert.equal(badPatch.status, 404)
      assert.equal(patchCalls.length, 0)

      const badDelete = await call(srv.port, 'DELETE', `/api/memory/${encoded}/restore`)
      assert.equal(badDelete.status, 404)
      assert.equal(removeCalls.length, 0)

      const goodPatch = await call(srv.port, 'PATCH', `/api/memory/${encoded}`, { pinned: true })
      assert.equal(goodPatch.status, 200)
      assert.equal(patchCalls.length, 1)
      assert.equal(patchCalls[0].id, 'mem/with space+1')

      const goodDelete = await call(srv.port, 'DELETE', `/api/memory/${encoded}`)
      assert.equal(goodDelete.status, 200)
      assert.deepEqual(removeCalls, ['mem/with space+1'])

      // Minimal mock without restoreSuperseded falls back gracefully to 404
      app.memory = { ...app.memory, restoreSuperseded: undefined }
      const noMethod = await call(srv.port, 'POST', `/api/memory/${encoded}/restore`, {})
      assert.equal(noMethod.status, 404)
    } finally {
      await agent.shutdown()
      await srv.close()
      await mock.close()
    }
  })
})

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
const rootPkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }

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
  g.fetch = (async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch
}

let reloadSeq = 0
async function loadFreshStandalone() {
  installBrowserEnv()
  const tag = `reload=${Date.now()}_${++reloadSeq}`
  return import(`../../web/src/mobile/standalone.ts?${tag}`) as Promise<typeof import('../../web/src/mobile/standalone.ts')>
}

describe('Mobile Standalone: POST /api/memory/:id/restore', () => {
  beforeEach(() => {
    mockStorage.clear()
  })

  it('clears supersededBy, updates updatedAt, persists via commitCandidateState, and emits memory update event', async () => {
    const now = 1730000000000
    const modInit = await loadFreshStandalone()
    // Seed initial state via backup import, then inject a superseded memory with a special-char id into storage
    await modInit.importStandaloneBackup(
      {
        format: 'openfish-save-v1',
        exportedAt: now,
        appVersion: rootPkg.version,
        pet: {
          profile: {
            name: '小鱼',
            species: '大肥鱼',
            avatar: '🐟',
            tagline: 'tagline',
            userName: '测试用户',
            bornAt: now - 86_400_000,
          },
          persona: '一只测试小鱼',
          lang: 'zh-CN',
          knowledge: 'normal',
        },
        memories: [],
        messages: [],
      },
      { createNew: false, petId: 'main' },
    )
    const stateKey = [...mockStorage.data.keys()].find((k) => {
      try { return Boolean(JSON.parse(mockStorage.getItem(k)!)?.pets?.main) } catch { return false }
    })
    assert.ok(stateKey, 'expected persisted standalone state in localStorage')
    const rawState = JSON.parse(mockStorage.getItem(stateKey)!)
    rawState.pets.main.memories = [
      {
        id: 'mem/old 1',
        kind: 'preference',
        text: '喜欢喝拿铁',
        importance: 6,
        confidence: 1,
        createdAt: now - 5000,
        updatedAt: now - 4000,
        pinned: false,
        source: [],
        supersededBy: 'mem-new-2',
      },
      {
        id: 'mem-new-2',
        kind: 'preference',
        text: '喜欢喝美式',
        importance: 6,
        confidence: 1,
        createdAt: now - 2000,
        updatedAt: now - 2000,
        pinned: false,
        source: [],
      },
    ]
    mockStorage.setItem(stateKey, JSON.stringify(rawState))

    const mod = await loadFreshStandalone()

    const events: any[] = []
    const es = mod.createStandaloneEventSource()
    es.onmessage = (ev: MessageEvent) => {
      events.push(JSON.parse(String(ev.data)))
    }

    const encoded = encodeURIComponent('mem/old 1')
    const res = await mod.standaloneFetch(`/api/memory/${encoded}/restore?pet=main`, { method: 'POST' })
    assert.equal(res.status, 200)
    const restored = JSON.parse(await res.text()) as MemoryItem
    assert.equal(restored.id, 'mem/old 1')
    assert.equal(restored.supersededBy, undefined)
    assert.ok(restored.updatedAt > now - 4000)

    // Emitted memory update event
    const memEvt = events.find((e) => e.type === 'memory' && e.op === 'update' && e.memory?.id === 'mem/old 1')
    assert.ok(memEvt, 'expected memory update event to be emitted')
    assert.equal(memEvt.petId, 'main')
    assert.equal(memEvt.memory.supersededBy, undefined)

    // Persisted in localStorage across reload
    const mod2 = await loadFreshStandalone()
    const listRes = await mod2.standaloneFetch('/api/memory?pet=main', { method: 'GET' })
    assert.equal(listRes.status, 200)
    const list = JSON.parse(await listRes.text()) as MemoryItem[]
    const persisted = list.find((m) => m.id === 'mem/old 1')
    assert.ok(persisted)
    assert.equal(persisted.supersededBy, undefined)

    // Plural alias works too
    const aliasRes = await mod2.standaloneFetch(`/api/memories/${encoded}/restore?pet=main`, { method: 'POST' })
    assert.equal(aliasRes.status, 200)

    // Missing id -> 404
    const missRes = await mod2.standaloneFetch('/api/memory/does-not-exist/restore?pet=main', { method: 'POST' })
    assert.equal(missRes.status, 404)

    es.close()
  })
})
