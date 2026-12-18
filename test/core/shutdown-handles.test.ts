// After the program stops, nothing of its data folder may stay open: Windows refuses to delete or move an open file, so
// a handle left behind (stats.db shared by all pets, rooms, the hub's own db…) breaks "delete the folder", an uninstall
// that removes data, and a restart of the server inside the app that moves the folder. On macOS/Linux deleting works
// anyway, so there the open files of this process are listed (lsof / /proc) and must not be inside the folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { startOpenFish } from '../../src/main.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { startMock } from '../mock-llm.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn: () => Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error('timed out')
}

/** Files of this process open inside dir; null when the system can't say (then only the delete below checks). */
function openFilesIn(dir: string): string[] | null {
  const inside = (p: string) => p === dir || p.startsWith(dir + sep)
  if (process.platform === 'linux') {
    const out: string[] = []
    for (const fd of readdirSync('/proc/self/fd')) {
      try {
        const p = readlinkSync(`/proc/self/fd/${fd}`)
        if (inside(p)) out.push(p)
      } catch {}
    }
    return out
  }
  if (process.platform === 'darwin') {
    try {
      const txt = execFileSync('lsof', ['-n', '-P', '-Fn', '-p', String(process.pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      return txt.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1)).filter(inside)
    } catch {
      return null
    }
  }
  return null
}

function assertClosed(home: string, what: string) {
  const open = openFilesIn(home)
  assert.deepEqual(open ?? [], [], `${what}: still open in the data folder`)
  rmSync(home, { recursive: true }) // on Windows this throws EBUSY while anything in it is open
  assert.equal(existsSync(home), false, `${what}: the data folder could be deleted`)
}

test('after stop() nothing of the data folder stays open: two pets, statistics, a group, weather, a chat app', async () => {
  const mock = await startMock({ quiet: true })
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'of-handles-')))
  const s = await startOpenFish({ home, port: 0, quiet: true })
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(s.url + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json().catch(() => null)) as any }
  }
  let stopped = false
  try {
    await api('PATCH', '/api/settings', { provider: { baseUrl: mock.url, apiKey: 'test' }, ui: { language: 'zh-CN' }, human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 } })
    const ids = ['main', (await api('POST', '/api/pets')).json.id as string]
    for (const id of ids) {
      assert.equal((await api('POST', `/api/onboarding?pet=${id}`, { answers: { userName: '阿明' } })).status, 200)
      await api('POST', `/api/messages?pet=${id}`, { text: '你好' })
      await waitFor(async () => (await api('GET', `/api/messages?pet=${id}`)).json.some((m: any) => m.role === 'pet'))
    }
    const room = (await api('POST', '/api/rooms', { name: '鱼塘', members: ids })).json
    assert.ok(room?.id, 'a group')
    assert.equal((await api('PUT', '/api/weather/place', { place: { name: '杭州', lat: 30.27, lon: 120.15 } })).status, 200)
    assert.equal((await api('PUT', '/api/channels/telegram?pet=main', { enabled: false, config: { token: '123456789:NOT_A_REAL_TOKEN_openfish_handles_test' } })).status, 200)
    assert.ok((await api('GET', '/api/stats/tokens?days=1')).json.total.calls > 0, 'statistics counted the calls')
    for (const f of ['stats.db', 'hub.db', 'weather.json', 'channels.json']) assert.ok(existsSync(join(home, f)), f)
    const before = openFilesIn(home)
    if (before) assert.ok(before.some((p) => p.endsWith('stats.db')), 'the check sees open files: stats.db is open while running')

    await s.stop()
    stopped = true
    assertClosed(home, 'after stop()')
  } finally {
    if (!stopped) await s.stop()
    await mock.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('a pet on her own (no hub): closing her database also closes the statistics of her folder', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'of-handles-pet-')))
  const a = createBaseApp(home, { quiet: true })
  const b = createBaseApp(home, { quiet: true }) // a second user of the same stats.db
  a.db.close()
  const open = openFilesIn(home)
  if (open) assert.ok(open.some((p) => p.endsWith('stats.db')), 'still open while another pet of the folder uses it')
  b.db.close()
  assertClosed(home, 'after the last pet closed')
})
