// Data folders made by the released versions 0.2.1 (da43171) and 0.2.0 (c48b53c) — two pets, a group chat, history,
// a memory — opened by this build: nothing is lost, and every round-4 feature starts from a sensible default
// (meters from her day, sleep times from the hatch answer, no weather place, statistics filled in from old usage,
// a feeding menu with her old free-text favourite, a wardrobe by the season).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMock } from '../mock-llm.ts'
import { startOpenFish } from '../../src/main.ts'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const RELEASES = [['0.2.1', 'da43171'], ['0.2.0', 'c48b53c']] as const
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function oldBuild(rev: string): string | null {
  try {
    execFileSync('git', ['cat-file', '-e', `${rev}^{commit}`], { cwd: ROOT, stdio: 'ignore' })
  } catch {
    return null
  }
  const dir = mkdtempSync(join(tmpdir(), 'of-rel-src-'))
  const tar = execFileSync('git', ['archive', rev, 'src', 'package.json'], { cwd: ROOT, maxBuffer: 64 << 20 })
  execFileSync('tar', ['-x', '-C', dir], { input: tar })
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'))
  return dir
}
async function runOld(src: string, home: string, port: number, mockUrl: string): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(src, 'src/main.ts')], {
    env: { ...process.env, OPENFISH_HOME: home, OPENFISH_PORT: String(port), OPENFISH_DEBUG: '', OPENFISH_WORKSPACE: join(home, '..', 'files') }, stdio: 'ignore',
  })
  for (let i = 0; i < 150; i++) {
    await sleep(100)
    try {
      if ((await fetch(`http://localhost:${port}/api/boot`)).ok) return p
    } catch {}
  }
  p.kill('SIGKILL')
  throw new Error('old build did not start')
}
const stopOld = (p: ChildProcess) => new Promise<void>((ok) => {
  p.once('exit', () => ok())
  p.kill('SIGTERM')
})
const client = (base: string) => async (m: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method: m, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  let json: any
  try { json = JSON.parse(text) } catch {}
  return { status: r.status, json }
}
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await sleep(100)
  }
}

for (const [ver, rev] of RELEASES) test(`a ${ver} data folder (${rev}) with two pets and a group: kept whole, round-4 features start sensibly`, { timeout: 150_000 }, async (t) => {
  const src = oldBuild(rev)
  if (!src) return t.skip(`${rev} not available`)
  const mock = await startMock({ quiet: true })
  const base = mkdtempSync(join(tmpdir(), 'of-rel-home-'))
  const home = join(base, 'home')
  try {
    // ---- the released build ----
    const port = 20_000 + Math.floor(Math.random() * 20_000)
    const old = await runOld(src, home, port, mock.url)
    let api = client(`http://localhost:${port}`)
    assert.equal((await api('PATCH', '/api/settings', { provider: { baseUrl: mock.url, apiKey: 'sk-release-0123456789' }, ui: { language: 'zh-CN' }, human: { proactive: 'off', debounceMs: 50, typingSpeed: 100 } })).status, 200)
    // an early riser whose favourite food was typed by hand (question 7 was free text then)
    assert.equal((await api('POST', '/api/onboarding', { answers: { name: '老鱼', userName: '阿明', food: '螺蛳粉', sleep: 'early' } })).status, 200)
    const p2 = (await api('POST', '/api/pets')).json
    assert.equal((await api('POST', `/api/onboarding?pet=${p2.id}`, { answers: { species: 'cat', name: '老猫', userName: '阿明' } })).status, 200)
    for (const [pet, text] of [['main', '你好呀'], ['main', '我喜欢吃草莓'], [p2.id, '喵一个']] as const) {
      const q = pet === 'main' ? '' : `?pet=${pet}`
      const n = (await api('GET', `/api/messages${q}`)).json.length
      await api('POST', `/api/messages${q}`, { text })
      await waitFor(async () => (await api('GET', `/api/messages${q}`)).json.filter((m: any) => m.role === 'pet').length > 0 && (await api('GET', `/api/messages${q}`)).json.length >= n + 2)
    }
    const room = (await api('POST', '/api/rooms', { members: ['main', p2.id] })).json
    await api('POST', `/api/rooms/${room.id}/messages`, { text: '大家好' })
    await sleep(2500)
    await api('POST', '/api/memory', { text: '阿明喜欢吃草莓', kind: 'preference' })
    await sleep(1500)
    const oldMain = (await api('GET', '/api/messages?limit=200')).json.filter((m: any) => !m.pending)
    const oldCat = (await api('GET', `/api/messages?pet=${p2.id}&limit=200`)).json
    const oldRoom = (await api('GET', `/api/rooms/${room.id}/messages`)).json
    const oldLangs = (await api('GET', '/api/pets')).json.map((p: any) => p.lang) // 0.2.0 gave the first egg the OS language
    await stopOld(old)
    assert.ok(!existsSync(join(home, 'stats.db')), 'no statistics before')

    // ---- this build ----
    const s = await startOpenFish({ home, port: 0, quiet: true })
    try {
      api = client(s.url)
      const pets = (await api('GET', '/api/pets')).json
      assert.deepEqual(pets.map((p: any) => p.id), ['main', p2.id])
      assert.deepEqual(pets.map((p: any) => p.lang), oldLangs, 'each pet keeps her language')
      const main = (await api('GET', '/api/messages?limit=200')).json
      assert.deepEqual(main.slice(0, oldMain.length).map((m: any) => [m.id, m.text]), oldMain.map((m: any) => [m.id, m.text]))
      assert.ok(main.every((m: any) => !m.care), 'old bubbles have no care card')
      assert.deepEqual((await api('GET', `/api/messages?pet=${p2.id}&limit=200`)).json.map((m: any) => m.id), oldCat.map((m: any) => m.id))
      const rm = (await api('GET', `/api/rooms/${room.id}/messages`)).json
      assert.deepEqual((rm.messages ?? rm).map((m: any) => m.id).slice(0, (oldRoom.messages ?? oldRoom).length), (oldRoom.messages ?? oldRoom).map((m: any) => m.id))
      assert.ok((await api('GET', '/api/memory')).json.some((m: any) => m.text === '阿明喜欢吃草莓'))

      // her body: the panel and the per-pet numbers come from her planned day (no boosts yet)
      for (const id of ['main', p2.id]) {
        const q = id === 'main' ? '' : `?pet=${id}`
        const body = (await api('GET', `/api/life/body${q}`)).json
        const st = (await api('GET', `/api/status${q}`)).json
        for (const k of ['energy', 'fullness', 'closeness'] as const) assert.ok(body[k] >= 0 && body[k] <= 100, `${id} ${k} ${body[k]}`)
        assert.equal(st.fullness, body.fullness)
        assert.equal(st.energy, body.energy)
      }
      // sleep times from the hatch answer, not exact yet; the old cat has hers too
      const sl = (await api('GET', '/api/life/sleep')).json
      assert.equal(sl.exact, false)
      assert.match(sl.bed, /^\d\d:\d\d$/)
      assert.ok(Number(sl.bed.slice(0, 2)) >= 21 && Number(sl.bed.slice(0, 2)) <= 23, `an early riser goes to bed early (${sl.bed})`)
      assert.match((await api('GET', `/api/life/sleep?pet=${p2.id}`)).json.wake, /^\d\d:\d\d$/)
      // no weather place: nothing asked online, she dresses for the season
      const w = (await api('GET', '/api/weather')).json
      assert.equal(w.place, null)
      const wr = (await api('GET', '/api/wardrobe')).json
      assert.equal(wr.current.by, 'season')
      assert.ok(wr.choices.length >= 4)
      const cat = (await api('GET', `/api/wardrobe?pet=${p2.id}`)).json
      assert.ok(!cat.current.art && cat.choices.every((c: any) => !c.art), 'an old cat gets the clothes without room art')
      // the feeding menu: her hand-typed favourite comes first
      const menu = (await api('GET', '/api/life/care')).json
      assert.deepEqual([menu[0].id, menu[0].name, menu[0].love], ['fav', '螺蛳粉', 2])
      // statistics filled in from the old usage of both pets
      const stats = (await api('GET', '/api/stats/tokens?days=0')).json
      const names = (stats.pets ?? []).map((p: any) => p.name)
      assert.ok(names.includes('老鱼') && names.includes('老猫'), names.join(','))
      for (const p of stats.pets) assert.ok(p.total.calls > 0 && p.total.output > 0, `${p.name} has old calls`)
      // and she still answers, with her body in the note
      const n0 = mock.requests.length
      await api('POST', '/api/messages', { text: '升级好了' })
      await waitFor(async () => mock.requests.slice(n0).some((r) => JSON.stringify(r.body.messages?.at(-1)?.content ?? '').includes('升级好了')))
      const last = mock.requests.slice(n0).find((r) => JSON.stringify(r.body.messages?.at(-1)?.content ?? '').includes('升级好了'))!
      assert.match(JSON.stringify(last.body.messages.at(-1).content), oldLangs[0] === 'en' ? /Body: energy \d+/ : /身体：精力 \d+/)
      assert.ok(last.body.tools.some((x: any) => x.function.name === 'eat_or_drink'))
    } finally {
      await s.stop()
    }
  } finally {
    await mock.close()
    rmSync(base, { recursive: true, force: true })
    rmSync(src, { recursive: true, force: true })
  }
})
