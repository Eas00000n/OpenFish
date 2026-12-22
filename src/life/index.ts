// Her life: persona, onboarding, day, mood, sleep, proactive messages, reply shaping.
import type { Activity, App, Body, ExplicitRoomStyle, ImportOnboardingRequest, ImportOnboardingResult, Lang, LifeApi, LifeEvent, MemoryItem, OutfitNow, PetBackupState, PetProfile, PetStatus } from '../types.ts'
import { LANGS, resolveLang, t, tFor } from '../i18n/index.ts'
import { careNote, crisis, low, optIn, optOut, urgent } from './care.ts'
import { type Block, type DayPlan, keyAfter, planDay } from './day.ts'
import { type Sheet, briefOf, buildSheet, characterBlock, effectiveRelation, factTokens, hasOldKnowledge, introFor, knowledgeBlock, renderPersona, sheetLang, swapKnowledge, swapLang, swapRelation } from './persona.ts'
import { HOBBIES } from './presets/index.ts'
import { type Level, type ProRecord, chooseReason, gate, hungryReason } from './proactive.ts'
import { type KnowledgeLevel, knowledgeLevel, questions } from './questions.ts'
import { shape } from './shape.ts'
import { DAY, HOUR, MIN, at, clamp, dayKey, gapPhrase, hash, hhmm, noteDate, prevKey } from './util.ts'
import { NOTE, POLISH, localName, polishHead, youWord } from './lang/index.ts'
import { lc } from './persona-en.ts'
import { bandsOf } from './bands.ts'
import { createBody } from './body.ts'
import { bodyNote } from './lang/body.ts'
import { foodEmoji } from './presets/foods.ts'
import { createSleep } from './sleep.ts'
import { runImportOnboarding } from './import.ts'
import { customStickerHint, loadCustomStickers } from '../core/custom-stickers.ts'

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
  setAvatar(urlOrEmoji: string, opts?: { roomStyle?: ExplicitRoomStyle }): PetProfile
  setRoomStyle(style: ExplicitRoomStyle): PetProfile
  setName(name: string): PetProfile
  reloadSheet(): void
  restoreState(state: PetBackupState): void
  knowledge(): KnowledgeLevel
  setKnowledge(level: KnowledgeLevel): string
  lang(): Lang
  setLang(lang: Lang): string
  importOnboarding(input: ImportOnboardingRequest): Promise<ImportOnboardingResult>
}

type LifeSheet = Sheet & { roomStyle?: ExplicitRoomStyle }
const isExplicitRoomStyle = (v: unknown): v is ExplicitRoomStyle => v === 'dafeifish' || v === 'hakimi' || v === 'none'

interface State {
  affection: number; mood: number; moodAt: number // mood: extra points from conversation, decaying
  wokeAt: number; drowsyUntil: number; lastUserTs: number; lastPetTs: number; gapFrom: number; lastUserText: string
  crisisAt: number; lowAt: number; optedOut: boolean; affDay: string; affToday: number; nextProAt: number; bornAt: number
}
const FRESH: State = { affection: 55, mood: 0, moodAt: 0, wokeAt: 0, drowsyUntil: 0, lastUserTs: 0, lastPetTs: 0, gapFrom: 0, lastUserText: '',
  crisisAt: 0, lowAt: 0, optedOut: false, affDay: '', affToday: 0, nextProAt: 0, bornAt: 0 }
const AFFECTION_START: Record<string, number> = { friend: 58, roommate: 55, childhood: 65, pet: 62, lover: 72 }
const DEFAULT_SEED = 20261217
const PERSONA_VERSION = 3 // 3: the help line, other pets and group chats, answering in the user's language
const CHAT_SHOW = 30 * MIN
const CHAT_CONTEXT_HOLD = 45 * MIN
const RECENT_CHAT_DOING: Record<Lang, (u: string) => string> = {
  'zh-CN': (u) => `你刚才一直在和${u}聊天（延续刚才的场景，别切回房间日程）`,
  'zh-TW': (u) => `你剛才一直在和${u}聊天（延續剛才的場景，別切回房間日程）`,
  en: (u) => `you were just chatting with ${u} (stay in the current scene, don't switch to a room hobby)`,
  ja: (u) => `さっきまで${u}と話していた続き（直前の場面を続け、部屋の日課へ切り替えない）`,
}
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

  let sheet: LifeSheet = getKv<LifeSheet | null>('sheet', null) ?? buildSheet({}, DEFAULT_SEED)
  sheet.knowledge = knowledgeLevel(sheet.knowledge) // teen/college/... from round 1
  migratePersona()
  let S: State = { ...FRESH, ...getKv<Partial<State>>('state', {}) }
  const save = () => setKv('state', S)
  /** Her language: the pet's config, else the sheet; a pet from before round 3 speaks zh-CN, an unhatched egg the UI language. */
  function lang(): Lang {
    const c = app.config.get() as { lang?: string; langChosen?: boolean; ui?: { language?: string } }
    // the first egg follows the UI language unless someone set hers: its config is written with a guess before the
    // first-run screen asks for the language. Later eggs are made when that is settled.
    if (!getKv('profile', null) && (app.petId ?? 'main') === 'main' && !c.langChosen) return resolveLang(c.ui?.language)
    if (c.lang && (LANGS as string[]).includes(c.lang)) return c.lang as Lang
    return sheetLang(sheet)
  }
  const tl = (zh: string, vars?: Record<string, string | number>) => tFor(lang(), zh, vars)
  // A pet hatched before languages existed speaks zh-CN, whatever language a fresh config guessed for it (once).
  if (getKv('profile', null) && !sheet.lang && !getKv('langChecked', false)) {
    try { if ((app.config.get() as { lang?: string }).lang !== 'zh-CN') app.config.patch({ lang: 'zh-CN' }) } catch { /* core may own this */ }
    setKv('langChecked', true)
  }
  const U = () => sheet.userName || youWord(lang())
  const busy = new Map<string, string>()
  let typing = false
  let timer: ReturnType<typeof setInterval> | undefined
  let proRunning = false
  let lastEmitted = ''
  let act: Activity | null = null

  /** Round-1 personas: an untouched one gets the new template around its own character block; an edited one only a new knowledge block, if that block is still the old template. */
  function migratePersona() {
    const v = getKv<number>('personaVersion', 1)
    if (v >= PERSONA_VERSION) return
    if (v === 2) {
      // an untouched persona is rendered again; one the user edited is theirs and stays as it is
      if (getKv('persona', null) && !getKv('personaEdited', false)) setKv('persona', renderPersona(sheet, characterFor(sheet) ?? undefined))
      setKv('personaVersion', PERSONA_VERSION)
      return
    }
    const old = getKv<string | null>('persona', null)
    if (old) {
      const parts = old.split('\n\n')
      const ci = parts.findIndex(p => p.startsWith('关于你自己')) // i18n-ok: reads the old zh-CN persona
      const ki = parts.findIndex(p => p.startsWith('你懂多少')) // i18n-ok
      if (!getKv('personaEdited', false) && ci >= 0 && ki > ci) {
        const character = parts.slice(ci, ki).join('\n\n')
        setKv('character', character)
        setKv('persona', renderPersona(sheet, character))
      } else setKv('persona', swapRelation(hasOldKnowledge(old) ? swapKnowledge(old, knowledgeBlock(sheet)) : old, sheet))
    }
    setKv('sheet', sheet)
    setKv('personaVersion', PERSONA_VERSION)
  }

  /** The (maybe polished) character block, if it was written in the sheet's language. */
  function characterFor(s: Sheet): string | null {
    const c = getKv<string | null>('character', null)
    return c && getKv('characterLang', 'zh-CN') === sheetLang(s) ? c : null
  }

  /** Brings sheet and persona to her current language. Called when the persona is read, i.e. when a segment starts. */
  function syncLang() {
    const l = lang()
    if (sheetLang(sheet) === l || !getKv('profile', null)) return
    const was = sheetLang(sheet)
    const { lang: _, ...rest } = sheet
    sheet = l === 'zh-CN' ? rest : { ...rest, lang: l }
    setKv('sheet', sheet)
    plans.clear()
    const p = getKv<string | null>('persona', null)
    if (p && getKv('personaEdited', false)) setKv('persona', swapLang(p, l))
    else if (p) setKv('persona', renderPersona(sheet, characterFor(sheet) ?? undefined))
    const prof = getKv<PetProfile | null>('profile', null)
    // a name the user picked stays; the default one follows her language
    const swap = (cur: string, zh: string) => (cur === localName(was, zh) ? localName(l, zh) : cur)
    if (prof) setKv('profile', { ...prof, name: swap(prof.name, sheet.name), species: swap(prof.species, sheet.species), tagline: taglineFor(sheet) })
  }

  function taglineFor(s: Sheet): string {
    const l = sheetLang(s)
    const hob = s.hobbies.slice(0, 2).map(k => HOBBIES.find(h => h.key === k)?.label).filter(Boolean).map(x => l === 'en' ? lc(tFor(l, x!)) : tFor(l, x!))
    const base = tFor(l, '爱吃{food}的{species}', { food: localName(l, s.food), species: localName(l, s.species) })
    return hob.length ? tFor(l, '{base}，喜欢{hobbies}', { base, hobbies: hob.join(tFor(l, '和')) }) : base
  }

  // ---------- the day ----------
  // 「到点就睡觉」 off: she keeps no sleeping hours; her sleep blocks become ordinary awake time
  const respectSleep = () => app.config.get().human?.respectSleep !== false
  const stayUp = (b: Block): Block => b.asleep ? { start: b.start, end: b.end, scene: 'phone', text: b.end - b.start >= 3 * HOUR ? tl('熬夜刷手机') : tl('躺着刷手机') } : b
  const plans = new Map<string, DayPlan>()
  // her sleep times (round 4): the hatch answer until the user or set_bedtime changed them
  const sleepCtl = createSleep(app, { get: getKv, set: setKv }, {
    sheet: () => sheet, now, lang, U: () => sheet.userName || tl('对方'),
    changed: () => { plans.clear(); emitStatus(true) },
  })
  const planFor = (key: string) => {
    const up = !respectSleep()
    const id = key + (up ? ':up' : '') + ':' + lang()
    let p = plans.get(id)
    if (!p) {
      if (plans.size > 20) plans.clear()
      p = planDay(sheet, key, sleepCtl.override(key))
      if (up) p = { ...p, blocks: p.blocks.map(stayUp) }
      plans.set(id, p)
    }
    return p
  }
  const where = (t: number): { plan: DayPlan; block: Block } => {
    let plan = planFor(dayKey(t))
    if (t < plan.wake) plan = planFor(prevKey(plan.key))
    else if (t >= plan.nextWake) plan = planFor(keyAfter(plan.key)) // she gets up before 05:00, when dayKey still names the day before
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
      if (end === b.end && b.meal) h = b.meal === '夜宵' ? h - 25 : 12 // i18n-ok: meal id
      if (end === b.end && b.scene === 'snack' && !b.meal) h -= 20
    }
    if (block.asleep && S.wokeAt >= block.start) e -= 12
    const decay = S.moodAt ? 0.5 ** ((t - S.moodAt) / (4 * HOUR)) : 0
    const woken = block.asleep && S.wokeAt >= block.start ? -12 * Math.max(0, 1 - (t - S.wokeAt) / (2 * HOUR)) : 0
    // what she was fed and given to drink on top of her planned day (round 4): one source for the panel and her note
    const bo = bodyEng.boostAt(t)
    const energy = Math.round(clamp(clamp(e) + bo.energy)), hunger = 100 - Math.round(clamp(100 - Math.round(clamp(h)) + bo.fullness))
    const mood = Math.round(clamp(plan.moodBase + S.mood * decay + woken + (hunger > 75 ? -8 : 0) + (energy < 25 ? -8 : 0) + (plan.sick ? -5 : 0)))
    return { energy, hunger, mood, plan, block }
  }

  /** Her body right now: planned day + what she ate and drank; closeness is her affection. */
  function body(t = now()): Body {
    const v = vitals(t)
    const b = { energy: v.energy, fullness: 100 - v.hunger, closeness: Math.round(clamp(S.affection)) }
    return { ...b, bands: bandsOf(b) }
  }
  /** End of the first planned meal block that ends after `at`: a fullness boost lasts until her next real meal. */
  function mealEnd(at0: number): number {
    const { plan } = where(at0)
    for (const p of [plan, planFor(keyAfter(plan.key))]) for (const b of p.blocks) if (b.meal && b.end > at0) return b.end
    return at0 + DAY
  }
  const bodyEng = createBody({
    app, now, lang, U: () => sheet.userName || tl('对方'), getKv, setKv, mealEnd, favEmoji: foodEmoji,
    taste: () => ({ food: sheet.food, foods: sheet.foods ?? [], dislikes: sheet.dislikes ?? [] }),
    body: () => body(), asleep: () => isAsleep(now()),
    addCloseness: (dx: number) => { S.affection = clamp(S.affection + dx); save() },
    nightKey: (t: number) => where(t).plan.key,
    changed: () => emitStatus(),
  })
  try { app.tools?.register(bodyEng.tool) } catch (e) { app.log('life', 'eat_or_drink 没装上', String(e)) }

  /** Woken up and still up: someone talked to her during a sleep block not long ago. */
  function awakeOverride(t: number, block: Block): boolean {
    if (!block.asleep || S.wokeAt < block.start) return false
    return t - Math.max(S.wokeAt, S.lastUserTs, S.lastPetTs) < STAY_AWAKE
  }
  const isAsleep = (t: number) => { const { block } = where(t); return !!block.asleep && !awakeOverride(t, block) }

  function moodWord(v: ReturnType<typeof vitals>): [string, string] {
    if (v.plan.sick && !v.block.asleep) return [tl('生病了，蔫蔫的'), '🤒']
    if (v.block.asleep && S.wokeAt >= v.block.start && v.mood < 60) return [tl('被吵醒，有点起床气'), '😤']
    if (S.crisisAt && now() - S.crisisAt < DAY) return [tl('担心你'), '🥺']
    if (v.energy < 22) return [tl('困'), '😪']
    if (v.hunger > 80) return [tl('饿了'), '🤤']
    return v.mood >= 80 ? [tl('特别开心'), '😆'] : v.mood >= 65 ? [tl('心情不错'), '😊'] : v.mood >= 50 ? [tl('还行'), '🙂']
      : v.mood >= 38 ? [tl('有点蔫'), '😑'] : v.mood >= 25 ? [tl('不太开心'), '😕'] : [tl('很低落'), '😞']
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
    } else if (busyWith) { activity = 'game_pc'; text = tl('在电脑前帮{U}干活', { U: U() }); since = t }
    else if (asleep) { activity = 'sleep'; text = nap ? tl('在睡午觉') : tl('在睡觉') }
    else if (block.asleep) {
      const night = !nap && block.end - t > HOUR // her own night, whatever the clock says (day-sleepers too); the last hour before her wake is just early
      activity = night && !nap ? 'grumpy' : 'wake'; text = night && !nap ? tl('被吵醒了，迷迷糊糊的') : tl('刚被叫醒'); since = S.wokeAt
    } else if (chatting) { activity = 'phone'; text = tl('在跟{U}聊天', { U: U() }); since = Math.max(S.lastUserTs, S.lastPetTs) }
    const outfit = outfitNow()
    return { activity, text, mood, moodEmoji, energy: v.energy, hunger: v.hunger, affection: Math.round(clamp(S.affection)), fullness: 100 - v.hunger,
      asleep: asleep && !busyWith && !doingAct, since, until: doingAct ? undefined : asleep || !busyWith ? block.end : undefined,
      ...(busyWith ? { busyWith } : {}), ...(outfit ? { outfit } : {}) }
  }
  function outfitNow(): OutfitNow | undefined {
    try { return app.wardrobe?.current() } catch (e) { app.log('life', '衣柜出错', String(e)); return undefined }
  }

  function actText(a: Activity): string {
    const u = { U: U() }
    const what = a.kind === 'douyin' ? tl('刷抖音') : a.kind === 'browse' ? tl('上网') : tl('用{U}的电脑', u)
    if (a.state === 'waiting_user') return a.kind === 'douyin' ? tl('在等{U}扫码登录抖音', u) : tl('{what}，在等{U}帮一下忙', { ...u, what })
    if (a.state === 'starting') return a.kind === 'douyin' ? tl('打开抖音，准备刷一会儿') : tl('准备{what}', { what })
    return a.kind === 'douyin' ? tl('在刷抖音，边看边跟你说') : a.kind === 'browse' ? tl('在电脑上逛网页') : tl('在{U}的电脑上帮忙', u)
  }

  function emitStatus(force = false) {
    const s = status()
    const key = [s.activity, s.text, s.mood, s.asleep, s.busyWith, s.energy, s.fullness, s.affection, s.outfit?.id, s.outfit?.art, s.outfit?.avatar].join('|')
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
        const e = [{ ts: b.start, text: b.asleep ? (b.end - b.start < 3 * HOUR ? tl('睡了个午觉') : tl('睡觉了')) : b.text, activity: b.scene }]
        const evAt = b.start + Math.round((b.end - b.start) * 0.4)
        if (b.event && evAt <= t) e.push({ ts: evAt, text: b.event, activity: b.scene })
        return e
      })
    const logged = db.prepare('select ts, text, activity from life_log where ts >= ? and ts <= ? order by ts').all(plan.wake, t) as unknown as LifeEvent[]
    return [...planned, ...logged.map(e => ({ ts: Number(e.ts), text: String(e.text), activity: String(e.activity) }))].sort((a, b) => a.ts - b.ts)
  }

  // ---------- notes and shaping ----------
  const getCustomStickers = () => loadCustomStickers(app.hub?.home ?? app.home)

  function nowNote(): string {
    const t = now()
    const l = lang()
    const N = NOTE[l]
    const v = vitals(t)
    // answering a message: the gap before it; speaking first: the gap since anyone last said something
    const from = t - S.lastUserTs < 5 * MIN ? S.gapFrom : Math.max(S.lastUserTs, S.lastPetTs)
    const gap = from ? gapPhrase(l, t - from) : tl('，你们第一次聊天')
    const woken = v.block.asleep && S.wokeAt >= v.block.start
    const recentChat = !woken && from > 0 && t - from < CHAT_CONTEXT_HOLD
    const doing = act && act.state !== 'paused' ? N.acting(actText(act), U())
      : woken ? (v.block.end - v.block.start < 3 * HOUR ? tl('你在睡午觉，被消息叫醒了') : tl('你本来在睡觉，被消息吵醒了'))
      : recentChat ? RECENT_CHAT_DOING[l](U())
      : N.doing(v.block.text)
    const [mood] = moodWord(v)
    const lines = [N.now(noteDate(l, t), hhmm(t), gap, doing, mood, [])]
    // her body in numbers and words, the same numbers as the panel; a hint only where it changes how she acts
    lines.push(bodyNote(l, body(t), U(), { asleep: woken }))
    if (from && t - from > 2 * HOUR) {
      const lat = v.plan.lately
      const into = [sheet.hobbies.some(h => h === 'anime' || h === 'drama') ? N.watching(tl(lat.anime)) : '',
        sheet.hobbies.some(h => h === 'game' || h === 'pcgame') ? N.playing(tl(lat.game)) : N.listening(tl(lat.music))].filter(Boolean)
      const ev = v.plan.blocks.filter(b => b.event && b.end <= t).at(-1)
      lines.push(N.lately(into, ev?.event))
    }
    if (t < S.drowsyUntil) lines.push(N.drowsy)
    lines.push(...bodyEng.takeNotes()) // fed / given something / poked in her room since the last note
    try { const sl = sleepCtl.note(t, v.plan); if (sl) lines.push(sl) } catch (e) { app.log('life', '作息提示出错', String(e)) }
    if (!isAsleep(t)) {
      try { const w = app.wardrobe?.note(S.lastUserText); if (w) lines.push(w) } catch (e) { app.log('life', '衣柜出错', String(e)) }
    }
    const said = S.lastUserText
    if (crisis(said) && t - S.crisisAt < 10 * MIN) lines.push(careNote(l, 'crisis'))
    else if (S.crisisAt && t - S.crisisAt < DAY) lines.push(careNote(l, 'recent'))
    else if (low(said) && t - S.lowAt < 10 * MIN) lines.push(careNote(l, 'low'))
    const csHint = customStickerHint(getCustomStickers(), l)
    if (csHint) lines.push(csHint)
    return lines.join('\n')
  }


  function onUserMessage(text: string) {
    const t = now()
    const prev = Math.max(S.lastUserTs, S.lastPetTs)
    if (t - prev > 90_000 || !S.gapFrom) S.gapFrom = prev // a burst of messages keeps the gap from before it
    if (prev && t - prev > HOUR) diary(tl('和{U}聊天', { U: U() }), 'phone', t)
    if (crisis(text)) S.crisisAt = t
    else if (low(text)) S.lowAt = t
    if (optOut(text)) S.optedOut = true
    else if (optIn(text)) S.optedOut = false
    const { block } = where(t)
    if (block.asleep && !awakeOverride(t, block)) {
      // a message wakes her: drowsy and slow, unless it is urgent
      const hurry = crisis(text) || low(text) || urgent(text)
      S.wokeAt = t
      S.drowsyUntil = hurry ? 0 : t + 10 * MIN
      if (block.end - block.start >= 3 * HOUR) diary(tl('睡着的时候被{U}的消息叫醒了', { U: U() }), 'grumpy', t)
    } else if (urgent(text) || crisis(text)) S.drowsyUntil = 0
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
      serious: !!S.crisisAt && t - S.crisisAt < DAY, drowsy: t < S.drowsyUntil, lang: lang(),
      customStickers: getCustomStickers(),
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
    const window = plan.window // 45 min after her wake to 45 min before bed, within her own day hours (day.ts)
    const history = proLog().filter(h => h.ts > t - 30 * DAY)
    const why = gate({ now: t, level, asleep: isAsleep(t), window, dayStart: plan.wake, lastUserTs: S.lastUserTs, lastPetTs: S.lastPetTs,
      history, optedOut: S.optedOut, crisisAt: S.crisisAt })
    const later = (a: number, b: number) => { S.nextProAt = t + (a + rand() * (b - a)) * MIN; save() }
    if (why) return later(20, 45)
    if (rand() < 0.5) return later(10, 30) // so she doesn't write the minute the gate opens
    const full = body(t).fullness
    const hungry = full <= 25 && !(S.crisisAt && t - S.crisisAt < DAY) && !nearMeal(plan, t) && !history.some(h => h.reason === 'hungry' && h.ts >= plan.wake)
    const reason = hungry ? hungryReason(lang(), sheet.userName || tl('对方'), full)
      : chooseReason({ now: t, rand, lang: lang(), U: sheet.userName || tl('对方'), lastTalk: Math.max(S.lastUserTs, S.lastPetTs), crisisAt: S.crisisAt,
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
    if (status === 'sent') { diary(tl('主动找{U}说话', { U: U() }), 'phone', t); S.lastPetTs = Math.max(S.lastPetTs, t) }
    later(30, 60)
  }

  /** Inside a planned meal or less than 40 minutes before one: she'll eat soon anyway. */
  function nearMeal(plan: DayPlan, t: number): boolean {
    return plan.blocks.some(b => b.meal && t >= b.start - 40 * MIN && t < b.end)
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
        if (e.run.state === 'ok') diary(tl('帮{U}{what}', { U: U(), what: e.run.label }), 'game_pc', e.run.endedAt ?? now())
      }
      emitStatus()
    } else if (e.type === 'activity') {
      const a = e.activity
      if (ACTIVE.includes(a.state)) act = a
      else if (!act || act.id === a.id) {
        if (act && a.state !== 'error') diary(a.kind === 'douyin' ? tl('刷了一会儿抖音') : a.kind === 'browse' ? tl('在电脑上逛了一会儿网页') : tl('用{U}的电脑帮了个忙', { U: U() }),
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
        messages: [{ role: 'system', content: POLISH[sheetLang(s)] }, { role: 'user', content: tFor(sheetLang(s), '她是{species}，名字叫{name}。', { species: localName(sheetLang(s), s.species), name: localName(sheetLang(s), s.name) }) + `\n\n${orig}` }],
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
    const want = String(answers?.lang ?? '')
    const l: Lang = (LANGS as string[]).includes(want) ? want as Lang : lang()
    const built = buildSheet(answers ?? {}, seed, l)
    const roomStyle: ExplicitRoomStyle = built.presetKey === 'hakimi' ? 'hakimi' : built.presetKey === 'dafeifish' ? 'dafeifish' : 'none'
    const s: LifeSheet = { ...built, roomStyle }
    const character = (await polish(s)) ?? characterBlock(s)
    sheet = s
    plans.clear()
    const t = now()
    S = { ...FRESH, affection: AFFECTION_START[effectiveRelation(s)] ?? 60, bornAt: t, nextProAt: t + 3 * HOUR }
    const profile: PetProfile = { name: localName(l, s.name), species: localName(l, s.species), avatar: s.presetKey === 'hakimi' ? '/art/hakimi/avatar.webp' : s.presetKey === 'dafeifish' ? '/art/avatar.webp' : s.emoji, userName: s.userName, bornAt: t,
      tagline: taglineFor(s), roomStyle }
    setKv('sheet', s); setKv('answers', answers ?? {}); setKv('persona', renderPersona(s, character)); setKv('personaEdited', false)
    setKv('character', character); setKv('characterLang', l); setKv('personaVersion', PERSONA_VERSION); setKv('langChecked', true)
    setKv('profile', profile); save()
    try { app.config.patch({ onboarded: true, lang: l }) } catch { /* core may own this */ }
    emitStatus(true)
    return { profile, intro: introFor(s) }
  }

  async function importOnboarding(input: ImportOnboardingRequest): Promise<ImportOnboardingResult> {
    const personaText = typeof input?.persona === 'string' ? input.persona.trim() : ''
    if (!personaText) throw new Error(t('请先填写之前的人设内容'))
    const want = String(input?.lang ?? '')
    const l: Lang = (LANGS as string[]).includes(want) ? want as Lang : lang()
    const extracted = await runImportOnboarding(app, { ...input, persona: personaText, lang: l }, { lang: l, now })
    const seed = Math.floor(rand() * 2 ** 32) >>> 0
    const presetKey = extracted.isWhale ? 'dafeifish' : extracted.isHakimi ? 'hakimi' : 'custom'
    const roomStyle: ExplicitRoomStyle = extracted.isWhale ? 'dafeifish' : extracted.isHakimi ? 'hakimi' : 'none'
    const base = buildSheet(
      {
        species: presetKey,
        speciesCustom: presetKey === 'custom' ? extracted.species : '',
        name: extracted.name,
        userName: extracted.userName,
      },
      seed,
      l,
    )
    const s: LifeSheet = {
      ...base,
      name: extracted.name,
      userName: extracted.userName,
      species: extracted.isWhale ? '大肥鱼' : extracted.isHakimi ? '哈基米' : extracted.species, // i18n-ok: stored preset species key
      presetKey,
      roomStyle,
      emoji: extracted.isWhale ? '🐳' : extracted.isHakimi ? '🐱' : '✨',
    }
    sheet = s
    plans.clear()
    const t0 = now()
    S = { ...FRESH, affection: 72, bornAt: t0, nextProAt: t0 + 3 * HOUR }
    const profile: PetProfile = {
      name: extracted.name,
      species: extracted.species === 'dafeifish' ? localName(l, '大肥鱼') : extracted.species === 'hakimi' ? localName(l, '哈基米') : extracted.species, // i18n-ok: preset key
      avatar: extracted.isWhale ? '/art/avatar.webp' : extracted.isHakimi ? '/art/hakimi/avatar.webp' : '✨',
      tagline: extracted.tagline,
      userName: extracted.userName,
      bornAt: t0,
      roomStyle,
    }
    setKv('sheet', s)
    setKv('answers', { imported: true })
    setKv('persona', personaText)
    setKv('personaEdited', true)
    setKv('personaVersion', PERSONA_VERSION)
    setKv('langChecked', true)
    setKv('profile', profile)
    save()
    try { app.config.patch({ onboarded: true, lang: l }) } catch { /* core may own this */ }
    emitStatus(true)
    return { profile, intro: extracted.intro, importedMemories: extracted.importedMemories }
  }

  return {
    questions,
    hatch,
    importOnboarding,
    profile: () => getKv<PetProfile | null>('profile', null),
    persona: () => { syncLang(); return sleepCtl.patchPersona(getKv<string | null>('persona', null) ?? renderPersona(sheet), sheet) },
    editPersona(text: string) {
      const v = (text ?? '').trim()
      setKv('persona', v || renderPersona(sheet, characterFor(sheet) ?? undefined))
      setKv('personaEdited', !!v)
    },
    knowledge: () => sheet.knowledge,
    setKnowledge(level: KnowledgeLevel) {
      sheet = { ...sheet, knowledge: knowledgeLevel(level) }
      setKv('sheet', sheet)
      const p = getKv<string | null>('persona', null)
      if (p) setKv('persona', swapRelation(swapKnowledge(p, knowledgeBlock(sheet)), sheet))
      const note = effectiveRelation(sheet) === 'family' ? t('小孩档位下，她只当你的家人') : ''
      if (note) app.log('life', note)
      return note
    },
    lang,
    setLang(l: Lang) {
      if (!(LANGS as string[]).includes(l)) throw new Error(t('不认识这种语言'))
      if (getKv('profile', null) && l === lang() && sheetLang(sheet) === l) return ''
      try { app.config.patch({ lang: l }) } catch { /* core may own this */ }
      if (!getKv('profile', null)) return ''
      return getKv('personaEdited', false) ? t('她以后用这种语言说话；你改过的人设留着，只加了一段说明说话语言') : t('她以后用这种语言说话，下一段聊天开始时生效')
    },
    setName(name: string) {
      const p = getKv<PetProfile | null>('profile', null)
      if (!p) throw new Error(t('她还没孵出来，先完成孵化再改名字'))
      const v = String(name ?? '').trim().replace(/\s+/g, ' ')
      if (!v || [...v].length > 20 || /[<>「」"“”\n]/.test(v)) throw new Error(t('名字要 1 到 20 个字，不能有引号和尖括号'))
      const old = p.name
      if (v === old) return p
      // the name where it stands as a name; plain text too when the old name is not a single common character
      const swap = (s: string) => {
        // i18n-ok: the quote marks around her name in the persona
        let r = s.split(`「${old}」`).join(`「${v}」`).split(`"${old}"`).join(`"${v}"`).split(`“${old}”`).join(`“${v}”`)
        if ([...old].length >= 2) r = r.split(old).join(v)
        return r
      }
      sheet = { ...sheet, name: v }
      setKv('sheet', sheet)
      // the persona keeps every word the user wrote, only the name changes; it is read again when the next segment starts
      const persona = getKv<string | null>('persona', null)
      if (persona) setKv('persona', swap(persona))
      const character = getKv<string | null>('character', null)
      if (character) setKv('character', swap(character))
      const next = { ...p, name: v }
      setKv('profile', next)
      try {
        app.memory?.add({ kind: 'self', text: tl('我以前叫「{old}」，后来{U}给我改名叫「{name}」了', { old, name: v, U: U() }), importance: 6 } as Parameters<App['memory']['add']>[0])
      } catch (e) { app.log('life', '记不住旧名字', String(e)) }
      emitStatus(true)
      return next
    },
    setAvatar(urlOrEmoji: string, opts?: { roomStyle?: ExplicitRoomStyle }) {
      const p = getKv<PetProfile | null>('profile', null)
      if (!p) throw new Error(t('她还没孵出来，先完成孵化再换头像'))
      const v = String(urlOrEmoji ?? '').trim()
      const ok = /^\/(art|files)\/[\w./-]{1,200}$/.test(v) && !v.includes('..') || (v.length > 0 && v.length <= 16 && !/[<>"'\s/]/.test(v))
      if (!ok) throw new Error(t('这个头像用不了，换一张试试'))
      const nextRoomStyle: ExplicitRoomStyle | undefined = isExplicitRoomStyle(opts?.roomStyle)
        ? opts.roomStyle
        : v.startsWith('/art/hakimi/')
          ? 'hakimi'
          : v === '/art/avatar.webp' || v.startsWith('/art/avatars/')
            ? 'dafeifish'
            : !v.startsWith('/')
              ? 'none'
              : p.roomStyle
      const next: PetProfile = { ...p, avatar: v, ...(nextRoomStyle ? { roomStyle: nextRoomStyle } : {}) }
      setKv('profile', next)
      if (nextRoomStyle) {
        const targetPreset = nextRoomStyle === 'hakimi' ? 'hakimi' : nextRoomStyle === 'dafeifish' ? 'dafeifish' : 'custom'
        const targetEmoji = nextRoomStyle === 'hakimi' ? '🐱' : nextRoomStyle === 'dafeifish' ? '🐳' : (!v.startsWith('/') ? v : (sheet.emoji && sheet.emoji !== '🐳' && sheet.emoji !== '🐱' ? sheet.emoji : '✨'))
        const changed = sheet.presetKey !== targetPreset || sheet.roomStyle !== nextRoomStyle
        sheet = { ...sheet, presetKey: targetPreset, roomStyle: nextRoomStyle, emoji: targetEmoji }
        setKv('sheet', sheet)
        if (changed) {
          try { db.prepare("DELETE FROM wardrobe_kv WHERE k IN ('applied', 'avatarSet', 'choice', 'pin')").run() } catch {}
          emitStatus(true)
        }
      }
      return next
    },
    setRoomStyle(style: ExplicitRoomStyle) {
      const p = getKv<PetProfile | null>('profile', null)
      if (!p) throw new Error(t('她还没孵出来，先完成孵化再换头像'))
      if (!isExplicitRoomStyle(style)) throw new Error(t('这个头像用不了，换一张试试'))
      const next: PetProfile = { ...p, roomStyle: style }
      setKv('profile', next)
      const targetPreset = style === 'hakimi' ? 'hakimi' : style === 'dafeifish' ? 'dafeifish' : 'custom'
      const targetEmoji = style === 'hakimi' ? '🐱' : style === 'dafeifish' ? '🐳' : (sheet.emoji && sheet.emoji !== '🐳' && sheet.emoji !== '🐱' ? sheet.emoji : '✨')
      const changed = sheet.presetKey !== targetPreset || sheet.roomStyle !== style
      sheet = { ...sheet, presetKey: targetPreset, roomStyle: style, emoji: targetEmoji }
      setKv('sheet', sheet)
      if (changed) {
        try { db.prepare("DELETE FROM wardrobe_kv WHERE k IN ('applied', 'avatarSet', 'choice', 'pin')").run() } catch {}
        emitStatus(true)
      }
      return next
    },
    reloadSheet() {
      const saved = getKv<LifeSheet | null>('sheet', null)
      if (saved) sheet = { ...saved, knowledge: knowledgeLevel(saved.knowledge) }
      const savedState = getKv<Partial<State> | null>('state', null)
      if (savedState) S = { ...FRESH, ...savedState }
      plans.clear()
      emitStatus(true)
    },
    restoreState(state: PetBackupState) {
      if (!state || typeof state !== 'object') return
      const savedState = getKv<Partial<State> | null>('state', null)
      if (savedState) S = { ...FRESH, ...savedState }
      const aff = typeof state.affection === 'number' && Number.isFinite(state.affection)
        ? state.affection
        : typeof state.closeness === 'number' && Number.isFinite(state.closeness)
          ? state.closeness
          : undefined
      if (aff !== undefined) {
        S.affection = clamp(aff)
      }
      if (typeof state.moodScore === 'number' && Number.isFinite(state.moodScore)) {
        const clampedMood = Math.max(-2, Math.min(2, state.moodScore))
        S.mood = Math.max(-20, Math.min(20, Math.round(clampedMood * 1000) / 100))
        S.moodAt = now()
      }
      if (typeof state.lastUserTs === 'number' && Number.isFinite(state.lastUserTs) && state.lastUserTs > 0) {
        S.lastUserTs = Math.round(state.lastUserTs)
      }
      if (typeof state.lastPetTs === 'number' && Number.isFinite(state.lastPetTs) && state.lastPetTs > 0) {
        S.lastPetTs = Math.round(state.lastPetTs)
      }
      save()
      emitStatus(true)
    },
    status,
    body: () => body(),
    careMenu: (l?: Lang) => bodyEng.careMenu(l),
    care: r => bodyEng.care(r),
    poke: r => bodyEng.poke(r),
    sleep: () => sleepCtl.settings(),
    setSleep: p => sleepCtl.set(p),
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

/** The polished block, or null if it lost facts, changed shape or grew placeholders. */
export function validPolish(orig: string, out: string, s: Sheet): string | null {
  const text = out.replace(/^```\w*\n?|```$/g, '').trim()
  if (!text.startsWith(polishHead(sheetLang(s)))) return null
  const items = (x: string) => x.split('\n').filter(l => l.startsWith('- ')).length
  if (items(text) < items(orig) - 1) return null
  if (text.length < orig.length * 0.75 || text.length > orig.length * 1.5) return null
  if (factTokens(s).filter(f => orig.includes(f)).some(f => !text.includes(f))) return null
  if (/[{}<>]|TODO|示例|例如|比如说|範例|\bAI\b|for example|e\.g\./i.test(text)) return null
  const quotes = (x: string) => (x.match(/[「"“]/g) ?? []).length
  if (quotes(text) > quotes(orig) + 1) return null
  return text
}
