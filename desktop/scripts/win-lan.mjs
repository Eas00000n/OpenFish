// Builds and checks the Windows version on a Windows PC in the local network, from this Mac, over SSH (OpenSSH server
// on the PC, key login). Replaces the GitHub Actions job (.github/workflows/desktop-windows.yml stays, manual only).
//
//   node desktop/scripts/win-lan.mjs --host user@pc [options]
//   OPENFISH_WIN_HOST=user@pc node desktop/scripts/win-lan.mjs
//
// What it does: sends the source (`git archive HEAD`, or the working tree with --tree) to %USERPROFILE%\openfish-build
// on the PC, puts a portable Node 22 there the first time (from nodejs.org, checksum checked), installs the
// dependencies (again only when the lock files change), type-checks, runs the unit tests, builds the installer
// (npm run dist:win), checks the unpacked app (test/smoke-packaged.mjs on release\win-unpacked) and the dev build
// (test/e2e.mjs, test/multi-pets.mjs), and copies the installer to desktop/release/ and the logs and pictures to
// desktop/release/win-lan/<run>/.
// It installs nothing on the PC outside that folder and never touches an installed OpenFish or its data: the tests run
// with their own data folders and ports against the mock model. OpenFish's own installer is never run there; the steps
// installer / installer-ui (only when asked for) install, upgrade and uninstall a separately named test build
// ("OpenFishTest", own appId, program name and shortcuts) into folders under that folder (scripts/win-installer-test.mjs).
//
// Options:
//   --host user@pc        or OPENFISH_WIN_HOST (no default on purpose: the address stays out of the repository)
//   --ssh "-o Opt=x ..."  extra ssh/scp options, or OPENFISH_WIN_SSH (e.g. -p 2222, -i key, -o ControlPath=...)
//   --steps a,b           some of install,typecheck,test,dist,smoke,e2e,multi (default all, in that order), and
//                         installer, installer-ui (the installer checks with the test build; installer-ui needs --desktop)
//   --tree                send the working tree (tracked and new files, not ignored ones) instead of HEAD
//   --again               send nothing: run the steps on the source the PC has from the last run
//   --dir name            the folder under %USERPROFILE% (default openfish-build)
//   --desktop [e2e,...]   run the steps that open windows (smoke, e2e, multi, or the ones listed) in the signed-in
//                         user's desktop session through a one-off scheduled task: windows then show up on that screen
//                         for a few minutes, and the tray icon and notifications are checked for real. Without it they
//                         run in the SSH session: Electron works there, but nothing is on a screen (no window pictures,
//                         no tray icon, no notifications).
//   --no-mirror           download npm packages, Electron and electron-builder's tools from npmjs.org and GitHub instead
//                         of npmmirror.com (the default, as those two are very slow from China; hashes are checked either way)
//   --no-fetch            leave the installer and pictures on the PC
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const NODE = 'v22.24.0'
const here = dirname(dirname(fileURLToPath(import.meta.url)))
const root = resolve(here, '..')
const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined }
const flag = (name) => args.includes('--' + name)
const host = opt('host') ?? process.env.OPENFISH_WIN_HOST
if (!host) {
  console.error('要告诉我 Windows 电脑在哪：--host 用户名@地址，或者环境变量 OPENFISH_WIN_HOST')
  process.exit(2)
}
const sshOpts = (opt('ssh') ?? process.env.OPENFISH_WIN_SSH ?? '').split(/\s+/).filter(Boolean)
const dir = opt('dir') ?? 'openfish-build'
if (!/^[\w.-]+$/.test(dir)) throw new Error('--dir 只能是一个简单的文件夹名')
const steps = opt('steps') ?? 'install,typecheck,test,dist,smoke,e2e,multi'
const runId = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
const local = join(here, 'release', 'win-lan', runId)
const t0 = Date.now()
const BASE = `$env:USERPROFILE\\${dir}`
const ssh = ['-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', ...sshOpts]

/** A PowerShell script on the PC (encoded, so no quoting trouble whichever shell sshd starts); output as UTF-8. */
function ps(script, { stream = false } = {}) {
  const full = `$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'\n${script}`
  const enc = Buffer.from(full, 'utf16le').toString('base64')
  const a = [...ssh, host, `powershell -NoProfile -NonInteractive -EncodedCommand ${enc}`]
  if (!stream) return execFileSync('ssh', a, { encoding: 'utf8', maxBuffer: 64 << 20 })
  return new Promise((ok) => {
    const p = spawn('ssh', a, { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    p.stdout.on('data', (d) => { out += d; process.stdout.write(d) })
    p.on('close', (code) => ok({ code, out }))
  })
}
const scp = (...a) => execFileSync('scp', ['-q', ...ssh, ...a], { stdio: 'inherit' })
const remote = (p) => `${host}:${dir}/${p}`
const log = (s) => console.log(`[win-lan ${Math.round((Date.now() - t0) / 1000)}s] ${s}`)

// ---- 1. the PC and its portable Node
log(`连接 ${host}`)
const info = ps(`$o = Get-CimInstance Win32_OperatingSystem
"$($o.Caption) $($o.Version) | 语言 $((Get-Culture).Name) | 代码页 $([Console]::InputEncoding.CodePage)/$((Get-ItemProperty HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage).ACP) | 空间 $([math]::Round((Get-PSDrive C).Free/1GB)) GB"
New-Item -ItemType Directory -Force "${BASE}\\incoming" | Out-Null
if (Test-Path "${BASE}\\node\\node.exe") { "node: " + (& "${BASE}\\node\\node.exe" -v) } else { 'node: none' }`).trim()
log(info.replace(/\r/g, '').replace(/\n/g, ' | '))
if (!info.includes(`node: ${NODE}`)) {
  log(`在 ${dir}\\node 放便携版 Node ${NODE}（只放在这个文件夹里）`)
  const sums = await fetch(`https://nodejs.org/dist/${NODE}/SHASUMS256.txt`).then((r) => r.text())
  const want = sums.split('\n').find((l) => l.endsWith(`node-${NODE}-win-x64.zip`))?.split(/\s+/)[0]
  if (!want) throw new Error('nodejs.org 上找不到校验和')
  ps(`Set-Location "${BASE}"
curl.exe -fsSL -o node.zip https://nodejs.org/dist/${NODE}/node-${NODE}-win-x64.zip
if ((Get-FileHash node.zip -Algorithm SHA256).Hash -ne '${want}') { Remove-Item node.zip; throw 'Node 压缩包校验和不对' }
if (Test-Path node) { Remove-Item -Recurse -Force node }
tar.exe -xf node.zip; Rename-Item node-${NODE}-win-x64 node; Remove-Item node.zip
& .\\node\\node.exe -v`)
}

// ---- 2. the source (--again: keep what the PC has from the last run, e.g. to repeat only the window checks)
const again = flag('again')
const tarFile = join(mkdtempSync(join(tmpdir(), 'openfish-win-lan-')), 'src.tar')
mkdirSync(local, { recursive: true })
if (again) log('源码：用那台电脑上次的')
else if (flag('tree')) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root }).toString().split('\0').filter((f) => f && existsSync(join(root, f)))
  execFileSync('tar', ['-cf', tarFile, '--no-xattrs', '--null', '-T', '-'], { cwd: root, input: files.join('\0'), env: { ...process.env, COPYFILE_DISABLE: '1' } })
  log(`工作区 ${files.length} 个文件（含没提交的改动）`)
} else {
  execFileSync('git', ['archive', '--format=tar', '-o', tarFile, 'HEAD'], { cwd: root })
  log('源码：' + execFileSync('git', ['log', '-1', '--format=%h %s'], { cwd: root, encoding: 'utf8' }).trim().slice(0, 90))
}
if (!again) scp(tarFile, remote('incoming/src.tar'))
rmSync(dirname(tarFile), { recursive: true, force: true })
scp(join(here, 'scripts', 'win-lan-remote.mjs'), remote('win-lan-remote.mjs'))

// ---- 3. build and test there
const node = `& "${BASE}\\node\\node.exe" "${BASE}\\win-lan-remote.mjs"`
const mirror = flag('no-mirror') ? '' : ' --mirror'
const desktopArg = opt('desktop')
const inDesktop = !flag('desktop') ? [] : desktopArg && !desktopArg.startsWith('--') ? desktopArg.split(',') : ['smoke', 'e2e', 'multi']
const gui = steps.split(',').filter((s) => inDesktop.includes(s))
const first = steps.split(',').filter((s) => !gui.includes(s))
let ok = true
let result = null
const parse = (out) => { const m = out.match(/LAN-RESULT (\{.*\})/); return m ? JSON.parse(m[1]) : null }
if (first.length) {
  const r = await ps(`${node} ${again ? '' : `--tar "${BASE}\\incoming\\src.tar" `}--run ${runId} --steps ${first.join(',')}${mirror}; exit $LASTEXITCODE`, { stream: true })
  ok = r.code === 0
  result = parse(r.out)
}
if (gui.length) {
  // a scheduled task runs in the session of the user who is signed in at the screen; it is removed again at once
  log(`在桌面会话里跑 ${gui.join(', ')}（窗口会出现在那台电脑的屏幕上）`)
  const task = `OpenFish-lan-${runId}`
  const tail = `${BASE}\\runs\\${runId}\\desktop-session.log`
  const r = await ps(`$n = "${BASE}\\node\\node.exe"; $j = "${BASE}\\win-lan-remote.mjs"; $l = "${tail}"
New-Item -ItemType Directory -Force (Split-Path $l) | Out-Null
$cmd = "/c \`"\`"$n\`" \`"$j\`" --run ${runId} --steps ${gui.join(',')}${mirror} --desktop-session > \`"$l\`" 2>&1\`""
$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $cmd
$p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 40) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
# the task's cmd still has the file open for writing: read it with sharing allowed
function ReadLog { $f = [IO.File]::Open("${tail}", 'Open', 'Read', 'ReadWrite'); try { (New-Object IO.StreamReader($f, [Text.Encoding]::UTF8)).ReadToEnd() } finally { $f.Close() } }
Register-ScheduledTask -TaskName '${task}' -Action $a -Principal $p -Settings $s -Force | Out-Null
try {
  Start-ScheduledTask -TaskName '${task}'
  $seen = 0
  do {
    Start-Sleep 3
    if (Test-Path "${tail}") { $all = (ReadLog); if ($all.Length -gt $seen) { [Console]::Out.Write($all.Substring($seen)); $seen = $all.Length } }
    $state = (Get-ScheduledTask -TaskName '${task}').State
  } while ($state -eq 'Running')
  Start-Sleep 1
  if (Test-Path "${tail}") { $all = (ReadLog); if ($all.Length -gt $seen) { [Console]::Out.Write($all.Substring($seen)) } }
  $code = (Get-ScheduledTaskInfo -TaskName '${task}').LastTaskResult
} finally { Unregister-ScheduledTask -TaskName '${task}' -Confirm:$false }
exit $code`, { stream: true })
  ok = r.code === 0 && ok
  const g = parse(r.out)
  if (g) result = g // the PC adds these to the same run's list
}

// ---- 4. bring back the installer, logs and pictures
if (!flag('no-fetch')) {
  // logs, pictures and the app's own logs; not the tests' data folders (they stay on the PC, the last 5 runs)
  for (const p of ['*.log', 'summary.json', 'shots', 'app-logs', 'installer/*.log', 'installer/*.yml']) {
    try { scp('-r', remote(`runs/${runId}/${p}`), local) } catch { log(`没取回 ${p}`) }
  }
  const exe = result?.installer && result.installer.split('\\').pop()
  if (exe) {
    scp(remote(`src/desktop/release/${exe}`), join(here, 'release', exe))
    const sum = createHash('sha256').update(readFileSync(join(here, 'release', exe))).digest('hex')
    writeFileSync(join(local, 'installer.txt'), `${exe}\nSHA256 ${sum}\n`)
    log(`安装包：desktop/release/${exe}（SHA256 ${sum.slice(0, 16)}…）`)
  }
  const pics = existsSync(join(local, 'shots')) ? readdirSync(join(local, 'shots')).length : 0
  log(`日志和 ${pics} 张图片在 ${local}`)
}
const mins = ((Date.now() - t0) / 60000).toFixed(1)
console.log('\n' + (result?.results ?? []).map((r) => `${r.ok ? '✓' : '✗'} ${r.step.padEnd(10)} ${String(r.secs).padStart(4)} 秒`).join('\n'))
log(`${ok ? '全部通过' : '有没通过的'}，共 ${mins} 分钟`)
process.exit(ok ? 0 : 1)
