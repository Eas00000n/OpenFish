// OpenFish desktop shell: starts the server in a utility process, shows the web UI in a window,
// keeps her alive in the menu bar / tray, shows system notifications and gives her her own browser window.
import {
  app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, nativeTheme, screen, session, shell, utilityProcess,
  type MenuItemConstructorOptions, type UtilityProcess, type WebContents,
} from 'electron'
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Activity, AppEvent, PetStatus } from '../../src/types.ts'
import { createBrowserDriver, type BrowserDriver } from './browser-driver.ts'
import { SERVER_VERSION } from '../../src/core/version.ts'

const mac = process.platform === 'darwin'
const win32 = process.platform === 'win32'
const OUT = __dirname
const ASSETS = join(OUT, 'assets')
const HOME = process.env.OPENFISH_HOME || join(homedir(), '.openfish')
const BG: Record<string, string> = { light: '#ffffff', dark: '#171717', navy: '#071330' }

app.setName('OpenFish')
if (process.env.OPENFISH_SHELL_DATA) app.setPath('userData', process.env.OPENFISH_SHELL_DATA)

// ---------- small helpers ----------
mkdirSync(join(HOME, 'logs'), { recursive: true })
function log(msg: string, extra?: unknown) {
  let line = `${new Date().toISOString()} [desktop] ${msg}`
  if (extra !== undefined) line += ' ' + (extra instanceof Error ? (extra.stack ?? extra.message) : typeof extra === 'string' ? extra : JSON.stringify(extra))
  try {
    appendFileSync(join(HOME, 'logs', 'desktop.log'), line.replace(/\b(sk-[A-Za-z0-9_-]{6,}|Bearer\s+\S+)/g, '[已隐藏]') + '\n')
  } catch {}
}

interface ShellState {
  bounds?: { x: number; y: number; width: number; height: number }
  maximized?: boolean
  theme?: string // resolved theme the page showed last: light | dark | navy
  themePref?: string | null // the page's own choice; 'system' or null means follow the OS
  proactiveBefore?: string
  trayHintShown?: boolean
}
const stateFile = () => join(app.getPath('userData'), 'shell-state.json')
let state: ShellState = {}
function loadState() {
  try {
    state = JSON.parse(readFileSync(stateFile(), 'utf8'))
  } catch {}
}
let saveTimer: NodeJS.Timeout | undefined
function saveState(now = false) {
  clearTimeout(saveTimer)
  const write = () => {
    try {
      mkdirSync(app.getPath('userData'), { recursive: true })
      writeFileSync(stateFile(), JSON.stringify(state, null, 2))
    } catch (e) {
      log('保存窗口状态失败', e)
    }
  }
  if (now) write()
  else saveTimer = setTimeout(write, 400)
}
const themeNow = () =>
  !state.themePref || state.themePref === 'system' || !state.theme ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : state.theme
const bgNow = () => BG[themeNow()] ?? BG.light

// ---------- single instance ----------
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())
  void app.whenReady().then(boot)
}

let win: BrowserWindow | null = null
let tray: Tray | null = null
let child: UtilityProcess | null = null
let serverUrl = ''
let attached = false // showing another running OpenFish (same data folder) instead of our own server
let quitting = false
let childGone = true
let restarts = 0
let unread = 0
let info: { name: string; status?: PetStatus; proactive?: string; notifications?: boolean; sound?: boolean; workspace?: string } = { name: '大肥鱼' }
let driver: BrowserDriver
const startHidden = process.argv.includes('--hidden') || (mac && app.getLoginItemSettings().wasOpenedAtLogin)

async function boot() {
  loadState()
  log(`启动 ${app.getVersion()}，数据在 ${HOME}`)
  lockDownSessions()
  Menu.setApplicationMenu(buildMenu())
  driver = createBrowserDriver({
    assets: OUT,
    name: () => info.name,
    icon: win32 ? join(ASSETS, 'icon.ico') : undefined,
    log: (m, e) => log(m, e),
    onCommand: (cmd, id) => {
      if (cmd === 'stop') void call('stopActivity', id).catch((e) => log('停下活动失败', e))
      if (cmd === 'resume' && id) void call('resumeActivity', id).catch((e) => log('继续活动失败', e))
    },
  })
  createWindow()
  createTray()
  // Another OpenFish on the same data: open it if it is this version, otherwise ask to close it (an old terminal copy
  // would show the old UI in this window) and try again.
  for (;;) {
    const other = await findOtherInstance(HOME)
    if (!other) break
    const version = other.port ? await serverVersion(other.port) : undefined
    const same = version === SERVER_VERSION
    log(`同一个数据文件夹已经有 OpenFish 在运行（pid ${other.pid ?? '?'}，端口 ${other.port ?? '?'}，版本 ${version ?? '旧'}，这里是 ${SERVER_VERSION}）`)
    const preset = process.env.OPENFISH_SHELL_DIALOG_ANSWER // automated tests answer without a modal box
    if (preset) await sleep(1500)
    const { response } = preset
      ? { response: Number(preset) }
      : await dialog.showMessageBox({
          type: same ? 'info' : 'warning',
          message: same ? '她已经在别的地方醒着了' : '她还在另一个版本的 OpenFish 里',
          detail: same
            ? `同一份数据（${HOME}）已经有一个 OpenFish 在运行，可能是你用终端或者另一个窗口打开的。\n\n同时开两个会把她的记忆搞乱，所以这里不会再启动一个。要直接打开正在运行的那个吗？`
            : `同一份数据（${HOME}）正被${version === undefined ? '一个旧版本的' : '另一个版本的'} OpenFish 用着，多半是以前用终端打开的那个。\n\n` +
              '请先关掉运行它的那个终端窗口（或者在那个窗口里按 Ctrl+C），然后点「重试」。\n她的记忆和聊天都在，不会丢。',
          buttons: same ? ['打开那个', '退出'] : ['重试', '退出'],
          defaultId: 0,
          cancelId: 1,
        })
    if (response !== 0) return app.quit()
    if (same && other.port) {
      attached = true
      serverUrl = `http://localhost:${other.port}`
      void win!.loadURL(serverUrl)
      updateTray()
      return
    }
  }
  startServer()
}

// ---------- server in a utility process ----------
const calls = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
let callSeq = 0
function call<T = unknown>(fn: string, ...args: unknown[]): Promise<T> {
  if (!child || childGone) return Promise.reject(new Error('服务没在运行'))
  return new Promise((ok, no) => {
    const id = ++callSeq
    calls.set(id, { ok, no })
    child!.postMessage({ t: 'call', id, fn, args })
  })
}

function helperPath() {
  const p = app.isPackaged ? join(process.resourcesPath, 'helper', win32 ? 'openfish-screen.exe' : 'openfish-screen') : join(OUT, 'helper', 'openfish-screen')
  return existsSync(p) ? p : undefined
}

function startServer() {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), OPENFISH_HOME: HOME }
  const helper = helperPath()
  if (helper) env.OPENFISH_SCREEN_HELPER = helper
  child = utilityProcess.fork(join(OUT, 'server', 'boot.mjs'), [], { serviceName: 'OpenFish 服务', stdio: 'pipe', env })
  childGone = false
  const pipe = (s: NodeJS.ReadableStream | null) => s?.on('data', (d: Buffer) => log('服务输出：' + d.toString().trim()))
  pipe(child.stdout)
  pipe(child.stderr)
  child.on('message', onChildMessage)
  child.on('exit', (code) => {
    childGone = true
    for (const c of calls.values()) c.no(new Error('服务停了'))
    calls.clear()
    if (quitting) return
    log(`服务意外退出（${code}）`)
    if (restarts++ < 2) {
      setTimeout(startServer, 1000)
    } else showError('她的服务停下来了，重启了几次都没成功。\n可以退出 OpenFish 再打开试试；如果还不行，日志在：\n' + join(HOME, 'logs'))
  })
  child.postMessage({ t: 'start', home: HOME })
}

function onChildMessage(m: any) {
  switch (m.t) {
    case 'ready':
      serverUrl = m.url
      info = { ...info, ...m.info }
      log(`服务启动好了：${serverUrl}`)
      void win?.loadURL(serverUrl)
      updateTray()
      return
    case 'fail':
      log('服务启动失败：' + m.message)
      quitChild()
      return showError(`启动失败：${m.message}\n\n日志在：${join(HOME, 'logs')}`)
    case 'event':
      return onEvent(m.e as AppEvent, m.info)
    case 'screen': {
      const fn = (driver as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[m.m]
      Promise.resolve()
        .then(() => fn.apply(driver, m.a))
        .then(
          (v) => child?.postMessage({ t: 'screen:r', id: m.id, ok: true, v }),
          (e: Error) => child?.postMessage({ t: 'screen:r', id: m.id, ok: false, e: e?.message ?? String(e) }),
        )
      return
    }
    case 'r': {
      const c = calls.get(m.id)
      calls.delete(m.id)
      if (m.ok) c?.ok(m.v)
      else c?.no(new Error(m.e))
      return
    }
  }
}

function quitChild(): Promise<void> {
  const c = child
  if (!c || childGone) return Promise.resolve()
  return new Promise((done) => {
    const t = setTimeout(() => {
      log('服务 8 秒内没停下，强制结束')
      c.kill()
    }, 8000)
    c.once('exit', () => {
      clearTimeout(t)
      done()
    })
    c.postMessage({ t: 'stop' })
  })
}

// ---------- events from the server ----------
let pendingNote: string[] = []
let noteTimer: NodeJS.Timeout | undefined
let lastNote: Notification | null = null
function onEvent(e: AppEvent, newInfo?: typeof info) {
  if (newInfo) info = { ...info, ...newInfo }
  if (e.type === 'status') {
    info.status = e.status
    updateTray()
  } else if (e.type === 'activity') {
    driver.setActivity(e.activity as Activity)
    if (e.activity.state === 'waiting_user') driver.window()?.showInactive()
  } else if (e.type === 'message' && e.message.role === 'pet') {
    const front = win && win.isVisible() && win.isFocused() && !win.isMinimized()
    if (front) return
    unread++
    setBadge()
    const m = e.message
    pendingNote.push(m.text || (m.sticker ? '[表情]' : m.images.length ? '[图片]' : '…'))
    // Several bubbles of one reply become one notification.
    clearTimeout(noteTimer)
    noteTimer = setTimeout(flushNote, 1500)
  }
}
function flushNote() {
  const lines = pendingNote
  pendingNote = []
  if (!lines.length || info.notifications === false || !Notification.isSupported()) return
  lastNote?.close()
  const n = new Notification({ title: info.name, body: lines.join('\n').slice(0, 300), silent: info.sound === false })
  n.on('click', () => showWindow())
  n.show()
  lastNote = n
}
function setBadge() {
  if (win32) win?.flashFrame(unread > 0)
  else app.setBadgeCount(unread)
}

// ---------- window ----------
function createWindow() {
  const s = validBounds(state.bounds)
  win = new BrowserWindow({
    ...(s ?? { width: 1120, height: 780 }),
    minWidth: 360, minHeight: 520, show: false, title: 'OpenFish', backgroundColor: bgNow(),
    titleBarStyle: mac ? 'hiddenInset' : 'default', trafficLightPosition: mac ? { x: 14, y: 12 } : undefined,
    autoHideMenuBar: !mac, icon: win32 ? join(ASSETS, 'icon.ico') : mac ? undefined : join(ASSETS, 'icon.png'),
    webPreferences: {
      preload: join(OUT, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, spellcheck: false, navigateOnDragDrop: false,
    },
  })
  if (state.maximized) win.maximize()
  void win.loadFile(join(OUT, 'loading.html'), { query: { theme: themeNow() } })
  win.once('ready-to-show', () => {
    if (startHidden) return
    if (process.env.OPENFISH_SHELL_NOFOCUS) win?.showInactive() // for automated tests on someone's working Mac
    else win?.show()
  })
  lockDownContents(win.webContents)
  const remember = () => {
    if (!win || win.isMinimized() || win.isFullScreen()) return
    state.maximized = win.isMaximized()
    if (!state.maximized) state.bounds = win.getBounds()
    saveState()
  }
  win.on('resize', remember)
  win.on('move', remember)
  win.on('focus', () => {
    unread = 0
    setBadge()
  })
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault() // she stays alive in the tray and can write first
    if (win?.isFullScreen()) {
      win.once('leave-full-screen', () => win?.hide())
      win.setFullScreen(false)
    } else win?.hide()
    if (!state.trayHintShown && Notification.isSupported()) {
      state.trayHintShown = true
      saveState()
      new Notification({
        title: `${info.name}还在`,
        body: mac ? '窗口关了她也醒着，会主动找你。点屏幕右上角的小鲸鱼可以打开或退出。' : '窗口关了她也醒着，会主动找你。点右下角托盘里的小鲸鱼可以打开或退出。',
        silent: true,
      }).show()
    }
  })
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow()
  if (win!.isMinimized()) win!.restore()
  win!.show()
  win!.focus()
  unread = 0
  setBadge()
}

function validBounds(b?: ShellState['bounds']) {
  if (!b || b.width < 360 || b.height < 400) return undefined
  const d = screen.getDisplayMatching(b).workArea
  const visible = b.x < d.x + d.width - 80 && b.x + b.width > d.x + 80 && b.y >= d.y - 10 && b.y < d.y + d.height - 80
  return visible ? b : { width: Math.min(b.width, d.width), height: Math.min(b.height, d.height) }
}

function showError(text: string) {
  if (!win) return
  void win.loadFile(join(OUT, 'loading.html'), { query: { theme: themeNow(), error: text } })
  if (!startHidden || !win.isVisible()) win.show()
}

// ---------- security ----------
const isOurPage = (url: string) => {
  try {
    const u = new URL(url)
    if (u.protocol === 'file:') return u.pathname.endsWith('/loading.html')
    return !!serverUrl && u.origin === new URL(serverUrl).origin
  } catch {
    return false
  }
}
function openOutside(url: string) {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
}

function lockDownContents(wc: WebContents) {
  wc.on('will-navigate', (e) => {
    if (isOurPage(e.url)) return
    e.preventDefault()
    openOutside(e.url)
  })
  wc.on('will-redirect', (e) => {
    if (!isOurPage(e.url)) e.preventDefault()
  })
  wc.setWindowOpenHandler(({ url }) => {
    openOutside(url)
    return { action: 'deny' }
  })
  wc.on('will-attach-webview', (e) => e.preventDefault())
  wc.on('context-menu', (_e, p) => {
    const items: MenuItemConstructorOptions[] = []
    if (p.isEditable) {
      items.push(
        { label: '剪切', role: 'cut', enabled: p.editFlags.canCut },
        { label: '复制', role: 'copy', enabled: p.editFlags.canCopy },
        { label: '粘贴', role: 'paste', enabled: p.editFlags.canPaste },
        { type: 'separator' },
        { label: '全选', role: 'selectAll' },
      )
    } else if (p.selectionText.trim()) items.push({ label: '复制', role: 'copy' })
    if (p.linkURL && /^https?:/i.test(p.linkURL) && !isOurPage(p.linkURL)) items.push({ label: '在浏览器里打开链接', click: () => openOutside(p.linkURL) })
    if (items.length) Menu.buildFromTemplate(items).popup()
  })
  wc.on('render-process-gone', (_e, d) => {
    log(`界面进程崩了：${d.reason}`)
    if (d.reason !== 'clean-exit' && serverUrl) setTimeout(() => win && !win.isDestroyed() && win.loadURL(serverUrl), 500)
  })
}

function lockDownSessions() {
  // The chat page needs nothing special; notifications come from the system (below), not from the page.
  const allowed = new Set(['clipboard-sanitized-write', 'fullscreen'])
  const s = session.defaultSession
  s.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)))
  s.setPermissionCheckHandler((_wc, perm) => allowed.has(perm))
  s.on('will-download', (e) => e.preventDefault())
  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', (ev) => ev.preventDefault())
  })
}

// ---------- bridge for the web UI ----------
function fromUs(e: { sender: WebContents; senderFrame?: Electron.WebFrameMain | null }) {
  return !!win && e.sender === win.webContents && isOurPage(e.senderFrame?.url ?? '')
}
ipcMain.on('shell:info', (e) => {
  e.returnValue = { version: app.getVersion() }
})
ipcMain.on('shell:theme', (e, theme: string, pref: string | null) => {
  if (!fromUs(e) || !BG[theme]) return
  state.theme = theme
  state.themePref = pref
  win?.setBackgroundColor(BG[theme])
  saveState()
})
ipcMain.handle('shell:login:get', (e) => fromUs(e) && app.getLoginItemSettings().openAtLogin)
ipcMain.handle('shell:login:set', (e, on: boolean) => {
  if (!fromUs(e)) return false
  setOpenAtLogin(on)
  return app.getLoginItemSettings().openAtLogin
})
ipcMain.handle('shell:privacy', async (e, kind: string) => {
  if (!fromUs(e)) return false
  if (mac) {
    const pane = kind === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture'
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
    return true
  }
  return false
})
ipcMain.handle('shell:workspace', async (e) => {
  if (!fromUs(e)) return false
  const dir = info.workspace || join(homedir(), 'OpenFish-files')
  mkdirSync(dir, { recursive: true })
  return (await shell.openPath(dir)) === ''
})
ipcMain.handle('shell:external', (e, url: string) => {
  if (!fromUs(e) || !/^https?:\/\//i.test(url)) return false
  openOutside(url)
  return true
})
ipcMain.handle('shell:her-browser', (e) => {
  const w = driver.window()
  if (!fromUs(e) || !w) return false
  w.show()
  return true
})

function setOpenAtLogin(on: boolean) {
  app.setLoginItemSettings({ openAtLogin: !!on, args: win32 ? ['--hidden'] : undefined })
  updateTray()
  Menu.setApplicationMenu(buildMenu())
}

// ---------- tray and menus ----------
function createTray() {
  const img = mac ? nativeImage.createFromPath(join(ASSETS, 'trayTemplate.png')) : nativeImage.createFromPath(join(ASSETS, win32 ? 'icon.ico' : 'tray.png'))
  if (mac) img.setTemplateImage(true)
  tray = new Tray(img)
  if (!mac) tray.on('click', () => showWindow())
  updateTray()
}

function statusLine() {
  if (attached) return '在另一个 OpenFish 里运行'
  if (!serverUrl) return '正在醒来……'
  const s = info.status
  if (!s) return '在'
  const t = `${s.moodEmoji ?? ''} ${s.busyWith || s.text}`.trim()
  return t.length > 26 ? t.slice(0, 25) + '…' : t
}

function updateTray() {
  if (!tray) return
  const paused = info.proactive === 'off'
  const items: MenuItemConstructorOptions[] = [
    { label: `打开${info.name}`, click: () => showWindow() },
    { label: statusLine(), enabled: false },
    { type: 'separator' },
    {
      label: '暂停她主动找你', type: 'checkbox', checked: paused, enabled: !attached && !!serverUrl,
      click: () => void toggleProactive(!paused),
    },
    { label: '开机时自动打开', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => setOpenAtLogin(i.checked) },
    { type: 'separator' },
    { label: '退出 OpenFish', click: () => app.quit() },
  ]
  tray.setContextMenu(Menu.buildFromTemplate(items))
  tray.setToolTip(`${info.name}：${statusLine()}`)
}

async function toggleProactive(off: boolean) {
  try {
    if (off && info.proactive && info.proactive !== 'off') state.proactiveBefore = info.proactive
    const next = await call<typeof info>('setProactive', off, state.proactiveBefore)
    info = { ...info, ...next }
    saveState()
  } catch (e) {
    log('切换主动消息失败', e)
  }
  updateTray()
}

function buildMenu() {
  const name = 'OpenFish'
  const template: MenuItemConstructorOptions[] = []
  if (mac) {
    template.push({
      label: name,
      submenu: [
        { label: `关于 ${name}`, role: 'about' },
        { type: 'separator' },
        { label: '开机时自动打开', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => setOpenAtLogin(i.checked) },
        { type: 'separator' },
        { label: `隐藏 ${name}`, role: 'hide' },
        { label: '隐藏其他', role: 'hideOthers' },
        { label: '全部显示', role: 'unhide' },
        { type: 'separator' },
        { label: `退出 ${name}`, accelerator: 'Cmd+Q', click: () => app.quit() },
      ],
    })
  } else {
    template.push({
      label: '文件',
      submenu: [
        { label: '开机时自动打开', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => setOpenAtLogin(i.checked) },
        { type: 'separator' },
        { label: '关闭窗口', accelerator: 'Ctrl+W', click: () => win?.close() },
        { label: '退出', accelerator: 'Ctrl+Q', click: () => app.quit() },
      ],
    })
  }
  template.push(
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '粘贴并匹配样式', role: 'pasteAndMatchStyle' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '显示',
      submenu: [
        { label: '重新载入', role: 'reload' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
        ...(app.isPackaged && !process.env.OPENFISH_DEVTOOLS ? [] : [{ label: '开发者工具', role: 'toggleDevTools' } as MenuItemConstructorOptions]),
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        ...(mac ? [{ label: '缩放', role: 'zoom' } as MenuItemConstructorOptions] : []),
        { label: '关闭窗口', accelerator: mac ? 'Cmd+W' : undefined, click: () => win?.close(), visible: mac },
        { type: 'separator' },
        { label: `${info.name}的聊天窗口`, accelerator: mac ? 'Cmd+1' : 'Ctrl+1', click: () => showWindow() },
        { label: `${info.name}的浏览器`, click: () => driver.window()?.show() },
        ...(mac ? [{ type: 'separator' } as MenuItemConstructorOptions, { label: '前置全部窗口', role: 'front' } as MenuItemConstructorOptions] : []),
      ],
    },
    {
      label: '帮助',
      role: 'help',
      submenu: [
        { label: '打开数据文件夹', click: () => void shell.openPath(HOME) },
        { label: '打开日志文件夹', click: () => void shell.openPath(join(HOME, 'logs')) },
        { label: '在浏览器里打开', enabled: true, click: () => serverUrl && void shell.openExternal(serverUrl) },
      ],
    },
  )
  return Menu.buildFromTemplate(template)
}

// ---------- another OpenFish on the same data? ----------
function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((ok) => execFile(cmd, args, { timeout: 4000 }, (_e, out) => ok(String(out ?? ''))))
}
async function serverVersion(port: number): Promise<number | undefined> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/boot`, { signal: AbortSignal.timeout(2000) })
    const v = r.ok ? ((await r.json()) as { version?: unknown }).version : undefined
    return typeof v === 'number' ? v : undefined
  } catch {
    return undefined
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function findOtherInstance(home: string): Promise<{ pid?: number; port?: number } | null> {
  const db = join(home, 'openfish.db')
  if (!existsSync(db)) return null
  if (!win32) {
    const lsof = existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof'
    const pids = (await run(lsof, ['-t', '--', db])).split(/\s+/).map(Number).filter((p) => p && p !== process.pid)
    if (!pids.length) return null
    for (const pid of pids) {
      const out = await run(lsof, ['-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-n', '-P', '-Fn'])
      const m = out.match(/^n.*:(\d+)$/m)
      if (m) return { pid, port: Number(m[1]) }
    }
    return { pid: pids[0] }
  }
  // Windows: no lsof. SQLite keeps a -shm file while the database is open; if it exists, ask the configured port.
  if (!existsSync(db + '-shm')) return null
  let port = 5210
  try {
    port = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).server?.port ?? port
  } catch {}
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/boot`, { signal: AbortSignal.timeout(1500) })
    if (r.ok && 'onboarded' in ((await r.json()) as object)) return { port }
  } catch {}
  return null
}

// ---------- lifecycle ----------
app.on('activate', () => showWindow())
app.on('window-all-closed', () => {
  // stay in the tray
})
app.on('before-quit', (e) => {
  if (quitting && childGone) return
  e.preventDefault()
  if (quitting) return
  quitting = true
  log('退出')
  saveState(true)
  // Whatever hangs below, the app is gone within 12 s.
  setTimeout(() => {
    log('退出超时，强制结束')
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000)
    app.exit(0)
  }, 12_000)
  void (async () => {
    await driver?.close().catch(() => {})
    await quitChild()
    log('服务已停')
    tray?.destroy()
    app.exit(0)
  })()
})
