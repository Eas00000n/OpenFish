// Runs the OpenFish server inside an Electron utility process, so database work and model streams never
// make the window stutter. Talks to the main process over parentPort:
//   main -> here: {t:'start', home} {t:'call', id, fn, args} {t:'screen:r', id, ok, v|e} {t:'stop'}
//   here -> main: {t:'ready', url, port, info} {t:'fail', message} {t:'event', e, info?} {t:'screen', id, m, a} {t:'r', id, ok, v|e} {t:'stopped'}
import { startOpenFish, type Started } from '../../src/main.ts'
import type { AppEvent, ScreenAction, ScreenDriver } from '../../src/types.ts'

interface Port { postMessage(m: unknown): void; on(ev: 'message', fn: (e: { data: any }) => void): void }
const port = (process as unknown as { parentPort: Port }).parentPort

let started: Started | null = null
let seq = 0
const pending = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()

/** The browser driver lives in the main process (it needs windows); this forwards every call there. */
function remoteScreen(kind: 'browser'): ScreenDriver {
  const call = (m: string, ...a: unknown[]) =>
    new Promise<any>((ok, no) => {
      const id = ++seq
      pending.set(id, { ok, no })
      port.postMessage({ t: 'screen', id, m, a })
    })
  return {
    kind,
    available: () => call('available'),
    open: (url?: string) => call('open', url),
    screenshot: async () => {
      const s = await call('screenshot')
      return { ...s, data: Buffer.from(s.data) }
    },
    act: (a: ScreenAction) => call('act', a),
    info: () => call('info'),
    close: () => call('close'),
    text: () => call('text'),
    at: (x: number, y: number) => call('at', x, y),
  }
}

function info() {
  if (!started) return null
  const { app } = started
  const c = app.config.get()
  const p = app.life.profile()
  return {
    name: p?.name || '大肥鱼',
    avatar: p?.avatar ?? '',
    status: app.life.status(),
    proactive: c.human.proactive,
    notifications: c.ui.notifications,
    sound: c.ui.sound,
    theme: c.ui.theme,
    workspace: c.tools.workspace,
    onboarded: c.onboarded,
  }
}

const FORWARD = new Set<AppEvent['type']>(['message', 'status', 'activity'])

const calls: Record<string, (...a: any[]) => unknown> = {
  info,
  setProactive(off: boolean, restore?: string) {
    const app = started!.app
    app.config.patch({ human: { proactive: off ? 'off' : ((restore as 'normal') || 'normal') } })
    return info()
  },
  async stopActivity(id?: string) {
    await started!.app.activity?.stop(id)
  },
  async resumeActivity(id: string) {
    await started!.app.activity?.resume(id)
  },
}

port.on('message', async ({ data: m }) => {
  if (m.t === 'start') {
    try {
      started = await startOpenFish({ home: m.home, quiet: true, screens: { browser: remoteScreen('browser') } })
      started.app.bus.on((e) => {
        if (!FORWARD.has(e.type)) return
        port.postMessage({ t: 'event', e, info: e.type === 'status' ? info() : undefined })
      })
      port.postMessage({ t: 'ready', url: started.url, port: started.port, info: info() })
    } catch (e) {
      port.postMessage({ t: 'fail', message: (e as Error).message })
    }
  } else if (m.t === 'screen:r') {
    const p = pending.get(m.id)
    pending.delete(m.id)
    if (m.ok) p?.ok(m.v)
    else p?.no(new Error(m.e))
  } else if (m.t === 'call') {
    try {
      port.postMessage({ t: 'r', id: m.id, ok: true, v: await calls[m.fn]!(...(m.args ?? [])) })
    } catch (e) {
      port.postMessage({ t: 'r', id: m.id, ok: false, e: (e as Error).message })
    }
  } else if (m.t === 'stop') {
    await started?.stop()
    port.postMessage({ t: 'stopped' })
    process.exit(0)
  }
})
