import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createBaseApp, defaultHome } from './core/app.ts'
import { createAgent } from './core/agent.ts'
import { recallHistoryTool } from './core/context.ts'
import { startServer, lanAddresses } from './core/server.ts'
import { validateStartupWorkspace } from './core/settings.ts'
import { createMemory } from './memory/index.ts'
import { createTools } from './tools/index.ts'
import { createLife } from './life/index.ts'
import { createSkills } from './skills/index.ts'
import { createRooms } from './rooms/index.ts'
import { createChannels } from './channels/manager.ts'
import { getWeather } from './weather/index.ts'
import { createWardrobe } from './weather/wardrobe.ts'
import { createHub, type CoreHub, type PetHandle } from './core/hub.ts'
import { setLang, t } from './i18n/index.ts'
import type { App, ConfigStore, Hub } from './types.ts'

/** Builds one pet. Order matters: tools first, so memory and core can register theirs before the first chat. */
export function createApp(home = defaultHome(), opts: { quiet?: boolean; config?: ConfigStore; petId?: string; hub?: Hub } = {}) {
  const app = createBaseApp(home, opts) as App & ReturnType<typeof createBaseApp>
  if (opts.hub) app.hub = opts.hub
  app.tools = createTools(app)
  app.skills = createSkills(app)
  app.memory = createMemory(app)
  app.life = createLife(app)
  // round 4: one weather service for the whole data folder ('weather' events go out on the main pet's bus), clothes per pet
  const main = (opts.petId ?? 'main') === 'main'
  app.weather = getWeather(opts.hub?.home ?? home, main ? { emit: (w) => app.bus.emit({ type: 'weather', weather: w }) } : {})
  if (opts.hub) opts.hub.weather = app.weather
  app.wardrobe = createWardrobe(app)
  const agent = createAgent(app)
  app.agent = agent
  if (!app.tools.get('recall_history')) app.tools.register(recallHistoryTool())
  return { app, agent }
}

/** src/activity/ is optional: the app works without it (no computer use). Loaded once, used by every pet. */
let activityModule: { createActivity?: (app: App) => App['activity'] } | null | undefined
async function loadActivity(log: (m: string, e: unknown) => void) {
  if (activityModule !== undefined) return activityModule
  const path = './activity/index.ts'
  try {
    activityModule = await import(path)
  } catch (e) {
    activityModule = null
    if ((e as NodeJS.ErrnoException)?.code !== 'ERR_MODULE_NOT_FOUND') log('电脑操作模块加载失败', e)
  }
  return activityModule
}

export interface StartOptions { home?: string; port?: number; screens?: App['screens']; quiet?: boolean }
export interface Started { hub: CoreHub; app: App; url: string; port: number; stop(): Promise<void> }

/** One pet, started: agent, reminders, life clock; stop() undoes all of it and closes her database. */
function startPet(o: { dir: string; petId: string; config: ConfigStore; hub: CoreHub }, screens: App['screens'] | undefined, quiet?: boolean): PetHandle {
  const { app, agent } = createApp(o.dir, { quiet, config: o.config, petId: o.petId, hub: o.hub })
  try {
    if (screens) app.screens = screens // one shared window for all pets (the hub lets one use it at a time)
    const act = activityModule?.createActivity
    if (typeof act === 'function') app.activity = act(app)
    agent.start()
    app.tools.start?.()
    app.life.start()
  } catch (e) {
    try {
      app.life.stop()
      app.tools.stop?.()
      app.db.close()
    } catch {}
    throw e
  }
  return {
    app,
    async stop() {
      try {
        app.life.stop()
        app.tools.stop?.()
        const a = app.activity as (App['activity'] & { shutdown?: () => Promise<void> }) | undefined
        await Promise.resolve(a?.shutdown ? a.shutdown() : a?.stop()).catch((e) => app.log('main', '停止电脑操作出错', e))
        await agent.shutdown()
        ;(app.memory as { close?: () => void }).close?.()
      } catch (e) {
        app.log('main', '关闭时出错', e)
      }
      try {
        app.db.close()
      } catch {}
    },
  }
}

/** Restricts data directory (0700) and existing sensitive state files (0600) on POSIX systems. */
export function hardenDataDir(home: string): void {
  if (process.platform === 'win32') return
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    chmodSync(home, 0o700)
  } catch {}
  for (const d of ['logs', 'pets']) {
    try {
      const p = join(home, d)
      if (existsSync(p)) chmodSync(p, 0o700)
    } catch {}
  }
  const files = [
    'config.json', 'pet.json', 'channels.json', 'weather.json',
    'openfish.db', 'openfish.db-wal', 'openfish.db-shm',
    'hub.db', 'hub.db-wal', 'hub.db-shm',
    'rooms.db', 'rooms.db-wal', 'rooms.db-shm',
    'stats.db', 'stats.db-wal', 'stats.db-shm',
    join('logs', 'openfish.log'), join('logs', 'openfish.log.1'),
  ]
  for (const f of files) {
    try {
      const p = join(home, f)
      if (existsSync(p)) chmodSync(p, 0o600)
    } catch {}
  }
}

/**
 * Starts everything (used by the CLI and by the desktop shell): the hub with all pets, group chats and the server.
 * Never exits the process and does not depend on the working directory; throws with a Chinese message if it cannot start.
 */
export async function startOpenFish(o: StartOptions = {}): Promise<Started> {
  const home = o.home ?? defaultHome()
  if (process.platform !== 'win32') process.umask(0o077)
  hardenDataDir(home)
  const screens = o.screens ? { ...o.screens } : undefined
  await loadActivity(() => {})
  const hub = createHub(home, { quiet: o.quiet, makePet: (p) => startPet(p, screens, o.quiet) })
  validateStartupWorkspace(hub.config, home, (s, m, e) => hub.log(s, m, e))
  setLang(hub.config.get().ui.language ?? 'system')
  hub.start()
  try {
    hub.rooms = createRooms(hub) ?? undefined
  } catch (e) {
    hub.log('main', '群聊模块启动失败', e)
  }
  // chat apps (Telegram / QQ / WeChat): bots of every pet, started from <home>/channels.json
  let channels: Awaited<ReturnType<typeof createChannels>> | null = null
  try {
    channels = await createChannels(hub)
  } catch (e) {
    hub.log('main', '聊天软件模块启动失败', e)
  }
  const app = hub.pet(hub.defaultPet())
  let srv
  try {
    srv = await startServer(hub, o.port !== undefined ? { port: o.port } : {})
  } catch (e) {
    await channels?.shutdown().catch(() => {})
    await hub.rooms?.shutdown().catch(() => {})
    await hub.shutdown()
    const code = (e as NodeJS.ErrnoException).code
    throw new Error(code === 'EADDRINUSE' ? t('端口被别的程序占用了') : t('启动失败：{msg}', { msg: (e as Error).message }))
  }
  hub.log('main', `启动，端口 ${srv.port}`)
  let stopped: Promise<void> | null = null
  const stop = () =>
    (stopped ??= (async () => {
      hub.log('main', '关闭')
      try {
        await channels?.shutdown().catch((e) => hub.log('main', '关聊天软件出错', e))
        await hub.rooms?.shutdown().catch((e) => hub.log('main', '关群聊出错', e))
        await srv.close()
        await hub.shutdown()
      } catch (e) {
        hub.log('main', '关闭时出错', e)
      }
    })())
  return { hub, app, url: `http://localhost:${srv.port}`, port: srv.port, stop }
}

export async function main() {
  const home = defaultHome()
  let s: Started
  try {
    s = await startOpenFish({ home })
  } catch (e) {
    console.error((e as Error).message)
    process.exit(1)
  }
  const { app } = s
  const c = app.config.get()
  const ips = lanAddresses()
  const want = c.server.port
  console.log(`\n🐋 OpenFish 启动好了${s.port !== want ? `（${want} 端口被占用，换成了 ${s.port}）` : ''}\n`)
  console.log(`  在这台电脑上打开：  http://localhost:${s.port}`)
  if (c.server.lan && ips.length) {
    console.log(`  手机（连同一个 Wi‑Fi）打开：  http://${ips[0]}:${s.port}`)
    console.log(`  第一次用手机要配对：在电脑上打开「设置 → 手机配对」，用手机扫码。`)
  } else if (!c.server.lan) console.log('  局域网访问关着，手机连不上；可以在「设置」里打开。')
  if (!app.config.get().provider.apiKey) console.log('\n  还没有填 API key：打开上面的地址，按提示填一下就能聊天了。')
  console.log(`\n  数据都存在：${home}`)
  console.log('  按 Ctrl+C 关掉。\n')

  let stopping = false
  const shutdown = async (sig: string) => {
    if (stopping) return process.exit(1)
    stopping = true
    console.log('\n正在关闭，等她把话说完……')
    app.log('main', `收到 ${sig}`)
    setTimeout(() => process.exit(0), 8000).unref()
    await s.stop()
    console.log('拜拜 👋')
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('unhandledRejection', (e) => app.log('main', '未处理的异常', e))
}

const entry = process.argv[1]
if (entry && (import.meta.url === pathToFileURL(entry).href || /[/\\]src[/\\]main\.ts$/.test(entry))) void main()
