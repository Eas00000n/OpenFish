// Who this copy of the shell is, settled before anything else in the app runs (main.ts imports this first).
//
// A real OpenFish uses the name OpenFish, the Windows app id app.openfish.desktop and %APPDATA%\OpenFish (or
// ~/Library/Application Support/OpenFish): the Start menu shortcut, the taskbar, notifications, "open at login" and the
// single-instance lock all hang on those. A test run must never share them with an OpenFish installed on the same
// computer. On Windows, Electron's notification code rewrites the Start menu shortcut named after the exe's product name
// so that it points at whatever exe shows a notification: one notification from a test build used to turn the owner's
// OpenFish shortcut into one for the test build (Electron 45, shell/browser/notifications/win/windows_toast_activator.cc).
//
// A test run is one started by the tests (OPENFISH_SHELL_DATA set), or any build whose product name is not OpenFish (the
// separately named installer test build). A test run gets its own app id, user data, session data, logs and crash folders
// (so also its own single-instance lock), shows no system notifications (they are written to the log instead)
// and never changes "open at login". A renamed test build started any other way (a double-click on its shortcut, a click
// on a notification) has no data folder of its own: it stops at once rather than open someone's real data. The name stays
// OpenFish (menus, window titles and the pictures the tests take look like the real thing).
//
// For regular (non-test) users relocating data off the system drive:
// - OPENFISH_HOME (or a portable pointer file `openfish-home.txt` / `data-dir.txt` next to the exe or in resources)
//   sets the pet data folder; when customized and OPENFISH_SHELL_DATA is not set, desktop shell data is automatically
//   co-located in `<HOME>/shell-data` (or OPENFISH_USER_DATA if explicitly set) WITHOUT enabling testRun.
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

if (process.platform !== 'win32') process.umask(0o077)

const builtAs = app.getName() // productName from package.json, before setName
const testBuild = app.isPackaged && builtAs !== 'OpenFish'
const shellData = process.env.OPENFISH_SHELL_DATA?.trim() || ''

export const testRun = !!shellData || testBuild
export const APP_ID = testRun ? 'app.openfish.test' : 'app.openfish.desktop'

if (testBuild && !(shellData && process.env.OPENFISH_HOME)) {
  process.stderr.write(`${builtAs} 是测试用的版本，只能由测试脚本带着自己的 OPENFISH_HOME 和 OPENFISH_SHELL_DATA 启动\n`) // i18n-ok: stderr
  process.exit(3) // at once: nothing below may run (it would open ~/.openfish)
}

function expandPath(raw: string, baseDir?: string): string {
  const s = raw.replace(/^\uFEFF/, '').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
  if (s === '~') return homedir()
  if (/^~[/\\]/.test(s)) return join(homedir(), s.slice(2))
  return baseDir && !isAbsolute(s) ? resolve(baseDir, s) : resolve(s)
}

function readHomePointer(): string | undefined {
  if (!app.isPackaged) return undefined
  const dirs = [...new Set([dirname(app.getPath('exe')), process.resourcesPath].filter(Boolean))]
  for (const dir of dirs) {
    for (const file of ['openfish-home.txt', 'data-dir.txt']) {
      const full = join(dir, file)
      if (!existsSync(full)) continue
      try {
        const lines = readFileSync(full, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)
        const line = lines.map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
        if (line) return expandPath(line, dir)
      } catch {}
    }
  }
  return undefined
}

const DEFAULT_HOME = join(homedir(), '.openfish')
const envHome = process.env.OPENFISH_HOME?.trim()
const pointerHome = !envHome && !testBuild ? readHomePointer() : undefined

export const HOME = envHome ? expandPath(envHome) : (pointerHome ?? DEFAULT_HOME)
export const customHome = resolve(HOME).toLowerCase() !== resolve(DEFAULT_HOME).toLowerCase()
export const DEFAULT_WORKSPACE = process.env.OPENFISH_WORKSPACE?.trim()
  ? expandPath(process.env.OPENFISH_WORKSPACE)
  : customHome && dirname(HOME) !== HOME
    ? join(dirname(HOME), 'OpenFish-files')
    : join(homedir(), 'OpenFish-files')

const envUserData = process.env.OPENFISH_USER_DATA?.trim()
const userDataDir = shellData || (envUserData ? expandPath(envUserData) : customHome ? join(HOME, 'shell-data') : '')

app.setName('OpenFish')
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)
if (userDataDir) {
  for (const d of ['logs', 'Crashpad']) mkdirSync(join(userDataDir, d), { recursive: true, mode: 0o700 }) // setPath wants folders that exist
  app.setPath('userData', userDataDir)
  app.setPath('sessionData', userDataDir)
  app.setPath('logs', join(userDataDir, 'logs'))
  app.setPath('crashDumps', join(userDataDir, 'Crashpad'))
}

export const USER_DATA = userDataDir || app.getPath('userData')
