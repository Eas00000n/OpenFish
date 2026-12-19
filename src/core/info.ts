import { readFileSync } from 'node:fs'
import type { App, ContextStats, Lang, ThinkingLevel } from '../types.ts'
import type { CoreLlm } from './llm.ts'
import { kvGet } from './db.ts'
import { presetOf } from './providers.ts'
import { MIN_CONTEXT } from './settings.ts'
import { SERVER_VERSION } from './version.ts'
import { tFor } from '../i18n/index.ts'

const APP_VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? '')
  } catch {
    return ''
  }
})()

/** Live values one pet can tell about herself (for her settings tool and the help skill). Never holds a key. */
export interface LiveInfo {
  petId: string; name: string; lang: Lang; uiLanguage: Lang | 'system'
  model: { providerId: string; providerName: string; model: string; utilityModel: string; thinking: ThinkingLevel; vision: boolean; own: boolean; hasKey: boolean }
  context: ContextStats & { wanted: number; modelLimit: number | null; min: number; max: number; choices: number[] }
  versions: { server: number; app: string }
  pets: number; rooms: number; dataDir: string; workspace: string
  ui: { theme: string; fontScale: number; showThinking: boolean }
  human: { typingSpeed: number; proactive: string; respectSleep: boolean }
  computer: { enabled: boolean; desktop: boolean; selfStart: boolean; maxMinutes: number; browserHidden: boolean }
  server: { port: number; lan: boolean }
}

export const CONTEXT_CHOICES = [128_000, 256_000, 512_000] // plus "as much as the model can"

export function liveInfo(app: App): LiveInfo {
  const c = app.config.get()
  const llm = app.llm as CoreLlm
  const limit = llm.modelInfo?.(c.provider.id, c.provider.model)?.contextTokens ?? null
  let name = ''
  try {
    name = app.life.profile()?.name ?? ''
  } catch {}
  const hub = app.hub as { pets?: { ids(): string[] }; rooms?: { list(): unknown[] } } | undefined
  let rooms = 0
  try {
    rooms = hub?.rooms?.list().length ?? 0
  } catch {}
  return {
    petId: app.petId ?? 'main', name, lang: c.lang ?? 'zh-CN', uiLanguage: c.ui.language ?? 'system',
    model: {
      providerId: c.provider.id, providerName: presetOf(c.provider.id) ? tFor(c.lang ?? 'zh-CN', presetOf(c.provider.id)!.name) : c.provider.baseUrl, model: c.provider.model, utilityModel: c.provider.utilityModel,
      thinking: c.human.thinking ?? 'low', vision: c.provider.vision, own: !!c.petProvider, hasKey: llm.hasKey?.() ?? !!c.provider.apiKey,
    },
    context: {
      ...app.agent.context(),
      wanted: Number(kvGet(app.db, 'context.wanted')) || c.context.maxTokens,
      modelLimit: limit, min: MIN_CONTEXT, max: limit ?? 2_000_000, choices: CONTEXT_CHOICES.filter((n) => !limit || n <= limit),
    },
    versions: { server: SERVER_VERSION, app: APP_VERSION },
    pets: hub?.pets?.ids().length ?? 1, rooms, dataDir: app.home, workspace: c.tools.workspace,
    ui: { theme: c.ui.theme, fontScale: c.ui.fontScale, showThinking: c.ui.showThinking },
    human: { typingSpeed: c.human.typingSpeed, proactive: c.human.proactive, respectSleep: c.human.respectSleep },
    computer: { enabled: c.computer.enabled, desktop: c.computer.desktop, selfStart: !!c.computer.selfStart, maxMinutes: c.computer.maxMinutes, browserHidden: !!c.computer.browserHidden },
    server: { port: c.server.port, lan: c.server.lan },
  }
}
