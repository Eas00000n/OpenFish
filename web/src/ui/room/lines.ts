// What she says when poked, fed or given something in her room: canned lines in HER language (not the page's).
// The whale has the live page's own tables (lines/*.json: 53 pools by scene, body part and item); every creature (and
// the whale, for things those tables have no lines for) has the generic table.
import type { CareEvent, Lang } from '../../api.ts'
import { GENERIC } from './lines-generic.ts'

export type Lines = Record<string, string[]>
const SITE: Partial<Record<Lang, Promise<Lines>>> = {}
/** The live page's lines for the whale, loaded when her room first needs them. */
export function siteLines(lang: Lang): Promise<Lines> {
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

/** Pools for a poke. part: which part of her (null: the rest of her or beside her); cross: woken up against her will. */
export function pokePools(scene: string, part: string | null, cross: boolean, whale: boolean): string[] {
  if (!whale) return cross ? ['g:grumpy'] : scene === 'sleep' ? ['g:poke_sleep'] : scene === 'sick' ? ['g:sick'] : ['g:poke']
  const own = part && part !== 'body'
  if (cross) return own ? [part + '_cross', 'grumpy', 'g:grumpy'] : ['grumpy', 'g:grumpy']
  const pools: string[] = []
  if (own) pools.push(part + (scene === 'sleep' ? '_sleep' : scene === 'sick' ? '_sick' : ''))
  pools.push(POOL[scene] ?? 'phone', scene === 'sleep' ? 'g:poke_sleep' : scene === 'sick' ? 'g:sick' : 'g:poke')
  return pools
}

/** Pools for what she did with something handed to her (the server's answer). */
export function carePools(ev: Pick<CareEvent, 'kind' | 'item' | 'outcome' | 'love' | 'many' | 'delta'>, scene: string, cross: boolean, whale: boolean): string[] {
  const site = whale
  const id = ev.item
  if (ev.kind === 'gift') {
    const own = site && SITE_GIFTS.has(id) ? ['gift_' + id] : []
    switch (ev.outcome) {
      case 'asleep': return [...(site ? ['gift_sleep'] : []), 'g:gift_sleep']
      case 'declined': return scene === 'sleep' ? [...(site ? ['gift_sleep_no'] : []), 'g:gift_sleep_no'] : [...own, 'g:gift_no']
      default:
        if (cross) return [...(site ? ['gift_cross'] : []), 'g:gift_cross']
        if (scene === 'sick') return [...(site ? ['gift_sick'] : []), 'g:gift_sick']
        if (ev.many) return [...(site ? ['gift_many'] : []), 'g:gift_many']
        return [...own, 'g:gift']
    }
  }
  const siteLove = site ? SITE_LOVE[id] : undefined
  const own = siteLove !== undefined && (siteLove < 0) === (ev.outcome === 'dislike') ? ['feed_' + id] : []
  switch (ev.outcome) {
    case 'asleep': return [...(site ? ['feed_sleep'] : []), 'g:feed_sleep']
    case 'dislike': return [...own, 'g:feed_no']
    case 'full': return [...(site ? ['feed_full'] : []), 'g:feed_full']
    case 'declined': return ['g:feed_enough']
    default: {
      if (cross) return [...(site ? ['feed_cross'] : []), 'g:feed_cross']
      if (scene === 'sick') return [...(site ? ['feed_sick'] : []), 'g:feed_sick']
      if (ev.kind === 'drink') return [...own, (ev.delta.energy ?? 0) >= 20 ? 'g:drink_energy' : 'g:drink']
      return [...own, ev.love === 2 ? 'g:feed_love' : ev.love === 0 ? 'g:feed_meh' : 'g:feed_like']
    }
  }
}
