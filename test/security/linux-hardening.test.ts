import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'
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
