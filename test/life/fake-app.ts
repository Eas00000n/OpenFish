// A minimal App for life tests: in-memory DB, a bus that records events, a fake clock.
import { DatabaseSync } from 'node:sqlite'
import type { App, AppEvent, ChatMessage, Config, LlmRequest, LlmResult, MemoryItem } from '../../src/types.ts'
import { createLife } from '../../src/life/index.ts'
import { rng } from '../../src/life/util.ts'

export function fakeApp(o: { start?: number; seed?: number; llm?: (r: LlmRequest) => Promise<LlmResult>; memories?: MemoryItem[] } = {}) {
  const clock = { t: o.start ?? new Date(2026, 11, 14, 10, 0).getTime() }
  const events: AppEvent[] = []
  const listeners: ((e: AppEvent) => void)[] = []
  const config = {
    provider: { id: 'custom', baseUrl: '', apiKey: '', model: 'm', utilityModel: 'm', vision: false, keys: {} },
    context: { maxTokens: 256000, reserveTokens: 24000, keepRecentTokens: 32000 },
    human: { typingSpeed: 9, debounceMs: 1500, proactive: 'normal', respectSleep: true },
    tools: { workspace: '', approval: 'ask', disabled: [], searchProvider: '', searchKey: '' },
    ui: { fontScale: 1, sound: true, notifications: true, theme: 'system', showThinking: true, language: 'zh-CN' },
    computer: { enabled: true, desktop: false, maxMinutes: 30 }, server: { port: 0, lan: false }, onboarded: false,
  } as Config
  const proactiveCalls: string[] = []
  let reply: (instruction: string) => string = () => '刚想到你 // 在干嘛'
  const app = {
    home: '/nonexistent', db: new DatabaseSync(':memory:'),
    config: { get: () => config, patch: (p: any) => { Object.assign(config, p); if (p.human) config.human = { ...config.human, ...p.human }; return config } },
    bus: { emit: (e: AppEvent) => { events.push(e); listeners.forEach(f => f(e)) }, on: (f: any) => { listeners.push(f); return () => {} } },
    llm: { chat: o.llm ?? (async () => { throw new Error('no llm in tests') }), countTokens: (m: any) => JSON.stringify(m).length / 2 },
    memory: { list: () => o.memories ?? [] },
    agent: {
      proactive: async (instruction: string): Promise<ChatMessage[]> => {
        proactiveCalls.push(instruction)
        const text = reply(instruction)
        if (text === 'SKIP') return []
        const m: ChatMessage = { id: 'p' + proactiveCalls.length, role: 'pet', text, images: [], ts: clock.t, turnId: 't', proactive: true }
        app.bus.emit({ type: 'message', message: m })
        return [m]
      },
    },
    log: () => {},
  } as unknown as App
  const life = createLife(app, { now: () => clock.t, random: rng(o.seed ?? 7) })
  app.life = life
  return { app, life, clock, events, config, proactiveCalls, setReply: (f: (i: string) => string) => { reply = f } }
}
