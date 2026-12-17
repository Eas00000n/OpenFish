// Smoke test of the packaged app (fuses forbid remote debugging, so no Playwright here): plain HTTP and process checks.
// Usage: node test/smoke-packaged.mjs [release/mac-arm64/OpenFish.app]
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const appPath = resolve(process.argv[2] ?? join(here, 'release/mac-arm64/OpenFish.app'))
const exe = join(appPath, 'Contents/MacOS/OpenFish')
const base = process.env.E2E_DIR || mkdtempSync(join(tmpdir(), 'openfish-smoke-'))
const home = join(base, 'home')
const PORT = Number(process.env.E2E_PORT || 5394)
mkdirSync(home, { recursive: true })
writeFileSync(join(home, 'config.json'), JSON.stringify({ server: { port: PORT, lan: false } }))
let fails = 0
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const { startMock } = await import(join(here, '../test/mock-llm.ts'))
const mock = await startMock({ port: 0, quiet: true })
const env = { ...process.env, OPENFISH_HOME: home, OPENFISH_SHELL_DATA: join(base, 'shell'), OPENFISH_BASE_URL: mock.url, OPENFISH_API_KEY: 'mock', OPENFISH_SHELL_NOFOCUS: '1', OPENFISH_WORKSPACE: join(base, 'files') }
const ours = () => { try { return execFileSync('pgrep', ['-f', appPath]).toString().trim().split('\n').filter(Boolean).map(Number) } catch { return [] } }
const serverLine = async () => {
  for (let i = 0; i < 80; i++) {
    await sleep(250)
    const log = existsSync(join(home, 'logs/desktop.log')) ? readFileSync(join(home, 'logs/desktop.log'), 'utf8') : ''
    const m = [...log.matchAll(/服务启动好了：(\S+)/g)].at(-1)
    if (m && log.lastIndexOf('服务启动好了') > log.lastIndexOf('[desktop] 启动')) return m[1]
  }
  return null
}
const start = (extra = {}) => spawn(exe, [], { env: { ...env, ...extra }, stdio: 'ignore' })
async function quit(p) {
  p.kill('SIGTERM')
  for (let i = 0; i < 40 && ours().length; i++) await sleep(250)
}
const call = (url, path, body) => fetch(url + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', origin: url }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))

check(ours().length === 0, '开始前没有在运行的 OpenFish')
let p = start()
let url = await serverLine()
check(!!url && url.endsWith(':' + PORT), '打包后的 app 第一次启动，服务在 ' + url)
const qs = (await call(url, '/api/onboarding')).body
await call(url, '/api/onboarding', { answers: Object.fromEntries(qs.map((q) => [q.id, q.default ?? (q.options ? q.options[0].value : q.type === 'slider' ? q.min ?? 1 : '小明')])) })
const sent = await call(url, '/api/messages', { text: '你好', images: [], clientId: 's1' })
let reply
for (let i = 0; i < 40 && !reply; i++) { await sleep(500); reply = (await call(url, '/api/messages?limit=10')).body.find((m) => m.role === 'pet' && m.ts >= sent.body.ts) }
check(!!reply, '聊天有回复：' + (reply?.text ?? ''))
const comp = (await call(url, '/api/computer')).body
check(comp?.browser?.ok === true, '她自己的浏览器可用 ' + JSON.stringify(comp))
const html = await fetch(url + '/').then((r) => r.text())
check(html.includes('<div id="root"') || html.includes('<script'), '网页界面从 app 包里出来了')
await quit(p)
check(ours().length === 0, '退出（SIGTERM）后没有残留进程')

p = start()
url = await serverLine()
check(!!url, '第二次启动 ' + url)
await quit(p)

const blocker = createServer().listen(PORT, '127.0.0.1')
await new Promise((r) => blocker.once('listening', r))
p = start()
url = await serverLine()
check(!!url && !url.endsWith(':' + PORT), '端口被占时换了一个 ' + url)
await quit(p)
blocker.close()
check(ours().length === 0, '最后没有残留进程')
await mock.close()
console.log(fails ? `\n${fails} 项没通过` : '\n全部通过')
process.exit(fails ? 1 : 0)
