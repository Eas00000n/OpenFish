import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { App, AppEvent, Llm, LlmRequest, LlmResult, Tool } from '../../src/types.ts'
import type { Day, Fact } from './fixture.ts'

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec(`create table if not exists archive(seq integer primary key autoincrement, id text unique, turn_id text, segment integer,
    ts integer, role text, text text, llm_json text, hidden integer default 0)`)
  return db
}

export function makeApp(db: DatabaseSync, llm: Llm, lang = 'zh-CN', names = { pet: '大肥鱼', user: '阿星' }) {
  const tools = new Map<string, Tool>()
  const events: AppEvent[] = []
  const logs: string[] = []
  const app = {
    home: '/nonexistent', db, llm,
    config: { get: () => ({ provider: { utilityModel: 'fake-utility' }, lang }), patch: () => ({}) },
    bus: { emit: (e: AppEvent) => events.push(e), on: () => () => {} },
    log: (_s: string, msg: string, extra?: unknown) => logs.push(msg + (extra ? ' ' + JSON.stringify(extra) : '')),
    life: { profile: () => ({ name: names.pet, userName: names.user, species: '鲸鱼', avatar: '', tagline: '', bornAt: 0 }) },
    tools: {
      register(t: Tool) { if (tools.has(t.name)) throw new Error('dup tool ' + t.name); tools.set(t.name, t) },
      defs: () => [...tools.values()].sort((a, b) => a.name.localeCompare(b.name)).map(t => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } })),
      get: (n: string) => tools.get(n),
    },
  } as unknown as App
  return { app, tools, events, logs }
}

/** Inserts one day's rows like core does; returns seq -> facts. */
export function insertDay(db: DatabaseSync, day: Day, segment: number): Map<number, { facts: Fact[]; role: string; pair?: number }> {
  const out = new Map<number, { facts: Fact[]; role: string; pair?: number }>()
  const ins = db.prepare('insert into archive(id, turn_id, segment, ts, role, text, llm_json, hidden) values(?,?,?,?,?,?,?,0)')
  for (const s of day.sessions) {
    const [h, m] = s.at.split(':').map(Number)
    let ts = new Date(`${day.date}T00:00:00`).getTime() + (h * 60 + m) * 60_000
    let turn = randomUUID(), lastUser = 0
    for (const l of s.lines) {
      ts += 40_000
      if (l.role === 'user') turn = randomUUID()
      const role = l.role === 'call' ? 'assistant' : l.role
      const json = l.role === 'call' ? { role, content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: '{}' } }] }
        : l.role === 'tool' ? { role, content: l.text, tool_call_id: 'c1' } : { role, content: l.text }
      const seq = Number(ins.run(randomUUID(), turn, segment, ts, role, l.text, JSON.stringify(json)).lastInsertRowid)
      if (l.role === 'user') lastUser = seq
      if (l.facts?.length) out.set(seq, { facts: l.facts, role, pair: l.role === 'assistant' ? lastUser : undefined })
    }
  }
  return out
}

/**
 * A scripted utility model. For extraction it reads the message numbers and existing memories from the prompt and answers
 * with the planted facts, like a competent model would, including its mistakes (relative dates, believing web pages,
 * forgetting on a question). Output format varies (fences, chatter, trailing commas) to test tolerant parsing.
 */
export class FakeLlm implements Llm {
  facts = new Map<number, { facts: Fact[]; role: string; pair?: number }>()
  calls: LlmRequest[] = []
  failOn = new Set<number>() // call numbers (1-based) that throw
  user = '阿星'
  tw = false // answer in Traditional Chinese
  n = 0
  async chat(r: LlmRequest): Promise<LlmResult> {
    this.n++
    this.calls.push(r)
    if (this.failOn.has(this.n)) throw new Error('网络断了（测试）')
    const prompt = String(r.messages.at(-1)!.content)
    let out: string
    if (r.purpose === 'memory.rollup') {
      const parts = [...prompt.matchAll(/^- (.*)$/gm)].map(m => m[1].replace(/^[^：]*：/, ''))
      out = JSON.stringify({ text: parts.join('；').slice(0, 80) })
    } else out = this.extract(prompt)
    return { message: { role: 'assistant', content: out }, usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 }, finish: 'stop' }
  }
  countTokens(m: any): number { return Math.ceil((typeof m === 'string' ? m : JSON.stringify(m)).length * 0.75) }

  private extract(prompt: string): string {
    const mems = [...prompt.matchAll(/^(M\d+) \[([a-z]+)(?:\|([^\]]*))?\] (.*)$/gm)].map(m => ({ id: m[1], kind: m[2], slot: m[3], text: m[4] }))
    const seqs = [...prompt.matchAll(/^\[#(\d+) /gm)].map(m => Number(m[1]))
    const ops: any[] = []
    let gist = ''
    for (const seq of seqs) {
      const a = this.facts.get(seq)
      if (!a) continue
      for (const f of a.facts) {
        const src = f.from === 'pet' && a.pair ? [a.pair, seq] : [seq]
        const base = { kind: f.kind, text: f.text, slot: f.slot, when: f.when, pin: f.pin, joke: f.joke, importance: f.importance, src }
        if (f.op && f.op !== 'add') {
          const hit = mems.find(m => m.text.includes(f.match!))
          if (hit) ops.push({ ...base, op: f.op, id: hit.id })
          else if (f.op === 'update' || f.op === 'supersede') ops.push({ ...base, op: 'add' })
        } else ops.push({ ...base, op: 'add' })
        if (!gist && f.text) gist = !/[一-鿿]/.test(f.text) ? 'talked about how ' + f.text.replace(/^They/, 'they').slice(0, 60)
          : '聊了' + f.text.replace(/^TA/, this.tw ? 'TA說' : 'TA说').slice(0, 30)
      }
    }
    if (!gist) {
      const first = prompt.match(new RegExp(`^\\[#\\d+ [\\d:]+\\] ${this.user}：(.*)$`, 'm'))
      gist = !first ? '' : !/[一-鿿]/.test(first[1]) ? 'small talk, they said ' + first[1].slice(0, 40)
        : (this.tw ? '隨便聊了聊，TA說' : '随便聊了聊，TA说') + first[1].slice(0, 16)
    }
    const json = JSON.stringify({ ops, gist })
    switch (this.n % 4) {
      case 1: return '```json\n' + json.replace(/\]\s*,\s*"gist"/, '],"gist"').replace(/}$/, ',}') + '\n```'
      case 2: return '好的，整理结果如下：\n' + json
      default: return json
    }
  }
}

export function clock(start: number) {
  let t = start
  return { now: () => t, set: (x: number) => { t = x } }
}
