// Her life: persona, onboarding, day, mood, sleep, proactive messages, reply shaping.
import type { Activity, App, LifeApi, LifeEvent, MemoryItem, PetProfile, PetStatus } from '../types.ts'
import { CRISIS_NOTE, LOW_NOTE, RECENT_NOTE, crisis, low, optIn, optOut } from './care.ts'
import { type Block, type DayPlan, planDay } from './day.ts'
import { KID_LOVER_NOTE, type Sheet, briefOf, buildSheet, characterBlock, effectiveRelation, factTokens, hasOldKnowledge, introFor, knowledgeBlock, renderPersona, swapKnowledge, swapRelation } from './persona.ts'
import { HOBBIES } from './presets/index.ts'
import { type Level, type ProRecord, chooseReason, gate } from './proactive.ts'
import { type KnowledgeLevel, knowledgeLevel, questions } from './questions.ts'
import { shape } from './shape.ts'
import { DAY, HOUR, MIN, WEEK, at, clamp, dayKey, gapText, hash, hhmm, prevKey } from './util.ts'

export interface LifeOpts { now?: () => number; random?: () => number }
/** Who she is in at most 600 characters, for side prompts (the activity's own context). Reads the saved pet; works before createLife too. */
export function personaBrief(app: App): string {
  const kv = (k: string) => {
    try {
      const row = app.db.prepare('select v from life_kv where k=?').get(k) as { v: string } | undefined
      return row ? JSON.parse(row.v) : null
    } catch { return null }
  }
  const sheet = kv('sheet') as Sheet | null ?? buildSheet({}, DEFAULT_SEED)
  return briefOf(sheet, kv('personaEdited') ? String(kv('persona') ?? '') : '')
}

const ACTIVE: Activity['state'][] = ['starting', 'running', 'waiting_user', 'paused']

export interface Life extends LifeApi {
  /** One look at the clock: status changes and a possible proactive message. start() runs it on a timer. */
  tick(): Promise<void>
  plan(ts?: number): DayPlan
  proactiveLog(limit?: number): ProRecord[]
  setAvatar(urlOrEmoji: string): PetProfile
  knowledge(): KnowledgeLevel
  setKnowledge(level: KnowledgeLevel): string
}

interface State {
  affection: number; mood: number; moodAt: number // mood: extra points from conversation, decaying
  wokeAt: number; drowsyUntil: number; lastUserTs: number; lastPetTs: number; gapFrom: number; lastUserText: string
  crisisAt: number; lowAt: number; optedOut: boolean; affDay: string; affToday: number; nextProAt: number; bornAt: number
}
const FRESH: State = { affection: 55, mood: 0, moodAt: 0, wokeAt: 0, drowsyUntil: 0, lastUserTs: 0, lastPetTs: 0, gapFrom: 0, lastUserText: '',
  crisisAt: 0, lowAt: 0, optedOut: false, affDay: '', affToday: 0, nextProAt: 0, bornAt: 0 }
const AFFECTION_START: Record<string, number> = { friend: 58, roommate: 55, childhood: 65, pet: 62, lover: 72 }
const DEFAULT_SEED = 20261217
const URGENT_RE = /帮我|帮忙|急|救命|快点|马上|查一下|搜一下|看一下|文件|出事|怎么办/
const CHAT_SHOW = 3 * MIN
const STAY_AWAKE = 40 * MIN

export function createLife(app: App, opts: LifeOpts = {}): Life {
  const now = opts.now ?? Date.now
  const rand = opts.random ?? Math.random
  const db = app.db
  db.exec(`create table if not exists life_kv(k text primary key, v text not null);
    create table if not exists life_log(id integer primary key autoincrement, ts integer not null, text text not null, activity text not null);
    create table if not exists life_proactive(id integer primary key autoincrement, ts integer not null, status text not null, reason text not null, ref text, text text);`)
  const getKv = <T>(k: string, d: T): T => {
    const row = db.prepare('select v from life_kv where k=?').get(k) as { v: string } | undefined
    if (!row) return d
    try { return JSON.parse(row.v) as T } catch { return d }
  }
  const setKv = (k: string, v: unknown) => db.prepare('insert or replace into life_kv(k, v) values(?, ?)').run(k, JSON.stringify(v))

  let sheet: Sheet = getKv<Sheet | null>('sheet', null) ?? buildSheet({}, DEFAULT_SEED)
  sheet.knowledge = knowledgeLevel(sheet.knowledge) // teen/college/... from round 1
  migratePersona()
  let S: State = { ...FRESH, ...getKv<Partial<State>>('state', {}) }
  const save = () => setKv('state', S)
  const U = () => sheet.userName || '你'
  const busy = new Map<string, string>()
  let typing = false
  let timer: ReturnType<typeof setInterval> | undefined
  let proRunning = false
  let lastEmitted = ''
  let act: Activity | null = null

  /** Round-1 personas: an untouched one gets the new template around its own character block; an edited one only a new knowledge block, if that block is still the old template. */
  function migratePersona() {
    if (getKv('personaVersion', 1) >= 2) return
    const old = getKv<string | null>('persona', null)
    if (old) {
      const parts = old.split('\n\n')
      const ci = parts.findIndex(p => p.startsWith('关于你自己'))
      const ki = parts.findIndex(p => p.startsWith('你懂多少'))
      if (!getKv('personaEdited', false) && ci >= 0 && ki > ci) {
        const character = parts.slice(ci, ki).join('\n\n')
        setKv('character', character)
        setKv('persona', renderPersona(sheet, character))
      } else setKv('persona', swapRelation(hasOldKnowledge(old) ? swapKnowledge(old, knowledgeBlock(sheet)) : old, sheet))
    }
    setKv('sheet', sheet)
    setKv('personaVersion', 2)
  }

  // ---------- the day ----------
  // 「到点就睡觉」 off: she keeps no sleeping hours; her sleep blocks become ordinary awake time
  const respectSleep = () => app.config.get().human?.respectSleep !== false
  const stayUp = (b: Block): Block => b.asleep ? { start: b.start, end: b.end, scene: 'phone', text: b.end - b.start >= 3 * HOUR ? '熬夜刷手机' : '躺着刷手机' } : b
  const plans = new Map<string, DayPlan>()
  const planFor = (key: string) => {
    const up = !respectSleep()
    let p = plans.get(key + (up ? ':up' : ''))
    if (!p) {
      if (plans.size > 20) plans.clear()
      p = planDay(sheet, key)
      if (up) p = { ...p, blocks: p.blocks.map(stayUp) }
      plans.set(key + (up ? ':up' : ''), p)
    }
    return p
  }
  const where = (t: number): { plan: DayPlan; block: Block } => {
    let plan = planFor(dayKey(t))
    if (t < plan.wake) plan = planFor(prevKey(plan.key))
    const block = plan.blocks.find(b => t >= b.start && t < b.end) ?? plan.blocks.at(-1)!
    return { plan, block }
  }

  function vitals(t: number) {
    const { plan, block } = where(t)
    let e = plan.sick ? 55 : 84 + (hash(plan.key + sheet.seed) % 10), h = 45
    // she runs down to about 15 by bedtime whatever her hours; a nap gives some back, the night fills it up again
    const drain = (e - 15) / ((plan.sleep - plan.wake) / HOUR) * (sheet.traits.lazy >= 70 ? 1.1 : 1)
    for (const b of plan.blocks) {
      if (b.start >= t) break
      const end = Math.min(b.end, t), hrs = (end - b.start) / HOUR
      if (b.asleep && b.end - b.start < 3 * HOUR) { e = Math.min(92, e + hrs * 20); h += hrs * 2 }
      else if (b.asleep) { e += (95 - e) * ((end - b.start) / (b.end - b.start)); h += hrs * 2 }
      else { e -= hrs * drain; h += hrs * 7 }
      if (end === b.end && b.meal) h = b.meal === '夜宵' ? h - 25 : 12
      if (end === b.end && b.scene === 'snack' && !b.meal) h -= 20
    }
    if (block.asleep && S.wokeAt >= block.start) e -= 12
    const decay = S.moodAt ? 0.5 ** ((t - S.moodAt) / (4 * HOUR)) : 0
    const woken = block.asleep && S.wokeAt >= block.start ? -12 * Math.max(0, 1 - (t - S.wokeAt) / (2 * HOUR)) : 0
    const energy = Math.round(clamp(e)), hunger = Math.round(clamp(h))
    const mood = Math.round(clamp(plan.moodBase + S.mood * decay + woken + (hunger > 75 ? -8 : 0) + (energy < 25 ? -8 : 0) + (plan.sick ? -5 : 0)))
    return { energy, hunger, mood, plan, block }
  }

  /** Woken up and still up: someone talked to her during a sleep block not long ago. */
  function awakeOverride(t: number, block: Block): boolean {
    if (!block.asleep || S.wokeAt < block.start) return false
    return t - Math.max(S.wokeAt, S.lastUserTs, S.lastPetTs) < STAY_AWAKE
  }
  const isAsleep = (t: number) => { const { block } = where(t); return !!block.asleep && !awakeOverride(t, block) }

  function moodWord(v: ReturnType<typeof vitals>): [string, string] {
    if (v.plan.sick && !v.block.asleep) return ['生病了，蔫蔫的', '🤒']
    if (v.block.asleep && S.wokeAt >= v.block.start && v.mood < 60) return ['被吵醒，有点起床气', '😤']
    if (S.crisisAt && now() - S.crisisAt < DAY) return ['担心你', '🥺']
    if (v.energy < 22) return ['困', '😪']
    if (v.hunger > 80) return ['饿了', '🤤']
    return v.mood >= 80 ? ['特别开心', '😆'] : v.mood >= 65 ? ['心情不错', '😊'] : v.mood >= 50 ? ['还行', '🙂']
      : v.mood >= 38 ? ['有点蔫', '😑'] : v.mood >= 25 ? ['不太开心', '😕'] : ['很低落', '😞']
  }

  function status(): PetStatus {
    const t = now()
    const v = vitals(t)
    const { block } = v
    const asleep = !!block.asleep && !awakeOverride(t, block)
    const [mood, moodEmoji] = moodWord(v)
    const busyWith = [...busy.values()].at(-1)
    let activity = block.scene, text = block.text, since = block.start
    const nap = block.asleep && block.end - block.start < 3 * HOUR
    const chatting = typing || t - Math.max(S.lastUserTs, S.lastPetTs) < CHAT_SHOW
    const doingAct = act && act.state !== 'paused' ? act : null
    if (doingAct) {
      activity = doingAct.kind === 'douyin' ? 'phone' : 'game_pc'; since = doingAct.startedAt
      text = actText(doingAct)
    } else if (busyWith) { activity = 'game_pc'; text = `在电脑前帮${U()}干活`; since = t }
    else if (asleep) { activity = 'sleep'; text = nap ? '在睡午觉' : '在睡觉' }
    else if (block.asleep) {
      const night = new Date(t).getHours() < 7 || new Date(t).getHours() >= 22
      activity = night && !nap ? 'grumpy' : 'wake'; text = night && !nap ? '被吵醒了，迷迷糊糊的' : '刚被叫醒'; since = S.wokeAt
    } else if (chatting) { activity = 'phone'; text = `在跟${U()}聊天`; since = Math.max(S.lastUserTs, S.lastPetTs) }
    return { activity, text, mood, moodEmoji, energy: v.energy, hunger: v.hunger, affection: Math.round(S.affection),
      asleep: asleep && !busyWith && !doingAct, since, until: doingAct ? undefined : asleep || !busyWith ? block.end : undefined,
      ...(busyWith ? { busyWith } : {}) }
  }

  function actText(a: Activity): string {
    const what = a.kind === 'douyin' ? '刷抖音' : a.kind === 'browse' ? '上网' : `用${U()}的电脑`
    if (a.state === 'waiting_user') return a.kind === 'douyin' ? `在等${U()}扫码登录抖音` : `${what}，在等${U()}帮一下忙`
    if (a.state === 'starting') return a.kind === 'douyin' ? '打开抖音，准备刷一会儿' : `准备${what}`
    return a.kind === 'douyin' ? '在刷抖音，边看边跟你说' : a.kind === 'browse' ? '在电脑上逛网页' : `在${U()}的电脑上帮忙`
  }

  function emitStatus(force = false) {
    const s = status()
    const key = [s.activity, s.text, s.mood, s.asleep, s.busyWith, Math.round(s.energy / 5), Math.round(s.hunger / 5), s.affection].join('|')
    if (!force && key === lastEmitted) return
    lastEmitted = key
    app.bus.emit({ type: 'status', status: s })
  }

  const diary = (text: string, activity: string, ts = now()) => db.prepare('insert into life_log(ts, text, activity) values(?, ?, ?)').run(ts, text, activity)

  function today(): LifeEvent[] {
    const t = now()
    const { plan } = where(t)
    const planned = plan.blocks.filter(b => b.start <= t && !(b.asleep && b === plan.blocks.at(-1) && t < b.start))
      .flatMap(b => {
        const e = [{ ts: b.start, text: b.asleep ? (b.end - b.start < 3 * HOUR ? '睡了个午觉' : '睡觉了') : b.text, activity: b.scene }]
        const evAt = b.start + Math.round((b.end - b.start) * 0.4)
        if (b.event && evAt <= t) e.push({ ts: evAt, text: b.event, activity: b.scene })
        return e
      })
    const logged = db.prepare('select ts, text, activity from life_log where ts >= ? and ts <= ? order by ts').all(plan.wake, t) as unknown as LifeEvent[]
    return [...planned, ...logged.map(e => ({ ts: Number(e.ts), text: String(e.text), activity: String(e.activity) }))].sort((a, b) => a.ts - b.ts)
  }

  // ---------- notes and shaping ----------
  function nowNote(): string {
    const t = now()
    const d = new Date(t)
    const v = vitals(t)
    // answering a message: the gap before it; speaking first: the gap since anyone last said something
    const from = t - S.lastUserTs < 5 * MIN ? S.gapFrom : Math.max(S.lastUserTs, S.lastPetTs)
    const gap = from ? `，距上次聊天${gapText(t - from)}` : '，你们第一次聊天'
    const woken = v.block.asleep && S.wokeAt >= v.block.start
    const doing = act && act.state !== 'paused' ? `你${actText(act).replace(/^在/, '正在').replace('跟你说', '跟' + U() + '说')}`
      : woken ? (v.block.end - v.block.start < 3 * HOUR ? '你在睡午觉，被消息叫醒了' : '你本来在睡觉，被消息吵醒了') : `你在${v.block.text.replace(/^在/, '')}`
    const [mood] = moodWord(v)
    const extras = [v.energy < 25 && !woken ? '有点困' : '', v.hunger > 75 ? '有点饿' : ''].filter(Boolean)
    const lines = [`【现在】${d.getMonth() + 1}月${d.getDate()}日 周${WEEK[d.getDay()]} ${hhmm(t)}${gap}。${doing}，心情：${mood.replace(/^心情/, '')}${extras.length ? '，' + extras.join('、') : ''}。`]
    if (from && t - from > 2 * HOUR) {
      const lat = v.plan.lately
      const into = [sheet.hobbies.some(h => h === 'anime' || h === 'drama') ? `在追《${lat.anime}》` : '',
        sheet.hobbies.some(h => h === 'game' || h === 'pcgame') ? `在玩《${lat.game}》` : `常听${lat.music}`].filter(Boolean)
      const ev = v.plan.blocks.filter(b => b.event && b.end <= t).at(-1)
      lines.push(`这阵子${into.join('，')}。${ev ? `今天早些时候：${ev.event}。` : ''}`)
    }
    if (t < S.drowsyUntil) lines.push('你还迷迷糊糊的：回得短一点，可以有点起床气；但对方真有急事、让你干活或者情绪不好时，马上清醒过来好好回。')
    const said = S.lastUserText
    if (crisis(said) && t - S.crisisAt < 10 * MIN) lines.push(CRISIS_NOTE)
    else if (S.crisisAt && t - S.crisisAt < DAY) lines.push(RECENT_NOTE)
    else if (low(said) && t - S.lowAt < 10 * MIN) lines.push(LOW_NOTE)
    return lines.join('\n')
  }


  function onUserMessage(text: string) {
    const t = now()
    const prev = Math.max(S.lastUserTs, S.lastPetTs)
    if (t - prev > 90_000 || !S.gapFrom) S.gapFrom = prev // a burst of messages keeps the gap from before it
    if (prev && t - prev > HOUR) diary(`和${U()}聊天`, 'phone', t)
    if (crisis(text)) S.crisisAt = t
    else if (low(text)) S.lowAt = t
    if (optOut(text)) S.optedOut = true
    else if (optIn(text)) S.optedOut = false
    const { block } = where(t)
    if (block.asleep && !awakeOverride(t, block)) {
      // a message wakes her: drowsy and slow, unless it is urgent
      const urgent = crisis(text) || low(text) || URGENT_RE.test(text)
      S.wokeAt = t
      S.drowsyUntil = urgent ? 0 : t + 10 * MIN
      if (block.end - block.start >= 3 * HOUR) diary(`睡着的时候被${U()}的消息叫醒了`, 'grumpy', t)
    } else if (URGENT_RE.test(text) || crisis(text)) S.drowsyUntil = 0
    const day = dayKey(t)
    if (S.affDay !== day) { S.affDay = day; S.affToday = 0 }
    if (S.affToday < 4) { S.affection = clamp(S.affection + 0.4); S.affToday += 0.4 }
    S.lastUserTs = t
    S.lastUserText = text.slice(0, 500)
    save()
    emitStatus()
  }

  function shapeReply(raw: string) {
    const t = now()
    const out = shape(raw, {
      typingSpeed: app.config.get().human?.typingSpeed ?? 9, rand,
      serious: !!S.crisisAt && t - S.crisisAt < DAY, drowsy: t < S.drowsyUntil,
    })
    if (out.moodDelta) {
      const decay = S.moodAt ? 0.5 ** ((t - S.moodAt) / (4 * HOUR)) : 0
      S.mood = Math.max(-30, Math.min(30, S.mood * decay + out.moodDelta * 6))
      S.moodAt = t
      S.affection = clamp(S.affection + out.moodDelta * 0.5)
      save()
    }
    return out
  }

  // ---------- proactive ----------
  const proLog = (limit = 200) => (db.prepare('select ts, status, reason, ref from life_proactive order by ts desc limit ?').all(limit) as unknown as ProRecord[])
    .map(r => ({ ts: Number(r.ts), status: r.status, reason: r.reason, ...(r.ref ? { ref: String(r.ref) } : {}) })).reverse()

  function memories(): MemoryItem[] {
    try { return app.memory?.list() ?? [] } catch { return [] }
  }

  async function proactiveTick(t: number) {
    if (proRunning || t < S.nextProAt) return
    if (act) { S.nextProAt = t + (10 + rand() * 20) * MIN; save(); return } // she is already talking while she watches
    const level = (app.config.get().human?.proactive ?? 'normal') as Level
    const { plan, block } = where(t)
    const window: [number, number] = [Math.max(plan.wake + 45 * MIN, at(plan.key, 9 * 60)), Math.min(plan.sleep - 45 * MIN, at(plan.key, 22 * 60 + 30))]
    const history = proLog().filter(h => h.ts > t - 30 * DAY)
    const why = gate({ now: t, level, asleep: isAsleep(t), window, dayStart: plan.wake, lastUserTs: S.lastUserTs, lastPetTs: S.lastPetTs,
      history, optedOut: S.optedOut, crisisAt: S.crisisAt })
    const later = (a: number, b: number) => { S.nextProAt = t + (a + rand() * (b - a)) * MIN; save() }
    if (why) return later(20, 45)
    if (rand() < 0.5) return later(10, 30) // so she doesn't write the minute the gate opens
    const reason = chooseReason({ now: t, rand, U: sheet.userName || '对方', lastTalk: Math.max(S.lastUserTs, S.lastPetTs), crisisAt: S.crisisAt,
      history, memories: memories(), todayEvents: plan.blocks.filter(b => b.event && b.end <= t).map(b => b.event!), doing: block.text })
    proRunning = true
    let status: ProRecord['status'] = 'fail', text = ''
    try {
      const msgs = await app.agent.proactive(reason.instruction)
      status = msgs.length ? 'sent' : 'skip'
      text = msgs.map(m => m.text).join(' / ').slice(0, 300)
    } catch (e) {
      app.log('life', '主动消息没发出去', String(e))
    } finally { proRunning = false }
    db.prepare('insert into life_proactive(ts, status, reason, ref, text) values(?, ?, ?, ?, ?)').run(t, status, reason.kind, reason.ref ?? null, text)
    if (status === 'sent') { diary(`主动找${U()}说话`, 'phone', t); S.lastPetTs = Math.max(S.lastPetTs, t) }
    later(30, 60)
  }

  async function tick() {
    emitStatus()
    await proactiveTick(now())
  }

  app.bus.on(e => {
    if (e.type === 'tool') {
      if (e.run.state === 'running') busy.set(e.run.id, e.run.label)
      else {
        busy.delete(e.run.id)
        if (e.run.state === 'ok') diary(`帮${U()}${e.run.label}`, 'game_pc', e.run.endedAt ?? now())
      }
      emitStatus()
    } else if (e.type === 'activity') {
      const a = e.activity
      if (ACTIVE.includes(a.state)) act = a
      else if (!act || act.id === a.id) {
        if (act && a.state !== 'error') diary(a.kind === 'douyin' ? '刷了一会儿抖音' : a.kind === 'browse' ? '在电脑上逛了一会儿网页' : `用${U()}的电脑帮了个忙`,
          a.kind === 'douyin' ? 'phone' : 'game_pc', a.endedAt ?? now())
        act = null
      }
      emitStatus()
    } else if (e.type === 'typing') { typing = e.active; emitStatus() }
    else if (e.type === 'message' && e.message.role === 'pet') { S.lastPetTs = Math.max(S.lastPetTs, e.message.ts || now()); save() }
  })

  // ---------- onboarding ----------
  async function polish(s: Sheet): Promise<string | null> {
    const orig = characterBlock(s)
    const ctl = new AbortController()
    const timeout = setTimeout(() => ctl.abort(), 45_000)
    try {
      const r = await app.llm.chat({
        purpose: 'life.persona', thinking: 'off', maxTokens: 1500, signal: ctl.signal,
        messages: [{ role: 'system', content: POLISH }, { role: 'user', content: `她是${s.species}，名字叫${s.name}。\n\n${orig}` }],
      })
      const out = typeof r.message.content === 'string' ? r.message.content : ''
      return validPolish(orig, out, s)
    } catch (e) {
      app.log('life', '人设润色没成功，用模板', String(e))
      return null
    } finally { clearTimeout(timeout) }
  }

  async function hatch(answers: Record<string, unknown>) {
    const seed = Math.floor(rand() * 2 ** 32) >>> 0
    const s = buildSheet(answers ?? {}, seed)
    const character = (await polish(s)) ?? characterBlock(s)
    sheet = s
    plans.clear()
    const t = now()
    S = { ...FRESH, affection: AFFECTION_START[effectiveRelation(s)] ?? 60, bornAt: t, nextProAt: t + 3 * HOUR }
    const hob = s.hobbies.slice(0, 2).map(k => HOBBIES.find(h => h.key === k)?.label).filter(Boolean)
    const profile: PetProfile = { name: s.name, species: s.species, avatar: s.presetKey === 'dafeifish' ? '/art/avatar.webp' : s.emoji, userName: s.userName, bornAt: t,
      tagline: `爱吃${s.food}的${s.species}${hob.length ? '，喜欢' + hob.join('和') : ''}` }
    setKv('sheet', s); setKv('answers', answers ?? {}); setKv('persona', renderPersona(s, character)); setKv('personaEdited', false)
    setKv('character', character)
    setKv('profile', profile); save()
    try { app.config.patch({ onboarded: true }) } catch { /* core may own this */ }
    emitStatus(true)
    return { profile, intro: introFor(s) }
  }

  return {
    questions,
    hatch,
    profile: () => getKv<PetProfile | null>('profile', null),
    persona: () => getKv<string | null>('persona', null) ?? renderPersona(sheet),
    editPersona(text: string) {
      const v = (text ?? '').trim()
      setKv('persona', v || renderPersona(sheet, getKv<string | null>('character', null) ?? undefined))
      setKv('personaEdited', !!v)
    },
    knowledge: () => sheet.knowledge,
    setKnowledge(level: KnowledgeLevel) {
      sheet = { ...sheet, knowledge: knowledgeLevel(level) }
      setKv('sheet', sheet)
      const p = getKv<string | null>('persona', null)
      if (p) setKv('persona', swapRelation(swapKnowledge(p, knowledgeBlock(sheet)), sheet))
      const note = effectiveRelation(sheet) === 'family' ? KID_LOVER_NOTE : ''
      if (note) app.log('life', note)
      return note
    },
    setAvatar(urlOrEmoji: string) {
      const p = getKv<PetProfile | null>('profile', null)
      if (!p) throw new Error('她还没孵出来，先完成孵化再换头像')
      const v = String(urlOrEmoji ?? '').trim()
      const ok = /^\/(art|files)\/[\w./-]{1,200}$/.test(v) && !v.includes('..') || (v.length > 0 && v.length <= 16 && !/[<>"'\s/]/.test(v))
      if (!ok) throw new Error('这个头像用不了，换一张试试')
      const next = { ...p, avatar: v }
      setKv('profile', next)
      return next
    },
    status,
    today,
    nowNote,
    shapeReply,
    onUserMessage,
    start() {
      if (timer) return
      emitStatus(true)
      timer = setInterval(() => { tick().catch(e => app.log('life', '定时检查出错', String(e))) }, 30_000)
      timer.unref?.()
    },
    stop() { if (timer) clearInterval(timer); timer = undefined },
    tick,
    plan: (ts = now()) => where(ts).plan,
    proactiveLog: proLog,
  }
}

const POLISH = `你在帮人整理一个聊天角色的设定。下面是这个角色「关于你自己」那一段，是用模板拼出来的，读起来有点生硬，个别地方可能互相矛盾（比如最后「还特别交代了」那条和前面冲突）。
请把它改写得像在描述同一个活生生的人：
- 保留每一条事实：吃的、不吃的、爱好、作息的具体时间、小毛病、喜好、看法、旧事、长相、家人，一个都不能丢，名字和具体的词原样保留（作息时间写成一样的数字）。
- 「还特别交代了」的内容最重要：和前面冲突时以它为准，把它自然地融进相应的条目里。
- 保持原来的格式：第一行是「关于你自己（别人问起或者话题刚好聊到时才说，平时不用主动提）」，后面每条以「- 」开头。保留每条里「偶尔提」「被问到才说」这类限制。
- 只描述她，不要写她会说的台词或例句，不要加新的规则，不要加引号里的话，长度和原来差不多。
只输出改写后的这一段。`

/** The polished block, or null if it lost facts, changed shape or grew placeholders. */
export function validPolish(orig: string, out: string, s: Sheet): string | null {
  const text = out.replace(/^```\w*\n?|```$/g, '').trim()
  if (!text.startsWith('关于你自己')) return null
  const items = (x: string) => x.split('\n').filter(l => l.startsWith('- ')).length
  if (items(text) < items(orig) - 1) return null
  if (text.length < orig.length * 0.75 || text.length > orig.length * 1.5) return null
  if (factTokens(s).filter(f => orig.includes(f)).some(f => !text.includes(f))) return null
  if (/[{}<>]|TODO|示例|例如|比如说|\bAI\b/.test(text)) return null
  const quotes = (x: string) => (x.match(/「/g) ?? []).length
  if (quotes(text) > quotes(orig) + 1) return null
  return text
}
