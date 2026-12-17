import { mkdirSync, appendFileSync, statSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { App, ConfigStore } from '../types.ts'
import { openDb } from './db.ts'
import { createConfig } from './config.ts'
import { createBus } from './bus.ts'
import { createLlm, type CoreLlm } from './llm.ts'

export const defaultHome = () => process.env.OPENFISH_HOME || join(homedir(), '.openfish')

const SECRET = /\b(sk-[A-Za-z0-9_-]{6,}|Bearer\s+\S+)/g
// i18n-ok: text for the model
export const scrub = (s: string) => s.replace(SECRET, '[已隐藏]')

/**
 * The part of App that exists before any other module: home, db, config, bus, llm, log.
 * memory/tools/life/agent are filled in afterwards by main.ts (tests may fill them with stubs).
 */
export function createBaseApp(home = defaultHome(), opts: { quiet?: boolean; config?: ConfigStore; petId?: string } = {}): App & { llm: CoreLlm } {
  mkdirSync(join(home, 'logs'), { recursive: true })
  const logFile = join(home, 'logs', 'openfish.log')
  const log = (scope: string, msg: string, extra?: unknown) => {
    let line = `${new Date().toISOString()} [${opts.petId && opts.petId !== 'main' ? opts.petId + ':' : ''}${scope}] ${msg}`
    if (extra !== undefined) {
      try {
        line += ' ' + (extra instanceof Error ? extra.stack ?? extra.message : JSON.stringify(extra))
      } catch {}
    }
    line = scrub(line)
    try {
      if ((statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > 5_000_000) renameSync(logFile, logFile + '.1')
      appendFileSync(logFile, line + '\n')
    } catch {}
    if (!opts.quiet && process.env.OPENFISH_DEBUG) console.log(line)
  }
  const db = openDb(home)
  const config = opts.config ?? createConfig(home)
  const bus = createBus((e) => log('bus', '事件处理出错', e))
  const app = { home, db, config, bus, log } as unknown as App & { llm: CoreLlm }
  if (opts.petId) app.petId = opts.petId
  app.llm = createLlm(app)
  return app
}
