import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'
import ts from 'typescript'
import { createBaseApp } from '../../src/core/app.ts'
import { createConfig, parseBoolEnv } from '../../src/core/config.ts'
import { inspectStaticFile, resolveListenHost, startServer } from '../../src/core/server.ts'
import { checkWorkspace, SettingsError, validateStartupWorkspace } from '../../src/core/settings.ts'
import { hardenDataDir } from '../../src/main.ts'
import { encodeTrashPath, formatLocalTrashDate, moveToLinuxTrash } from '../../src/tools/files.ts'
import { createGuard } from '../../src/tools/guard.ts'
import type { App } from '../../src/types.ts'

const cleanupDirs: string[] = []
function makeTmp(prefix = 'openfish-sec-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  cleanupDirs.push(dir)
  return dir
}

afterEach(() => {
  while (cleanupDirs.length) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('guard blocks Linux secret directories and sensitive file patterns', () => {
  const root = makeTmp()
  const home = path.join(root, 'home')
  const ws = path.join(root, 'ws')
  fs.mkdirSync(ws, { recursive: true })
  const app = createBaseApp(home, { quiet: true }) as App
  app.config.patch({ tools: { workspace: ws } })
  try {
    const guard = createGuard(app)
    const cases = [
      '~/.local/share/keyrings/login.keyring',
      '~/.local/share/kwalletd/kdewallet.kwl',
      '~/.config/kwalletrc',
      '~/.var/app/com.google.Chrome/config/google-chrome/Default/Cookies',
      '~/.librewolf/profiles.ini',
      '~/.thunderbird/default/logins.json',
      '~/.config/opera/Login Data',
      '~/.config/vivaldi/Default/Cookies',
      '~/.1password/config',
      '/etc/ssh/ssh_host_ed25519_key',
      '/etc/wireguard/wg0.conf',
      '/etc/NetworkManager/system-connections/wifi.nmconnection',
      '/var/lib/NetworkManager/secret_key',
      '/etc/ssl/private/server.key',
      path.join(ws, 'ssh_host_rsa_key'),
      path.join(ws, 'backup.keyring'),
      path.join(ws, 'corp.nmconnection'),
    ]
    for (const target of cases) {
      const resolved = guard.resolve(target)
      assert.ok(guard.blocked(resolved.real), `expected guard to block: ${target} (resolved: ${resolved.real})`)
    }
    const safe = guard.resolve(path.join(ws, 'notes.txt'))
    assert.equal(guard.blocked(safe.real), null)
  } finally {
    app.db.close()
  }
})

test('checkWorkspace rejects symlinks pointing to /, $HOME, or dataDir', () => {
  const root = makeTmp()
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { recursive: true })

  const linkRoot = path.join(root, 'ws-root')
  const linkHome = path.join(root, 'ws-home')
  const linkData = path.join(root, 'ws-data')
  const linkDataParent = path.join(root, 'ws-data-parent')
  const safeWs = path.join(root, 'ws-safe')
  fs.symlinkSync('/', linkRoot)
  fs.symlinkSync(os.homedir(), linkHome)
  fs.symlinkSync(dataDir, linkData)
  fs.symlinkSync(root, linkDataParent)
  fs.mkdirSync(safeWs, { recursive: true })

  assert.throws(() => checkWorkspace(linkRoot, dataDir), SettingsError)
  assert.throws(() => checkWorkspace(linkHome, dataDir), SettingsError)
  assert.throws(() => checkWorkspace(linkData, dataDir), SettingsError)
  assert.throws(() => checkWorkspace(linkDataParent, dataDir), SettingsError)
  assert.equal(checkWorkspace(safeWs, dataDir), safeWs)
})

test('validateStartupWorkspace falls back safely when saved workspace becomes unsafe symlink', () => {
  const root = makeTmp()
  const dataDir = path.join(root, 'data')
  const cfg = createConfig(dataDir)
  const sneaky = path.join(root, 'sneaky-ws')
  fs.symlinkSync(dataDir, sneaky)
  cfg.patch({ tools: { workspace: sneaky } })

  const logs: string[] = []
  const resolved = validateStartupWorkspace(cfg, dataDir, (_scope, msg) => logs.push(msg))
  assert.equal(resolved, path.join(os.homedir(), 'OpenFish-files'))
  assert.equal(cfg.get().tools.workspace, path.join(os.homedir(), 'OpenFish-files'))
  assert.equal(logs.length, 1)
})

test('moveToLinuxTrash follows FreeDesktop Trash spec and rolls back on move failure', () => {
  const root = makeTmp()
  const xdg = path.join(root, 'xdg')
  const srcDir = path.join(root, 'dir with space')
  fs.mkdirSync(srcDir, { recursive: true })
  const srcFile = path.join(srcDir, 'note #1?a%b.txt')
  fs.writeFileSync(srcFile, 'hello trash')

  const now = new Date(2026, 11, 21, 9, 5, 7) // local time: 2026-12-21T09:05:07
  assert.equal(formatLocalTrashDate(now), '2026-12-21T09:05:07')
  assert.ok(!formatLocalTrashDate(now).endsWith('Z'))
  assert.equal(encodeTrashPath('/tmp/a #1?b%c.txt'), '/tmp/a%20%231%3Fb%25c.txt')

  const res = moveToLinuxTrash(srcFile, xdg, { now })
  assert.ok(!fs.existsSync(srcFile))
  assert.ok(fs.existsSync(res.dest))
  assert.ok(fs.existsSync(res.info))

  const infoText = fs.readFileSync(res.info, 'utf8')
  assert.match(infoText, /^\[Trash Info\]\nPath=.*note%20%231%3Fa%25b\.txt\nDeletionDate=2026-12-21T09:05:07\n$/)
  assert.ok(!infoText.includes('Z\n'))

  if (process.platform !== 'win32') {
    const infoMode = fs.statSync(res.info).mode & 0o777
    const filesDirMode = fs.statSync(path.join(xdg, 'Trash', 'files')).mode & 0o777
    const infoDirMode = fs.statSync(path.join(xdg, 'Trash', 'info')).mode & 0o777
    assert.equal(infoMode, 0o600)
    assert.equal(filesDirMode, 0o700)
    assert.equal(infoDirMode, 0o700)
  }

  // Collision handling: trashing a second file with the same name picks a unique name
  fs.writeFileSync(srcFile, 'second copy')
  const res2 = moveToLinuxTrash(srcFile, xdg, { now })
  assert.notEqual(res2.dest, res.dest)
  assert.notEqual(res2.info, res.info)
  assert.ok(fs.existsSync(res2.dest))
  assert.ok(fs.existsSync(res2.info))

  // Atomic rollback: if moving fails, .trashinfo is deleted (no orphan)
  const failFile = path.join(srcDir, 'fail.txt')
  fs.writeFileSync(failFile, 'cannot move')
  assert.throws(
    () => moveToLinuxTrash(failFile, xdg, { now, move: () => { throw new Error('simulated EACCES') } }),
    /simulated EACCES/,
  )
  assert.ok(fs.existsSync(failFile), 'source file stays intact')
  assert.ok(!fs.existsSync(path.join(xdg, 'Trash', 'info', 'fail.txt.trashinfo')), 'orphan .trashinfo must be cleaned up')
})

test('inspectStaticFile handles /assets/ in parent path and prevents prefix bypass', () => {
  const webDist = '/tmp/assets/OpenFish/web/dist'
  assert.deepEqual(inspectStaticFile(webDist, `${webDist}/index.html`), { inside: true, hashed: false })
  assert.deepEqual(inspectStaticFile(webDist, `${webDist}/art/logo.png`), { inside: true, hashed: false })
  assert.deepEqual(inspectStaticFile(webDist, `${webDist}/assets/index-abc.js`), { inside: true, hashed: true })
  assert.deepEqual(inspectStaticFile(webDist, '/tmp/assets/OpenFish/web/dist-other/secret.txt'), { inside: false, hashed: false })
  assert.deepEqual(inspectStaticFile(webDist, '/etc/passwd'), { inside: false, hashed: false })
})

test('OPENFISH_LAN and OPENFISH_HOST resolve listen host and reflect in /api/ping without weakening auth', async () => {
  assert.equal(parseBoolEnv('1'), true)
  assert.equal(parseBoolEnv('true'), true)
  assert.equal(parseBoolEnv('0'), false)
  assert.equal(parseBoolEnv('false'), false)
  assert.equal(parseBoolEnv(undefined), undefined)

  assert.equal(resolveListenHost(undefined, false, {}), '127.0.0.1')
  assert.equal(resolveListenHost(undefined, true, {}), '::')
  assert.equal(resolveListenHost(undefined, false, { OPENFISH_LAN: '1' }), '::')
  assert.equal(resolveListenHost(undefined, false, { OPENFISH_LAN: 'true' }), '::')
  assert.equal(resolveListenHost(undefined, true, { OPENFISH_LAN: '0' }), '127.0.0.1')
  assert.equal(resolveListenHost(undefined, false, { OPENFISH_HOST: '0.0.0.0' }), '0.0.0.0')
  assert.equal(resolveListenHost('127.0.0.1', true, { OPENFISH_HOST: '0.0.0.0', OPENFISH_LAN: '1' }), '127.0.0.1')

  const root = makeTmp()
  const home = path.join(root, 'home')
  const oldLan = process.env.OPENFISH_LAN
  process.env.OPENFISH_LAN = '1'
  const app = createBaseApp(home, { quiet: true }) as App
  ;(app as any).life = { profile: () => null, status: () => ({}), knowledge: () => 'normal' }
  ;(app as any).agent = { context: () => ({}), pendingApprovals: () => [] }
  let srv: Awaited<ReturnType<typeof startServer>> | null = null
  try {
    assert.equal(app.config.get().server.lan, true)
    // Env override must never be persisted to config.json
    const disk = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'))
    assert.equal(disk.server.lan, false)

    srv = await startServer(app, { port: 0 })
    const pingRes = await fetch(`http://127.0.0.1:${srv.port}/api/ping`)
    const ping = await pingRes.json() as { ok: boolean; lan: boolean }
    assert.equal(ping.ok, true)
    assert.equal(ping.lan, true)

    // Non-loopback host header without pairing token must still be rejected with 401 needPair
    // (Use node:http because Fetch forbids overriding the Host header.)
    const unauth = await new Promise<{ status: number; body: { needPair?: boolean } }>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: srv!.port, path: '/api/boot', headers: { host: '192.168.1.99:5210' } },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c) => chunks.push(c as Buffer))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
        },
      )
      req.on('error', reject)
      req.end()
    })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.body.needPair, true)
  } finally {
    if (oldLan === undefined) delete process.env.OPENFISH_LAN
    else process.env.OPENFISH_LAN = oldLan
    await srv?.close()
    app.db.close()
  }
})

test('hardenDataDir restricts directory and sensitive file permissions on POSIX', () => {
  if (process.platform === 'win32') return
  const root = makeTmp()
  const home = path.join(root, 'data')
  fs.mkdirSync(path.join(home, 'logs'), { recursive: true, mode: 0o755 })
  fs.chmodSync(home, 0o755)
  const dbFile = path.join(home, 'openfish.db')
  const logFile = path.join(home, 'logs', 'openfish.log')
  fs.writeFileSync(dbFile, 'x', { mode: 0o644 })
  fs.writeFileSync(logFile, 'y', { mode: 0o644 })
  fs.chmodSync(dbFile, 0o644)
  fs.chmodSync(logFile, 0o644)

  hardenDataDir(home)

  assert.equal(fs.statSync(home).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(home, 'logs')).mode & 0o777, 0o700)
  assert.equal(fs.statSync(dbFile).mode & 0o777, 0o600)
  assert.equal(fs.statSync(logFile).mode & 0o777, 0o600)
})

function loadDesktopLinuxHelpers(): {
  isLinuxAutostartEnabled: (desktopContent: string) => boolean
  realpathLoose: (p: string) => string
  procDbTargets: (dbs: string[]) => Set<string>
  findOtherInstanceLinuxProc: (dbs: string[], procRoot?: string) => { pid?: number; port?: number } | null
} {
  const mainPath = path.resolve(import.meta.dirname, '../../desktop/src/main.ts')
  const src = fs.readFileSync(mainPath, 'utf8')
  const sf = ts.createSourceFile(mainPath, src, ts.ScriptTarget.ES2023, true)
  const wanted = new Set(['isLinuxAutostartEnabled', 'realpathLoose', 'procDbTargets', 'findOtherInstanceLinuxProc'])
  const chunks: string[] = []
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && wanted.has(stmt.name.text)) {
      chunks.push(src.slice(stmt.getStart(sf), stmt.getEnd()).replace(/^export\s+/, ''))
    }
  }
  assert.equal(chunks.length, wanted.size, 'expected all Linux helper functions in desktop/src/main.ts')
  const js = ts.transpileModule(chunks.join('\n\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
  }).outputText
  const fn = new Function(
    'readdirSync', 'readFileSync', 'readlinkSync', 'realpathSync', 'basename', 'dirname', 'join', 'resolve',
    `${js}\nreturn { isLinuxAutostartEnabled, realpathLoose, procDbTargets, findOtherInstanceLinuxProc }`,
  )
  return fn(fs.readdirSync, fs.readFileSync, fs.readlinkSync, fs.realpathSync, path.basename, path.dirname, path.join, path.resolve)
}

test('findOtherInstanceLinuxProc resolves symlinked data directories to match canonical /proc/<pid>/fd', () => {
  if (process.platform === 'win32') return
  const { realpathLoose, procDbTargets, findOtherInstanceLinuxProc } = loadDesktopLinuxHelpers()
  const root = makeTmp()
  const realHome = path.join(root, 'real-home')
  fs.mkdirSync(realHome, { recursive: true })
  const realDb = path.join(realHome, 'hub.db')
  fs.writeFileSync(realDb, 'sqlite')

  const linkHome = path.join(root, 'link-home')
  fs.symlinkSync(realHome, linkHome)
  const symlinkDb = path.join(linkHome, 'hub.db')

  // realpathLoose resolves both existing files and non-existent paths under a symlinked ancestor
  assert.equal(realpathLoose(symlinkDb), realDb)
  assert.equal(realpathLoose(path.join(linkHome, 'nested', 'openfish.db')), path.join(realHome, 'nested', 'openfish.db'))

  // procDbTargets keeps both unresolved and canonical paths
  const targets = procDbTargets([symlinkDb])
  assert.ok(targets.has(symlinkDb))
  assert.ok(targets.has(realDb))

  // Simulate Linux /proc/<pid>/fd where readlink returns the canonical realDb path
  const fakeProc = path.join(root, 'proc')
  const fakePid = 424242
  const fdDir = path.join(fakeProc, String(fakePid), 'fd')
  const netDir = path.join(fakeProc, String(fakePid), 'net')
  fs.mkdirSync(fdDir, { recursive: true })
  fs.mkdirSync(netDir, { recursive: true })
  fs.symlinkSync(realDb, path.join(fdDir, '3'))
  fs.symlinkSync('socket:[98765]', path.join(fdDir, '4'))
  // Port 5210 = 0x145A, state 0A = TCP_LISTEN, inode 98765
  fs.writeFileSync(
    path.join(netDir, 'tcp'),
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n' +
      '   0: 0100007F:145A 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 98765 1 0000000000000000 100 0 0 10 0\n',
  )

  const found = findOtherInstanceLinuxProc([symlinkDb], fakeProc)
  assert.deepEqual(found, { pid: fakePid, port: 5210 })

  // Non-matching db returns null
  assert.equal(findOtherInstanceLinuxProc([path.join(realHome, 'other.db')], fakeProc), null)
})

test('isLinuxAutostartEnabled recognizes X-GNOME-Autostart-enabled=false and Hidden=true', () => {
  const { isLinuxAutostartEnabled } = loadDesktopLinuxHelpers()

  const enabledEntry = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=OpenFish',
    'Exec="/opt/OpenFish/openfish" --hidden',
    'X-GNOME-Autostart-enabled=true',
    'Terminal=false',
    '',
  ].join('\n')
  assert.equal(isLinuxAutostartEnabled(enabledEntry), true)

  const gnomeDisabled = enabledEntry.replace('X-GNOME-Autostart-enabled=true', 'X-GNOME-Autostart-enabled=false')
  assert.equal(isLinuxAutostartEnabled(gnomeDisabled), false)

  const gnomeDisabledWhitespace = '[Desktop Entry]\n  X-GNOME-Autostart-enabled = False  \n'
  assert.equal(isLinuxAutostartEnabled(gnomeDisabledWhitespace), false)

  const hiddenTrue = '[Desktop Entry]\nName=OpenFish\nHidden=true\nX-GNOME-Autostart-enabled=true\n'
  assert.equal(isLinuxAutostartEnabled(hiddenTrue), false)

  const minimalEnabled = '[Desktop Entry]\nName=OpenFish\nHidden=false\n# X-GNOME-Autostart-enabled=false\n'
  assert.equal(isLinuxAutostartEnabled(minimalEnabled), true)
})

test('moveToLinuxTrash tightens pre-existing 0755 Trash directories to 0700', () => {
  if (process.platform === 'win32') return
  const root = makeTmp()
  const xdg = path.join(root, 'xdg')
  const trashRoot = path.join(xdg, 'Trash')
  const filesDir = path.join(trashRoot, 'files')
  const infoDir = path.join(trashRoot, 'info')
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o755 })
  fs.mkdirSync(infoDir, { recursive: true, mode: 0o755 })
  fs.chmodSync(trashRoot, 0o755)
  fs.chmodSync(filesDir, 0o755)
  fs.chmodSync(infoDir, 0o755)

  assert.equal(fs.statSync(trashRoot).mode & 0o777, 0o755)
  assert.equal(fs.statSync(filesDir).mode & 0o777, 0o755)
  assert.equal(fs.statSync(infoDir).mode & 0o777, 0o755)

  const srcFile = path.join(root, 'old-install.txt')
  fs.writeFileSync(srcFile, 'hi')
  moveToLinuxTrash(srcFile, xdg)

  assert.equal(fs.statSync(trashRoot).mode & 0o777, 0o700)
  assert.equal(fs.statSync(filesDir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(infoDir).mode & 0o777, 0o700)
})

test('moveToLinuxTrash cleans up both .trashinfo and partial destination on cross-device move failure', () => {
  const root = makeTmp()
  const xdg = path.join(root, 'xdg')

  // Partial file copy then failure
  const srcFile = path.join(root, 'partial.txt')
  fs.writeFileSync(srcFile, 'important content')
  assert.throws(
    () =>
      moveToLinuxTrash(srcFile, xdg, {
        move: (_src, dst) => {
          fs.writeFileSync(dst, 'partial bytes written before error')
          throw new Error('simulated EXDEV rmSync failure')
        },
      }),
    /simulated EXDEV rmSync failure/,
  )
  assert.ok(fs.existsSync(srcFile), 'source file must remain intact')
  assert.ok(!fs.existsSync(path.join(xdg, 'Trash', 'info', 'partial.txt.trashinfo')), '.trashinfo must be removed')
  assert.ok(!fs.existsSync(path.join(xdg, 'Trash', 'files', 'partial.txt')), 'partial destination file must be removed')

  // Partial directory copy then failure
  const srcDir = path.join(root, 'partial-dir')
  fs.mkdirSync(srcDir, { recursive: true })
  fs.writeFileSync(path.join(srcDir, 'a.txt'), 'a')
  assert.throws(
    () =>
      moveToLinuxTrash(srcDir, xdg, {
        move: (_src, dst) => {
          fs.mkdirSync(dst, { recursive: true })
          fs.writeFileSync(path.join(dst, 'a.txt'), 'a')
          throw new Error('simulated partial dir copy error')
        },
      }),
    /simulated partial dir copy error/,
  )
  assert.ok(fs.existsSync(srcDir), 'source dir must remain intact')
  assert.ok(!fs.existsSync(path.join(xdg, 'Trash', 'info', 'partial-dir.trashinfo')), 'dir .trashinfo must be removed')
  assert.ok(!fs.existsSync(path.join(xdg, 'Trash', 'files', 'partial-dir')), 'partial destination dir must be removed')
})
