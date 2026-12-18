// End-to-end check of the desktop app with the mock LLM and a throwaway data folder.
// Usage: node test/e2e.mjs [path/to/OpenFish.app/Contents/MacOS/OpenFish]   (default: dev build via electron .)
// macOS and Windows. SHOTS_DIR=<dir> keeps the pictures there (on Windows also of the whole screen: frame, taskbar, tray).
// Steps: first run -> onboarding page shows, chat with the mock, close to tray (process stays), notification
// path, quit (no process left), second start, port conflict (5210 busy -> another port), same-data detection.
import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { iconShots, importPath, screenRect, screenShot, win32 } from './platform.mjs'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const root = resolve(here, '..')
const exe = process.argv[2]
const base = process.env.E2E_DIR || mkdtempSync(join(tmpdir(), 'openfish-e2e-'))
const shots = process.env.SHOTS_DIR || join(base, 'shots')
mkdirSync(shots, { recursive: true })
const home = join(base, 'home')
const shellData = join(base, 'shell')
let fails = 0
const check = (ok, what) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`)
  if (!ok) fails++
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const { startMock } = await importPath(join(root, 'test/mock-llm.ts'))
const mock = await startMock({ port: 0, quiet: true })
const env = {
  ...process.env, OPENFISH_HOME: home, OPENFISH_SHELL_DATA: shellData, OPENFISH_BASE_URL: mock.url, OPENFISH_API_KEY: 'mock',
  OPENFISH_SHELL_NOFOCUS: '1', OPENFISH_WORKSPACE: join(base, 'files'),
}
// Owner's copy may use 5210; we pin our own port through the data folder's config.
const PORT = Number(process.env.E2E_PORT || 5391)
mkdirSync(home, { recursive: true })
// Chinese UI whatever the system language (the Windows CI machine is English): the pictures must show Chinese text.
if (!existsSync(join(home, 'config.json'))) writeFileSync(join(home, 'config.json'), JSON.stringify({ server: { port: PORT, lan: false }, ui: { language: 'zh-CN' } }))
/** Unread on the dock badge; Windows has no badge count (a red dot on the taskbar button instead), the shell keeps the number. */
const badgeOf = (app) => app.evaluate(({ app }) => (process.platform === 'win32' ? globalThis.__openfishUnread ?? 0 : app.getBadgeCount()))

const launch = (extraEnv = {}) =>
  electron.launch(exe ? { executablePath: exe, args: [], env: { ...env, ...extraEnv } } : { args: [here], cwd: here, env: { ...env, ...extraEnv } })
const pids = (app) => app.evaluate(({ app }) => [process.pid, ...app.getAppMetrics().map((m) => m.pid)])
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function mainPage(app) {
  for (let i = 0; i < 100; i++) {
    for (const w of app.windows()) if (/^http:\/\/localhost:\d+/.test(w.url())) return w
    await sleep(200)
  }
  throw new Error('窗口没有打开服务页面：' + app.windows().map((w) => w.url()).join(', '))
}

// ---- 1. first run
let app = await launch()
let page = await mainPage(app)
await page.waitForLoadState('domcontentloaded')
await sleep(1500)
const url1 = page.url()
check(url1.includes(`:${PORT}`), '第一次启动，窗口打开了本地服务 ' + url1)
const shell = await page.evaluate(() => ({ shell: document.documentElement.dataset.shell, inset: document.documentElement.style.getPropertyValue('--titlebar-inset'), api: typeof window.openfishShell, ver: window.openfishShell?.version, node: typeof window.require, proc: typeof window.process }))
check(shell.shell === 'desktop' && shell.api === 'object' && shell.node === 'undefined' && shell.proc === 'undefined', '桥接和隔离 ' + JSON.stringify(shell))
check((await page.evaluate(() => window.openfishShell.openAtLogin.get())) === false, '开机自启默认关')
// the page's history must never lead back to loading.html (that used to leave the window on 「正在叫醒她……」 for good)
const canBack = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.navigationHistory.canGoBack())
await page.evaluate(() => { history.back(); history.back() })
await sleep(1500)
const afterBack = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL())
check(!canBack && afterBack.startsWith(url1.replace(/\/$/, '')), `页面载入后退不回加载页（能后退 ${canBack}，后退两次以后在 ${afterBack}）`)
await page.screenshot({ path: join(shots, '1-first-run.png') })
if (win32) check(await page.evaluate(() => !!document.getElementById('openfish-titlebar')), 'Windows：第一次打开的页面上也有标题栏（能拖动窗口）')
screenShot(join(shots, '1-first-run-screen.png'))
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1004, 707))
await sleep(800)
const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())

// onboarding through the API (the UI flow belongs to the web builder); then chat
const api = (p, body, method = body ? 'POST' : 'GET') => page.evaluate(async ([p, body, method]) => {
  const r = await fetch(p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}, [p, body, method])
const boot = await api('/api/boot')
check(boot.status === 200, '/api/boot ' + boot.status)
if (!boot.body.onboarded) {
  const qs = (await api('/api/onboarding')).body
  const answers = Object.fromEntries(qs.map((q) => [q.id, q.default ?? (q.options ? q.options[0].value : q.type === 'slider' ? q.min ?? 1 : '小明')]))
  const r = await api('/api/onboarding', { answers })
  check(r.status === 200, '孵化 ' + r.status + ' ' + (r.body?.profile?.name ?? JSON.stringify(r.body)).slice(0, 80))
  await page.reload()
  await sleep(2000)
}
const sent = await api('/api/messages', { text: '你好呀，今天吃了什么', images: [], clientId: 'e2e-1' })
check(sent.status === 200, '发消息 ' + sent.status)
let reply = null
for (let i = 0; i < 60 && !reply; i++) {
  await sleep(500)
  const ms = (await api('/api/messages?limit=20')).body
  reply = ms.find((m) => m.role === 'pet' && m.ts >= sent.body.ts)
}
check(!!reply, '收到她的回复：' + (reply?.text ?? '').slice(0, 40))
await sleep(1500)
await page.screenshot({ path: join(shots, '2-chat.png') })

// ---- 1b. how it looks: light, dark, settings (page pictures everywhere; whole-screen pictures on Windows)
const look = async (theme, name) => {
  await page.evaluate((th) => localStorage.setItem('openfish:theme', th), theme)
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await sleep(2000)
  await page.screenshot({ path: join(shots, name + '.png') })
  screenShot(join(shots, name + '-screen.png'))
}
if (win32) await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.showInactive(); w.moveTop() }) // in front for the screen pictures
await look('light', '2a-chat-light')
const chrome = await page.evaluate(() => {
  const strip = document.getElementById('openfish-titlebar') ?? document.querySelector('.shell-drag')
  const cs = strip ? getComputedStyle(strip) : null
  return { platform: document.documentElement.dataset.platform, inset: getComputedStyle(document.documentElement).getPropertyValue('--titlebar-inset').trim(), strip: cs ? [cs.display, cs.height, cs.backgroundColor] : null, font: getComputedStyle(document.body).fontFamily.slice(0, 60) }
})
console.log('  窗口顶部', JSON.stringify(chrome))
if (win32) {
  check(chrome.inset === '32px' && chrome.strip?.[0] === 'block' && chrome.strip?.[1] === '32px' && chrome.strip?.[2] === 'rgb(247, 247, 246)', 'Windows：窗口自己画了 32px 的标题栏，窗口按钮在它上面 ' + JSON.stringify(chrome.strip))
  const overlay = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMenuBarVisible())
  check(overlay === false, 'Windows：没有灰色的系统菜单栏')
}
await look('dark', '2b-chat-dark')
if (win32) {
  const lines = readFileSync(join(home, 'logs/desktop.log'), 'utf8').split('\n').filter((l) => l.includes('标题栏按钮'))
  check(lines.some((l) => l.includes('dark')), 'Windows：换深色时窗口按钮也跟着换 ' + lines.slice(-2).join(' | '))
}
await look('navy', '2c-chat-navy')
await look('light', '2d-light-again')
if (win32) iconShots(shots) // the window's icon (title bar, taskbar, Alt-Tab)
// her room next to the chat (layered picture, feed and gift tray) and the input box: no system scrollbar in it
const roomPanel = page.locator('section.live').first()
if (await roomPanel.count()) await roomPanel.screenshot({ path: join(shots, '2d-room.png') }).catch((e) => console.log('  房间截图失败 ' + e.message.slice(0, 80)))
// the system's classic bar (arrows, grey track) takes ~17px of the width; the page's own thin rounded one is 10px
// (web/src/styles.css). offsetWidth also counts the border, so that is taken off.
// more lines than fit: a system scrollbar would show now
await page.locator('textarea[id^="composer-"]').first().fill(Array.from({ length: 30 }, (_, i) => '第 ' + i + ' 行').join('\n'), { timeout: 5000 }).catch(() => {})
await sleep(300)
const box = await page.evaluate(() => {
  const ta = document.querySelector('textarea[id^="composer-"]')
  if (!ta) return null
  const cs = getComputedStyle(ta)
  const bar = Math.round(ta.offsetWidth - ta.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth))
  const out = { bar, overflowY: cs.overflowY, scrollbarWidth: cs.scrollbarWidth, overflows: ta.scrollHeight > ta.clientHeight }
  return out
})
await page.locator('textarea[id^="composer-"]').first().screenshot({ path: join(shots, '2d-composer-long.png') }).catch(() => {})
await page.locator('textarea[id^="composer-"]').first().fill('', { timeout: 5000 }).catch(() => {})
check(!!box && box.bar <= 11, '输入框里没有系统滚动条（写了 30 行以后，最多是页面自己那条 10px 的细滚动条） ' + JSON.stringify(box))
await page.locator('textarea[id^="composer-"]').first().screenshot({ path: join(shots, '2d-composer.png') }).catch(() => {})
// statistics page
const statsBtn = page.locator('.nav .nav-btn').filter({ hasText: /统计|Stats/ }).first()
if (await statsBtn.count()) {
  await statsBtn.click()
  await sleep(1500)
  await page.screenshot({ path: join(shots, '2h-stats.png') })
  screenShot(join(shots, '2h-stats-screen.png'))
  await page.locator('.nav .nav-btn').first().click()
  await sleep(500)
} else check(false, '导航栏上没有「统计」')
const settingsBtn = page.locator('.nav .nav-btn').filter({ hasText: /设置|Settings/ }).first()
if (await settingsBtn.count()) {
  await settingsBtn.click()
  await sleep(1200)
  await page.screenshot({ path: join(shots, '2e-settings.png') })
  screenShot(join(shots, '2e-settings-screen.png'))
  const chatapps = page.locator('#s-chatapps')
  if (await chatapps.count()) {
    await chatapps.scrollIntoViewIfNeeded()
    await sleep(800)
    await page.screenshot({ path: join(shots, '2e-settings-chatapps.png') })
    screenShot(join(shots, '2e-settings-chatapps-screen.png'))
  } else check(false, '设置里没有「聊天软件」')
  const computer = page.locator('#s-computer')
  if (await computer.count()) {
    await computer.scrollIntoViewIfNeeded()
    await sleep(800)
    await page.screenshot({ path: join(shots, '2f-settings-computer.png') })
    if (win32) {
      const sw = await computer.evaluate((el) => { const rows = [...el.querySelectorAll('.toggle-row')]; const r = rows.find((x) => /真正的屏幕/.test(x.textContent)); return r ? { disabled: r.querySelector('input').disabled, text: r.textContent } : null })
      check(sw?.disabled === true && /Windows/.test(sw.text), 'Windows：「让她用你真正的屏幕」是灰的，写着还没有 ' + (sw?.text ?? '').slice(0, 80))
    }
  }
  await page.locator('.nav .nav-btn').first().click()
  await sleep(500)
}

// ---- 1c. 联系作者: a link goes to the system browser (stubbed here, so no browser opens), the window stays on OpenFish
const contactBtn = page.locator('.nav .nav-contact')
if (await contactBtn.count()) {
  await app.evaluate(({ shell }) => { globalThis.__realOpenExternal = shell.openExternal; globalThis.__opened = []; shell.openExternal = async (u) => { globalThis.__opened.push(String(u)) } })
  const windowsBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  await contactBtn.click()
  await page.locator('.contact .ct-links a').first().waitFor({ timeout: 10000 })
  await page.screenshot({ path: join(shots, '2g-contact.png') })
  screenShot(join(shots, '2g-contact-screen.png'))
  await page.locator('.contact .ct-links a').nth(2).click()
  await sleep(1000)
  const after = await app.evaluate(({ BrowserWindow }) => ({ opened: globalThis.__opened, windows: BrowserWindow.getAllWindows().length, url: BrowserWindow.getAllWindows()[0].webContents.getURL() }))
  check(JSON.stringify(after.opened) === JSON.stringify(['https://github.com/Eas00000n/OpenFish/issues']), '联系作者：「问题反馈」交给系统浏览器打开 ' + JSON.stringify(after.opened))
  check(after.windows === windowsBefore && after.url.startsWith(url1.replace(/\/$/, '')) && await page.locator('.contact').isVisible(), `联系作者：窗口还在 OpenFish，没多开窗口（${after.windows}/${windowsBefore} ${after.url}）`)
  await app.evaluate(({ shell }) => { shell.openExternal = globalThis.__realOpenExternal })
  await page.locator('.nav .nav-btn').first().click()
  await sleep(500)
} else check(false, '联系作者：导航栏上没有「联系作者」')

// ---- 2. close to tray: window hidden, server still answers, pet message while hidden -> notification + badge
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
await sleep(800)
const st = await app.evaluate(({ BrowserWindow }) => ({ visible: BrowserWindow.getAllWindows()[0]?.isVisible() }))
check(st.visible === false, '关窗口后她还在托盘里（窗口隐藏，进程还在）')
const still = await fetch(`http://localhost:${PORT}/api/status`).then((r) => r.status).catch((e) => String(e))
check(still === 200 || still === 401 || still === 403, '关窗后服务还在 ' + still)
await api('/api/messages', { text: '在吗', images: [], clientId: 'e2e-2' })
let badge = 0
for (let i = 0; i < 40 && !badge; i++) {
  await sleep(500)
  badge = await badgeOf(app)
}
check(badge > 0, '窗口不在前面时她回消息：角标 ' + badge)
// the tray: its menu, and (where there is a real desktop) its icon and the notification for that message
const tray = await app.evaluate(() => { const t = globalThis.__openfishTray; return t && { menu: t.menu, bounds: t.bounds() } })
check(!!tray && tray.menu.includes('打开 OpenFish') && tray.menu.includes('退出 OpenFish'), '托盘菜单：' + tray?.menu.filter((x) => x !== '-').join(' | '))
// a test run never hands notifications to the system (desktop/src/identity.ts): the message is only written to the log
const shown = await (async () => { for (let i = 0; i < 20; i++) { const m = /通知(显示了|没显示出来|（测试运行，没交给系统）)[^\n]*/.exec(readFileSync(join(home, 'logs/desktop.log'), 'utf8')); if (m) return m[0]; await sleep(250) } return '（没有消息）' })()
// OPENFISH_DESKTOP_SESSION=1: run in the signed-in user's session (win-lan.mjs --desktop), where the tray icon must show
if (process.env.OPENFISH_DESKTOP_SESSION === '1') {
  check(tray?.bounds?.width > 0, '托盘图标在任务栏上 ' + JSON.stringify(tray?.bounds))
  const scale = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor)
  screenRect(join(shots, 'tray-icon.png'), tray?.bounds, scale)
} else console.log(`  托盘图标位置 ${JSON.stringify(tray?.bounds)}（没有桌面时只记下来，不算检查）`)
check(shown.startsWith('通知（测试运行'), '通知只写进日志，没交给系统（测试运行不能碰本机 OpenFish 的开始菜单快捷方式）：' + shown)
if (!badge) {
  console.log(JSON.stringify((await fetch(`http://localhost:${PORT}/api/messages?limit=6`).then((r) => r.json())).map((m) => [m.role, m.text])))
  console.log('pets', JSON.stringify((await fetch(`http://localhost:${PORT}/api/pets`).then((r) => r.json())).map((p) => [p.id, p.unread, p.muted])))
  console.log('hidden', await page.evaluate(() => [document.hidden, document.visibilityState]))
}

// ---- 3. quit: no process left
const ps1 = await pids(app)
await app.evaluate(({ app }) => app.quit())
await sleep(4000)
const left = ps1.filter(alive)
check(left.length === 0, '退出后没有残留进程 ' + (left.length ? left.join(',') : ''))

// ---- 4. second start: remembers window size, same data
app = await launch()
page = await mainPage(app)
await sleep(1500)
const b2 = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
// at 125 % or 150 % not every size in points is a whole number of pixels: one point either way is rounding; more is the
// window growing at every start (Windows with the hidden title bar did: 1004 -> 1007 -> 1011)
const sameSize = (b) => Math.abs(b.width - bounds.width) <= 1 && Math.abs(b.height - bounds.height) <= 2
check(sameSize(b2), `第二次启动，窗口大小记住了 ${b2.width}x${b2.height}（第一次 ${bounds.width}x${bounds.height}）`)
const boot2 = await api('/api/boot')
check(boot2.body?.onboarded === true, '第二次启动还是同一条鱼 ' + (boot2.body?.profile?.name ?? JSON.stringify(boot2).slice(0, 200)))
await page.screenshot({ path: join(shots, '3-second-start.png') })

// ---- 5. same data folder already in use -> no second server; answering 「打开那个」 shows the running one
const app2 = await launch({ OPENFISH_SHELL_DATA: shellData + '-b', OPENFISH_SHELL_DIALOG_ANSWER: '0' })
const p2 = await mainPage(app2)
await sleep(1500)
const servers2 = await app2.evaluate(({ app }) => app.getAppMetrics().filter((m) => m.type === 'Utility' && m.name === 'OpenFish 服务').length)
check(servers2 === 0 && p2.url().startsWith(url1.replace(/\/$/, '')), `同一份数据第二个实例：没有启动第二个服务，打开了正在运行的那个 ${p2.url()}`)
const ps3 = await pids(app2)
await app2.evaluate(({ app }) => app.quit())
await sleep(2500)
check(ps3.filter(alive).length === 0, '第二个实例退出干净')
const servers1 = await app.evaluate(({ app }) => app.getAppMetrics().filter((m) => m.type === 'Utility' && m.name === 'OpenFish 服务').length)
check(servers1 === 1, '第一个实例的服务还在 ' + servers1)

await app.evaluate(({ app }) => app.quit())
await sleep(3000)

// ---- 6. port conflict: something else holds our port -> another port
const blocker = createServer().listen(PORT, '127.0.0.1')
await new Promise((r) => blocker.once('listening', r))
app = await launch()
page = await mainPage(app)
check(!page.url().includes(`:${PORT}/`), '端口被占时换了一个：' + page.url())
const b3 = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
check(sameSize(b3), `第三次启动，窗口还是那么大 ${b3.width}x${b3.height}`)
await sleep(1000)
await page.screenshot({ path: join(shots, '4-port-conflict.png') })
const ps2 = await pids(app)
await app.evaluate(({ app }) => app.quit())
await sleep(4000)
blocker.close()
check(ps2.filter(alive).length === 0, '再次退出后没有残留进程')

await mock.close()
console.log(fails ? `\n${fails} 项没通过` : '\n全部通过', '截图在', shots)
process.exit(fails ? 1 : 0)
