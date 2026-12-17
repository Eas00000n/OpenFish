// Her day, planned per date from the seed: the same date always gives the same day, so a restart
// (or hours with the app off) needs nothing stored to know what she was doing.
import { HOBBIES, LATELY, SMALL_THINGS } from './presets/index.ts'
import type { Sheet } from './persona.ts'
import { DAY, MIN, at, hash, midnightOf, pick, rng, sample } from './util.ts'

export interface Block { start: number; end: number; scene: string; text: string; asleep?: boolean; meal?: string; event?: string } // event: a small thing that happened during it
export interface DayPlan {
  key: string; wake: number; sleep: number; nextWake: number; sick: boolean
  moodBase: number; moodWord: string; blocks: Block[]; lately: Record<keyof typeof LATELY, string>
}

const GENERIC: Record<string, string[]> = {
  phone: ['躺着刷手机', '刷短视频，刷得停不下来', '在网上逛来逛去，最后什么也没买', '窝在被子里玩手机'],
  tidy: ['收拾房间', '洗衣服、晾衣服', '把桌子收拾了一下', '拖了一遍地'],
  window: ['坐在窗边发呆', '趴在窗边看外面'],
}
const BREAKFAST = ['煎了个蛋配吐司', '喝了碗粥', '啃了个面包', '吃了{foods}', '煮了碗面', '吃了个饭团']
const LUNCH = ['吃了{food}', '点了外卖，吃的盖浇饭', '煮了碗面', '吃了{foods}', '做了番茄炒蛋盖饭', '吃了碗馄饨']
const DINNER = ['吃了{food}', '一个人煮了小火锅', '炒了两个家常菜', '点了麻辣烫', '吃了咖喱饭', '煮了饺子']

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
  const fill = (t: string) => t.replaceAll('{anime}', lat.anime).replaceAll('{game}', lat.game).replaceAll('{music}', lat.music)
    .replaceAll('{snack}', lat.snack).replaceAll('{food}', s.food).replaceAll('{foods}', pick(r, s.foods)).replaceAll('{project}', s.project.replace(/^在/, ''))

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
      if (sick) { scene = roll < 0.7 ? 'sick' : 'phone'; text = scene === 'sick' ? pick(r, ['裹着被子躺着', '鼻子堵着，抱着纸巾盒', '迷迷糊糊地躺着']) : '躺着刷手机，没什么精神' }
      else if (roll < 0.62 && hobbyDefs.length) { const h = pick(r, hobbyDefs); scene = h.scene; text = pick(r, h.doing) }
      else { scene = pick(r, ['phone', 'phone', 'tidy', 'window']); text = pick(r, GENERIC[scene]) }
      if (scene === last && hobbyDefs.length > 1 && !sick) continue
      push(mins, scene, text)
      last = scene
    }
    if (t < until) push(Math.round((until - t) / MIN), blocks.at(-1)?.scene ?? 'phone', blocks.at(-1)?.text ?? '躺着刷手机')
  }
  const meal = (name: string, pool: string[], cook: boolean) => {
    if (!sick && cook) push(20 + Math.floor(r() * 20), 'cook', pick(r, ['在厨房做' + name, '在做' + name + '，锅里滋滋响']))
    push(25 + Math.floor(r() * 20), 'eat', sick ? `${name}只喝了点粥` : `${name}${pick(r, pool)}`, { meal: name })
  }
  const cooks = s.hobbies.includes('cook') ? 0.6 : 0.2
  const lunchAt = Math.max(at(key, 11 * 60 + 45 + Math.floor(r() * 50)), wake + 150 * MIN)
  const dinnerAt = at(key, 18 * 60 + Math.floor(r() * 60))

  push(15 + Math.floor(r() * 20), sick ? 'sick' : 'wake', sick ? '醒了，嗓子疼，头也有点晕'
    : s.quirks.some(q => q.includes('起不来')) ? pick(r, ['闹钟响了好几遍才爬起来', '醒了又赖了一会儿床']) : pick(r, ['刚醒，在床上伸懒腰', '醒了，坐在床上发呆']))
  if (wake < at(key, 10 * 60) && !(s.traits.lazy >= 65 && r() < 0.4)) meal('早饭', BREAKFAST, r() < cooks / 2)
  const cookLunch = r() < cooks
  fillUntil(lunchAt - (cookLunch ? 30 * MIN : 0))
  meal(wake >= at(key, 10 * 60) ? '早午饭' : '午饭', LUNCH, cookLunch)
  if (s.napper || sick || r() < 0.15) push(30 + Math.floor(r() * 60), 'sleep', sick ? '睡了一大觉' : '睡午觉', { asleep: true })
  const snackAt = at(key, 15 * 60 + Math.floor(r() * 60))
  if (t < snackAt) { fillUntil(snackAt); push(15 + Math.floor(r() * 15), 'snack', sick ? '喝了杯热水' : '吃了点{snack}') }
  const cookDinner = r() < cooks
  fillUntil(dinnerAt - (cookDinner ? 35 * MIN : 0))
  meal('晚饭', DINNER, cookDinner)
  const lateSnack = !sick && r() < 0.25
  fillUntil(sleep - (25 + (lateSnack ? 20 : 0)) * MIN)
  if (lateSnack) push(20, 'snack', '饿了，偷偷吃了点{snack}当夜宵', { meal: '夜宵' })
  push(Math.round((sleep - t) / MIN), 'phone', pick(r, ['洗漱完躺在床上刷手机', '关了灯，抱着枕头玩一会儿手机']))
  blocks.push({ start: sleep, end: nextWake, scene: 'sleep', text: '在睡觉', asleep: true })

  // a small thing or two happens to her, in an ordinary block
  const free = blocks.filter(b => !b.meal && !b.asleep && ['phone', 'tidy', 'window', 'anime', 'game_tv', 'game_pc', 'music', 'sticker', 'plant', 'cook'].includes(b.scene))
  for (const b of sample(r, free, sick ? 0 : 1 + (r() < 0.4 ? 1 : 0))) {
    b.event = fill(pick(r, SMALL_THINGS).text)
  }
  const mr = r()
  const [moodBase, moodWord] = sick ? [35, '生病了，没什么精神'] : mr < 0.12 ? [42, '有点蔫，说不上为什么']
    : mr < 0.25 ? [78, '心情特别好'] : mr < 0.6 ? [62, '平平常常'] : [68, '心情不错']
  return { key, wake, sleep, nextWake, sick, moodBase, moodWord, blocks, lately: lat }
}

export function keyAfter(key: string): string {
  const d = new Date(midnightOf(key) + 36 * 3_600_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
