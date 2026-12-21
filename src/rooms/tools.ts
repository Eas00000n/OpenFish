// i18n-prompts: tool texts for the model; results are read by the pet, never shown to people.
// Tools in a room: read-only only. Her private chat history (recall_history) is not offered; memory goes through
// the privacy filter; the room log only from the moment she joined.
import type { App, LlmToolDef, Tool } from '../types.ts'
import type { Store } from './store.ts'
import { recallForRoom } from './privacy.ts'

const BORROWED = ['web_search', 'web_fetch', 'current_time', 'use_skill', 'openfish_settings']

export type RoomToolOutput = string | { text: string; images?: string[] }
export interface RoomTool { def: LlmToolDef; run(args: any, signal: AbortSignal): Promise<RoomToolOutput> }

export function roomTools(o: { pet: App; store: Store; roomId: string; joinedSeq: () => number; nameOf: (from: string) => string }): Map<string, RoomTool> {
  const out = new Map<string, RoomTool>()
  const disabled = new Set(o.pet.config.get().tools?.disabled ?? [])
  for (const name of BORROWED) {
    let t: Tool | undefined
    try {
      t = o.pet.tools?.get(name)
    } catch {}
    if (!t || disabled.has(name)) continue
    const tool = t
    out.set(name, {
      def: { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } },
      async run(args, signal) {
        if (tool.approval?.(args, o.pet)) return '这个在群里不能用。'
        const r = await tool.run(args, { app: o.pet, turnId: 'room_' + o.roomId, signal })
        return r.images?.length ? { text: r.text, images: r.images } : r.text
      },
    })
  }
  out.set('room_history', {
    def: {
      type: 'function',
      function: {
        name: 'room_history',
        description: '翻这个群的聊天记录（你进群以后的；所有原话都存着，就算已经整理成笔记也能找到）。用 query 搜关键词。',
        parameters: { type: 'object', properties: { query: { type: 'string', description: '要找的词，比如人名、东西、事情' } }, required: ['query'] },
      },
    },
    async run(args) {
      const q = String(args?.query ?? '').trim().slice(0, 50)
      if (!q) return '要给一个关键词'
      const hits = o.store.search(o.roomId, q, Math.max(0, o.joinedSeq() - 1), 12)
      if (!hits.length) return `群里没找到「${q}」`
      return hits.reverse().map((m) => `#${m.seq} ${new Date(m.ts).toLocaleString('zh-CN', { hour12: false })} [${o.nameOf(m.from)}] ${m.text.slice(0, 300)}`).join('\n')
    },
  })
  out.set('recall_memory', {
    def: {
      type: 'function',
      function: {
        name: 'recall_memory',
        description: '翻一翻你的长期记忆（在群里只能想起能在群里说的事）。',
        parameters: { type: 'object', properties: { query: { type: 'string', description: '想找的事，几个关键词' } }, required: ['query'] },
      },
    },
    async run(args) {
      const lines = recallForRoom(o.pet, o.roomId, String(args?.query ?? ''), 8)
      return lines.length ? lines.map((l) => `- ${l}`).join('\n') : '没想起来什么能在群里说的。'
    },
  })
  return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1)))
}
