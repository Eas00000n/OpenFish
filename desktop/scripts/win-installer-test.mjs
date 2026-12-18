// Windows only: proves what the installer does (install into a folder of your choice, upgrade from the old one-click
// installer, uninstall) with a SEPARATE TEST BUILD, never with OpenFish itself. The test build has its own appId (so its
// own GUID, registry keys and uninstall entry), product name, program name (OpenFishTest.exe) and shortcuts
// (OpenFishTest.lnk), so its installer's "is it running" check, its uninstaller and its shortcuts can never meet an
// OpenFish that is really installed on this PC. Its installers are never shipped (desktop/release-installtest/).
// Everything it installs goes into folders under --out, and is uninstalled again; the installed OpenFish's uninstall
// entry, registry key, shortcuts and folder are listed before and after (names, versions and times only) and must be
// the same. The test build is only ever started with its own data folder and the mock model.
//
//   node scripts/win-installer-test.mjs --out <folder> [--ui]
//     without --ui (any session, e.g. SSH): builds the two test installers, then
//       A. fresh install, silent, into a folder with a space and Chinese in its name; the packaged checks run from there
//       B. old one-click installer (as 0.3.0 and before) -> new installer, silent: same folder, one copy, one entry
//       C. install on another drive letter (a subst drive inside --out)
//     --ui (the signed-in user's desktop, as that user without admin rights: win-lan.mjs --desktop installer-ui):
//       opens the new test installer's folder page, tries Program Files, Windows, a missing drive and a normal folder
//       (Install must be grey for the first three), installs through the pages into the normal folder, and closes the
//       installer on its last page without starting the program; then uninstalls. Pictures of the pages in SHOTS_DIR.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appPids, importPath, screenShot, sleep } from '../test/platform.mjs'

if (process.platform !== 'win32') throw new Error('只在 Windows 上跑')
const desktop = dirname(dirname(fileURLToPath(import.meta.url)))
const argv = process.argv.slice(2)
const opt = (n) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : undefined }
const out = resolve(opt('out') ?? join(desktop, 'release-installtest', 'run'))
const ui = argv.includes('--ui')
const shots = process.env.SHOTS_DIR || join(out, 'shots')
mkdirSync(out, { recursive: true })
mkdirSync(shots, { recursive: true })
const logFile = join(out, ui ? 'installer-ui-test.log' : 'installer-test.log')
let fails = 0
const say = (s) => { console.log(s); appendFileSync(logFile, s + '\n') }
const check = (ok, what) => { say(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++; return ok }

// ---- the test build's identity: nothing here may be OpenFish's own
const NAME = 'OpenFishTest'
const ID = {
  appId: 'app.openfish.installtest', productName: NAME, packageName: 'openfishtest-desktop', exe: `${NAME}.exe`,
  // the uninstall entry and Software\<GUID> key: electron-builder's GUID is a UUID v5 of the appId
}
const builds = join(desktop, 'release-installtest')
const newSetup = join(builds, 'new', `${NAME}-0.3.1-setup.exe`)
const oldSetup = join(builds, 'old', `${NAME}-0.3.0-setup.exe`)
const mustBeTest = (p) => { if (!/OpenFishTest/.test(p) || /\\OpenFish\.exe$/i.test(p)) throw new Error('不是测试版：' + p); return p }

const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + script], { encoding: 'utf8', windowsHide: true, timeout: 120_000 })
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`

/** OpenFish things on this PC: uninstall entries, Software\<GUID> keys (electron-builder keeps the program folder there as
 * InstallLocation, not in the uninstall entry), shortcuts, program folders (times only). */
function snapshot() {
  const json = ps(`$ErrorActionPreference = 'SilentlyContinue'
$u = foreach ($root in 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall') {
  Get-ChildItem $root | ForEach-Object { $p = Get-ItemProperty $_.PSPath; if ($p.DisplayName -like '*OpenFish*') { [pscustomobject]@{ key = $_.Name; name = $p.DisplayName; version = $p.DisplayVersion; location = $p.InstallLocation; uninstall = $p.UninstallString } } }
}
$g = Get-ChildItem 'HKCU:\\Software' | ForEach-Object { $p = Get-ItemProperty $_.PSPath; if ($p.ShortcutName -like '*OpenFish*' -or $p.InstallLocation -like '*OpenFish*') { [pscustomobject]@{ key = $_.Name; location = $p.InstallLocation; shortcut = $p.ShortcutName } } }
$sh = New-Object -ComObject WScript.Shell
$l = foreach ($d in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'), [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms')) { Get-ChildItem -LiteralPath $d -Recurse -Filter *.lnk | Where-Object { $_.Name -like '*OpenFish*' } | ForEach-Object { [pscustomobject]@{ path = $_.FullName; size = $_.Length; time = $_.LastWriteTimeUtc.ToString('o'); target = $sh.CreateShortcut($_.FullName).TargetPath } } }
$f = foreach ($x in @($u) + @($g)) { if ($x.location -and (Test-Path -LiteralPath $x.location)) { [pscustomobject]@{ folder = $x.location; time = (Get-Item -LiteralPath $x.location).LastWriteTimeUtc.ToString('o') } } }
$d = foreach ($x in "$env:LOCALAPPDATA\\Programs\\${NAME}", "$env:LOCALAPPDATA\\Programs\\${ID.packageName}", "$env:APPDATA\\${NAME}") { if (Test-Path -LiteralPath $x) { $x } }
[pscustomobject]@{ uninstall = @($u); keys = @($g); links = @($l); folders = @($f); defaults = @($d); openfish = @(Get-Process -Name OpenFish).Count } | ConvertTo-Json -Depth 4 -Compress`)
  return JSON.parse(json)
}
const isTest = (x) => JSON.stringify(x).includes(NAME) || JSON.stringify(x).includes(ID.packageName)
const theirs = (s) => ({ uninstall: s.uninstall.filter((x) => !isTest(x)), keys: s.keys.filter((x) => !isTest(x)), links: s.links.filter((x) => !isTest(x)), folders: s.folders.filter((x) => !isTest(x)) })
const ours = (s) => ({ uninstall: s.uninstall.filter(isTest), keys: s.keys.filter(isTest), links: s.links.filter(isTest), folders: s.folders.filter(isTest), defaults: s.defaults })

// ---- installing and uninstalling the test build
function install(setup, dir) {
  mustBeTest(setup)
  if (/\s/.test(setup)) throw new Error('安装包路径里不能有空格：' + setup)
  // NSIS wants /D= last and without quotes, even with spaces in it: no quoting by Node. No desktop shortcut: nothing of
  // the test build may show up on the desktop of the person whose PC this is (the Start menu one is checked instead)
  const args = ['/S', '--no-desktop-shortcut', ...(dir ? [`/D=${dir}`] : [])]
  const t = Date.now()
  const r = spawnSync(setup, args, { windowsVerbatimArguments: true, timeout: 300_000, windowsHide: true })
  say(`  安装 ${setup.split('\\').pop()} ${args.join(' ')}：退出码 ${r.status}，${Math.round((Date.now() - t) / 1000)} 秒`)
  return r.status === 0
}
async function uninstall(what) {
  const o0 = ours(snapshot())
  const entry = o0.uninstall[0]
  if (!entry) return check(false, `${what}：没有测试版的卸载项可卸`)
  const location = o0.keys[0]?.location ?? ''
  const m = entry.uninstall.match(/^"([^"]+)"/) ?? entry.uninstall.match(/^(\S+\.exe)/i)
  const exe = mustBeTest(m[1])
  // the uninstaller copies itself to TEMP and returns at once: wait until its entry, keys, shortcuts and folder are gone
  spawnSync(exe, ['/S'], { windowsVerbatimArguments: true, timeout: 120_000, windowsHide: true })
  let s = null
  for (let i = 0; i < 120; i++) {
    await sleep(1000)
    s = ours(snapshot())
    if (!s.uninstall.length && !s.keys.length && !s.links.length && !existsSync(join(location, ID.exe))) break
  }
  check(!s.uninstall.length && !s.keys.length && !s.links.length, `${what}：卸载以后卸载项、注册表、快捷方式都没了 ${JSON.stringify(s)}`)
  check(!!location && !existsSync(join(location, ID.exe)), `${what}：程序文件删掉了（${location}）`)
  return true
}
const exeVersion = (exe) => ps(`(Get-Item -LiteralPath ${psq(exe)}).VersionInfo.ProductVersion`).trim()

// ---- starting the installed test build: its own data folder, the mock model, quit again
const { startMock } = await importPath(join(desktop, '../test/mock-llm.ts'))
async function launch(appDir, home, mode) {
  const exe = join(appDir, ID.exe)
  mkdirSync(join(home, 'logs'), { recursive: true })
  const port = 5396
  if (!existsSync(join(home, 'config.json'))) writeFileSync(join(home, 'config.json'), JSON.stringify({ server: { port, lan: false }, ui: { language: 'zh-CN' } }))
  const mock = await startMock({ port: 0, quiet: true })
  const env = { ...process.env, OPENFISH_HOME: home, OPENFISH_SHELL_DATA: home + '-shell', OPENFISH_BASE_URL: mock.url, OPENFISH_API_KEY: 'mock', OPENFISH_SHELL_NOFOCUS: '1', OPENFISH_WORKSPACE: home + '-files' }
  const logOf = () => (existsSync(join(home, 'logs/desktop.log')) ? readFileSync(join(home, 'logs/desktop.log'), 'utf8') : '')
  const mark = logOf().length
  spawn(exe, [], { env, stdio: 'ignore' })
  let url = null
  for (let i = 0; i < 240 && !url; i++) {
    await sleep(250)
    const l = logOf().slice(mark)
    const m = [...l.matchAll(/服务启动好了：(\S+)/g)].at(-1)
    if (m) url = m[1]
  }
  const get = async (p, body) => { try { const r = await fetch(url + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', origin: url }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) } } catch (e) { return { status: 0, body: String(e) } } }
  let ok = check(!!url, `  启动了（${appDir}）${url ?? ''}`)
  if (url) {
    const skills = (await get('/api/skills')).body
    const apps = (await get('/api/channels?pet=main')).body
    ok = check(Array.isArray(skills) && skills.some((x) => (x.name ?? x.id) === 'openfish-help'), '  内置技能在') && ok
    ok = check(Array.isArray(apps) && apps.length === 3, '  三个聊天软件在') && ok
    if (mode === 'hatch') ok = check((await get('/api/onboarding', { answers: { userName: '小明' } })).status === 200, '  孵出她') && ok
    const pets = (await get('/api/pets')).body
    const list = pets?.pets ?? pets
    ok = check(Array.isArray(list) && list.some((p) => p.onboarded), `  她在：${(list ?? []).map((p) => p.profile?.name ?? p.name).join('、')}`) && ok
  }
  spawn(exe, ['--quit'], { env, stdio: 'ignore' })
  for (let i = 0; i < 80 && appPids(appDir).length; i++) await sleep(250)
  ok = check(appPids(appDir).length === 0, '  退出了，没有残留进程') && ok
  await mock.close()
  return ok
}

// ---------------------------------------------------------------------------------------------------------------------
const before = snapshot()
say(`开始前（这台电脑上装的 OpenFish，只看名字、版本和时间）：${JSON.stringify(theirs(before))}`)
check(!ours(before).uninstall.length && !ours(before).links.length && !ours(before).defaults.length, '开始前没有测试版的残留 ' + JSON.stringify(ours(before)))

if (!ui) {
  // ---- the two test installers, from the same desktop/out as the real one; electron-builder's NSIS script is kept
  if (!existsSync(join(desktop, 'out', 'main.cjs'))) execFileSync('node', ['scripts/build.mjs', '--web'], { cwd: desktop, stdio: 'inherit' })
  rmSync(builds, { recursive: true, force: true })
  const eb = (dir, extra, debug) => {
    const r = spawnSync(process.execPath, [join(desktop, 'node_modules', 'electron-builder', 'cli.js'), '--win', '--x64', '--publish', 'never',
      `-c.appId=${ID.appId}`, `-c.productName=${NAME}`, `-c.extraMetadata.name=${ID.packageName}`, `-c.extraMetadata.productName=${NAME}`,
      `-c.nsis.shortcutName=${NAME}`, `-c.nsis.uninstallDisplayName=${NAME}`, `-c.directories.output=${join(builds, dir)}`,
      `-c.nsis.artifactName=${NAME}-\${version}-setup.\${ext}`, ...extra], { cwd: desktop, env: { ...process.env, ...(debug ? { DEBUG: 'electron-builder' } : {}) }, encoding: 'utf8', maxBuffer: 64 << 20 })
    writeFileSync(join(out, `build-${dir}.log`), (r.stdout ?? '') + (r.stderr ?? ''))
    return r.status === 0
  }
  check(eb('new', [], true) && existsSync(newSetup), '测试版的新安装包（带选文件夹的向导，0.3.1）打好了')
  check(eb('old', ['-c.nsis.oneClick=true', '-c.nsis.allowToChangeInstallationDirectory=false', '-c.extraMetadata.version=0.3.0'], false) && existsSync(oldSetup), '测试版的旧安装包（一键安装，当作 0.3.0）打好了')
  for (const f of ['builder-debug.yml']) if (existsSync(join(builds, 'new', f))) writeFileSync(join(out, 'nsis-script-new.yml'), readFileSync(join(builds, 'new', f)))

  // ---- A. fresh install, folder with a space and Chinese in it
  say('\nA. 新装到带空格和中文的文件夹')
  const dirA = join(out, '装在这里 测试', NAME)
  if (install(newSetup, dirA)) {
    const s = snapshot()
    const o = ours(s)
    check(existsSync(join(dirA, ID.exe)), '程序装在选的文件夹里：' + dirA)
    check(o.uninstall.length === 1 && o.uninstall[0].version === '0.3.1' && o.keys.length === 1 && o.keys[0].location === dirA, '一个卸载项，记下的位置对：' + JSON.stringify([o.uninstall, o.keys]))
    check(o.links.length === 1 && o.links.every((l) => l.target === join(dirA, ID.exe)), '开始菜单的快捷方式指向它（测试时不放桌面快捷方式）：' + o.links.map((l) => l.path).join(' | '))
    check(!s.defaults.length, '没有在默认位置再装一份：' + JSON.stringify(s.defaults))
    const smoke = spawnSync(process.execPath, ['test/smoke-packaged.mjs', dirA], { cwd: desktop, env: { ...process.env, OPENFISH_APP_EXE: ID.exe, E2E_DIR: join(out, 'smoke 装好的'), E2E_PORT: '5397', SHOTS_DIR: shots }, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 900_000 })
    writeFileSync(join(out, 'smoke-installed.log'), (smoke.stdout ?? '') + (smoke.stderr ?? ''))
    check(smoke.status === 0, `装好的程序（中文和空格的路径）通过了打包检查（smoke-installed.log，${(smoke.stdout ?? '').split('\n').filter((l) => l.startsWith('✓')).length} 项通过）`)
    await uninstall('A')
  } else check(false, 'A：安装失败')

  // ---- B. upgrade from the old one-click installer
  say('\nB. 旧的一键安装 -> 新安装包（不给路径，就像双击以后直接点安装）')
  const dirB = join(out, '旧版 一键安装', ID.packageName)
  const homeB = join(out, 'B 的数据')
  if (install(oldSetup, dirB)) {
    const o = ours(snapshot())
    check(o.uninstall.length === 1 && o.uninstall[0].version === '0.3.0' && o.keys[0]?.location === dirB, '旧版装好了：' + JSON.stringify([o.uninstall, o.keys]))
    await launch(dirB, homeB, 'hatch')
    const linksBefore = o.links.map((l) => l.path).sort()
    if (install(newSetup, null)) {
      const s = snapshot()
      const n = ours(s)
      check(n.uninstall.length === 1 && n.uninstall[0].version === '0.3.1', '升级以后只有一个卸载项，版本 0.3.1：' + JSON.stringify(n.uninstall))
      check(n.keys[0]?.location === dirB, '还是原来的文件夹：' + n.keys[0]?.location)
      check(existsSync(join(dirB, ID.exe)) && exeVersion(join(dirB, ID.exe)).startsWith('0.3.1'), '原来文件夹里的程序换成了 0.3.1')
      check(!s.defaults.length && !existsSync(join(dirB, NAME)), '没有第二份：默认位置和旧文件夹下面都没有新的 ' + JSON.stringify(s.defaults))
      check(JSON.stringify(n.links.map((l) => l.path).sort()) === JSON.stringify(linksBefore) && n.links.every((l) => l.target === join(dirB, ID.exe)), '快捷方式还是那几个，指向原来的文件夹：' + n.links.map((l) => l.path).join(' | '))
      check(n.keys.length === 1, 'Software\\<GUID> 只有一个：' + JSON.stringify(n.keys))
      await launch(dirB, homeB, 'verify')
    } else check(false, 'B：新安装包升级失败')
    await uninstall('B')
    check(existsSync(join(homeB, 'hub.db')), '卸载以后她的数据还在：' + homeB)
  } else check(false, 'B：旧版安装失败')

  // ---- C. another drive letter (subst: a drive letter for a folder inside --out, removed again)
  say('\nC. 另一个盘符')
  const used = ps(`(Get-PSDrive -PSProvider FileSystem).Name -join ','`).trim().split(',')
  const letter = ['T', 'U', 'V', 'W', 'R', 'S'].find((l) => !used.includes(l))
  const target = join(out, '盘')
  mkdirSync(target, { recursive: true })
  if (letter && spawnSync('subst', [`${letter}:`, target], { windowsHide: true }).status === 0) {
    try {
      const dirC = `${letter}:\\软件\\${NAME}`
      if (install(newSetup, dirC)) {
        check(existsSync(join(dirC, ID.exe)), `装在 ${letter}: 盘：${dirC}`)
        await launch(dirC, join(out, 'C 的数据'), 'hatch')
        await uninstall('C')
      } else check(false, 'C：安装失败')
    } finally {
      spawnSync('subst', [`${letter}:`, '/D'], { windowsHide: true })
    }
  } else check(false, '没法临时借一个盘符')
} else {
  // ---- the pages, in the signed-in user's desktop, as that user without admin rights
  if (!existsSync(newSetup)) throw new Error('先跑一遍不带 --ui 的（它打测试版的安装包）')
  const UI = `Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class OfUi {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, string l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
  public static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static string Txt(IntPtr h) { var s = new StringBuilder(2048); GetWindowText(h, s, 2048); return s.ToString(); }
  public static IntPtr Top(uint pid) { IntPtr r = IntPtr.Zero; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h) && Cls(h) == "#32770") { r = h; return false; } return true; }, IntPtr.Zero); return r; }
  public static List<IntPtr> Kids(IntPtr top) { var r = new List<IntPtr>(); EnumChildWindows(top, (h, l) => { if (IsWindowVisible(h)) r.Add(h); return true; }, IntPtr.Zero); return r; }
}
'@
`
  const uiState = (pid) => JSON.parse(ps(`${UI}
$t = [OfUi]::Top(${pid})
if ($t -eq [IntPtr]::Zero) { '{}' } else {
  $kids = [OfUi]::Kids($t)
  $edit = $kids | Where-Object { [OfUi]::Cls($_) -eq 'Edit' } | Select-Object -First 1
  $next = [OfUi]::GetDlgItem($t, 1)
  [pscustomobject]@{ title = [OfUi]::Txt($t); texts = @($kids | Where-Object { [OfUi]::Cls($_) -eq 'Static' -or [OfUi]::Cls($_) -eq 'Button' } | ForEach-Object { [OfUi]::Txt($_) } | Where-Object { $_ }); folder = $(if ($edit) { [OfUi]::Txt($edit) } else { $null }); next = [OfUi]::Txt($next); nextEnabled = [OfUi]::IsWindowEnabled($next) } | ConvertTo-Json -Compress
}`))
  const setFolder = (pid, path) => ps(`${UI}
$t = [OfUi]::Top(${pid}); $edit = [OfUi]::Kids($t) | Where-Object { [OfUi]::Cls($_) -eq 'Edit' } | Select-Object -First 1
[void][OfUi]::SendMessage($edit, 0x000C, [IntPtr]::Zero, ${psq(path)})`)
  const clickNext = (pid) => ps(`${UI}
$t = [OfUi]::Top(${pid}); [void][OfUi]::PostMessage([OfUi]::GetDlgItem($t, 1), 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)`)

  const p = spawn(newSetup, ['--no-desktop-shortcut'], { stdio: 'ignore' }) // nothing of the test build on that person's desktop
  const pid = p.pid
  try {
    let st = {}
    for (let i = 0; i < 60 && !st.folder; i++) { await sleep(500); st = uiState(pid) }
    await sleep(800)
    st = uiState(pid)
    say(`选文件夹那一页：${JSON.stringify(st)}`)
    check(!!st.folder, '第一页就是选文件夹（没有许可协议、没有「给谁装」）')
    check(/\\Programs\\OpenFishTest$/i.test(st.folder ?? ''), '默认文件夹：' + st.folder)
    check(st.nextEnabled, '默认文件夹可以直接点「' + st.next + '」')
    check(st.texts.some((x) => x.includes('.openfish')), '页面上写着她的数据在 .openfish')
    screenShot(join(shots, 'installer-1-folder.png'))
    const missing = ['Q', 'J', 'K', 'Y'].find((l) => !existsSync(l + ':\\'))
    const tries = [
      ['C:\\Program Files\\OpenFishTest', false, 'installer-2-program-files.png'],
      ['C:\\Windows\\OpenFishTest', false],
      [`${missing}:\\OpenFishTest`, false],
      [join(out, '图形界面 安装', NAME), true, 'installer-3-own-folder.png'],
    ]
    for (const [path, want, pic] of tries) {
      setFolder(pid, path)
      await sleep(700)
      st = uiState(pid)
      check(st.nextEnabled === want, `${path}：「${st.next}」${st.nextEnabled ? '能点' : '是灰的'}`)
      if (pic) screenShot(join(shots, pic))
    }
    clickNext(pid)
    for (let i = 0; i < 240; i++) {
      await sleep(500)
      st = uiState(pid)
      if (st.title && !st.folder && st.nextEnabled && /完成|Finish/.test(st.next ?? '')) break
    }
    say(`最后一页：${JSON.stringify(st)}`)
    screenShot(join(shots, 'installer-4-finish.png'))
    const dirG = join(out, '图形界面 安装', NAME)
    check(/完成|Finish/.test(st.next ?? ''), '装完到了最后一页')
    check(st.texts.some((x) => /运行|Run/.test(x)), '最后一页有「运行 OpenFishTest」')
    check(existsSync(join(dirG, ID.exe)), '装进了选的文件夹：' + dirG)
    const o = ours(snapshot())
    check(o.uninstall.length === 1 && o.keys[0]?.location === dirG, '一个卸载项，记下的位置对：' + JSON.stringify([o.uninstall, o.keys]))
  } finally {
    // closed on the last page without pressing Finish: the test build is never started from here (started without the
    // tests' data folders it would stop at once anyway, desktop/src/identity.ts)
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
  }
  await sleep(1000)
  if (ours(snapshot()).uninstall.length) await uninstall('界面安装')
}

// ---- the installed OpenFish is as it was
const after = snapshot()
const a = theirs(after), b = theirs(before)
say(`结束后（这台电脑上装的 OpenFish）：${JSON.stringify(a)}`)
check(JSON.stringify(a) === JSON.stringify(b), '这台电脑上装的 OpenFish（卸载项、注册表、快捷方式、文件夹时间）和开始前一样')
check(after.openfish === before.openfish, `它的进程数没变（${before.openfish} -> ${after.openfish}）`)
const left = ours(after)
check(!left.uninstall.length && !left.keys.length && !left.links.length && !left.defaults.length, '测试版没有留下任何东西 ' + JSON.stringify(left))
say(fails ? `\n${fails} 项没通过` : '\n全部通过')
process.exit(fails ? 1 : 0)
