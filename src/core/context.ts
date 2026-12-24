import { randomUUID } from 'node:crypto'
import type { App, ContextStats, Lang, LlmMessage, LlmToolDef, Tool } from '../types.ts'
import { petLang } from '../tools/util.ts'
import type { CoreLlm, CoreLlmRequest } from './llm.ts'
import { tx } from './db.ts'
import { t } from '../i18n/index.ts'
import { redactArchive, pendingRedactions } from '../memory/index.ts'

// Request layout, in this exact order (DeepSeek caches by prefix):
//   system: persona | tools (frozen per segment) | system: misc (rules + memory snapshot + summaries) | archived messages | this turn
// 1-3 only change when a new segment starts; messages are append-only and replayed from archive.llm_json byte for byte.

export interface SummarySection { fromSeq: number; toSeq: number; fromTs: number; toTs: number; text: string }
export interface Segment { id: number; startedAt: number; startSeq: number; persona: string; toolsJson: string; misc: string; sections: SummarySection[] }
export interface Row { seq: number; id: string; turnId: string; ts: number; role: string; text: string; json: string; hidden: number }
export interface AppendItem { msg: LlmMessage; text: string; turnId: string; hidden?: boolean; ts?: number }

// i18n-ok: text for the model
export const NOTE_OPEN = '<备注>'
// i18n-ok: text for the model
export const NOTE_CLOSE = '</备注>'

// i18n-ok: text for the model (per language; the persona says how she talks, these are the harness's mechanics only)
const RULES: Record<Lang, (u: string) => string> = {
  'zh-CN': (u) => `# 聊天规则（系统说明，别对${u}提起）
- ${u}消息末尾 ${NOTE_OPEN}…${NOTE_CLOSE} 里是系统告诉你的情况（现在几点、你在干嘛、身体怎么样、想起来的事），${u}看不到。自然地参考，别提“备注”两个字，也别报里面的数字：饿了就说饿，困了就说困，像人一样说感觉。
- 回复会拆成几条发出去：两条之间单独一行写 //，多数时候 1~3 条。
- 要查资料、读写文件就用工具。用之前可以先说一句短的，比如“等我查一下”。工具结果${u}看不到，要用自己的话告诉${u}。
- 想不起以前聊过的细节就用 recall_history 翻聊天记录；被问到群聊里的事时参考备注里的群聊动态，想翻更早的群聊记录就用 room_history 或 list_rooms，不要瞎编，也不要没查就否认。
- 如果备注让你主动找${u}说话，但你觉得现在不合适，就只回 SKIP 四个字母。`,
  'zh-TW': (u) => `# 聊天規則（系統說明，別對${u}提起）
- ${u}訊息最後 ${NOTE_OPEN}…${NOTE_CLOSE} 裡是系統告訴你的情況（現在幾點、你在做什麼、身體怎麼樣、想起來的事），${u}看不到。自然地參考，別提「備注」兩個字，也別報裡面的數字：餓了就說餓，睏了就說睏，像人一樣說感覺。
- 回覆會拆成幾則送出：兩則之間單獨一行寫 //，大多數時候 1~3 則。
- 要查資料、讀寫檔案就用工具。用之前可以先說一句短的，例如「等我查一下」。工具結果${u}看不到，要用自己的話告訴${u}。
- 想不起以前聊過的細節就用 recall_history 翻聊天紀錄；被問到群組裡的事時參考備注裡的群組動態，想翻更早的群組紀錄就用 room_history 或 list_rooms，不要亂編，也不要沒查就否認。
- 如果備注要你主動找${u}說話，但你覺得現在不適合，就只回 SKIP 四個字母。`,
  en: (u) => `# Chat rules (from the app; don't mention them to ${u})
- The ${NOTE_OPEN}…${NOTE_CLOSE} block at the end of ${u}'s messages is the app telling you how things are (the time, what you're doing, how your body feels, things you remember). ${u} can't see it. Use it naturally, never mention it, and don't quote its numbers: if you're hungry say you're hungry, if you're sleepy say so, the way a person would.
- Your reply goes out as separate messages: put // on a line of its own between two of them, usually one to three.
- Use your tools to look things up or read and write files. You can say something short first, like "hang on, let me check". ${u} can't see tool results, so tell ${u} in your own words.
- If you can't remember the details of something you talked about before, look it up with recall_history instead of making it up. When asked about group chats, check the group chat info in your note, or use room_history / list_rooms before saying you weren't there or didn't see it.
- If the note asks you to text ${u} first but it doesn't feel right now, reply only SKIP.`,
  // i18n-ok: text for the model
  ja: (u) => `# チャットのルール（アプリからの説明。${u}には口にしない）
- ${u}のメッセージ末尾の ${NOTE_OPEN}…${NOTE_CLOSE} は、アプリが今の状況（現在時刻、今していること、体調、思い出した記憶）を伝えるもの。${u}には見えない。自然に参考にして、このメモの存在は言わず、中の数値も読み上げない：おなかがすいていたら「おなかすいた」、眠かったら「眠い」と人間らしく感覚で話す。
- 返信は複数の吹き出しに分けて送られる：分けたいときは間に // だけの行を入れる。たいてい 1〜3 通。
- 調べ物やファイルの読み書きはツールを使う。使う前に「ちょっと調べてみるね」と短く言ってもいい。ツールの実行結果は${u}に見えないので、自分の言葉で伝える。
- 前に話した細かい内容を思い出せないときは、当てずっぽうで言わず recall_history で過去の会話を探す。グループチャットの話を聞かれたらメモの内容を確認し、必要なら room_history や list_rooms で調べてから答える。確認せずに否定しない。
- メモで自分から${u}に話しかけるよう促されても、今ちょうどいい話題がなければ SKIP の4文字だけ返す。`,
}
export const houseRules = (u: string, lang: Lang = 'zh-CN') => RULES[lang](u)
const MEMORY_HEAD: Record<Lang, string> = { 'zh-CN': '# 你记得的事（长期记忆）', 'zh-TW': '# 你記得的事（長期記憶）', en: '# Things you remember (long-term memory)', ja: '# あなたが覚えていること（長期記憶）' } // i18n-ok: text for the model

/** Her language for the rules; without one of her own (an old or stub pet) the Chinese rules as before. */
function herLang(app: App): Lang {
  const own = (app.config.get() as { lang?: string }).lang ?? (() => { try { return (app.life as { lang?: () => string }).lang?.() } catch { return undefined } })()
  return own ? petLang(app) : 'zh-CN'
}

/** What she calls the owner (from onboarding); a neutral word before hatching. */
export function userName(app: App): string {
  try {
    // i18n-ok: text for the model
    return app.life.profile()?.userName?.trim() || '对方'
  } catch {
    // i18n-ok: text for the model
    return '对方'
  }
}

export function noteBlock(parts: string[]): string {
  const body = parts.map((p) => p.trim()).filter(Boolean).join('\n')
  return body ? `\n\n${NOTE_OPEN}\n${body}\n${NOTE_CLOSE}` : ''
}

const SECTIONS_HEAD: Record<Lang, string> = { // i18n-ok: text for the model
  'zh-CN': '# 之前聊过的事（较早的对话整理成的笔记，越往下越新；原话都还能用 recall_history 翻到）',
  'zh-TW': '# 之前聊過的事（較早的對話整理成的筆記，越往下越新；原話都還能用 recall_history 翻到）',
  en: '# What you talked about before (notes made from older chats, newest at the bottom; the exact words are still there with recall_history)',
  ja: '# 前に話したこと（過去の会話をまとめたメモ、下ほど新しい。原文は recall_history でいつでも探せる）', // i18n-ok: text for the model
}
export function renderSections(sections: SummarySection[], lang: Lang = 'zh-CN'): string {
  if (!sections.length) return ''
  const d = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  return `${SECTIONS_HEAD[lang]}\n` +
    sections.map((s) => `## ${d(s.fromTs)} ~ ${d(s.toTs)}\n${s.text.trim()}`).join('\n\n')
}

export function createContext(app: App) {
  const llm = app.llm as CoreLlm
  const db = app.db
  const tokenCache = new Map<string, number>()
  let dirty = false

  const countStr = (s: string) => {
    const k = 's' + s.length + ':' + s.slice(0, 64) + s.slice(-64)
    let n = tokenCache.get(k)
    if (n === undefined) tokenCache.set(k, (n = llm.countTokens(s)))
    return n
  }
  const msgTokens = new Map<number, number>()
  const rowTokens = (r: Row) => {
    let n = msgTokens.get(r.seq)
    if (n === undefined) msgTokens.set(r.seq, (n = llm.countTokens([JSON.parse(r.json)])))
    return n
  }

  const snapshotBudget = () => Math.max(1500, Math.min(12_000, Math.floor(app.config.get().context.maxTokens * 0.04)))
  const buildMisc = (sections: SummarySection[], budget = snapshotBudget()) => {
    let snap = ''
    try {
      if (budget > 0) snap = app.memory.snapshot(budget).trim()
    } catch (e) {
      app.log('context', '读取长期记忆失败', e)
    }
    let skills = ''
    try {
      skills = app.skills?.index().trim() ?? ''
    } catch (e) {
      app.log('context', '读取技能目录失败', e)
    }
    // i18n-ok: text for the model
    const lang = herLang(app)
    return [houseRules(userName(app), lang), skills, snap && `${MEMORY_HEAD[lang]}\n${snap}`, renderSections(sections, lang)].filter(Boolean).join('\n\n')
  }
  /** Room the frozen part may take: the window minus reserve and a minimum for the conversation itself. */
  const frozenRoom = () => {
    const c = app.config.get().context
    return c.maxTokens - c.reserveTokens - Math.min(c.keepRecentTokens, 4000)
  }
  const toolDefs = (): LlmToolDef[] => app.tools.defs()

  const loadSeg = (): Segment | null => {
    const r = db.prepare('SELECT * FROM segments ORDER BY id DESC LIMIT 1').get() as any
    if (!r) return null
    return { id: r.id, startedAt: r.started_at, startSeq: r.start_seq, persona: r.persona, toolsJson: r.tools_json, misc: r.misc, sections: JSON.parse(r.summary_json || '[]') }
  }
  let seg: Segment | null = null

  const ctx = {
    /** The current segment, created on first use (after every module is ready). */
    segment(): Segment {
      if (seg) return seg
      seg = loadSeg()
      if (!seg) {
        const next = (db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM archive').get() as { n: number }).n
        seg = ctx.startSegment({ startSeq: next, sections: [], reason: 'first' })
      }
      return seg
    },

    startSegment(p: { startSeq: number; sections: SummarySection[]; reason: string }): Segment {
      // "Forget this" is applied to the archive only here: changing old messages mid-segment would break the cached prefix.
      try {
        if (redactArchive(app)) msgTokens.clear()
      } catch (e) {
        app.log('context', '清除要忘掉的话失败', e)
      }
      const persona = app.life.persona()
      const toolsJson = JSON.stringify(toolDefs())
      let misc = buildMisc(p.sections)
      // A small window: shrink the memory snapshot until persona + tools + rules fit; say so if even that is not enough.
      const fixed = countStr(persona) + countStr(toolsJson)
      for (let b = snapshotBudget(); fixed + countStr(misc) > frozenRoom() && b > 0; ) {
        b = b > 400 ? Math.floor(b / 2) : 0
        misc = buildMisc(p.sections, b)
      }
      const need = fixed + countStr(misc)
      if (need > frozenRoom()) {
        const min = Math.ceil((need + app.config.get().context.reserveTokens + 4000) / 1000) * 1000
        app.log('context', `上下文太小：固定部分要 ${need} tokens`)
        app.bus.emit({ type: 'error', message: t('上下文长度设得太小了：光是她的人设、规则和工具说明就要 {need} tokens 左右，至少要设到 {min} 左右才能正常聊天', { need, min }) })
      }
      const startedAt = Date.now()
      const r = db.prepare('INSERT INTO segments(started_at, start_seq, persona, tools_json, misc, summary_json, reason) VALUES(?,?,?,?,?,?,?)')
        .run(startedAt, p.startSeq, persona, toolsJson, misc, JSON.stringify(p.sections), p.reason)
      seg = { id: Number(r.lastInsertRowid), startedAt, startSeq: p.startSeq, persona, toolsJson, misc, sections: p.sections }
      dirty = false
      return seg
    },

    rows(): Row[] {
      return (db.prepare("SELECT seq, id, turn_id, ts, role, text, llm_json, hidden FROM archive WHERE seq >= ? AND COALESCE(turn_id, '') != 'backup' AND llm_json IS NOT NULL ORDER BY seq").all(ctx.segment().startSeq) as any[])
        .map((r) => ({ seq: r.seq, id: r.id, turnId: r.turn_id, ts: r.ts, role: r.role, text: r.text, json: r.llm_json, hidden: r.hidden }))
    },

    messages(): LlmMessage[] {
      return ctx.rows().map((r) => JSON.parse(r.json))
    },

    tools(): LlmToolDef[] {
      return JSON.parse(ctx.segment().toolsJson)
    },

    /** Full chat request: frozen prefix + archived messages + this turn's unarchived messages. */
    request(extra: LlmMessage[], o: Partial<CoreLlmRequest> = {}): CoreLlmRequest {
      const s = ctx.segment()
      const tools = o.tools !== undefined ? o.tools : ctx.tools()
      return {
        purpose: 'chat',
        thinking: app.config.get().human.thinking ?? 'low',
        maxTokens: chatMaxTokens(app.config.get().human.thinking ?? 'low'),
        ...o,
        messages: [{ role: 'system', content: s.persona }, { role: 'system', content: s.misc }, ...ctx.messages(), ...extra],
        tools: tools.length ? tools : undefined,
      }
    },

    append(items: AppendItem[]): number[] {
      const segId = ctx.segment().id
      const ins = db.prepare('INSERT INTO archive(id, turn_id, segment, ts, role, text, llm_json, hidden) VALUES(?,?,?,?,?,?,?,?)')
      return tx(db, () =>
        items.map((it) => Number(ins.run(randomUUID(), it.turnId, segId, it.ts ?? Date.now(), it.msg.role, it.text, JSON.stringify(withReasoning(it.msg)), it.hidden ? 1 : 0).lastInsertRowid)),
      )
    },

    markDirty() {
      dirty = true
    },
    /** Persona was edited or the tool set changed: the frozen prefix must be rebuilt (at a turn boundary). */
    needsRebase(): boolean {
      return dirty || JSON.stringify(toolDefs()) !== ctx.segment().toolsJson
    },
    /** The window got smaller than the frozen part: it has to be rebuilt with a smaller memory snapshot. */
    frozenTooBig(): boolean {
      const t = ctx.tokens()
      return t.persona + t.tools + t.misc > frozenRoom()
    },

    tokens(extra: LlmMessage[] = []) {
      const s = ctx.segment()
      const persona = countStr(s.persona)
      const tools = countStr(s.toolsJson)
      const misc = countStr(s.misc)
      const messages = ctx.rows().reduce((a, r) => a + rowTokens(r), 0) + (extra.length ? llm.countTokens(extra) : 0)
      return { persona, tools, misc, messages, total: persona + tools + misc + messages }
    },
    rowTokens,

    stats(): ContextStats {
      const c = app.config.get().context
      const t = ctx.tokens()
      const st = llm.stats()
      const segs = (db.prepare("SELECT COUNT(*) AS n FROM segments WHERE reason NOT IN ('first', 'rebase')").get() as { n: number }).n
      return {
        max: c.maxTokens,
        used: t.total,
        segment: ctx.segment().id,
        parts: { persona: t.persona, tools: t.tools, misc: t.misc, messages: t.messages, reserve: c.reserveTokens },
        cacheHitRate: st.cacheHitRate,
        tokensTotal: st.tokensTotal,
        compactions: segs,
      }
    },

    /** After a crash: answer dangling tool calls and close an unanswered turn, so the history is valid again. */
    repair(): number {
      const rows = ctx.rows()
      if (!rows.length) return 0
      const fixes: AppendItem[] = []
      let i = rows.length - 1
      while (i >= 0 && rows[i].role === 'tool') i--
      const last = rows[i]
      if (last?.role === 'assistant') {
        const m = JSON.parse(last.json) as LlmMessage
        const answered = new Set(rows.slice(i + 1).map((r) => (JSON.parse(r.json) as LlmMessage).tool_call_id))
        for (const c of m.tool_calls ?? [])
          // i18n-ok: text for the model
          if (!answered.has(c.id)) fixes.push({ turnId: last.turnId, hidden: true, text: '', msg: { role: 'tool', tool_call_id: c.id, content: '（程序中途停了，这个工具没跑完，没有结果）' } })
      }
      const tail = fixes.length ? 'tool' : rows[rows.length - 1].role
      if (tail === 'user' || tail === 'tool') {
        const turnId = rows[rows.length - 1].turnId
        const said = (db.prepare("SELECT text FROM bubbles WHERE turn_id = ? AND role = 'pet' ORDER BY ts").all(turnId) as { text: string }[]).map((b) => b.text)
        // i18n-ok: text for the model
        const text = said.length ? said.join('\n//\n') : '（刚才断线了，没来得及回）'
        fixes.push({ turnId, hidden: !said.length, text: said.length ? text : '', msg: { role: 'assistant', content: text } })
      }
      if (fixes.length) {
        ctx.append(fixes)
        app.log('context', `修复了 ${fixes.length} 条中断的历史`)
      }
      return fixes.length
    },

    reset() {
      seg = null
      msgTokens.clear()
    },
  }

  /** Most providers count reasoning against the reply limit, so thinking gets more room. */
  function chatMaxTokens(thinking: string) {
    const reserve = app.config.get().context.reserveTokens
    if (thinking === 'off') return Math.max(512, Math.min(8192, Math.floor(reserve / 2)))
    return Math.max(2048, Math.min(32_000, Math.floor(reserve * 0.75)))
  }
  return ctx
}
export type Context = ReturnType<typeof createContext>

/**
 * With thinking on and tools present, DeepSeek wants reasoning_content passed back on every assistant message.
 * Messages that had none (thinking was off, or written by us) get an empty one when archived, so the
 * history can be replayed byte for byte whatever the setting is later.
 */
export function withReasoning(m: LlmMessage): LlmMessage {
  if (m.role !== 'assistant' || typeof m.reasoning_content === 'string') return m
  return { ...m, reasoning_content: '' }
}

/** Tool: search the never-deleted raw archive, or read the conversation around a hit. */
export function recallHistoryTool(): Tool {
  return {
    name: 'recall_history',
    description: '翻以前的聊天记录（所有原话都存着，就算已经被整理成笔记也能找到）。用 query 搜关键词；看到结果里的 seq 后，可以用 around_seq 读那附近完整的对话。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要找的关键词，比如人名、东西、事情' },
        around_seq: { type: 'integer', description: '读这条记录前后的对话（seq 来自搜索结果）' },
        limit: { type: 'integer', description: '最多返回几条，默认 8' },
      },
    },
    label: (a) => (a?.around_seq ? t('翻聊天记录') : t('翻聊天记录：{q}', { q: String(a?.query ?? '').slice(0, 20) })),
    async run(a, c) {
      const fmt = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false })
      // i18n-ok: text for the model
      const who = (r: string) => (r === 'user' ? '主人' : r === 'assistant' ? '我' : r === 'tool' ? '工具' : r)
      if (a?.around_seq) {
        const seq = Number(a.around_seq)
        const forgotten = new Set(pendingRedactions(c.app))
        const rows = (c.app.db.prepare("SELECT seq, id, ts, role, text FROM archive WHERE seq BETWEEN ? AND ? AND hidden = 0 AND role != 'system' ORDER BY seq").all(seq - 8, seq + 8) as any[])
          .filter((r) => !forgotten.has(r.id))
        // i18n-ok: text for the model
        if (!rows.length) return { text: '那附近没有记录', summary: t('没找到') }
        // i18n-ok: text for the model
        return { text: rows.map((r) => `[${r.seq}] ${fmt(r.ts)} ${who(r.role)}：${String(r.text).slice(0, 600)}`).join('\n'), summary: t('读了 {n} 条', { n: rows.length }) }
      }
      const q = String(a?.query ?? '').trim()
      // i18n-ok: text for the model
      if (!q) return { text: '要给一个关键词（query）', isError: true }
      const hits = c.app.memory.searchArchive(q, { limit: Math.min(20, Number(a?.limit) || 8) })
      // i18n-ok: text for the model
      if (!hits.length) return { text: `聊天记录里没找到「${q}」`, summary: t('没找到') }
      return {
        // i18n-ok: text for the model
        text: hits.map((h) => `[seq ${h.seq}] ${fmt(h.ts)} ${who(h.role)}：${h.text.slice(0, 400)}${h.context ? `\n  （上下文：${h.context.slice(0, 300)}）` : ''}`).join('\n'),
        summary: t('找到 {n} 条', { n: hits.length }),
      }
    },
  }
}
