// The desktop app (dev build) on an English Mac (or English Windows) with three pets in three languages and a group: each answers as
// herself, the group answers, the badge counts unread of non-muted pets and groups, rename, restart restores all.
// Usage: node test/multi-pets.mjs   (mock model, throwaway data folder or E2E_DIR, port 5467)
import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importPath } from './platform.mjs'
const here = dirname(dirname(fileURLToPath(import.meta.url)))
const root = dirname(here)
const base = process.env.E2E_DIR || mkdtempSync(join(tmpdir(), 'openfish-multi-'))
const home = join(base, 'home')
let fails = 0
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true } catch {} await sleep(200) } return false }
const { startMock } = await importPath(join(root, 'test/mock-llm.ts'))
/** Unread on the dock badge; Windows has no badge count (a red dot on the taskbar button instead), the shell keeps the number. */
const badgeOf = (app) => app.evaluate(({ app }) => (process.platform === 'win32' ? globalThis.__openfishUnread ?? 0 : app.getBadgeCount()))
const mock = await startMock({ port: 0, quiet: true })
const PORT = 5467
mkdirSync(home, { recursive: true })
writeFileSync(join(home, 'config.json'), JSON.stringify({ server: { port: PORT, lan: false } }))
const env = { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', OPENFISH_HOME: home, OPENFISH_SHELL_DATA: join(base, 'shell'), OPENFISH_BASE_URL: mock.url, OPENFISH_API_KEY: 'mock', OPENFISH_SHELL_NOFOCUS: '1', OPENFISH_WORKSPACE: join(base, 'files') }
const launch = () => electron.launch({ args: [here, '--lang=en-US'], cwd: here, env })
async function mainPage(app) { for (let i = 0; i < 100; i++) { for (const w of app.windows()) if (/^http:\/\/localhost:\d+/.test(w.url())) return w; await sleep(200) } throw new Error('no page') }
const U = `http://localhost:${PORT}`
const api = async (m, p, b) => { const r = await fetch(U + p, { method: m, headers: { 'content-type': 'application/json', origin: U }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, json: await r.json().catch(() => null) } }

let app = await launch()
let page = await mainPage(app)
await sleep(1500)
const boot = (await api('GET', '/api/boot')).json
check(boot.language === 'en', 'fresh install on an English Mac: UI language ' + boot.language)
await api('PATCH', '/api/settings', { human: { proactive: 'off', respectSleep: false, debounceMs: 50, typingSpeed: 100 } })
const ids = ['main', (await api('POST', '/api/pets')).json.id, (await api('POST', '/api/pets')).json.id]
const langs = ['zh-CN', 'zh-TW', 'en'], names = ['小蓝', '阿紫', 'Pebble']
for (const [i, id] of ids.entries()) { await api('PATCH', '/api/pets/' + id, { lang: langs[i] }); check((await api('POST', '/api/onboarding?pet=' + id, { answers: { name: names[i], userName: 'Sam' } })).status === 200, `hatched ${names[i]} (${langs[i]})`) }
for (const [i, id] of ids.entries()) { await api('POST', '/api/messages?pet=' + id, { text: i === 2 ? 'who are you' : '你是谁' }); check(await waitFor(async () => (await api('GET', '/api/messages?pet=' + id)).json.some((m) => m.role === 'pet' && m.text.includes(names[i]))), names[i] + ' answers as herself') }
const room = (await api('POST', '/api/rooms', { name: 'Pond', members: ids })).json
await api('POST', '/api/rooms/' + room.id + '/messages', { text: 'hi all, what is for dinner' })
check(await waitFor(async () => (await api('GET', '/api/rooms/' + room.id + '/messages')).json.some((m) => ids.includes(m.from)), 30000), 'the group answers')
// window hidden: unread of non-muted pets counts on the badge, a muted one does not
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
await sleep(500)
// The group can go on for half a minute (a member answers late when her phone was in her pocket, one more reacts:
// src/rooms/choose.ts readDelay), so no quiet spell means it is over. Read everything, and again whenever a late bubble
// came in, until the server has nothing unread; the badge must then be 0 too.
const unreadNow = async () => (await api('GET', '/api/pets')).json.filter((p) => !p.muted).reduce((n, p) => n + p.unread, 0) + (await api('GET', '/api/rooms')).json.filter((r) => !r.muted).reduce((n, r) => n + r.unread, 0)
let allRead = false, late = 0
for (const end = Date.now() + 120000; !allRead && Date.now() < end; late++) {
  for (const id of ids) await api('POST', `/api/pets/${id}/read`)
  await api('POST', `/api/rooms/${room.id}/read`)
  allRead = await waitFor(async () => (await unreadNow()) === 0 && (await badgeOf(app)) === 0, 8000)
}
check(allRead, `badge 0 after reading everything (badge ${await badgeOf(app)}, server ${await unreadNow()}, marked read ${late}x: more than once means a late bubble came in)`)
await api('PATCH', '/api/pets/' + ids[2], { muted: true })
await api('POST', '/api/messages?pet=' + ids[1], { text: '在吗' })
await api('POST', '/api/messages?pet=' + ids[2], { text: 'hey' })
await waitFor(async () => (await api('GET', '/api/pets')).json.filter((p) => p.unread > 0).length >= 2, 20000)
await sleep(1500)
const pets = (await api('GET', '/api/pets')).json
const rooms = (await api('GET', '/api/rooms')).json
const want0 = pets.filter((p) => !p.muted).reduce((n, p) => n + p.unread, 0) + rooms.filter((r) => !r.muted).reduce((n, r) => n + r.unread, 0)
await waitFor(async () => (await badgeOf(app)) === want0, 8000) // the shell hears about unread a moment later than the API
const badge = await badgeOf(app)
const want = pets.filter((p) => !p.muted).reduce((n, p) => n + p.unread, 0) + rooms.filter((r) => !r.muted).reduce((n, r) => n + r.unread, 0)
check(badge > 0 && badge === want && pets.find((p) => p.muted).unread > 0, `badge ${badge} = unread of non-muted pets and groups (${pets.map((p) => p.profile?.name + ':' + p.unread + (p.muted ? '(muted)' : '')).join(' ')}, group ${rooms[0].unread})`)
// rename, restart: all back
await api('PATCH', '/api/pets/' + ids[2], { name: 'Bubbles' })
await app.close()
await sleep(1000)
app = await launch(); page = await mainPage(app); await sleep(1500)
const back = (await api('GET', '/api/pets')).json
check(back.map((p) => p.profile?.name).join() === '小蓝,阿紫,Bubbles' && back.map((p) => p.lang).join() === langs.join(), 'restart: ' + back.map((p) => p.profile?.name + '/' + p.lang).join(' '))
check((await api('GET', '/api/rooms')).json.length === 1, 'group still there')
const title = await page.title()
check(!!title, 'window shows the app: ' + title)
await app.close()
await mock.close()
console.log(fails ? `${fails} failed` : 'all ok')
process.exit(fails ? 1 : 0)
