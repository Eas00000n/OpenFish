// The Windows half of win-lan.mjs: runs on the Windows machine with the portable Node in <base>\node, where <base> is
// the folder this file was copied to (%USERPROFILE%\openfish-build by default). Everything it makes stays in <base>:
//   src\        the source of this run (node_modules kept from the last run while the lock files are the same)
//   runs\<id>\  logs, summary.json, shots\ (pictures), smoke\ e2e\ multi\ (each test's throwaway data folder)
//   cache\      npm, Electron and electron-builder downloads;  tmp\  TEMP for everything started here
// It never touches an installed OpenFish, its data folder (%USERPROFILE%\.openfish) or port 5210: every test runs with
// its own OPENFISH_HOME, OPENFISH_SHELL_DATA and port, against the mock model, and the app knows it is a test run
// (desktop/src/identity.ts: its own app id and folders, no system notifications, no login items).
// Usage (win-lan.mjs does this): node.exe <base>\win-lan-remote.mjs --tar <base>\incoming\src.tar --run <id> --steps a,b,c
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const base = dirname(fileURLToPath(import.meta.url))
const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt }
const ALL = ['install', 'typecheck', 'test', 'dist', 'smoke', 'e2e', 'multi']
// asked for by name only: the installer checks with a separate test build (scripts/win-installer-test.mjs)
const EXTRA = ['installer', 'installer-ui']
const steps = (arg('steps', ALL.join(',')) ?? '').split(',').map((s) => s.trim()).filter(Boolean)
for (const s of steps) if (!ALL.includes(s) && !EXTRA.includes(s)) throw new Error(`不认识的步骤 ${s}（有：${[...ALL, ...EXTRA].join(', ')}）`)
const runId = arg('run', new Date().toISOString().replace(/[:.]/g, '-'))
const run = join(base, 'runs', runId)
const src = join(base, 'src')
const desktop = join(src, 'desktop')
const shots = join(run, 'shots')
for (const d of [run, shots, join(base, 'cache'), join(base, 'tmp')]) mkdirSync(d, { recursive: true })
const say = (s) => { console.log(s); appendFileSync(join(run, 'run.log'), s + '\n') }

// ---- the source: a tar from `git archive` (or the working tree), unpacked here; Windows' own tar.exe reads names in
// the system code page and would garble the Chinese file names, so this reads the tar itself (ustar + pax names).
function untar(buf, dest) {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf)
  const str = (b, o, n) => { const s = b.subarray(o, o + n); const z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString('utf8') }
  let off = 0, paxPath = null, files = 0
  const root = resolve(dest) + sep
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512)
    if (h.every((x) => x === 0)) break
    const size = parseInt(str(h, 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(h[156] || 48)
    const body = buf.subarray(off + 512, off + 512 + size)
    off += 512 + Math.ceil(size / 512) * 512
    if (type === 'x' || type === 'g') {
      if (type === 'x') for (const rec of body.toString('utf8').split('\n')) { const m = rec.match(/^\d+ path=(.*)$/); if (m) paxPath = m[1] }
      continue
    }
    const prefix = str(h, 345, 155)
    const name = paxPath ?? (prefix ? prefix + '/' : '') + str(h, 0, 100)
    paxPath = null
    const to = resolve(dest, name)
    if (!to.startsWith(root)) throw new Error('tar 里有跑出目标文件夹的路径：' + name)
    if (type === '5') mkdirSync(to, { recursive: true })
    else if (type === '0' || type === '7') { mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, body); files++ }
    else say(`  跳过 ${name}（tar 类型 ${type}）`)
  }
  return files
}

const KEEP = ['node_modules', 'desktop/node_modules', 'web/node_modules']
function prepareSource(tarFile) {
  const fresh = join(base, 'src-new')
  rmSync(fresh, { recursive: true, force: true })
  const n = untar(readFileSync(tarFile), fresh)
  if (existsSync(src)) {
    for (const k of KEEP) if (existsSync(join(src, k))) { mkdirSync(dirname(join(fresh, k)), { recursive: true }); renameSync(join(src, k), join(fresh, k)) }
    const old = join(base, 'trash', runId)
    mkdirSync(dirname(old), { recursive: true })
    renameSync(src, old)
  }
  renameSync(fresh, src)
  rmSync(join(base, 'trash'), { recursive: true, force: true, maxRetries: 3 }) // a file still open from an old run: next time
  say(`源码：${n} 个文件 -> ${src}`)
}

// ---- running things
const env = {
  ...process.env,
  PATH: join(base, 'node') + ';' + process.env.PATH,
  npm_config_cache: join(base, 'cache', 'npm'),
  npm_config_update_notifier: 'false',
  npm_config_fund: 'false',
  npm_config_audit: 'false',
  ELECTRON_CACHE: join(base, 'cache', 'electron'),
  electron_config_cache: join(base, 'cache', 'electron'),
  ELECTRON_BUILDER_CACHE: join(base, 'cache', 'electron-builder'),
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  TEMP: join(base, 'tmp'),
  TMP: join(base, 'tmp'),
  SHOTS_DIR: shots,
  OPENFISH_SHOT_ROOT: src, // pictures only of windows whose program sits in src\ (never the rest of this person's screen)
  FORCE_COLOR: '0',
}
// --mirror: npm packages, Electron and electron-builder's tools from npmmirror.com (GitHub and npmjs.org can be very slow
// from China). npm ci still checks every package against the lock file's hashes, Electron's zip is checked against the
// checksums in its npm package, electron-builder's tools against the hashes it carries.
// --desktop-session: started by a scheduled task in the signed-in user's session; tray icon and notifications must show
if (process.argv.includes('--desktop-session')) env.OPENFISH_DESKTOP_SESSION = '1'
if (process.argv.includes('--mirror')) Object.assign(env, {
  npm_config_registry: 'https://registry.npmmirror.com/',
  ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/',
})
delete env.OPENFISH_HOME // never the real data folder: each test sets its own
delete env.OPENFISH_SHELL_DATA

function sh(cmd, cwd, extra = {}, logName = 'steps') {
  return new Promise((ok) => {
    say(`> ${cmd}   (${cwd.slice(src.length) || '.'})`)
    const p = spawn(cmd, { cwd, env: { ...env, ...extra }, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const log = join(run, logName + '.log')
    const out = (d) => { process.stdout.write(d); appendFileSync(log, d) }
    p.stdout.on('data', out)
    p.stderr.on('data', out)
    p.on('close', (code) => ok(code ?? 1))
  })
}

// a second call for the same run (the steps that open windows, in the desktop session) adds to the first one's list
const results = existsSync(join(run, 'summary.json')) ? JSON.parse(readFileSync(join(run, 'summary.json'), 'utf8')).results ?? [] : []
async function step(name, fn) {
  const t0 = Date.now()
  say(`\n===== ${name} =====`)
  let ok = false
  try { ok = await fn() } catch (e) { say(`${name} 出错：${e?.stack ?? e}`) }
  const secs = Math.round((Date.now() - t0) / 1000)
  results.push({ step: name, ok, secs })
  say(`===== ${name} ${ok ? '通过' : '没通过'}（${secs} 秒）=====`)
  writeFileSync(join(run, 'summary.json'), JSON.stringify({ run: runId, results }, null, 2))
  return ok
}
const all = async (...cmds) => { let ok = true; for (const [c, cwd, extra, log] of cmds) ok = (await sh(c, cwd, extra, log)) === 0 && ok; return ok }

const lockHash = () => createHash('sha256').update(process.version).update(readFileSync(join(src, 'package-lock.json'))).update(readFileSync(join(desktop, 'package-lock.json'))).digest('hex')
const stampFile = join(src, 'node_modules', '.openfish-lan-install')

const STEPS = {
  install: async () => {
    const want = lockHash()
    // Electron 45 fetches its program on first use, not at install: fetch it here (from the mirror, checksum checked)
    const electron = ['node node_modules\\electron\\install.js', desktop, {}, 'install']
    const hasElectron = () => existsSync(join(desktop, 'node_modules', 'electron', 'dist', 'electron.exe'))
    if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === want) {
      say('依赖和上次一样（锁文件没变），不用重装')
      return hasElectron() || ((await all(electron)) && hasElectron())
    }
    const ok = (await all(['npm ci', src, {}, 'install'], ['npm ci', desktop, {}, 'install'], electron)) && hasElectron()
    if (ok) writeFileSync(stampFile, want)
    return ok
  },
  typecheck: () => all(['npm run typecheck', src, {}, 'typecheck'], ['npm run typecheck -w web', src, {}, 'typecheck'], ['npm run typecheck --prefix desktop', src, {}, 'typecheck']),
  test: () => all(['npm test', src, {}, 'test']),
  dist: async () => {
    rmSync(join(desktop, 'release'), { recursive: true, force: true })
    const ok = await all(['npm run dist:win', desktop, {}, 'dist'])
    const exe = existsSync(join(desktop, 'release')) ? readdirSync(join(desktop, 'release')).find((f) => /^OpenFish-.*-win-x64\.exe$/.test(f)) : null
    if (exe) say(`安装包：${exe}，${(statSync(join(desktop, 'release', exe)).size / 1048576).toFixed(1)} MB`)
    return ok && !!exe && existsSync(join(desktop, 'release', 'win-unpacked', 'OpenFish.exe'))
  },
  // the packaged app's data folder has Chinese and a space in its path, like many people's user folders
  smoke: () => appTest('smoke', 'node test/smoke-packaged.mjs release\\win-unpacked', 'smoke 大肥鱼的家'),
  e2e: () => appTest('e2e', 'node test/e2e.mjs'),
  multi: () => appTest('multi', 'node test/multi-pets.mjs'),
  // install / upgrade / uninstall with a separately named test build, never OpenFish itself; the folder page needs the
  // desktop session (installer-ui, run with --desktop installer-ui)
  installer: () => all([`node scripts/win-installer-test.mjs --out "${join(run, 'installer')}"`, desktop, {}, 'installer']),
  'installer-ui': () => all([`node scripts/win-installer-test.mjs --ui --out "${join(run, 'installer')}"`, desktop, {}, 'installer-ui']),
}
/** A test that starts the app with its own data folder in runs\<id>\<name>; the app's logs are kept in app-logs\<name>. */
async function appTest(name, cmd, folder = name) {
  // the dev build (desktop/out) comes from the dist step; without it in this run, build it first
  if (name !== 'smoke' && !(existsSync(join(desktop, 'out', 'main.cjs')) && existsSync(join(desktop, 'web', 'dist', 'index.html'))) && !(await all(['node scripts/build.mjs --web', desktop, {}, name]))) return false
  const ok = await all([cmd, desktop, { E2E_DIR: join(run, folder) }, name])
  const logs = join(run, folder, 'home', 'logs')
  if (existsSync(logs)) cpSync(logs, join(run, 'app-logs', name), { recursive: true })
  return ok
}

say(`OpenFish 在 Windows 上构建和检查：${runId}，Node ${process.version}，步骤 ${steps.join(', ')}`)
// what earlier runs left in TEMP (throwaway data folders, Electron's temp files); a file still in use stays
for (const f of readdirSync(join(base, 'tmp'))) rmSync(join(base, 'tmp', f), { recursive: true, force: true, maxRetries: 1 })
const tar = arg('tar')
if (tar) await step('source', async () => { prepareSource(tar); return true })
let distFailed = false
for (const s of steps) {
  if (s === 'smoke' && distFailed) { say('\n安装包没打出来，跳过打包后的检查'); results.push({ step: s, ok: false, secs: 0 }); continue }
  const ok = await step(s, STEPS[s])
  if (!ok && s === 'install') { say('依赖没装好，后面的不做了'); break }
  if (!ok && s === 'dist') distFailed = true
}
// old runs: keep the last 5
const runs = readdirSync(join(base, 'runs')).sort()
for (const r of runs.slice(0, Math.max(0, runs.length - 5))) rmSync(join(base, 'runs', r), { recursive: true, force: true, maxRetries: 2 })

const release = join(desktop, 'release')
const installer = existsSync(release) ? readdirSync(release).find((f) => /^OpenFish-.*-win-x64\.exe$/.test(f)) : null
const summary = { run: runId, results, installer: installer ? join(release, installer) : null }
writeFileSync(join(run, 'summary.json'), JSON.stringify(summary, null, 2))
say('\n' + results.map((r) => `${r.ok ? '✓' : '✗'} ${r.step.padEnd(10)} ${String(r.secs).padStart(4)} 秒`).join('\n'))
console.log('LAN-RESULT ' + JSON.stringify(summary))
process.exit(results.every((r) => r.ok) ? 0 : 1)
