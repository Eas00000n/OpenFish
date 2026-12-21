// What she says when poked, fed or given something in her room: canned lines in HER language (not the page's).
// The whale has the live page's own tables (lines/*.json: 53 pools by scene, body part and item); every creature (and
// the whale, for things those tables have no lines for) has the generic table.
import type { CareEvent, Lang } from '../../api.ts'
import { GENERIC } from './lines-generic.ts'
import { HAKIMI_LINES } from './lines-hakimi.ts'

export type Lines = Record<string, string[]>
const SITE: Partial<Record<Lang, Promise<Lines>>> = {}
/** The live page's lines for the whale (or hakimi's catgirl lines), loaded when her room first needs them. */
export function siteLines(lang: Lang, char: 'whale' | 'hakimi' = 'whale'): Promise<Lines> {
  if (char === 'hakimi') return Promise.resolve(HAKIMI_LINES[lang] ?? HAKIMI_LINES['zh-CN'])
  if (lang === 'ja') return Promise.resolve({})
  SITE[lang] ??= (lang === 'en' ? import('./lines/en.json') : lang === 'zh-TW' ? import('./lines/zh-TW.json') : import('./lines/zh-CN.json'))
    .then(m => (m.default ?? m) as Lines).catch(() => ({}))
  return SITE[lang]!
}

/** Scene -> the live page's pool of lines for a poke on the rest of her or beside her. */
const POOL: Record<string, string> = {
  sleep: 'sleep', wake: 'wake', grumpy: 'grumpy', sick: 'sick', phone: 'phone', game_tv: 'game', game_pc: 'game', anime: 'anime', music: 'music',
  eat: 'eat', cook: 'cook', plant: 'plant', tidy: 'tidy', sticker: 'sticker', snack: 'snack', window: 'window',
}
/** How much the live page's whale likes each of its foods: its lines say so, so they are only used when she reacts the same way. */
const SITE_LOVE: Record<string, number> = { rice: 2, egg: 1, yam: 1, milk: 1, cookie: 2, chestnut: 0, coriander: -1, melon: -1 }
const SITE_GIFTS = new Set(['token', 'sticker', 'pen', 'game', 'tape', 'cat', 'flower', 'clock'])

export interface Talk { site: Lines | null; lang: Lang; last: string }
export function say(tk: Talk, pools: string[], vars: Record<string, string> = {}): string {
  const gen = GENERIC[tk.lang] ?? GENERIC['zh-CN']
  let list: string[] | undefined
  for (const p of pools) {
    const [src, name] = p.startsWith('g:') ? [gen, p.slice(2)] : [tk.site, p]
    if (src?.[name]?.length) { list = src[name]; break }
  }
  list ??= gen.poke
  let s = ''
  for (let i = 0; i < 6; i++) { s = list[Math.floor(Math.random() * list.length)]; if (s !== tk.last) break }
  tk.last = s
  return s.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m)
}

export type TalkChar = boolean | 'whale' | 'hakimi' | 'other'
const toChar = (c: TalkChar): 'whale' | 'hakimi' | 'other' => (c === true ? 'whale' : c === false ? 'other' : c)

/** Pools for a poke. part: which part of her (null: the rest of her or beside her); cross: woken up against her will. */
export function pokePools(scene: string, part: string | null, cross: boolean, char: TalkChar): string[] {
  const c = toChar(char)
  if (c === 'other') return cross ? ['g:grumpy'] : scene === 'sleep' ? ['g:poke_sleep'] : scene === 'sick' ? ['g:sick'] : ['g:poke']
  const own = part && part !== 'body'
  if (cross) return own ? [part + '_cross', 'grumpy', 'g:grumpy'] : ['grumpy', 'g:grumpy']
  const pools: string[] = []
  if (own) pools.push(part + (scene === 'sleep' ? '_sleep' : scene === 'sick' ? '_sick' : ''))
  if (c === 'hakimi') {
    pools.push(POOL[scene] ?? 'poke', scene === 'sleep' ? 'poke_sleep' : scene === 'sick' ? 'sick' : 'poke')
  } else {
    pools.push(POOL[scene] ?? 'phone')
  }
  pools.push(scene === 'sleep' ? 'g:poke_sleep' : scene === 'sick' ? 'g:sick' : 'g:poke')
  return pools
}

/** Pools for what she did with something handed to her (the server's answer). */
export function carePools(ev: Pick<CareEvent, 'kind' | 'item' | 'outcome' | 'love' | 'many' | 'delta'>, scene: string, cross: boolean, char: TalkChar): string[] {
  const c = toChar(char)
  const site = c === 'whale'
  const hakimi = c === 'hakimi'
  const id = ev.item
  if (ev.kind === 'gift') {
    const own = site && SITE_GIFTS.has(id) ? ['gift_' + id] : []
    switch (ev.outcome) {
      case 'asleep': return [...(site || hakimi ? ['gift_sleep'] : []), 'g:gift_sleep']
      case 'declined': return scene === 'sleep' ? [...(site || hakimi ? ['gift_sleep_no'] : []), 'g:gift_sleep_no'] : [...own, ...(hakimi ? ['gift_no'] : []), 'g:gift_no']
      default:
        if (cross) return [...(site || hakimi ? ['gift_cross'] : []), 'g:gift_cross']
        if (scene === 'sick') return [...(site || hakimi ? ['gift_sick'] : []), 'g:gift_sick']
        if (ev.many) return [...(site || hakimi ? ['gift_many'] : []), 'g:gift_many']
        return [...own, ...(hakimi ? ['gift'] : []), 'g:gift']
    }
  }
  const siteLove = site ? SITE_LOVE[id] : undefined
  const own = siteLove !== undefined && (siteLove < 0) === (ev.outcome === 'dislike') ? ['feed_' + id] : []
  switch (ev.outcome) {
    case 'asleep': return [...(site || hakimi ? ['feed_sleep'] : []), 'g:feed_sleep']
    case 'dislike': return [...own, ...(hakimi ? ['feed_no'] : []), 'g:feed_no']
    case 'full': return [...(site || hakimi ? ['feed_full'] : []), 'g:feed_full']
    case 'declined': return [...(hakimi ? ['feed_enough'] : []), 'g:feed_enough']
    default: {
      if (cross) return [...(site || hakimi ? ['feed_cross'] : []), 'g:feed_cross']
      if (scene === 'sick') return [...(site || hakimi ? ['feed_sick'] : []), 'g:feed_sick']
      if (ev.kind === 'drink') {
        const dk = (ev.delta.energy ?? 0) >= 20 ? 'drink_energy' : 'drink'
        return [...own, ...(hakimi ? [dk] : []), 'g:' + dk]
      }
      const fk = ev.love === 2 ? 'feed_love' : ev.love === 0 ? 'feed_meh' : 'feed_like'
      return [...own, ...(hakimi ? [fk] : []), 'g:' + fk]
    }
  }
}
