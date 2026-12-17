// Upgrade test of the packaged app: a round-1 terminal copy is running on the same data folder.
// The app must not open the old server; after the old copy is stopped (重试) it migrates the data: pet, history and key stay.
// Usage: git archive c310bba src test package.json | tar -x -C <old> && ln -s "$PWD/../node_modules" <old>/node_modules
//        OLD_SRC=<old> node test/upgrade-packaged.mjs [release/mac-arm64/OpenFish.app]
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const appPath = resolve(process.argv[2] ?? join(here, 'release/mac-arm64/OpenFish.app'))
const old = resolve(process.env.OLD_SRC ?? '')
if (!existsSync(join(old, 'src/main.ts'))) throw new Error('OLD_SRC 要指向第一轮的源码')
const base = process.env.E2E_DIR || mkdtempSync(join(tmpdir(), 'openfish-upgrade-'))
const home = join(base, 'home')
const PORT = 5397
mkdirSync(home, { recursive: true })
writeFileSync(join(home, 'config.json'), JSON.stringify({ server: { port: PORT, lan: false } }))
let fails = 0
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const { startMock } = await import(join(here, '../test/mock-llm.ts'))
const mock = await startMock({ port: 0, quiet: true })
const url = `http://localhost:${PORT}`
const call = (u, path, body, method) => fetch(u + path, { method: method ?? (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', origin: u }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))
const KEY = 'sk-roundone-test-0000'

// 1. round-1 terminal copy: hatch, store a key, chat
const oldSrv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(old, 'src/main.ts')], { cwd: old, env: { ...process.env, OPENFISH_HOME: home, OPENFISH_WORKSPACE: join(base, 'files') }, stdio: 'ignore' })
for (let i = 0; i < 40; i++) { await sleep(250); if ((await call(url, '/api/boot').catch(() => null))?.status === 200) break }
const qs = (await call(url, '/api/onboarding')).body
const hatched = await call(url, '/api/onboarding', { answers: Object.fromEntries(qs.map((q) => [q.id, q.default ?? (q.options ? q.options[0].value : q.type === 'slider' ? q.min ?? 1 : '小明')])) })
await call(url, '/api/settings', { provider: { apiKey: KEY, baseUrl: mock.url } }, 'PATCH')
const sent = await call(url, '/api/messages', { text: '第一轮的一句话', images: [], clientId: 'r1' })
let oldReply
for (let i = 0; i < 40 && !oldReply; i++) { await sleep(500); oldReply = (await call(url, '/api/messages?limit=10')).body.find((m) => m.role === 'pet' && m.ts >= sent.body.ts) }
const oldBoot = (await call(url, '/api/boot')).body
check(hatched.status === 200 && !!oldReply && oldBoot.version === undefined, `第一轮的终端版在跑：${oldBoot.profile?.name}，回了「${oldReply?.text}」，没有版本号`)
const oldCount = (await call(url, '/api/messages?limit=200')).body.length

// 2. the app starts on the same data: no second server, it keeps asking 重试 while the old copy runs
const exe = join(appPath, 'Contents/MacOS/OpenFish')
const ours = () => { try { return execFileSync('pgrep', ['-f', appPath]).toString().trim().split('\n').filter(Boolean).map(Number) } catch { return [] } }
const p = spawn(exe, [], { env: { ...process.env, OPENFISH_HOME: home, OPENFISH_SHELL_DATA: join(base, 'shell'), OPENFISH_SHELL_NOFOCUS: '1', OPENFISH_SHELL_DIALOG_ANSWER: '0', OPENFISH_WORKSPACE: join(base, 'files') }, stdio: 'ignore' })
await sleep(5000)
const log = () => (existsSync(join(home, 'logs/desktop.log')) ? readFileSync(join(home, 'logs/desktop.log'), 'utf8') : '')
const asks = (log().match(/版本 旧，这里是/g) ?? []).length
check(asks >= 2 && !log().includes('服务启动好了'), `旧版本在跑时不打开它、不另起服务，反复请人关掉再重试（${asks} 次）`)

// 3. the person closes the terminal: the app starts its own server and migrates the data
oldSrv.kill('SIGINT')
let newUrl
for (let i = 0; i < 60 && !newUrl; i++) { await sleep(250); newUrl = log().match(/服务启动好了：(\S+)/)?.[1] }
check(!!newUrl, '旧的关掉以后自己启动了 ' + newUrl)
const boot = (await call(newUrl, '/api/boot')).body
check(boot?.version >= 2, '新服务带版本号 ' + boot?.version)
check(boot?.onboarded && boot.profile?.name === oldBoot.profile?.name && boot.profile?.bornAt === oldBoot.profile?.bornAt, '还是同一条鱼 ' + boot?.profile?.name)
check(boot?.hasKey === true && !!boot.config?.provider?.id, `key 还在（${boot?.config?.provider?.apiKey}），服务商 ${boot?.config?.provider?.id}`)
const conf = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
check(JSON.stringify(conf).includes(KEY), '配置文件里的 key 没丢')
const ms = (await call(newUrl, '/api/messages?limit=200')).body
check(ms.length >= oldCount && ms.some((m) => m.text === '第一轮的一句话') && ms.some((m) => m.text === oldReply.text), `聊天记录都在（${ms.length} 条）`)

p.kill('SIGTERM')
for (let i = 0; i < 40 && ours().length; i++) await sleep(250)
check(ours().length === 0, '退出后没有残留进程')
await mock.close()
console.log(fails ? `\n${fails} 项没通过` : '\n全部通过')
process.exit(fails ? 1 : 0)
