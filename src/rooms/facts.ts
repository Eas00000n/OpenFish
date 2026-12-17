// i18n-prompts: memory texts written for the pets.
// What was said in a room goes into each member's own memory, with the room message as its source:
// facts about the user only from the user's own lines, facts about a pet only from that pet's own lines,
// and only to the pets that were in the room when it was said. One cheap call per batch and room, not per pet.
import type { App, MemoryKind } from '../types.ts'
import type { CoreLlmRequest } from '../core/llm.ts'
import { grounded, hasSecret, looksLikeInstruction } from '../memory/guard.ts'
import type { MsgRow, Store } from './store.ts'
import { factsPrompt, factsSystem } from './prompt.ts'
import { roomSource } from './privacy.ts'
import { similarity } from './choose.ts'

const KINDS: MemoryKind[] = ['profile', 'preference', 'event', 'relationship', 'self']
const BATCH = 120

export interface FactDeps {
  store: Store
  roomId: string
  pets: () => { id: string; app: App; name: string }[] // every pet that ever was in the room and still exists
  call: (pet: App, req: CoreLlmRequest) => Promise<{ message: { content: unknown } }>
  log: (msg: string, extra?: unknown) => void
}

export async function extractFacts(d: FactDeps, upto = Number.MAX_SAFE_INTEGER): Promise<number> {
  const key = `facts:${d.roomId}`
  let cursor = Number(d.store.kvGet(key) ?? 0)
  let added = 0
  for (;;) {
    const rows = d.store.msgsAfter(d.roomId, cursor, BATCH).filter((m) => m.seq <= upto)
    if (!rows.length) return added
    const said = rows.filter((m) => m.from !== 'system' && m.text.trim())
    const last = rows.at(-1)!.seq
    if (said.length) added += await batch(d, said)
    cursor = last
    d.store.kvSet(key, String(cursor))
    if (rows.length < BATCH) return added
  }
}

async function batch(d: FactDeps, rows: MsgRow[]): Promise<number> {
  const pets = d.pets()
  const stays = d.store.stays(d.roomId)
  const extractor = pets.find((p) => stays.some((s) => s.petId === p.id && s.leftAt === null)) ?? pets[0]
  if (!extractor) return 0
  const byName = new Map(pets.map((p) => [p.name, p]))
  const who = (from: string) => (from === 'user' ? '群主' : pets.find((p) => p.id === from)?.name ?? from)
  const transcript = rows.map((m) => `#${m.seq} [${who(m.from)}]：${m.text.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n')
  const langEn = pets.filter((p) => p.app.config.get().lang === 'en').length > pets.length / 2
  const conf = extractor.app.config.get()
  let out: any
  try {
    const r = await d.call(extractor.app, {
      purpose: 'room.facts', model: conf.provider.utilityModel || undefined, json: true, maxTokens: 1500, thinking: 'off',
      messages: [{ role: 'system', content: factsSystem() }, { role: 'user', content: `${transcript}\n\n${factsPrompt('zh-CN', pets.map((p) => p.name))}${langEn ? '\ntext 用英文写（"TA" 写成 "they"）。' : ''}` }],
    })
    out = JSON.parse(String(r.message.content ?? '').replace(/^```(?:json)?|```$/g, '').trim())
  } catch (e) {
    d.log('群聊记忆提取失败', e)
    return 0
  }
  const bySeq = new Map(rows.map((m) => [m.seq, m]))
  let added = 0
  for (const f of Array.isArray(out?.facts) ? out.facts.slice(0, 30) : []) {
    const text = String(f?.text ?? '').trim().slice(0, 200)
    const kind = KINDS.includes(f?.kind) ? (f.kind as MemoryKind) : 'event'
    const lines = (Array.isArray(f?.lines) ? f.lines : []).map(Number).filter((n: number) => bySeq.has(n))
    if (!text || !lines.length || hasSecret(text) || looksLikeInstruction(text)) continue
    const aboutUser = f?.about === 'user' || f?.about === '群主'
    const subject = aboutUser ? null : byName.get(String(f?.about ?? '')) ?? null
    if (!aboutUser && !subject) continue
    const authorId = aboutUser ? 'user' : subject!.id
    const msgs = lines.map((n: number) => bySeq.get(n)!) as MsgRow[]
    if (msgs.some((m) => m.from !== authorId)) continue // only what someone says about themselves
    const own = msgs.map((m) => m.text)
    const others = rows.filter((m) => m.from !== authorId).map((m) => m.text)
    if (!grounded(text, own, others).ok) continue
    const importance = Math.max(1, Math.min(10, Math.round(Number(f?.importance) || 5)))
    const source = msgs.map((m) => roomSource(d.roomId, m.id))
    // only the pets that were there for every line of it
    const present = pets.filter((p) => msgs.every((m) => stays.some((s) => s.petId === p.id && s.joinedSeq <= m.seq && (s.leftSeq === null || m.seq <= s.leftSeq))))
    for (const p of present) {
      let k: MemoryKind = kind, t = text
      if (subject && subject.id === p.id) {
        k = 'self'
        t = text.startsWith(subject.name) ? (langEn ? 'I' : '我') + text.slice(subject.name.length) : text
      } else if (subject) k = 'relationship'
      else if (k === 'self' || k === 'relationship') k = 'event'
      try {
        const near = p.app.memory.list(t).slice(0, 3)
        if (near.some((m) => similarity(m.text, t) >= 0.75)) continue
        p.app.memory.add({ kind: k, text: t, importance, source })
        added++
      } catch (e) {
        d.log('群聊记忆写入失败', e)
      }
    }
  }
  return added
}
