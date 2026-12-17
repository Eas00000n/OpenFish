// Her day, planned per date from the seed: the same date always gives the same day, so a restart
// (or hours with the app off) needs nothing stored to know what she was doing.
import { DAY_TEXT as X, HOBBIES, LATELY, SMALL_THINGS } from './presets/index.ts'
import { type Sheet, sheetLang } from './persona.ts'
import { tFor } from '../i18n/index.ts'
import { localName } from './lang/index.ts'
import { DAY, MIN, at, hash, midnightOf, pick, rng, sample } from './util.ts'

export interface Block { start: number; end: number; scene: string; text: string; asleep?: boolean; meal?: string; event?: string } // event: a small thing that happened during it
export interface DayPlan {
  key: string; wake: number; sleep: number; nextWake: number; sick: boolean
  moodBase: number; moodWord: string; blocks: Block[]; lately: Record<keyof typeof LATELY, string>
}

const { GENERIC, BREAKFAST, LUNCH, DINNER } = X

const FORTNIGHT = 14

/** What she is into lately: changes every two weeks, never the same thing twice in a row. */
export function lately(s: Sheet, key: string): DayPlan['lately'] {
  const idx = Math.floor(midnightOf(key) / DAY / FORTNIGHT)
  const out = {} as DayPlan['lately']
  for (const kind of Object.keys(LATELY) as (keyof typeof LATELY)[]) {
    const pool = LATELY[kind]
    const at = (i: number) => Math.floor(rng(s.seed ^ hash(kind + i))() * pool.length)
    let k = at(idx)
    if (k === at(idx - 1)) k = (k + 1) % pool.length
    out[kind] = pool[k]
  }
  return out
}

function dayRng(s: Sheet, key: string) { return rng(s.seed ^ hash('day:' + key)) }

export function wakeAt(s: Sheet, key: string): number {
  const r = dayRng(s, key)
  const dow = new Date(midnightOf(key)).getDay()
  let m = s.wakeMin - 15 + Math.floor(r() * 50)
  if ((dow === 0 || dow === 6) && s.traits.lazy >= 40) m += 30 + Math.floor(r() * 40)
  return at(key, m)
}

export function planDay(s: Sheet, key: string): DayPlan {
  const r = dayRng(s, key)
  r(); r() // the draws wakeAt used
  const wake = wakeAt(s, key)
  const nextKey = keyAfter(key)
  const nextWake = wakeAt(s, nextKey)
  const sick = r() < 1 / 35
  const sleep = at(key, s.sleepMin - 20 + Math.floor(r() * 45) - (sick ? 60 : 0))
  const lat = lately(s, key)
  // pool items are zh-CN keys: translated first, then the slots filled (same draws in every language)
  const lang = sheetLang(s)
  const tr = (t: string) => tFor(lang, t)
  const fill = (t: string) => tr(t).replaceAll('{anime}', tr(lat.anime)).replaceAll('{game}', tr(lat.game)).replaceAll('{music}', tr(lat.music))
    .replaceAll('{snack}', tr(lat.snack)).replaceAll('{food}', localName(lang, s.food)).replaceAll('{foods}', tr(pick(r, s.foods))).replaceAll('{project}', tr(s.project).replace(/^在/, ''))

  const blocks: Block[] = []
  let t = wake
  const push = (mins: number, scene: string, text: string, extra: Partial<Block> = {}) => {
    const end = Math.min(t + mins * MIN, sleep)
    if (end > t) blocks.push({ start: t, end, scene, text: fill(text), ...extra })
    t = end
  }
  const hobbyDefs = HOBBIES.filter(h => s.hobbies.includes(h.key))
  const fillUntil = (until: number) => {
    let last = blocks.at(-1)?.scene
    while (t < until - 15 * MIN) {
      const mins = Math.min(40 + Math.floor(r() * 70), Math.round((until - t) / MIN))
      let scene: string, text: string
      const roll = r()
      if (sick) { scene = roll < 0.7 ? 'sick' : 'phone'; text = scene === 'sick' ? pick(r, X.sickLying) : X.sickPhone }
      else if (roll < 0.62 && hobbyDefs.length) { const h = pick(r, hobbyDefs); scene = h.scene; text = pick(r, h.doing) }
      else { scene = pick(r, ['phone', 'phone', 'tidy', 'window']); text = pick(r, GENERIC[scene]) }
      if (scene === last && hobbyDefs.length > 1 && !sick) continue
      push(mins, scene, text)
      last = scene
    }
    if (t < until) push(Math.round((until - t) / MIN), blocks.at(-1)?.scene ?? 'phone', blocks.at(-1)?.text ?? X.lyingPhone)
  }
  const meal = (name: string, pool: string[], cook: boolean) => {
    const m = tr(name)
    const vars = { meal: m, Meal: m.charAt(0).toUpperCase() + m.slice(1) }
    if (!sick && cook) push(20 + Math.floor(r() * 20), 'cook', tFor(lang, pick(r, X.cooking), vars))
    push(25 + Math.floor(r() * 20), 'eat', sick ? tFor(lang, X.sickMeal, vars) : tFor(lang, '{Meal}{what}', { ...vars, what: tr(pick(r, pool)) }), { meal: name })
  }
  const cooks = s.hobbies.includes('cook') ? 0.6 : 0.2
  const lunchAt = Math.max(at(key, 11 * 60 + 45 + Math.floor(r() * 50)), wake + 150 * MIN)
  const dinnerAt = at(key, 18 * 60 + Math.floor(r() * 60))

  push(15 + Math.floor(r() * 20), sick ? 'sick' : 'wake', sick ? X.wakeSick
    : s.quirks.some(q => q.includes(X.cantGetUp)) ? pick(r, X.wakeLate) : pick(r, X.wake))
  if (wake < at(key, 10 * 60) && !(s.traits.lazy >= 65 && r() < 0.4)) meal(X.breakfast, BREAKFAST, r() < cooks / 2)
  const cookLunch = r() < cooks
  fillUntil(lunchAt - (cookLunch ? 30 * MIN : 0))
  meal(wake >= at(key, 10 * 60) ? X.brunch : X.lunch, LUNCH, cookLunch)
  if (s.napper || sick || r() < 0.15) push(30 + Math.floor(r() * 60), 'sleep', sick ? X.sickNap : X.nap, { asleep: true })
  const snackAt = at(key, 15 * 60 + Math.floor(r() * 60))
  if (t < snackAt) { fillUntil(snackAt); push(15 + Math.floor(r() * 15), 'snack', sick ? X.sickSnack : X.snack) }
  const cookDinner = r() < cooks
  fillUntil(dinnerAt - (cookDinner ? 35 * MIN : 0))
  meal(X.dinner, DINNER, cookDinner)
  const lateSnack = !sick && r() < 0.25
  fillUntil(sleep - (25 + (lateSnack ? 20 : 0)) * MIN)
  if (lateSnack) push(20, 'snack', X.lateSnack, { meal: X.late })
  push(Math.round((sleep - t) / MIN), 'phone', pick(r, X.bedPhone))
  blocks.push({ start: sleep, end: nextWake, scene: 'sleep', text: tr(X.sleeping), asleep: true })

  // a small thing or two happens to her, in an ordinary block
  const free = blocks.filter(b => !b.meal && !b.asleep && ['phone', 'tidy', 'window', 'anime', 'game_tv', 'game_pc', 'music', 'sticker', 'plant', 'cook'].includes(b.scene))
  for (const b of sample(r, free, sick ? 0 : 1 + (r() < 0.4 ? 1 : 0))) {
    b.event = fill(pick(r, SMALL_THINGS).text)
  }
  const mr = r()
  const [moodBase, moodWord] = sick ? [35, tr(X.moods[0])] : mr < 0.12 ? [42, tr(X.moods[1])]
    : mr < 0.25 ? [78, X.moods[2]] : mr < 0.6 ? [62, X.moods[3]] : [68, X.moods[4]]
  return { key, wake, sleep, nextWake, sick, moodBase, moodWord, blocks, lately: lat }
}

export function keyAfter(key: string): string {
  const d = new Date(midnightOf(key) + 36 * 3_600_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
