// Runs the OpenFish server inside an Electron utility process, so database work and model streams never
// make the window stutter. Talks to the main process over parentPort:
//   main -> here: {t:'start', home} {t:'call', id, fn, args} {t:'screen:r', id, ok, v|e} {t:'stop'}
//   here -> main: {t:'ready', url, port, info} {t:'fail', message} {t:'event', e} {t:'info', info} {t:'screen', id, m, a} {t:'r', id, ok, v|e} {t:'stopped'}
// Events for the shell are slimmed down here: pets and rooms lists (names, avatars, unread, muted), pet bubbles and
// group bubbles from pets (for notifications), activities (for her browser window).
import { startOpenFish, type Started } from '../../src/main.ts'
import type { PetSummary, Room, ScreenAction, ScreenDriver, WireEvent } from '../../src/types.ts'
import type { ShellInfo, ShellPet, ShellRoom } from './shell-types.ts'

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

const slimPets = (l: PetSummary[]): ShellPet[] =>
  l.map((p) => ({
    id: p.id, name: p.profile?.name ?? '', avatar: p.profile?.avatar ?? '', onboarded: p.onboarded, muted: p.muted, unread: p.unread,
    status: p.status ? `${p.status.moodEmoji ?? ''} ${p.status.busyWith || p.status.text || ''}`.trim() : '',
  }))
const slimRooms = (l: Room[]): ShellRoom[] => l.map((r) => ({ id: r.id, name: r.name, members: r.members, muted: r.muted, unread: r.unread }))

function info(): ShellInfo | null {
  if (!started) return null
  const { hub } = started
  const c = hub.config.get()
  const main = hub.pets.summary(hub.defaultPet() ?? 'main')
  return {
    language: c.ui.language ?? 'system',
    notifications: c.ui.notifications,
    sound: c.ui.sound,
    theme: c.ui.theme,
    workspace: c.tools.workspace,
    mainProactive: started.app.config.get().human.proactive,
    mainName: main?.profile?.name ?? '',
    pets: slimPets(hub.pets.list()),
    rooms: slimRooms(hub.rooms?.list() ?? []),
  }
}

function forward(e: WireEvent) {
  switch (e.type) {
    case 'pets':
      return port.postMessage({ t: 'event', e: { type: 'pets', pets: slimPets(e.pets) } })
    case 'rooms':
      return port.postMessage({ t: 'event', e: { type: 'rooms', rooms: slimRooms(e.rooms) } })
    case 'room_message': {
      const m = e.message
      if (m.from === 'user' || m.from === 'system') return
      return port.postMessage({ t: 'event', e: { type: 'room_message', roomId: m.roomId, from: m.from, text: m.text, sticker: m.sticker, images: m.images.length } })
    }
    case 'message': {
      const m = e.message
      if (m.role !== 'pet') return
      return port.postMessage({ t: 'event', e: { type: 'message', petId: e.petId, text: m.text, sticker: m.sticker, images: m.images.length } })
    }
    case 'activity':
      return port.postMessage({ t: 'event', e: { type: 'activity', petId: e.petId, activity: e.activity } })
  }
}

/** The activities of the pet that uses her browser window (the bar's 停下 / 我好了 belong to it). */
function activityOf(petId?: string) {
  const hub = started!.hub
  const id = petId ?? hub.windowOwner()?.petId
  return (id ? hub.pets.get(id) : started!.app)?.activity
}

type Level = 'off' | 'low' | 'normal' | 'high'
const calls: Record<string, (...a: any[]) => unknown> = {
  info,
  /** The tray's 「暂停主动消息」 for every pet. Pausing returns each pet's level before, so resuming can bring it back. */
  setProactive(off: boolean, before: Record<string, Level> = {}) {
    const hub = started!.hub
    const was: Record<string, Level> = {}
    for (const id of hub.pets.ids()) {
      const app = hub.pets.get(id)
      if (!app) continue
      const cur = app.config.get().human.proactive
      if (off) {
        if (cur !== 'off') was[id] = cur
        if (cur !== 'off') app.config.patch({ human: { proactive: 'off' } })
      } else if (cur === 'off') app.config.patch({ human: { proactive: before[id] || 'normal' } })
    }
    return was
  },
  async stopActivity(id?: string, petId?: string) {
    await activityOf(petId)?.stop(id)
  },
  async resumeActivity(id: string, petId?: string) {
    await activityOf(petId)?.resume(id)
  },
  setBrowserSound(on: boolean) {
    const next = !!on
    started?.hub.config.patch({ computer: { browserSound: next } })
    for (const app of started?.hub.pets.loaded() ?? []) {
      app.bus.emit({ type: 'settings', patch: { computer: { browserSound: next } } })
    }
  },
}

port.on('message', async ({ data: m }) => {
  if (m.t === 'start') {
    try {
      if (typeof m.workspace === 'string' && m.workspace && !process.env.OPENFISH_WORKSPACE) {
        process.env.OPENFISH_WORKSPACE = m.workspace
      }
      started = await startOpenFish({ home: m.home, quiet: true, screens: { browser: remoteScreen('browser') } })
      started.hub.on(forward)
      // Language, notification and sound switches act in the shell at once, whoever changed them (settings page or she herself).
      const cfg = started.hub.config
      const patch = cfg.patch.bind(cfg)
      let queued = false
      cfg.patch = (p) => {
        const r = patch(p)
        if (p.computer && 'browserSound' in p.computer) {
          port.postMessage({ t: 'browserSound', sound: !!(r.computer?.browserSound ?? p.computer.browserSound) })
        }
        if (p.computer && 'browserHidden' in p.computer) {
          port.postMessage({ t: 'browserHidden', hidden: !!(r.computer?.browserHidden ?? p.computer.browserHidden) })
        }
        if ((p.ui || p.tools) && !queued) {
          queued = true
          setTimeout(() => {
            queued = false
            port.postMessage({ t: 'info', info: info() })
          }, 50)
        }
        return r
      }
      port.postMessage({ t: 'ready', url: started.url, port: started.port, info: info(), browserSound: !!started.hub.config.get().computer?.browserSound, browserHidden: !!started.hub.config.get().computer?.browserHidden })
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
