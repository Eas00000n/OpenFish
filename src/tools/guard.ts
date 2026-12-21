// Where file tools may go. Everything is decided on the real path (symlinks and `..` resolved).
import { t } from '../i18n/index.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { App, Approval } from '../types.ts'
import { expandHome, isInside, realpathLoose, short, workspaceDir } from './util.ts'

type Ask = Omit<Approval, 'id' | 'turnId' | 'tool'>
export type FsOp = 'read' | 'write' | 'edit' | 'delete'

const HOME_SECRETS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config/gcloud', '.config/gh', '.netrc', '.npmrc', '.pypirc',
  '.git-credentials', '.password-store', '.openfish', '.mozilla', '.config/google-chrome', '.config/chromium',
  '.config/BraveSoftware', '.config/microsoft-edge', 'snap/firefox', 'snap/chromium',
  '.local/share/keyrings', '.local/share/kwalletd', '.config/kwalletrc', '.var/app', '.librewolf', '.thunderbird',
  '.config/opera', '.config/vivaldi', '.1password',
  'Library/Keychains', 'Library/Cookies', 'Library/Safari', 'Library/Containers/com.apple.Safari', 'Library/Mail', 'Library/Messages',
  'Library/Application Support/Google/Chrome', 'Library/Application Support/Chromium', 'Library/Application Support/Microsoft Edge',
  'Library/Application Support/BraveSoftware', 'Library/Application Support/Firefox', 'Library/Application Support/Arc',
  'Library/Application Support/com.operasoftware.Opera', 'Library/Application Support/1Password', 'Library/Group Containers',
  'AppData/Local/Google/Chrome/User Data', 'AppData/Local/Microsoft/Edge/User Data', 'AppData/Roaming/Mozilla',
  'AppData/Local/BraveSoftware', 'AppData/Roaming/Microsoft/Credentials', 'AppData/Local/Microsoft/Credentials',
  'AppData/Roaming/Microsoft/Protect',
]
const SYSTEM_SECRETS = [
  '/etc/shadow', '/etc/sudoers', '/private/etc/sudoers', '/etc/master.passwd', '/private/etc/master.passwd',
  '/etc/ssh', '/etc/wireguard', '/etc/NetworkManager/system-connections', '/var/lib/NetworkManager', '/etc/ssl/private',
  '/Library/Keychains', '/private/var/db',
]
const SECRET_FILE = /^(id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|ssh_host_.*_key|\.env(\..*)?|credentials(\.json)?|.*\.(pem|key|p12|pfx|keystore|jks|kdbx|ovpn|keyring|nmconnection))$/i

export interface Resolved { input: string; real: string; inside: boolean; exists: boolean; isDir: boolean }

export function createGuard(app: App) {
  const readable = new Set<string>() // folders the owner let us read this session

  function blockedDirs(): string[] {
    const home = os.homedir()
    return [...HOME_SECRETS.map((p) => path.join(home, p)), ...SYSTEM_SECRETS, app.home].map(realpathLoose)
  }

  function resolve(p: unknown): Resolved {
    const ws = workspaceDir(app)
    const raw = typeof p === 'string' && p.trim() ? expandHome(p.trim()) : '.'
    const real = realpathLoose(path.resolve(ws, raw))
    let exists = false, isDir = false
    try {
      const st = fs.statSync(real)
      exists = true
      isDir = st.isDirectory()
    } catch {}
    return { input: raw, real, inside: isInside(real, ws), exists, isDir }
  }

  /** Reason in Chinese when this path must never be touched, else null. */
  function blocked(real: string): string | null {
    const ws = workspaceDir(app)
    // A workspace may sit inside a blocked place (e.g. the data dir) and stays usable; a workspace that contains one
    // (the whole disk, the home folder) does not unlock it.
    if (blockedDirs().some((d) => isInside(real, d) && !(isInside(real, ws) && isInside(ws, d)))) return t('这个位置放的是密码、密钥、浏览器资料或者我自己的数据，不能碰。')
    if (SECRET_FILE.test(path.basename(real))) return t('这个文件看起来是密钥或密码文件，不能碰。')
    return null
  }

  /** Same check for walking directories: skip secret places silently. */
  function skip(real: string): boolean {
    return blocked(real) !== null
  }

  function folderOf(r: Resolved): string {
    return r.isDir ? r.real : path.dirname(r.real)
  }

  function mayRead(r: Resolved): boolean {
    if (r.inside) return true
    const folder = folderOf(r)
    // a grant on the whole home or the disk root covers only that folder itself, not everything below
    return [...readable].some((d) => (rootish(d) ? folder === d : isInside(r.real, d)))
  }

  function rootish(d: string): boolean {
    return d === realpathLoose(os.homedir()) || d === path.parse(d).root
  }

  /** Called after the owner allowed (or approval is auto): remember the folder for this session. */
  function granted(r: Resolved): void {
    if (r.inside || mayRead(r)) return
    readable.add(folderOf(r))
  }

  function approval(op: FsOp, p: unknown, preview = ''): Ask | null {
    if (app.config.get().tools.approval === 'auto') return null
    const r = resolve(p)
    if (blocked(r.real)) return null // run() refuses with a reason
    if (op === 'read') {
      if (mayRead(r)) return null
      const folder = folderOf(r)
      return { title: t('想看工作区外面的文件夹'), detail: folder + '\n' + t('同意后，这次运行期间这个文件夹里的东西不再问。'), risk: 'outside' }
    }
    const tail = preview ? '\n\n' + t('内容开头：') + '\n' + short(preview, 300) : ''
    if (!r.inside) return { title: op === 'delete' ? t('想删除工作区外面的文件（放进废纸篓）') : t('想改动工作区外面的文件'), detail: r.real + tail, risk: 'outside' }
    if (op === 'delete') return { title: t('想删除文件（放进废纸篓）'), detail: r.real, risk: 'write' }
    if (op === 'write' && r.exists) return { title: t('想覆盖一个已经存在的文件'), detail: r.real + tail, risk: 'write' }
    return null
  }

  return { resolve, blocked, skip, approval, granted, mayRead }
}
export type Guard = ReturnType<typeof createGuard>
