// Each pet's own context in a room, built like her 1:1 context so the provider can cache it:
//   system: her persona (frozen) | system: room rules + members + notes of earlier parts (frozen) | her room log, append-only | this call
// Only a new segment (after compaction) changes the frozen part. Compaction reuses the layered idea of core:
// room facts are flushed into memory first, then a summary appended to the cached prefix, a check pass, and the recent tail stays verbatim.
import type { App, LlmMessage, LlmToolDef } from '../types.ts'
import type { CoreLlm, CoreLlmRequest } from '../core/llm.ts'
import { findCut } from '../core/compact.ts'
import type { Store } from './store.ts'

export interface Section { fromN: number; toN: number; fromTs: number; toTs: number; text: string }
export interface Seg { id: number; startN: number; persona: string; misc: string; toolsJson: string; sections: Section[] }
export interface LogRow { n: number; ts: number; role: string; json: string; uptoSeq: number }

export function createPetCtx(store: Store, roomId: string, petId: string) {
  const db = store.db
  const loadSeg = (): Seg | null => {
    const r = db.prepare('SELECT * FROM pctx_seg WHERE room_id = ? AND pet_id = ? ORDER BY id DESC LIMIT 1').get(roomId, petId) as any
    return r ? { id: Number(r.id), startN: Number(r.start_n), persona: r.persona, misc: r.misc, toolsJson: r.tools_json, sections: JSON.parse(r.sections || '[]') } : null
  }
  const tok = new Map<number, number>()
  const ctx = {
    seg: loadSeg,
    startSeg(p: { persona: string; misc: string; tools: LlmToolDef[]; sections: Section[]; startN: number; reason: string; ts: number }): Seg {
      const toolsJson = JSON.stringify(p.tools)
      const r = db.prepare('INSERT INTO pctx_seg(room_id, pet_id, started_at, start_n, persona, misc, tools_json, sections, reason) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(roomId, petId, p.ts, p.startN, p.persona, p.misc, toolsJson, JSON.stringify(p.sections), p.reason)
      return { id: Number(r.lastInsertRowid), startN: p.startN, persona: p.persona, misc: p.misc, toolsJson, sections: p.sections }
    },
    rows(seg: Seg): LogRow[] {
      return (db.prepare('SELECT n, ts, role, llm_json, upto_seq FROM pctx_log WHERE room_id = ? AND pet_id = ? AND n >= ? ORDER BY n').all(roomId, petId, seg.startN) as any[])
        .map((r) => ({ n: Number(r.n), ts: Number(r.ts), role: r.role, json: r.llm_json, uptoSeq: Number(r.upto_seq) }))
    },
    nextN: () => Number((db.prepare('SELECT COALESCE(MAX(n), 0) + 1 AS n FROM pctx_log').get() as any).n),
    /** Highest room seq she has read. */
    seen: (): number => Number((db.prepare('SELECT MAX(upto_seq) AS s FROM pctx_log WHERE room_id = ? AND pet_id = ?').get(roomId, petId) as any)?.s ?? 0),
    append(msgs: LlmMessage[], uptoSeq: number, ts: number) {
      const ins = db.prepare('INSERT INTO pctx_log(room_id, pet_id, ts, role, llm_json, upto_seq) VALUES(?,?,?,?,?,?)')
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const m of msgs) ins.run(roomId, petId, ts, m.role, JSON.stringify(m.role === 'assistant' && typeof m.reasoning_content !== 'string' ? { ...m, reasoning_content: '' } : m), uptoSeq)
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
    request(seg: Seg, extra: LlmMessage[], o: Partial<CoreLlmRequest>): CoreLlmRequest {
      const tools = JSON.parse(seg.toolsJson) as LlmToolDef[]
      return {
        purpose: 'room',
        ...o,
        messages: [{ role: 'system', content: seg.persona }, { role: 'system', content: seg.misc }, ...ctx.rows(seg).map((r) => JSON.parse(r.json) as LlmMessage), ...extra],
        tools: tools.length ? tools : undefined,
      }
    },
    tokens(pet: App, seg: Seg, extra: LlmMessage[] = []): number {
      const llm = pet.llm
      let n = llm.countTokens(seg.persona) + llm.countTokens(seg.misc) + llm.countTokens(seg.toolsJson)
      for (const r of ctx.rows(seg)) {
        let t = tok.get(r.n)
        if (t === undefined) tok.set(r.n, (t = llm.countTokens([JSON.parse(r.json)])))
        n += t
      }
      return n + (extra.length ? llm.countTokens(extra) : 0)
    },
  }
  return ctx
}
export type PetCtx = ReturnType<typeof createPetCtx>

/**
 * Turns the older part of her room log into notes and starts a new segment with them.
 * flush: extracts room facts into memory before the messages leave the context.
 */
export async function compactPetCtx(o: {
  pet: App; ctx: PetCtx; seg: Seg; keepTokens: number; now: number
  prompts: { summary: string; check: string }
  flush: () => Promise<void>
  call: (req: CoreLlmRequest) => Promise<{ message: LlmMessage }>
  misc: (sections: Section[]) => string; persona: () => string; tools: () => LlmToolDef[]
}): Promise<boolean> {
  const { ctx, seg } = o
  const rows = ctx.rows(seg)
  const tokens = (r: LogRow) => o.pet.llm.countTokens([JSON.parse(r.json)])
  const cut = findCut(rows.map((r) => ({ ...r, seq: r.n, id: String(r.n), turnId: '', text: '', hidden: 0 })), o.keepTokens, (r) => tokens(r as unknown as LogRow))
  if (cut <= 0) return false
  await o.flush().catch(() => {})
  const dropped = rows.slice(0, cut)
  const ask: LlmMessage = { role: 'user', content: o.prompts.summary }
  const r1 = await o.call(ctx.request(seg, [ask], { purpose: 'room.compact', toolChoice: 'none', maxTokens: 3000, thinking: 'off' }))
  let text = String(r1.message.content ?? '').trim()
  if (!text) return false
  try {
    const r2 = await o.call(ctx.request(seg, [ask, { role: 'assistant', content: text, reasoning_content: '' }, { role: 'user', content: o.prompts.check }], { purpose: 'room.compact', toolChoice: 'none', maxTokens: 1500, thinking: 'off' }))
    const check = String(r2.message.content ?? '').trim()
    if (check && !/^[-\s]*(?:无|none)[。.]?$/i.test(check)) text += `\n## +\n${check}`
  } catch {}
  let sections: Section[] = [...seg.sections, { fromN: dropped[0].n, toN: dropped.at(-1)!.n, fromTs: dropped[0].ts, toTs: dropped.at(-1)!.ts, text }]
  // Old notes are kept as written; past a size they are cut from the oldest end (the room log keeps every word).
  const llm = o.pet.llm as CoreLlm
  while (sections.length > 1 && sections.reduce((a, s) => a + llm.countTokens(s.text), 0) > o.keepTokens / 2) sections = sections.slice(1)
  const startN = cut < rows.length ? rows[cut].n : ctx.nextN()
  ctx.startSeg({ persona: o.persona(), misc: o.misc(sections), tools: o.tools(), sections, startN, reason: 'compact', ts: o.now })
  return true
}
