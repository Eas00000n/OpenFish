// Smoke test of the packaged app (fuses forbid remote debugging, so no Playwright here): plain HTTP and process checks.
// macOS and Windows: first start, hatch, chat, a second pet and a group, quit (nothing left running), start again with
// everything still there, theme change survives, another port when ours is taken.
// Usage: node test/smoke-packaged.mjs [release/mac-arm64/OpenFish.app | <Windows install folder or release/win-unpacked>]
// SHOTS_DIR=<dir>: on Windows also pictures of the whole screen (window frame, taskbar, tray) along the way.
// SMOKE_AGAIN=1 with the same E2E_DIR: after an uninstall and a new install, only checks that both pets and the group are
// still there and that it quits cleanly.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appPids, iconShots, importPath, packagedApp, quitApp, screenShot, sleep, win32 } from './platform.mjs'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const { appPath, exe } = packagedApp(process.argv[2], here)
const base = process.env.E2E_DIR || mkdtempSync(join(tmpdir(), 'openfish-smoke-'))
const home = join(base, 'home')
const shots = process.env.SHOTS_DIR || join(base, 'shots')
const PORT = Number(process.env.E2E_PORT || 5394)
const again = process.env.SMOKE_AGAIN === '1'
mkdirSync(home, { recursive: true })
// Chinese UI whatever the system language (the Windows CI machine is English): the pictures must show Chinese text.
if (!again) writeFileSync(join(home, 'config.json'), JSON.stringify({ server: { port: PORT, lan: false }, ui: { language: 'zh-CN' } }))
let fails = 0
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++ }
const { startMock } = await importPath(join(here, '../test/mock-llm.ts'))
const mock = await startMock({ port: 0, quiet: true })
const env = { ...process.env, OPENFISH_HOME: home, OPENFISH_SHELL_DATA: join(base, 'shell'), OPENFISH_BASE_URL: mock.url, OPENFISH_API_KEY: 'mock', OPENFISH_SHELL_NOFOCUS: '1', OPENFISH_WORKSPACE: join(base, 'files') }
const ours = () => appPids(appPath)
const desktopLog = () => (existsSync(join(home, 'logs/desktop.log')) ? readFileSync(join(home, 'logs/desktop.log'), 'utf8') : '')
// the server's address from what this start wrote to the log (the last start's line is still there: on a slow
// Windows the new process may not have written a word yet when we first look)
let logMark = 0
const serverLine = async () => {
  for (let i = 0; i < 120; i++) {
    await sleep(250)
    const log = desktopLog().slice(logMark)
    const m = [...log.matchAll(/服务启动好了：(\S+)/g)].at(-1)
    if (m && log.lastIndexOf('服务启动好了') > log.lastIndexOf('[desktop] 启动')) return m[1]
  }
  return null
}
const start = (extra = {}) => { logMark = desktopLog().length; return spawn(exe, [], { env: { ...env, ...extra }, stdio: 'ignore' }) }
const quit = (p) => quitApp(p, exe, env, appPath)
const call = (url, path, body, method) => fetch(url + path, { method: method ?? (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', origin: url }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))
const waitFor = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v } catch {} await sleep(400) } return null }
const replyAfter = (url, pet, ts) => waitFor(async () => (await call(url, `/api/messages?limit=20&pet=${pet}`)).body.find((m) => m.role === 'pet' && m.ts >= ts))

check(ours().length === 0, '开始前没有在运行的 OpenFish')
// the icons Windows shows for the app and for the installer next to it (release\OpenFish-<version>-win-x64.exe)
if (win32 && !again) iconShots(shots, [exe, ...readdirSync(dirname(appPath)).filter((f) => /^OpenFish-.*-win-x64\.exe$/.test(f)).map((f) => join(dirname(appPath), f))])
if (again) {
  const p = start()
  const url = await serverLine()
  check(!!url, '重新安装以后启动 ' + url)
  const pets = (await call(url, '/api/pets')).body ?? []
  const rooms = (await call(url, '/api/rooms')).body ?? []
  check(pets.length === 2 && pets.every((x) => x.onboarded), '卸载再装，两条鱼都还在：' + pets.map((x) => x.profile?.name).join('、'))
  check(rooms.length === 1, '群也还在：' + rooms.map((r) => r.name).join('、'))
  await sleep(3000)
  screenShot(join(shots, 'packaged-5-after-reinstall.png'))
  await quit(p)
  check(ours().length === 0, '退出后没有残留进程')
  await mock.close()
  console.log(fails ? `\n${fails} 项没通过` : '\n全部通过')
  process.exit(fails ? 1 : 0)
}
let p = start()
let url = await serverLine()
check(!!url && url.endsWith(':' + PORT), '打包后的 app 第一次启动，服务在 ' + url)
await sleep(2500)
screenShot(join(shots, 'packaged-1-first-run.png'))

// first pet: hatch and chat
const qs = (await call(url, '/api/onboarding')).body
const hatched = await call(url, '/api/onboarding', { answers: Object.fromEntries(qs.map((q) => [q.id, q.default ?? (q.options ? q.options[0].value : q.type === 'slider' ? q.min ?? 1 : '小明')])) })
check(hatched.status === 200, '孵出第一条 ' + (hatched.body?.profile?.name ?? hatched.status))
const sent = await call(url, '/api/messages', { text: '你好', images: [], clientId: 's1' })
const reply = await replyAfter(url, 'main', sent.body.ts)
check(!!reply, '聊天有回复：' + (reply?.text ?? ''))

// what the newer features keep in the data folder: token statistics (stats.db), chat-app accounts (channels.json, with
// secrets: 0600 where there is such a thing, Windows has none and nothing may fail on it), the weather place
// the chat apps are in the package (0.3.0 first built without them: "没有这个聊天软件")
const apps = (await call(url, '/api/channels?pet=main')).body
const kinds = Array.isArray(apps) ? apps.map((x) => x.kind ?? x.def?.kind ?? x.id) : []
check(['telegram', 'qq', 'wechat'].every((k) => kinds.includes(k)), '聊天软件在包里：' + JSON.stringify(apps).slice(0, 160))
const place = await call(url, '/api/weather/place', { place: { name: '杭州', lat: 30.27, lon: 120.15 } }, 'PUT')
// a token of the shape Telegram's own rule wants, obviously fake, and switched off: nothing connects
const chan = await call(url, '/api/channels/telegram?pet=main', { enabled: false, config: { token: '123456789:NOT_A_REAL_TOKEN_openfish_smoke_test' } }, 'PUT')
const stats = await call(url, '/api/stats/tokens?days=7')
check(place.status === 200 && chan.status === 200 && stats.status === 200, `天气地点、聊天软件、统计的接口都好用（${place.status} ${chan.status} ${stats.status}）` + (chan.status !== 200 ? ' ' + JSON.stringify(chan.body).slice(0, 120) : ''))
check(stats.body?.total?.calls > 0 && stats.body.pets?.some((x) => x.petId === 'main'), '统计记下了她的调用：' + JSON.stringify(stats.body?.total))
const files = ['stats.db', 'channels.json', 'weather.json'].map((f) => [f, existsSync(join(home, f))])
check(files.every(([, ok]) => ok), '数据文件夹里有 ' + files.map(([f, ok]) => `${f}${ok ? '' : '（没有）'}`).join('、') + '：' + home)
const comp = (await call(url, '/api/computer')).body
check(comp?.browser?.ok === true, '她自己的浏览器可用 ' + JSON.stringify(comp?.browser))
if (win32) check(comp?.desktop?.ok === false && comp.desktop.unsupported === true && /Windows/.test(comp.desktop.why), 'Windows 上「用真正的屏幕」明确说还没有：' + comp?.desktop?.why)
const html = await fetch(url + '/').then((r) => r.text())
check(html.includes('<div id="root"') || html.includes('<script'), '网页界面从 app 包里出来了')

// a second pet and a group
const second = (await call(url, '/api/pets', {})).body
await call(url, '/api/settings', { human: { proactive: 'off', debounceMs: 50, typingSpeed: 100 } }, 'PATCH')
const hatched2 = await call(url, `/api/onboarding?pet=${second?.id}`, { answers: { name: '阿紫', userName: '小明' } })
check(!!second?.id && hatched2.status === 200, '孵出第二条：' + (hatched2.body?.profile?.name ?? JSON.stringify(hatched2.body)))
const sent2 = await call(url, `/api/messages?pet=${second.id}`, { text: '你是谁', images: [], clientId: 's2' })
const reply2 = await replyAfter(url, second.id, sent2.body?.ts ?? 0)
check(!!reply2, '第二条也会回：' + (reply2?.text ?? ''))

// her help pages are in the package: every built-in skill loads, and she reads them through her use_skill tool
// (0.2.1 had none in the package: "怎么新建一个大肥鱼" -> use_skill failed): every topic in Chinese, the contents page
// and the pets page in Traditional Chinese and English (each answer takes a few seconds of "typing";
// SMOKE_ALL_TOPICS=1 reads every topic in all three). The second pet is asked, so that the first one's chat history
// checked after the restart is not crowded out.
const skillsSrc = join(here, '../src/skills/builtin')
const builtins = readdirSync(skillsSrc, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
const skillList = (await call(url, '/api/skills')).body ?? []
for (const name of builtins) {
  const s = skillList.find((x) => x.name === name)
  check(!!s && s.enabled && !s.error, `内置技能 ${name} 在包里，能用` + (s?.error ? '：' + s.error : s ? '' : '：没有（' + JSON.stringify(skillList.map((x) => x.name)) + '）'))
}
// the start of a page's first line, as the mock model quotes the tool result back (whitespace squeezed, 60 characters)
const heading = (file) => (readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/^---[\s\S]*?\n---\r?\n/, '').trim().split(/\r?\n/)[0] ?? '').replace(/^#+\s*/, '').split('{{')[0].trim().slice(0, 10)
// her answer after a tool call comes in several bubbles (mock: 弄好啦 // <first 60 characters of the result> // 就是这样)
const ask = async (pet, text) => {
  const s = await call(url, `/api/messages?pet=${pet}`, { text, images: [], clientId: 'k' + Date.now() + Math.random() })
  const said = async () => ((await call(url, `/api/messages?limit=20&pet=${pet}`)).body ?? []).filter((m) => m.role === 'pet' && m.ts >= (s.body?.ts ?? 0)).map((m) => m.text).join(' // ')
  return (await waitFor(async () => { const t = await said(); return /就是这样|好吧/.test(t) && t }, 20000)) || (await said())
}
const plain = await ask(second.id, '[mock:tool:use_skill] 怎么新建一个大肥鱼')
check(!/没有叫|坏了|被主人|出错|失败/.test(plain) && plain.length > 12, '问「怎么新建一个大肥鱼」，她打开了说明书：' + plain.slice(0, 80))
for (const lang of ['zh-CN', 'zh-TW', 'en']) {
  await call(url, `/api/pets/${second.id}`, { lang }, 'PATCH')
  const bad = []
  let n = 0
  for (const name of builtins) {
    const dir = join(skillsSrc, name)
    const all = lang === 'zh-CN' || process.env.SMOKE_ALL_TOPICS === '1'
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.md') && (all || x === 'SKILL.md' || x === 'pets.md'))) {
      const own = existsSync(join(dir, lang, f)) ? join(dir, lang, f) : join(dir, f)
      const want = heading(own)
      const got = await ask(second.id, `[mock:tool:use_skill][mock:args:${JSON.stringify({ name, file: f })}] 说明书 ${f}`)
      n++
      if (!want || !got.replace(/\s+/g, ' ').includes(want)) bad.push(`${name}/${f}：想看到「${want}」，她说「${got.slice(0, 60)}」`)
    }
  }
  check(n >= (lang === 'zh-CN' ? 10 : 2) && bad.length === 0, `${lang}：${n} 个说明书主题都读得到` + (bad.length ? '\n    ' + bad.slice(0, 6).join('\n    ') : ''))
}
await call(url, `/api/pets/${second.id}`, { lang: 'zh-CN' }, 'PATCH')

const room = (await call(url, '/api/rooms', { name: '鱼塘', members: ['main', second.id] })).body
await call(url, `/api/rooms/${room?.id}/messages`, { text: '大家晚上吃什么' })
const roomReply = await waitFor(async () => (await call(url, `/api/rooms/${room.id}/messages`)).body.find((m) => m.from === 'main' || m.from === second.id), 40000)
check(!!roomReply, '群里有人回：' + (roomReply?.text ?? ''))
await sleep(1000)
screenShot(join(shots, 'packaged-2-after-hatch.png'))

await quit(p)
check(ours().length === 0, '退出后没有残留进程')

// start again: everything still there
p = start()
url = await serverLine()
check(!!url, '第二次启动 ' + url)
const pets = (await call(url, '/api/pets')).body ?? []
const rooms = (await call(url, '/api/rooms')).body ?? []
const history = (await call(url, '/api/messages?limit=50')).body ?? []
check(pets.length === 2 && pets.some((x) => x.profile?.name === '阿紫') && pets.every((x) => x.onboarded), '两条鱼都还在：' + pets.map((x) => x.profile?.name).join('、'))
check(rooms.length === 1 && rooms[0].name === '鱼塘', '群还在：' + rooms.map((r) => r.name).join('、'))
check(history.some((m) => m.text === '你好') && history.some((m) => m.text === reply.text), `聊天记录还在（${history.length} 条）`)
await sleep(3000)
screenShot(join(shots, 'packaged-3-chat-light.png'))
// the server's theme is what a device without its own choice shows: dark after the next start
await call(url, '/api/settings', { ui: { theme: 'dark' } }, 'PATCH')
await quit(p)
check(ours().length === 0, '第二次退出后也没有残留进程')

p = start()
url = await serverLine()
check(!!url, '第三次启动 ' + url)
check((await call(url, '/api/boot')).body?.config?.ui?.theme === 'dark', '深色设置记住了')
await sleep(3000)
screenShot(join(shots, 'packaged-4-chat-dark.png'))
await quit(p)

// another port when ours is taken
const blocker = createServer().listen(PORT, '127.0.0.1')
await new Promise((r) => blocker.once('listening', r))
p = start()
url = await serverLine()
check(!!url && !url.endsWith(':' + PORT), '端口被占时换了一个 ' + url)
await quit(p)
blocker.close()
check(ours().length === 0, '最后没有残留进程')
if (fails) console.log('\n--- desktop.log（最后 40 行）---\n' + desktopLog().split('\n').slice(-40).join('\n'))
await mock.close()
console.log(fails ? `\n${fails} 项没通过` : '\n全部通过', '数据在', base)
process.exit(fails ? 1 : 0)
