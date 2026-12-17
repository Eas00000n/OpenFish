// A real round-2 data folder (made by commit 7aff436 against the mock) is opened by this build, used,
// and opened again by the old build. Nothing may get lost on the way.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, symlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { request } from 'node:http'
import { startMock, type MockServer } from '../mock-llm.ts'
import { startOpenFish } from '../../src/main.ts'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
// Round-2 builds people may have installed: before the version field (c310bba), and two with it (ecd9d7b, 7aff436).
const ROUND2 = ['c310bba', 'ecd9d7b', '7aff436']
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function oldBuild(rev: string): string | null {
  try {
    execFileSync('git', ['cat-file', '-e', `${rev}^{commit}`], { cwd: ROOT, stdio: 'ignore' })
  } catch {
    return null
  }
  const dir = mkdtempSync(join(tmpdir(), 'of-round2-src-'))
  const tar = execFileSync('git', ['archive', rev, 'src', 'package.json'], { cwd: ROOT, maxBuffer: 64 << 20 })
  execFileSync('tar', ['-x', '-C', dir], { input: tar })
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'))
  return dir
}

async function runOld(src: string, home: string, port: number): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(src, 'src/main.ts')], {
    env: { ...process.env, OPENFISH_HOME: home, OPENFISH_PORT: String(port), OPENFISH_DEBUG: '' }, stdio: 'ignore',
  })
  for (let i = 0; i < 100; i++) {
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

function client(base: string) {
  return async (m: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method: m, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
    const text = await r.text()
    let json: any
    try {
      json = JSON.parse(text)
    } catch {}
    return { status: r.status, json, headers: r.headers }
  }
}
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out')
    await sleep(100)
  }
}
/** A request as a phone on the LAN would send it (fetch cannot set Host). */
const fromLan = (port: number, cookie?: string) => new Promise<number>((ok, fail) => {
  const req = request({ host: '127.0.0.1', port, path: '/api/boot', headers: { host: `192.168.1.20:${port}`, ...(cookie ? { cookie } : {}) } }, (res) => {
    res.resume()
    ok(res.statusCode!)
  })
  req.on('error', fail)
  req.end()
})
/** Waits until the chat and the model calls stop changing (a turn with tool steps updates its first bubble at the end). */
async function settled(api: ReturnType<typeof client>, mock: MockServer) {
  let last = ''
  let msgs: any[] = []
  for (let same = 0; same < 12; ) {
    await sleep(150)
    msgs = (await api('GET', '/api/messages?limit=200')).json
    const now = JSON.stringify(msgs) + mock.requests.length
    same = now === last ? same + 1 : 0
    last = now
  }
  return msgs
}
const freePort = () => 20_000 + Math.floor(Math.random() * 20_000)

for (const rev of ROUND2) test(`a round-2 data folder (${rev}): everything survives the upgrade, the prefix stays, the old build still opens it`, { timeout: 120_000 }, async (t) => {
  const src = oldBuild(rev)
  if (!src) return t.skip('round-2 commit not available')
  const mock = await startMock({ quiet: true })
  const home = mkdtempSync(join(tmpdir(), 'of-round2-home-'))
  const KEY = 'sk-roundtwo-0123456789abcdef'
  // themes came with ecd9d7b; the oldest build has none and keeps the default
  const theme = rev === 'c310bba' ? 'system' : 'dark'
  try {
    // ---- round 2 ----
    const port = freePort()
    let old = await runOld(src, home, port)
    let api = client(`http://localhost:${port}`)
    assert.equal((await api('PATCH', '/api/settings', {
      provider: { baseUrl: mock.url, apiKey: KEY }, ui: { fontScale: 1.2, ...(theme === 'dark' ? { theme } : {}) }, context: { maxTokens: 128_000 },
      human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 },
    })).status, 200)
    const hatched = await api('POST', '/api/onboarding', { answers: { name: '老鱼', userName: '阿明' } })
    assert.equal(hatched.status, 200)
    const name = hatched.json.profile.name
    for (const text of ['你好呀', '我喜欢吃草莓', '[mock:tool:recall_history] 我们聊过什么']) {
      const before = (await api('GET', '/api/messages?limit=200')).json.length
      await api('POST', '/api/messages', { text })
      await waitFor(async () => (await api('GET', '/api/messages?limit=200')).json.filter((m: any) => m.role === 'pet').length > 0 && (await api('GET', '/api/messages?limit=200')).json.length >= before + 2)
      await sleep(400)
    }
    await api('POST', '/api/memory', { text: '阿明喜欢吃草莓', kind: 'preference' })
    const pin = (await api('GET', '/api/pair')).json.pin
    const paired = await api('POST', '/api/pair', { pin })
    const cookie = String(paired.headers.get('set-cookie')).split(';')[0]
    assert.match(cookie, /^of_pair=/)
    const oldHistory = await settled(api, mock)
    const oldMemory = (await api('GET', '/api/memory')).json
    // the owner's own words in the persona
    const edited = (await api('GET', '/api/persona')).json.text + '\n她特别怕打雷，一打雷就钻进被子里。'
    assert.equal((await api('PUT', '/api/persona', { text: edited })).status, 200)
    const oldPersona = (await api('GET', '/api/persona')).json.text
    await sleep(300)
    await stopOld(old)
    const lastOld = mock.requests.filter((r) => r.body.messages?.[0]?.role === 'system').at(-1)!.body

    // ---- this build ----
    const s = await startOpenFish({ home, port: 0, quiet: true })
    try {
      api = client(s.url)
      const boot = (await api('GET', '/api/boot')).json
      assert.equal(boot.version, 3)
      assert.equal(boot.profile.name, name)
      assert.equal(boot.onboarded, true)
      assert.equal(boot.hasKey, true)
      assert.equal(boot.config.ui.fontScale, 1.2)
      assert.equal(boot.config.ui.theme, theme)
      assert.equal(boot.config.context.maxTokens, 128_000)
      assert.deepEqual(boot.pets.map((p: any) => p.id), ['main'])
      assert.equal(boot.pets[0].lang, 'zh-CN', 'a pet from round 2 keeps speaking Chinese whatever the OS language')
      // the installation was set up in Chinese: the UI stays Chinese too (run this with LC_ALL=en_US.UTF-8 to see it)
      assert.equal(boot.language, 'zh-CN')
      assert.equal((await api('GET', '/api/settings')).json.ui.language, 'zh-CN')
      assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).ui.language, 'zh-CN')
      assert.equal(boot.pets[0].profile.name, name)
      assert.deepEqual((await api('GET', '/api/messages?limit=200')).json, oldHistory)
      assert.deepEqual((await api('GET', '/api/memory')).json.map((m: any) => m.text).sort(), oldMemory.map((m: any) => m.text).sort())
      // an edited persona keeps every word of the owner (a new build may only add its own short blocks)
      const persona = (await api('GET', '/api/persona')).json.text as string
      // (the oldest build's 「你懂多少」 block is a template the upgrade replaces on purpose: knowledge levels came later)
      const block = (p: string, head: string) => p.split('\n\n').find((x) => x.startsWith(head)) ?? ''
      const replaced = rev === 'c310bba' ? block(oldPersona, '你懂多少') : ''
      for (const line of oldPersona.split('\n').filter((l: string) => l.trim() && !(replaced && replaced.includes(l))))
        assert.ok(persona.includes(line), 'persona line kept: ' + line.slice(0, 40))
      assert.ok(persona.includes('她特别怕打雷，一打雷就钻进被子里。'))
      // the key is still there (masked) and still bound to the mock's address
      assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).provider.apiKey, KEY)
      // the paired phone still works from the LAN side
      assert.equal(await fromLan(s.port, cookie), 200)
      assert.equal(await fromLan(s.port), 401)

      // the first request: the conversation goes on from the same bytes
      const n = mock.requests.length
      await api('POST', '/api/messages', { text: '升级之后还记得我吗' })
      await waitFor(async () => mock.requests.length > n && (await api('GET', '/api/messages?limit=200')).json.length > oldHistory.length + 1)
      const first = mock.requests.slice(n).find((r) => r.body.messages?.[0]?.role === 'system')!.body
      const chat = (b: any) => b.messages.filter((m: any) => m.role !== 'system')
      const oldChat = chat(lastOld)
      const newChat = chat(first)
      // the archived part of the old request (everything but its volatile last user message) comes back byte for byte
      const keep = oldChat.slice(0, oldChat.length - 1)
      assert.equal(JSON.stringify(newChat.slice(0, keep.length)), JSON.stringify(keep))
      // the frozen part (persona, rules + memory, tools) only changes together with a new segment, and only because
      // this build brings new tools (skills); then it is rebuilt once, otherwise it is the same to the byte
      if (JSON.stringify(first.tools) === JSON.stringify(lastOld.tools)) {
        assert.equal(first.messages[0].content, lastOld.messages[0].content)
        assert.equal(first.messages[1].content, lastOld.messages[1].content)
      } else {
        const names = (b: any) => (b.tools ?? []).map((x: any) => x.function?.name).sort()
        assert.ok(names(first).length > names(lastOld).length, 'tools were added')
        // the next request after that starts with the whole first one again
        const m = mock.requests.length
        await api('POST', '/api/messages', { text: '再说一句' })
        await waitFor(async () => mock.requests.length > m)
        const second = mock.requests.slice(m).find((r) => r.body.messages?.[0]?.role === 'system')!.body
        assert.equal(JSON.stringify(second.messages.slice(0, first.messages.length - 1)), JSON.stringify(first.messages.slice(0, -1)))
        assert.equal(JSON.stringify(second.tools), JSON.stringify(first.tools))
      }

      // a second pet does not touch the first one's data
      const egg = (await api('POST', '/api/pets')).json
      assert.ok(existsSync(join(home, 'pets', egg.id)))
      await sleep(300)
    } finally {
      await s.stop()
    }
    const newHistory = await (async () => {
      // ---- the old build again ----
      old = await runOld(src, home, port)
      api = client(`http://localhost:${port}`)
      const boot = (await api('GET', '/api/boot')).json
      assert.equal(boot.profile.name, name)
      assert.equal(boot.onboarded, true)
      assert.equal(boot.hasKey, true)
      assert.equal(boot.config.ui.fontScale, 1.2)
      assert.equal(await fromLan(port, cookie), 200)
      const h = await settled(api, mock)
      await api('POST', '/api/messages', { text: '又回到旧版本了' })
      await waitFor(async () => (await api('GET', '/api/messages?limit=200')).json.length > h.length + 1)
      await stopOld(old)
      return h
    })()
    assert.ok(newHistory.some((m: any) => m.text === '升级之后还记得我吗'))
    assert.ok(newHistory.length > oldHistory.length)
  } finally {
    await mock.close()
  }
})

test('language: a set-up installation without a language stays Chinese, a fresh one starts at system', async () => {
  const { createConfig } = await import('../../src/core/config.ts')
  const { writeFileSync } = await import('node:fs')
  const old = mkdtempSync(join(tmpdir(), 'of-lang-old-'))
  writeFileSync(join(old, 'config.json'), JSON.stringify({ onboarded: true, ui: { fontScale: 1 } }))
  assert.equal(createConfig(old).get().ui.language, 'zh-CN')
  assert.equal(JSON.parse(readFileSync(join(old, 'config.json'), 'utf8')).ui.language, 'zh-CN')
  const fresh = mkdtempSync(join(tmpdir(), 'of-lang-new-'))
  assert.equal(createConfig(fresh).get().ui.language, 'system')
  const chosen = mkdtempSync(join(tmpdir(), 'of-lang-en-'))
  writeFileSync(join(chosen, 'config.json'), JSON.stringify({ onboarded: true, ui: { language: 'en' } }))
  assert.equal(createConfig(chosen).get().ui.language, 'en')
})
