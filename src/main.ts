import { pathToFileURL } from 'node:url'
import { createBaseApp, defaultHome } from './core/app.ts'
import { createAgent } from './core/agent.ts'
import { recallHistoryTool } from './core/context.ts'
import { startServer, lanAddresses } from './core/server.ts'
import { createMemory } from './memory/index.ts'
import { createTools } from './tools/index.ts'
import { createLife } from './life/index.ts'
import type { App } from './types.ts'

/** Builds the whole app. Order matters: tools first, so memory and core can register theirs before the first chat. */
export function createApp(home = defaultHome(), opts: { quiet?: boolean } = {}) {
  const app = createBaseApp(home, opts) as App & ReturnType<typeof createBaseApp>
  app.tools = createTools(app)
  app.memory = createMemory(app)
  app.life = createLife(app)
  const agent = createAgent(app)
  app.agent = agent
  if (!app.tools.get('recall_history')) app.tools.register(recallHistoryTool())
  return { app, agent }
}

/** src/activity/ is optional: the app works without it (no computer use). */
async function loadActivity(app: App) {
  const path = './activity/index.ts'
  try {
    const m = await import(path)
    if (typeof m.createActivity === 'function') app.activity = m.createActivity(app)
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ERR_MODULE_NOT_FOUND') app.log('main', '电脑操作模块加载失败', e)
  }
}

export interface StartOptions { home?: string; port?: number; screens?: App['screens']; quiet?: boolean }
export interface Started { app: App; url: string; port: number; stop(): Promise<void> }

/**
 * Starts everything (used by the CLI and by the desktop shell). Never exits the process and
 * does not depend on the working directory; throws with a Chinese message if it cannot start.
 */
export async function startOpenFish(o: StartOptions = {}): Promise<Started> {
  const home = o.home ?? defaultHome()
  const { app, agent } = createApp(home, { quiet: o.quiet })
  if (o.screens) app.screens = { ...o.screens }
  await loadActivity(app)
  agent.start()
  app.tools.start?.()
  app.life.start()
  let srv
  try {
    srv = await startServer(app, o.port !== undefined ? { port: o.port } : {})
  } catch (e) {
    app.life.stop()
    app.tools.stop?.()
    await agent.shutdown()
    app.db.close()
    const code = (e as NodeJS.ErrnoException).code
    throw new Error(code === 'EADDRINUSE' ? '端口被别的程序占用了' : `启动失败：${(e as Error).message}`)
  }
  app.log('main', `启动，端口 ${srv.port}`)
  let stopped: Promise<void> | null = null
  const stop = () =>
    (stopped ??= (async () => {
      app.log('main', '关闭')
      try {
        app.life.stop()
        app.tools.stop?.()
        const act = app.activity as (App['activity'] & { shutdown?: () => Promise<void> }) | undefined
        await Promise.resolve(act?.shutdown ? act.shutdown() : act?.stop()).catch((e) => app.log('main', '停止电脑操作出错', e))
        await agent.shutdown()
        ;(app.memory as { close?: () => void }).close?.()
        await srv.close()
        app.db.close()
      } catch (e) {
        app.log('main', '关闭时出错', e)
      }
    })())
  return { app, url: `http://localhost:${srv.port}`, port: srv.port, stop }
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
