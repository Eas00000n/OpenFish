// Stub memory/life/tools so core can be tested alone, plus a booted agent against the mock LLM.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { App, LifeApi, MemoryApi, Tool, ToolRegistry } from '../../src/types.ts'
import { createBaseApp } from '../../src/core/app.ts'
import { createAgent, type CoreAgent } from '../../src/core/agent.ts'
import { recallHistoryTool } from '../../src/core/context.ts'

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
export const tmpHome = (p = 'of-core-') => mkdtempSync(join(tmpdir(), p))

export function stubRegistry(): ToolRegistry {
  const m = new Map<string, Tool>()
  return {
    register: (t) => void m.set(t.name, t),
    defs: () => [...m.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
    get: (n) => m.get(n),
  }
}

export function stubLife(o: { persona?: string } = {}): LifeApi & { clock: number; userMessages: string[] } {
  const life = {
    clock: 0,
    userMessages: [] as string[],
    questions: () => [],
    hatch: async () => ({ profile: life.profile()!, intro: '你好呀//我是测试鱼' }),
    profile: () => ({ name: '测试鱼', species: '鱼', avatar: '', tagline: '', userName: '小明', bornAt: 0 }),
    persona: () => o.persona ?? '你是一条叫测试鱼的鱼。说话很短。'.repeat(20),
    editPersona: () => {},
    status: () => ({ activity: 'chat', text: '在聊天', mood: '好', moodEmoji: '🙂', energy: 50, hunger: 50, affection: 50, asleep: false, since: 0 }),
    today: () => [],
    nowNote: () => `现在是第 ${++life.clock} 分钟`,
    shapeReply: (raw: string) => ({
      bubbles: /^\s*SKIP\s*$/.test(raw) ? [] : raw.split(/\n\s*\/\/\s*\n/).map((s) => s.trim()).filter(Boolean).map((text) => ({ text, delayMs: 1 })),
      moodDelta: 0,
    }),
    onUserMessage: (t: string) => void life.userMessages.push(t),
    start: () => {},
    stop: () => {},
  }
  return life
}

export function stubMemory(app: App): MemoryApi & { flushed: number[]; recallText: string } {
  const mem = {
    flushed: [] as number[],
    recallText: '',
    snapshot: () => '- 小明喜欢猫\n- 小明住在杭州',
    recall: async () => mem.recallText,
    searchArchive: (q: string, o?: { limit?: number }) =>
      (app.db.prepare("SELECT seq, ts, role, text FROM archive WHERE text LIKE ? ORDER BY seq DESC LIMIT ?").all(`%${q}%`, o?.limit ?? 8) as any[]).map((r) => ({ ...r, context: '' })),
    afterTurn: () => {},
    flush: async (upto: number) => void mem.flushed.push(upto),
    list: () => [],
    add: () => { throw new Error('no') },
    update: () => { throw new Error('no') },
    remove: () => {},
  }
  return mem
}

export const echoTool: Tool = {
  name: 'echo',
  description: '原样返回',
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  label: (a) => `回声：${a.text}`,
  run: async (a) => ({ text: `回声：${a.text}` }),
}
export const dangerTool: Tool = {
  name: 'danger',
  description: '危险操作，要问',
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  label: () => '危险操作',
  approval: () => ({ title: '要做危险的事', detail: '真的吗', risk: 'command' }),
  run: async () => ({ text: '做完了' }),
}

export function bootCore(home: string, mockUrl: string, conf: Parameters<App['config']['patch']>[0] = {}) {
  const app = createBaseApp(home, { quiet: true })
  app.config.patch({ human: { debounceMs: 30 } })
  app.config.patch(conf)
  // never the real API in tests; the key is bound to the mock's address
  app.config.patch({ provider: { baseUrl: mockUrl, apiKey: conf.provider?.apiKey ?? 'test' } })
  app.tools = stubRegistry()
  const memory = stubMemory(app)
  app.memory = memory
  const life = stubLife()
  app.life = life
  const agent: CoreAgent = createAgent(app)
  app.agent = agent
  app.tools.register(echoTool)
  app.tools.register(dangerTool)
  app.tools.register(recallHistoryTool())
  agent.start()
  return { app, agent, memory, life }
}

/** messages part of a raw request body, byte for byte */
export const messagesRaw = (raw: string) => raw.slice(0, raw.search(/\],"(tools|max_tokens|tool_choice|response_format|thinking|stream)"/))
