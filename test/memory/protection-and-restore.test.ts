import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Llm, LlmRequest, LlmResult } from '../../src/types.ts'
import { createMemory } from '../../src/memory/index.ts'
import { Store } from '../../src/memory/store.ts'
import { canLlmSupersede } from '../../src/memory/extract.ts'
import { openDb, makeApp, FakeLlm } from './helpers.ts'

function makeEnv(llm: Llm = new FakeLlm()) {
  const db = openDb(':memory:')
  let now = Date.parse('2026-12-10T10:00:00Z')
  const { app, events, logs } = makeApp(db, llm)
  const mem = createMemory(app, { now: () => now, debounceMs: 1000 })
  const tick = (ms = 60_000) => (now += ms)
  const addChat = (role: 'user' | 'assistant', text: string, ts = tick()) => {
    const id = randomUUID()
    const turn = randomUUID()
    const seq = Number(
      db.prepare('insert into archive(id, turn_id, segment, ts, role, text, llm_json, hidden) values(?,?,1,?,?,?,?,0)')
        .run(id, turn, ts, role, text, JSON.stringify({ role, content: text })).lastInsertRowid,
    )
    return { id, seq, ts }
  }
  return { db, app, mem, store: mem.store, extractor: mem.extractor, events, logs, tick, addChat }
}

class ScriptedExtractLlm implements Llm {
  private handler: (prompt: string) => unknown
  calls = 0
  constructor(handler: (prompt: string) => unknown) {
    this.handler = handler
  }
  async chat(r: LlmRequest): Promise<LlmResult> {
    this.calls++
    const prompt = String(r.messages.at(-1)!.content)
    const out = JSON.stringify(this.handler(prompt))
    return {
      message: { role: 'assistant', content: out },
      usage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 },
      finish: 'stop',
    }
  }
  countTokens(m: any): number {
    return Math.ceil((typeof m === 'string' ? m : JSON.stringify(m)).length * 0.75)
  }
}

test('Pinned protection: Extractor.add never supersedes or overwrites pinned memories on conflict, refine, or same slot', () => {
  const { store, extractor, mem, tick } = makeEnv()
  try {
    // 1) Auto-conflict on pinned preference
    const pinnedPref = extractor.add({
      kind: 'preference', text: 'TA喜欢喝咖啡', slot: '', importance: 8, confidence: 1,
      pinned: true, source: ['p-c1'], ts: tick(),
    })!
    const opposing = extractor.add({
      kind: 'preference', text: 'TA不喜欢喝咖啡', slot: '', importance: 6, confidence: 0.9,
      pinned: false, source: ['p-c2'], ts: tick(),
    })!
    assert.equal(store.get(pinnedPref.id)?.supersededBy, undefined, 'pinned preference must stay active')
    assert.equal(store.get(pinnedPref.id)?.text, 'TA喜欢喝咖啡', 'pinned text must stay untouched')
    assert.equal(store.get(opposing.id)?.supersededBy, undefined, 'new opposing memory should coexist')
    assert.notEqual(opposing.id, pinnedPref.id)

    // 2) Same-slot replacement on pinned profile
    const pinnedSlot = extractor.add({
      kind: 'profile', text: 'TA住在上海', slot: '住在哪', importance: 9, confidence: 1,
      pinned: true, source: ['p-s1'], ts: tick(),
    })!
    const moved = extractor.add({
      kind: 'profile', text: 'TA搬到杭州了', slot: '住在哪', importance: 7, confidence: 0.9,
      pinned: false, source: ['p-s2'], ts: tick(),
    })!
    assert.equal(store.get(pinnedSlot.id)?.supersededBy, undefined, 'pinned slot memory must not be superseded')
    assert.equal(store.get(pinnedSlot.id)?.text, 'TA住在上海')
    assert.equal(store.get(moved.id)?.supersededBy, undefined, 'new slot memory should coexist')
    assert.notEqual(moved.id, pinnedSlot.id)

    // 3) Refine on pinned memory should not overwrite text
    const pinnedDetail = extractor.add({
      kind: 'preference', text: '喜欢喝冰美式', slot: '', importance: 8, confidence: 1,
      pinned: true, source: ['p-r1'], ts: tick(),
    })!
    const longer = extractor.add({
      kind: 'preference', text: '每天上班前很喜欢喝冰美式还要双份浓缩', slot: '', importance: 6, confidence: 0.9,
      pinned: false, source: ['p-r2'], ts: tick(),
    })!
    assert.equal(store.get(pinnedDetail.id)?.text, '喜欢喝冰美式', 'pinned text must not be refined/overwritten')
    assert.equal(store.get(longer.id)?.supersededBy, undefined)
    assert.notEqual(longer.id, pinnedDetail.id)

    // 4) Identical duplicate reinforces metadata without altering pinned text
    const beforeCount = store.active().length
    const reinforced = extractor.add({
      kind: 'preference', text: 'TA喜欢喝咖啡', slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['p-dup'], ts: tick(),
    })!
    assert.equal(reinforced.id, pinnedPref.id)
    assert.equal(store.get(pinnedPref.id)?.text, 'TA喜欢喝咖啡')
    assert.ok(store.get(pinnedPref.id)?.source.includes('p-dup'))
    assert.equal(store.active().length, beforeCount)

    // 5) Explicit UI update and remove still work on pinned memories
    const edited = mem.update(pinnedPref.id, { text: 'TA最喜欢手冲咖啡' })
    assert.equal(edited.text, 'TA最喜欢手冲咖啡')
    mem.remove(pinnedPref.id)
    assert.equal(store.get(pinnedPref.id), undefined)
  } finally {
    mem.close()
  }
})

test('Pinned protection: LLM op=supersede and op=update cannot overwrite or supersede pinned memories', async () => {
  const llm = new ScriptedExtractLlm(prompt => {
    const seqs = [...prompt.matchAll(/^\[#(\d+) /gm)].map(m => Number(m[1]))
    const m1 = prompt.match(/^(M\d+) \[.*小鲸鱼的尾巴/m)?.[1]
    const m2 = prompt.match(/^(M\d+) \[.*住在上海/m)?.[1]
    const ops: any[] = []
    if (m1 && seqs.length) {
      ops.push({
        op: 'supersede', id: m1, kind: 'relationship',
        text: '你们之间的梗：TA送我鲸鱼贴纸，我说收着，尾巴都翘起来了',
        joke: true, importance: 6, src: [seqs[0]],
      })
    }
    if (m2 && seqs.length > 1) {
      ops.push({
        op: 'update', id: m2, kind: 'profile', slot: '住在哪',
        text: 'TA搬到杭州了', importance: 7, src: [seqs[1]],
      })
    }
    return { ops, gist: '聊了鲸鱼贴纸和搬家' }
  })

  const { store, mem, addChat, tick } = makeEnv(llm)
  try {
    const pinnedTail = store.insert({
      kind: 'relationship',
      text: '小鲸鱼的尾巴不能乱摸，后来我借你当过被子。',
      pinned: true, importance: 9, confidence: 1, ts: tick(),
    })
    const pinnedHome = store.insert({
      kind: 'profile', slot: '住在哪',
      text: 'TA住在上海',
      pinned: true, importance: 9, confidence: 1, ts: tick(),
    })

    addChat('user', '送你鲸鱼贴纸，收着吧，尾巴都翘起来了')
    addChat('user', '我最近搬到杭州了')

    await mem.flush(Infinity)

    const tailAfter = store.get(pinnedTail.id)!
    const homeAfter = store.get(pinnedHome.id)!
    assert.equal(tailAfter.supersededBy, undefined, 'pinned whale-tail memory must remain active')
    assert.equal(tailAfter.text, '小鲸鱼的尾巴不能乱摸，后来我借你当过被子。')
    assert.equal(homeAfter.supersededBy, undefined, 'pinned home memory must remain active')
    assert.equal(homeAfter.text, 'TA住在上海')

    const activeTexts = store.active().map(r => r.text)
    assert.ok(activeTexts.some(t => t.includes('鲸鱼贴纸')), 'new whale-sticker memory should coexist')
    assert.ok(activeTexts.some(t => t.includes('搬到杭州')), 'new move memory should coexist')
    assert.equal(store.active().length, 4)
  } finally {
    mem.close()
  }
})

test('LLM secondary validation: @yjw4399 whale-tail/whale-sticker pair coexists even when LLM emits op=supersede', async () => {
  const llm = new ScriptedExtractLlm(prompt => {
    const seq = Number(prompt.match(/^\[#(\d+) /m)?.[1] ?? 1)
    const target = prompt.match(/^(M\d+) \[.*小鲸鱼的尾巴/m)?.[1]
    assert.ok(target, 'expected existing whale-tail memory to be in prompt')
    return {
      ops: [{
        op: 'supersede',
        id: target,
        kind: 'relationship',
        text: '你们之间的梗：TA送我鲸鱼贴纸，我说收着，尾巴都翘起来了',
        joke: true,
        importance: 6,
        src: [seq],
      }],
      gist: '送了鲸鱼贴纸',
    }
  })

  const { store, mem, addChat, tick } = makeEnv(llm)
  try {
    // Non-pinned original memory: must STILL be protected by secondary validation!
    const oldMem = store.insert({
      kind: 'relationship',
      text: '小鲸鱼的尾巴不能乱摸，后来我借你当过被子。',
      pinned: false, importance: 7, confidence: 0.9, ts: tick(),
    })

    addChat('user', '送你鲸鱼贴纸，我说收着，尾巴都翘起来了')
    await mem.flush(Infinity)

    assert.equal(store.get(oldMem.id)?.supersededBy, undefined, 'old whale-tail memory must NOT be superseded')
    const active = store.active()
    assert.equal(active.length, 2, `expected both memories active, got: ${active.map(m => m.text).join(' | ')}`)
    assert.ok(active.some(m => m.text.includes('尾巴不能乱摸')))
    assert.ok(active.some(m => m.text.includes('鲸鱼贴纸')))
  } finally {
    mem.close()
  }
})

test('Kind-aware thresholds & canLlmSupersede: experiences coexist while cancellations and profile/preference updates supersede', () => {
  // 1) Unit checks on canLlmSupersede
  assert.equal(canLlmSupersede(
    { kind: 'relationship', text: '小鲸鱼的尾巴不能乱摸，后来我借你当过被子。', slot: '', pinned: false },
    { kind: 'relationship', text: '你们之间的梗：TA送我鲸鱼贴纸，我说收着，尾巴都翘起来了', slot: '' },
  ), false)

  assert.equal(canLlmSupersede(
    { kind: 'event', text: '第一次一起看电影', slot: '', pinned: false },
    { kind: 'event', text: '第二次一起看电影', slot: '' },
  ), false)

  assert.equal(canLlmSupersede(
    { kind: 'relationship', text: '之前画过鲸鱼送给TA', slot: '', pinned: false },
    { kind: 'relationship', text: 'TA送了我鲸鱼贴纸', slot: '' },
  ), false)

  assert.equal(canLlmSupersede(
    { kind: 'preference', text: 'TA喜欢喝热拿铁', slot: '', pinned: false },
    { kind: 'preference', text: 'TA不太喝冰美式', slot: '' },
  ), false)

  assert.equal(canLlmSupersede(
    { kind: 'profile', text: 'TA住在上海', slot: '住在哪', pinned: true },
    { kind: 'profile', text: 'TA搬到杭州了', slot: '住在哪' },
  ), false, 'pinned must always be rejected')

  // Legitimate supersedes allowed
  assert.equal(canLlmSupersede(
    { kind: 'event', text: '每周五晚上去健身', slot: '', pinned: false },
    { kind: 'event', text: '取消了周五的健身计划', slot: '' },
  ), true)

  assert.equal(canLlmSupersede(
    { kind: 'relationship', text: 'TA和前任小王在一起', slot: '', pinned: false },
    { kind: 'relationship', text: 'TA和小王已经分手了', slot: '' },
  ), true)

  assert.equal(canLlmSupersede(
    { kind: 'profile', text: 'TA住在东京', slot: '', pinned: false },
    { kind: 'profile', text: 'TA搬到大阪了', slot: '' },
  ), true)

  assert.equal(canLlmSupersede(
    { kind: 'profile', text: 'TA在A公司工作', slot: '', pinned: false },
    { kind: 'profile', text: 'TA跳槽去了B公司', slot: '' },
  ), true)

  assert.equal(canLlmSupersede(
    { kind: 'preference', text: 'TA喜欢喝咖啡', slot: '', pinned: false },
    { kind: 'preference', text: 'TA不喝咖啡了', slot: '' },
  ), true)

  // 2) Extractor.add end-to-end checks for kind-aware thresholds
  const { store, extractor, mem, tick } = makeEnv()
  try {
    // Plain polarity flip on event must NOT auto-supersede
    const ev1 = extractor.add({
      kind: 'event', text: 'TA喜欢看电影', slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['k1'], ts: tick(),
    })!
    const ev2 = extractor.add({
      kind: 'event', text: 'TA不喜欢看电影', slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['k2'], ts: tick(),
    })!
    assert.equal(store.get(ev1.id)?.supersededBy, undefined)
    assert.equal(store.get(ev2.id)?.supersededBy, undefined)

    // Explicit cancellation on event DOES supersede
    const gym = extractor.add({
      kind: 'event', text: '每周五晚上去健身', slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['k3'], ts: tick(),
    })!
    const cancel = extractor.add({
      kind: 'event', text: '取消了周五的健身计划', slot: '', importance: 5, confidence: 0.9,
      pinned: false, source: ['k4'], ts: tick(),
    })!
    assert.equal(store.get(gym.id)?.supersededBy, cancel.id)

    // Profile residence update and preference flip supersede cleanly
    const sh = extractor.add({
      kind: 'profile', text: 'TA住在上海', slot: '', importance: 6, confidence: 0.9,
      pinned: false, source: ['k5'], ts: tick(),
    })!
    const hz = extractor.add({
      kind: 'profile', text: 'TA搬到杭州了', slot: '', importance: 6, confidence: 0.9,
      pinned: false, source: ['k6'], ts: tick(),
    })!
    assert.equal(store.get(sh.id)?.supersededBy, hz.id)

    const cof = extractor.add({
      kind: 'preference', text: 'TA喜欢喝咖啡', slot: '', importance: 6, confidence: 0.9,
      pinned: false, source: ['k7'], ts: tick(),
    })!
    const noCof = extractor.add({
      kind: 'preference', text: 'TA不喝咖啡了', slot: '', importance: 6, confidence: 0.9,
      pinned: false, source: ['k8'], ts: tick(),
    })!
    assert.equal(store.get(cof.id)?.supersededBy, noCof.id)
  } finally {
    mem.close()
  }
})

test('restoreSuperseded: restores superseded memory to active, FTS index, list, snapshot, recall, and emits update event', async () => {
  const { db, store, extractor, mem, events, tick } = makeEnv()
  try {
    const oldRow = extractor.add({
      kind: 'preference', text: 'TA喜欢喝乌龙茶配桂花糕', slot: '', importance: 7, confidence: 0.95,
      pinned: false, source: ['r1'], ts: tick(),
    })!
    const newRow = extractor.add({
      kind: 'preference', text: 'TA不喜欢喝乌龙茶配桂花糕', slot: '', importance: 7, confidence: 0.95,
      pinned: false, source: ['r2'], ts: tick(),
    })!

    assert.equal(store.get(oldRow.id)?.supersededBy, newRow.id)
    assert.equal(store.active().some(r => r.id === oldRow.id), false)
    assert.equal(store.items.has(oldRow.n), false, 'superseded item should be removed from FTS index')

    // Before restore, recall does not return the superseded memory
    const recalledBefore = await mem.recall('还记得乌龙茶配桂花糕吗', 'seg-restore-before', 400)
    assert.ok(!recalledBefore.includes('TA喜欢喝乌龙茶配桂花糕'), 'superseded memory should not be recalled')

    // Unknown ID returns null without emitting
    const beforeEvents = events.length
    assert.equal(mem.restoreSuperseded!('nonexistent-id'), null)
    assert.equal(events.length, beforeEvents)

    // Restore superseded memory
    const restored = mem.restoreSuperseded!(oldRow.id)
    assert.ok(restored)
    assert.equal(restored.id, oldRow.id)
    assert.equal(restored.supersededBy, undefined)

    // Active store, FTS index, list, recall, and snapshot all see it again
    assert.equal(store.get(oldRow.id)?.supersededBy, undefined)
    assert.equal(store.active().some(r => r.id === oldRow.id), true)
    assert.equal(store.items.has(oldRow.n), true, 'restored item must be re-indexed in FTS')

    const listed = mem.list('乌龙茶桂花糕')
    assert.ok(listed.some(m => m.id === oldRow.id && !m.supersededBy))

    // Direct memory.recall() finds the restored memory via FTS index
    const recalledAfter = await mem.recall('还记得乌龙茶配桂花糕吗', 'seg-restore-after', 400)
    assert.ok(recalledAfter.includes('TA喜欢喝乌龙茶配桂花糕'), `recall should return restored memory, got: ${recalledAfter}`)

    const snap = mem.snapshot(400)
    assert.ok(snap.includes('TA喜欢喝乌龙茶配桂花糕'), `snapshot should include restored memory, got: ${snap}`)

    // History records 'restore'
    const hist = db.prepare('select op, old_text, new_text from mem_history where item_id=? order by n').all(oldRow.id) as any[]
    const restoreEntry = hist.find(h => h.op === 'restore')
    assert.ok(restoreEntry, 'mem_history should record restore op')
    assert.equal(restoreEntry.old_text, newRow.id)
    assert.equal(restoreEntry.new_text, oldRow.text)

    // Emitted exactly one memory update event for the restore
    const restoreEvents = events.slice(beforeEvents)
    assert.equal(restoreEvents.length, 1)
    assert.equal(restoreEvents[0].type, 'memory')
    if (restoreEvents[0].type === 'memory') {
      assert.equal(restoreEvents[0].op, 'update')
      assert.equal(restoreEvents[0].memory.id, oldRow.id)
      assert.equal(restoreEvents[0].memory.supersededBy, undefined)
    }

    // Idempotent on already-active ID (returns item, emits no extra event)
    const afterRestoreEvents = events.length
    const again = mem.restoreSuperseded!(oldRow.id)
    assert.ok(again)
    assert.equal(again.id, oldRow.id)
    assert.equal(again.supersededBy, undefined)
    assert.equal(events.length, afterRestoreEvents)
  } finally {
    mem.close()
  }
})

test('Store.patch clearing supersededBy also re-indexes FTS', () => {
  const db = openDb(':memory:')
  const store = new Store(db)
  const ts = Date.parse('2026-12-10T10:00:00Z')
  const a = store.insert({ kind: 'event', text: '一起看海豚表演', ts })
  const b = store.insert({ kind: 'event', text: '取消海豚表演', ts: ts + 1000 })
  store.patch(a.id, { supersededBy: b.id }, ts + 2000, 'superseded')
  assert.equal(store.items.has(a.n), false)
  store.patch(a.id, { supersededBy: undefined }, ts + 3000, 'restore')
  assert.equal(store.items.has(a.n), true)
  assert.equal(store.get(a.id)?.supersededBy, undefined)
})
