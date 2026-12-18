// What the desktop tests need to know about the system they run on (macOS or Windows): where the packaged app's
// executable is, which processes belong to it, how to ask it to quit, and (Windows CI only) a picture of the whole screen.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const win32 = process.platform === 'win32'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Imports a module by path (Windows paths need a file:// URL). */
export const importPath = (p) => import(pathToFileURL(p).href)

/** The packaged app: macOS release/mac-arm64/OpenFish.app, Windows the install folder or release/win-unpacked. */
export function packagedApp(arg, here) {
  const appPath = resolve(arg ?? join(here, win32 ? 'release/win-unpacked' : 'release/mac-arm64/OpenFish.app'))
  const exe = win32 ? join(appPath, 'OpenFish.exe') : join(appPath, 'Contents/MacOS/OpenFish')
  if (!existsSync(exe)) throw new Error('找不到打包好的程序：' + exe)
  return { appPath, exe }
}

const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`

/** Process ids of everything running from the app's folder (main, renderers, GPU, her server). */
export function appPids(appPath) {
  try {
    if (win32) {
      const out = ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(${psq(appPath + '\\')}, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.ProcessId }`)
      return out.split(/\s+/).filter(Boolean).map(Number)
    }
    return execFileSync('pgrep', ['-f', appPath]).toString().trim().split('\n').filter(Boolean).map(Number)
  } catch {
    return []
  }
}

/** Asks the running app to quit the normal way: SIGTERM on macOS, `OpenFish.exe --quit` on Windows (no SIGTERM there). */
export async function quitApp(child, exe, env, appPath) {
  if (win32) spawn(exe, ['--quit'], { env, stdio: 'ignore' })
  else child.kill('SIGTERM')
  for (let i = 0; i < 80 && appPids(appPath).length; i++) await sleep(250)
}

/** Windows CI: a picture of the whole screen (window frame, taskbar, tray). Elsewhere nothing: never someone's real Mac. */
export function screenShot(file) {
  if (!win32) return false
  mkdirSync(dirname(file), { recursive: true })
  try {
    ps(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$bmp.Save(${psq(file)}, [System.Drawing.Imaging.ImageFormat]::Png)`)
    console.log('  截屏 ' + file)
    return true
  } catch (e) {
    console.log('  截屏失败：' + String(e.message).slice(0, 200))
    return false
  }
}
