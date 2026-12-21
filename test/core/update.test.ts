import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, kvSet } from '../../src/core/db.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { exportPetBackup } from '../../src/core/backup.ts'
import { createLife } from '../../src/life/index.ts'
import { createMemory } from '../../src/memory/index.ts'
import { createTools } from '../../src/tools/index.ts'
import { checkForUpdate, compareSemver, dismissUpdate, readAppVersion } from '../../src/core/update.ts'
import type { App } from '../../src/types.ts'

function makeTempHub() {
  const dir = mkdtempSync(join(tmpdir(), 'of-update-'))
  const db = openDb(dir)
  return {
    dir,
    hub: { db },
    cleanup() {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('compareSemver: handles newer, older, equal, v-prefix, pre-release, and malformed versions', () => {
  assert.equal(compareSemver('0.6.1', '0.6.0'), 1)
  assert.equal(compareSemver('0.6.0', '0.6.1'), -1)
  assert.equal(compareSemver('v1.0.0', '0.9.9'), 1)
  assert.equal(compareSemver('0.6.10', '0.6.2'), 1)
  assert.equal(compareSemver('0.6.0', '0.6.0'), 0)
  assert.equal(compareSemver('v0.6.0', '0.6.0'), 0)
  assert.equal(compareSemver('v0.6.0-beta.1', '0.6.0'), 0)
  assert.equal(compareSemver('1.2.3+build.42', '1.2.3'), 0)
  assert.equal(compareSemver('1.2', '1.2.0'), 0)
  assert.equal(compareSemver('abc', 'def'), 0)
  assert.equal(compareSemver('', ''), 0)
  assert.equal(compareSemver('1.0.0', 'abc'), 1)
  assert.equal(compareSemver('abc', '0.0.1'), -1)
})

test('readAppVersion returns a valid version string from package.json', () => {
  const ver = readAppVersion()
  assert.match(ver, /^\d+\.\d+\.\d+/)
})

test('checkForUpdate: detects update, caches for 6h, trims releaseNotes, and honors dismissUpdate', async () => {
  const { dir, hub, cleanup } = makeTempHub()
  try {
    let calls = 0
    const longNotes = 'A'.repeat(2000)
    const fetchImpl: typeof fetch = async (input, init) => {
      calls++
      assert.equal(String(input), 'https://api.github.com/repos/Eas00000n/OpenFish/releases/latest')
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('accept'), 'application/vnd.github+json')
      assert.equal(headers.get('user-agent'), 'OpenFish')
      assert.ok(init?.signal)
      return new Response(
        JSON.stringify({
          tag_name: 'v0.7.0',
          html_url: 'https://github.com/Eas00000n/OpenFish/releases/tag/v0.7.0',
          body: longNotes,
          published_at: '2026-12-20T00:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const first = await checkForUpdate(hub, { currentVersion: '0.6.0', fetchImpl })
    assert.equal(calls, 1)
    assert.equal(first.currentVersion, '0.6.0')
    assert.equal(first.latestVersion, '0.7.0')
    assert.equal(first.hasUpdate, true)
    assert.equal(first.dismissed, false)
    assert.equal(first.status, 'update_available')
    assert.equal(first.releaseUrl, 'https://github.com/Eas00000n/OpenFish/releases/tag/v0.7.0')
    assert.equal(first.releaseNotes?.length, 1200)
    assert.equal(first.publishedAt, '2026-12-20T00:00:00Z')

    // 2nd call hits 6-hour cache (fetch not called again)
    const second = await checkForUpdate(hub, { currentVersion: '0.6.0', fetchImpl })
    assert.equal(calls, 1)
    assert.equal(second.hasUpdate, true)
    assert.equal(second.dismissed, false)

    // Dismissing version immediately marks dismissed: true even from cache
    dismissUpdate(hub, 'v0.7.0')
    const afterDismiss = await checkForUpdate(hub, { currentVersion: '0.6.0', fetchImpl })
    assert.equal(calls, 1)
    assert.equal(afterDismiss.hasUpdate, true)
    assert.equal(afterDismiss.dismissed, true)

    // Up-to-date when currentVersion matches latestVersion
    const upToDate = await checkForUpdate(hub, { currentVersion: '0.7.0', fetchImpl })
    assert.equal(calls, 1)
    assert.equal(upToDate.hasUpdate, false)
    assert.equal(upToDate.status, 'up_to_date')

    // Force refresh bypasses cache
    const forced = await checkForUpdate(hub, { currentVersion: '0.6.0', force: true, fetchImpl })
    assert.equal(calls, 2)
    assert.equal(forced.dismissed, true)

    // Re-opening the same DB (cold memory cache) still reads SQLite kv cache without fetching
    const db2 = openDb(dir)
    try {
      const fromDisk = await checkForUpdate({ db: db2 }, { currentVersion: '0.6.0', fetchImpl })
      assert.equal(calls, 2)
      assert.equal(fromDisk.latestVersion, '0.7.0')
      assert.equal(fromDisk.dismissed, true)
    } finally {
      db2.close()
    }
  } finally {
    cleanup()
  }
})

test('checkForUpdate: offline, timeout, HTTP errors, and bad JSON never throw', async () => {
  // 1. ECONNREFUSED
  {
    const { hub, cleanup } = makeTempHub()
    try {
      const fetchRefused: typeof fetch = async () => {
        const err = new Error('connect ECONNREFUSED 127.0.0.1:443') as Error & { code?: string }
        err.code = 'ECONNREFUSED'
        throw err
      }
      const res = await checkForUpdate(hub, { currentVersion: '0.6.0', fetchImpl: fetchRefused })
      assert.equal(res.status, 'offline')
      assert.equal(res.hasUpdate, false)
      assert.equal(res.latestVersion, null)
      assert.equal(res.dismissed, false)
      assert.equal(res.releaseUrl, 'https://github.com/Eas00000n/OpenFish/releases/latest')
    } finally {
      cleanup()
    }
  }

  // 2. AbortError / timeout
  {
    const { hub, cleanup } = makeTempHub()
    try {
      const fetchTimeout: typeof fetch = (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const pendingSocket = setTimeout(() => {}, 5000)
          init?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(pendingSocket)
              const err = new Error('The operation was aborted')
              err.name = 'AbortError'
              reject(err)
            },
            { once: true },
          )
        })
      const started = Date.now()
      const res = await checkForUpdate(hub, { currentVersion: '0.6.0', fetchImpl: fetchTimeout, timeoutMs: 120 })
      assert.ok(Date.now() - started < 2000)
      assert.equal(res.status, 'offline')
      assert.equal(res.hasUpdate, false)
      assert.equal(res.latestVersion, null)
    } finally {
      cleanup()
    }
  }

  // 3. HTTP 403 / 429 / 503 and invalid JSON
  for (const makeRes of [
    () => new Response('rate limited', { status: 403 }),
    () => new Response('too many requests', { status: 429 }),
    () => new Response('server error', { status: 503 }),
    () => new Response('{not-valid-json', { status: 200, headers: { 'content-type': 'application/json' } }),
  ]) {
    const { hub, cleanup } = makeTempHub()
    try {
      const res = await checkForUpdate(hub, {
        currentVersion: '0.6.0',
        fetchImpl: async () => makeRes(),
      })
      assert.equal(res.status, 'offline')
      assert.equal(res.hasUpdate, false)
      assert.equal(res.latestVersion, null)
    } finally {
      cleanup()
    }
  }
})

test('checkForUpdate: expired cache falls back cleanly when offline', async () => {
  const { hub, cleanup } = makeTempHub()
  try {
    const staleCheckedAt = Date.now() - 10 * 60 * 60 * 1000 // 10 hours ago
    kvSet(
      hub.db,
      'update_cache_json',
      JSON.stringify({
        currentVersion: '0.6.0',
        latestVersion: '0.8.0',
        hasUpdate: true,
        dismissed: false,
        status: 'update_available',
        releaseUrl: 'https://github.com/Eas00000n/OpenFish/releases/tag/v0.8.0',
        checkedAt: staleCheckedAt,
      }),
    )
    dismissUpdate(hub, '0.8.0')

    const fetchOffline: typeof fetch = async () => {
      throw new Error('offline')
    }

    // Expired cache with update still surfaces update_available + dismissed state
    const withUpdate = await checkForUpdate(hub, { currentVersion: '0.6.0', fetchImpl: fetchOffline })
    assert.equal(withUpdate.status, 'update_available')
    assert.equal(withUpdate.hasUpdate, true)
    assert.equal(withUpdate.latestVersion, '0.8.0')
    assert.equal(withUpdate.dismissed, true)

    // Expired cache with no update surfaces offline
    const noUpdate = await checkForUpdate(hub, { currentVersion: '0.8.0', fetchImpl: fetchOffline })
    assert.equal(noUpdate.status, 'offline')
    assert.equal(noUpdate.hasUpdate, false)
    assert.equal(noUpdate.latestVersion, '0.8.0')
    assert.equal(noUpdate.dismissed, true)
  } finally {
    cleanup()
  }
})

test('B3: checkForUpdate uses readAppVersion() for same/higher version and exportPetBackup.appVersion matches readAppVersion()', async () => {
  const { hub, cleanup } = makeTempHub()
  const appDir = mkdtempSync(join(tmpdir(), 'of-update-backup-'))
  let app: App | null = null
  try {
    const appVer = readAppVersion()

    // Same version as package.json -> up_to_date, hasUpdate: false
    const sameRes = await checkForUpdate(hub, {
      force: true,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            tag_name: `v${appVer}`,
            html_url: `https://github.com/Eas00000n/OpenFish/releases/tag/v${appVer}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    })
    assert.equal(sameRes.currentVersion, appVer)
    assert.equal(sameRes.hasUpdate, false)
    assert.equal(sameRes.status, 'up_to_date')

    // Higher version ('9.9.9') -> update_available, hasUpdate: true
    const higherRes = await checkForUpdate(hub, {
      force: true,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v9.9.9',
            html_url: 'https://github.com/Eas00000n/OpenFish/releases/tag/v9.9.9',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    })
    assert.equal(higherRes.currentVersion, appVer)
    assert.equal(higherRes.latestVersion, '9.9.9')
    assert.equal(higherRes.hasUpdate, true)
    assert.equal(higherRes.status, 'update_available')

    // exportPetBackup(app).appVersion === readAppVersion()
    app = createBaseApp(appDir, { quiet: true }) as App
    app.tools = createTools(app)
    const mem = createMemory(app)
    app.memory = mem
    app.life = createLife(app)
    await app.life.hatch({ name: '版本鱼', species: 'dafeifish', userName: '阿明' })
    const backup = exportPetBackup(app)
    assert.equal(backup.appVersion, appVer)
    mem.close()
    app.life.stop()
    app.tools.stop?.()
    app.db.close()
    app = null
  } finally {
    if (app) {
      try { app.db.close() } catch {}
    }
    rmSync(appDir, { recursive: true, force: true })
    cleanup()
  }
})
