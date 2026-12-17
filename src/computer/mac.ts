// The real macOS screen: screenshots with /usr/sbin/screencapture (main display), input and hit tests
// through the openfish-screen helper (src/computer/helper.swift). Stops itself when the person moves the mouse or presses Esc.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, readFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { imageSize } from '../core/files.ts'
import type { ScreenAction } from '../types.ts'
import { t, tk } from '../i18n/index.ts'
import { pxToPoint } from './geometry.ts'
import type { DesktopDriver } from './index.ts'

const SETTINGS_AX = tk('要允许 OpenFish 控制鼠标键盘：打开「系统设置 → 隐私与安全性 → 辅助功能」，把 OpenFish 的开关打开（列表里没有就点 + 加进去），然后重新打开 OpenFish。')
const SETTINGS_SCREEN = tk('要允许 OpenFish 看屏幕：打开「系统设置 → 隐私与安全性 → 录屏与系统录音」（旧版 macOS 叫「屏幕录制」），把 OpenFish 的开关打开，然后重新打开 OpenFish。')

export function helperPath(): string | null {
  const env = process.env.OPENFISH_SCREEN_HELPER
  if (env && existsSync(env)) return env
  const dev = join(dirname(fileURLToPath(import.meta.url)), 'bin', 'openfish-screen')
  return existsSync(dev) ? dev : null
}

const run = (cmd: string, args: string[], timeout = 15_000) =>
  new Promise<string>((res, rej) => execFile(cmd, args, { timeout, maxBuffer: 1 << 20 }, (e, out, err) => (e ? rej(new Error(String(err || e.message).trim())) : res(out))))

export interface MacGeometry { accessibility: boolean; screen: boolean; pointW: number; pointH: number; pixelW: number; pixelH: number; displays: number }

export async function macCheck(path = helperPath()): Promise<MacGeometry | null> {
  if (!path) return null
  return JSON.parse((await run(path, ['check'])).trim())
}

export function macDriver(): DesktopDriver {
  let proc: ChildProcessWithoutNullStreams | null = null
  const waiting: ((line: string) => void)[] = []
  const listeners = new Set<(why: string) => void>()
  let geo: MacGeometry | null = null
  let shotW = 0, shotH = 0

  function serve(): ChildProcessWithoutNullStreams {
    if (proc && proc.exitCode === null) return proc
    const path = helperPath()
    if (!path) throw new Error(t('缺少屏幕助手程序 openfish-screen'))
    const p = spawn(path, ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] })
    createInterface({ input: p.stdout }).on('line', (line) => {
      if (line.startsWith('event ')) {
        const why = line.includes('esc') ? t('按了 Esc，她停下了') : t('你动了鼠标，她停下了')
        for (const fn of listeners) fn(why)
      } else waiting.shift()?.(line)
    })
    p.on('exit', () => {
      for (const w of waiting.splice(0)) w('err ' + t('助手程序退出了'))
      if (proc === p) proc = null
    })
    proc = p
    return p
  }
  function send(cmd: string): Promise<string> {
    const p = serve()
    return new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(t('助手程序没回应'))), 10_000)
      waiting.push((line) => {
        clearTimeout(timer)
        if (line.startsWith('err')) rej(new Error(line.slice(4) || t('操作失败')))
        else res(line.slice(3))
      })
      p.stdin.write(cmd + '\n')
    })
  }
  const pt = (x: number, y: number) => {
    if (!geo) throw new Error(t('还没有截过图'))
    const px = pxToPoint(x, shotW || geo.pixelW, geo.pointW), py = pxToPoint(y, shotH || geo.pixelH, geo.pointH)
    return `${px.toFixed(1)} ${py.toFixed(1)}`
  }

  return {
    kind: 'desktop',
    async available() {
      const path = helperPath()
      if (!path) return { ok: false, why: t('缺少屏幕助手程序（openfish-screen）。桌面版安装包里应该自带；开发时先运行 bash src/computer/build-helper.sh') }
      try {
        geo = await macCheck(path)
      } catch (e) {
        return { ok: false, why: t('屏幕助手程序打不开：{e}', { e: (e as Error).message.slice(0, 100) }) }
      }
      if (!geo!.accessibility) return { ok: false, why: t(SETTINGS_AX) }
      if (!geo!.screen) return { ok: false, why: t(SETTINGS_SCREEN) }
      return { ok: true, why: geo!.displays > 1 ? t('有好几块屏幕时只用主屏幕') : undefined }
    },
    async open(url) {
      serve()
      if (url) await run('/usr/bin/open', [url])
    },
    async screenshot() {
      geo ??= await macCheck()
      const dir = mkdtempSync(join(tmpdir(), 'of-shot-'))
      const file = join(dir, 's.jpg')
      try {
        await run('/usr/sbin/screencapture', ['-x', '-m', '-t', 'jpg', file])
        const data = readFileSync(file)
        const s = imageSize(data, 'image/jpeg')
        shotW = s.width ?? geo?.pixelW ?? 0
        shotH = s.height ?? geo?.pixelH ?? 0
        return { data, mime: 'image/jpeg', width: shotW, height: shotH }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    async act(a: ScreenAction) {
      switch (a.type) {
        case 'click': return void (await send(`click ${pt(a.x, a.y)} 1`))
        case 'double_click': return void (await send(`click ${pt(a.x, a.y)} 2`))
        case 'right_click': return void (await send(`rclick ${pt(a.x, a.y)}`))
        case 'move': return void (await send(`move ${pt(a.x, a.y)}`))
        case 'drag': return void (await send(`drag ${pt(a.x, a.y)} ${pt(a.toX, a.toY)}`))
        case 'scroll': {
          const s = geo && shotW ? geo.pointW / shotW : 1
          return void (await send(`scroll ${pt(a.x, a.y)} ${Math.round(a.dx * s)} ${Math.round(a.dy * s)}`))
        }
        case 'key': return void (await send(`key ${a.keys.replace(/\s+/g, '')}`))
        case 'type': return void (await send(`type ${Buffer.from(a.text, 'utf8').toString('base64')}`))
        case 'wait': return new Promise((r) => setTimeout(r, Math.min(a.ms, 30_000)))
      }
    },
    async at(x, y) {
      const r = (await send(`at ${pt(x, y)}`)).trim()
      return r && r !== 'null' ? JSON.parse(r) : null
    },
    async info() {
      return { title: t('电脑屏幕') }
    },
    async close() {
      proc?.stdin.end()
      proc?.kill()
      proc = null
    },
    onInterrupt(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
  }
}
