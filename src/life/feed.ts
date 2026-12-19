// i18n-prompts: the feed/gift menu with names in all three languages (her words and the page's); love per pet from her sheet.
import type { CareItem, CareKind, Lang } from '../types.ts'
import { localName } from './lang/index.ts'

export interface MenuDef {
  id: string; kind: CareKind; emoji: string
  name: Record<Lang, string>
  love: -1 | 0 | 1; fullness: number; energy: number
  aliases?: string[] // other zh words for it in a sheet (her favourite typed by hand, pool items)
  gift?: { one: Record<Lang, string>; many: Record<Lang, string> } // memory text: 一束花 / {n} 束花
  refuse?: boolean // the alarm clock
}

const N = (zh: string, tw: string, en: string, ja: string): Record<Lang, string> => ({ 'zh-CN': zh, 'zh-TW': tw, en, ja })

export const MENU: MenuDef[] = [
  { id: 'rice', kind: 'food', emoji: '🍚', name: N('大白饭', '大白飯', 'white rice', '白ごはん'), love: 1, fullness: 25, energy: 0, aliases: ['白饭', '米饭', '白米饭', '一碗饭', '白いごはん', 'ごはん', 'ご飯', '白米'] },
  { id: 'egg', kind: 'food', emoji: '🥚', name: N('溏心蛋', '溏心蛋', 'jammy egg', '半熟卵'), love: 1, fullness: 12, energy: 0, aliases: ['鸡蛋', '煎蛋', '荷包蛋', 'たまご', 'ゆで卵', '目玉焼き'] },
  { id: 'yam', kind: 'food', emoji: '🍠', name: N('烤红薯', '烤地瓜', 'baked sweet potato', '焼き芋'), love: 1, fullness: 18, energy: 0, aliases: ['红薯', '地瓜', '番薯', '焼きいも', 'さつまいも'] },
  { id: 'cookie', kind: 'food', emoji: '🍪', name: N('黄油曲奇', '奶油餅乾', 'butter cookie', 'バタークッキー'), love: 1, fullness: 8, energy: 0, aliases: ['曲奇', '饼干', 'クッキー', 'ビスケット'] },
  { id: 'chestnut', kind: 'food', emoji: '🌰', name: N('糖炒栗子', '糖炒栗子', 'roasted chestnuts', '甘栗'), love: 0, fullness: 10, energy: 0, aliases: ['栗子', '焼き栗', '栗'] },
  { id: 'coriander', kind: 'food', emoji: '🌿', name: N('香菜', '香菜', 'cilantro', 'パクチー'), love: -1, fullness: 2, energy: 0 },
  { id: 'melon', kind: 'food', emoji: '🥒', name: N('苦瓜', '苦瓜', 'bitter melon', 'ゴーヤ'), love: -1, fullness: 4, energy: 0 },
  { id: 'milk', kind: 'drink', emoji: '🥛', name: N('草莓牛奶', '草莓牛奶', 'strawberry milk', 'いちごミルク'), love: 1, fullness: 8, energy: 5, aliases: ['牛奶', 'ミルク', '牛乳'] },
  { id: 'cola', kind: 'drink', emoji: '🥤', name: N('可乐', '可樂', 'cola', 'コーラ'), love: 1, fullness: 3, energy: 12, aliases: ['可口可乐', '百事', 'コカ・コーラ', 'ペプシ'] },
  { id: 'coffee', kind: 'drink', emoji: '☕', name: N('咖啡', '咖啡', 'coffee', 'コーヒー'), love: 0, fullness: 2, energy: 20, aliases: ['拿铁', '美式', 'カフェラテ', 'ラテ'] },
  { id: 'monster', kind: 'drink', emoji: '🥫', name: N('魔爪', '魔爪', 'Monster Energy', 'モンスターエナジー'), love: 0, fullness: 2, energy: 40, aliases: ['能量饮料', '红牛', 'エナジードリンク', 'レッドブル'] },
  { id: 'token', kind: 'gift', emoji: '🪙', name: N('Token', 'Token', 'Token', 'トークン'), love: 1, fullness: 0, energy: 0, gift: { one: N('一枚 Token', '一枚 Token', 'a Token', 'トークン1枚'), many: N('{n} 枚 Token', '{n} 枚 Token', '{n} Tokens', 'トークン{n}枚') } },
  { id: 'sticker', kind: 'gift', emoji: '🐋', name: N('鲸鱼贴纸', '鯨魚貼紙', 'whale sticker', 'クジラのシール'), love: 1, fullness: 0, energy: 0, gift: { one: N('一张鲸鱼贴纸', '一張鯨魚貼紙', 'a whale sticker', 'クジラのシール1枚'), many: N('{n} 张鲸鱼贴纸', '{n} 張鯨魚貼紙', '{n} whale stickers', 'クジラのシール{n}枚') } },
  { id: 'pen', kind: 'gift', emoji: '🖋️', name: N('钢笔', '鋼筆', 'fountain pen', '万年筆'), love: 1, fullness: 0, energy: 0, gift: { one: N('一支钢笔', '一支鋼筆', 'a fountain pen', '万年筆1本'), many: N('{n} 支钢笔', '{n} 支鋼筆', '{n} fountain pens', '万年筆{n}本') } },
  { id: 'game', kind: 'gift', emoji: '🎮', name: N('游戏卡带', '遊戲卡帶', 'game cartridge', 'ゲームソフト'), love: 1, fullness: 0, energy: 0, gift: { one: N('一盘游戏卡带', '一片遊戲卡帶', 'a game cartridge', 'ゲームソフト1本'), many: N('{n} 盘游戏卡带', '{n} 片遊戲卡帶', '{n} game cartridges', 'ゲームソフト{n}本') } },
  { id: 'tape', kind: 'gift', emoji: '📼', name: N('磁带', '錄音帶', 'cassette tape', 'カセットテープ'), love: 1, fullness: 0, energy: 0, gift: { one: N('一盘磁带', '一卷錄音帶', 'a cassette tape', 'カセットテープ1本'), many: N('{n} 盘磁带', '{n} 卷錄音帶', '{n} cassette tapes', 'カセットテープ{n}本') } },
  { id: 'cat', kind: 'gift', emoji: '🧸', name: N('猫咪玩偶', '貓咪玩偶', 'cat plushie', '猫のぬいぐるみ'), love: 1, fullness: 0, energy: 0, gift: { one: N('一只猫咪玩偶', '一隻貓咪玩偶', 'a cat plushie', '猫のぬいぐるみ1つ'), many: N('{n} 只猫咪玩偶', '{n} 隻貓咪玩偶', '{n} cat plushies', '猫のぬいぐるみ{n}つ') } },
  { id: 'flower', kind: 'gift', emoji: '💐', name: N('一束花', '一束花', 'bouquet of flowers', '花束'), love: 1, fullness: 0, energy: 0, gift: { one: N('一束花', '一束花', 'a bouquet of flowers', '花束1つ'), many: N('{n} 束花', '{n} 束花', '{n} bouquets of flowers', '花束{n}つ') } },
  { id: 'clock', kind: 'gift', emoji: '⏰', name: N('闹钟', '鬧鐘', 'alarm clock', '目覚まし時計'), love: -1, fullness: 0, energy: 0, refuse: true },
]
/** The 16 tray stickers from the live page plus coffee, monster and cola (package F). */
const ICONS = new Set(['rice', 'egg', 'yam', 'cookie', 'chestnut', 'coriander', 'melon', 'milk', 'cola', 'coffee', 'monster', 'token', 'sticker', 'pen', 'game', 'tape', 'cat', 'flower', 'clock'])

export interface PetTaste { food: string; foods: string[]; dislikes: string[] }

const norm = (s: string) => String(s ?? '').trim().replace(/\s+/g, '')
/** Does what she wrote down ("大白饭", "白米饭", "烤红薯") mean this menu item? */
export function matches(d: MenuDef, word: string): boolean {
  const w = norm(word)
  if (!w) return false
  return [d.name['zh-CN'], d.name['zh-TW'], d.name.ja, ...(d.aliases ?? [])].some(n => norm(n) === w)
}

export interface PetMenuItem extends MenuDef { petLove: CareItem['love']; fav: boolean; favName?: string }

/** Her menu: love from her sheet; her favourite as an extra first item when it is not on the menu. */
export function petMenu(taste: PetTaste, favEmoji?: (food: string) => string | undefined): PetMenuItem[] {
  const out: PetMenuItem[] = []
  const favOn = MENU.some(d => d.kind !== 'gift' && matches(d, taste.food))
  if (taste.food && !favOn) {
    const name = taste.food.slice(0, 20)
    out.push({ id: 'fav', kind: 'food', emoji: favEmoji?.(taste.food) ?? '🍱', name: { 'zh-CN': name, 'zh-TW': localName('zh-TW', name), en: localName('en', name), ja: localName('ja', name) }, love: 1, fullness: 25, energy: 0, petLove: 2, fav: true, favName: name })
  }
  for (const d of MENU) {
    let love: CareItem['love'] = d.love
    let fav = false
    if (d.kind !== 'gift') {
      if (matches(d, taste.food)) { love = 2; fav = true }
      else if (taste.dislikes.some(x => matches(d, x))) love = -1
      else if (taste.foods.some(x => matches(d, x))) love = Math.max(1, love) as CareItem['love']
    }
    out.push({ ...d, petLove: love, fav })
  }
  return out
}

/** One serving: love 2 ×1.4 fullness, love 0 ×0.8; energy not scaled. */
export function serving(d: Pick<MenuDef, 'fullness' | 'energy'>, love: CareItem['love']): { fullness: number; energy: number } {
  const k = love === 2 ? 1.4 : love === 0 ? 0.8 : 1
  return { fullness: love === -1 ? 0 : Math.round(d.fullness * k), energy: love === -1 ? 0 : d.energy }
}

export function toCareItem(d: PetMenuItem, lang: Lang, count?: number): CareItem {
  const s = serving(d, d.petLove)
  return {
    id: d.id, kind: d.kind, name: d.name[lang], emoji: d.emoji, ...(ICONS.has(d.id) ? { icon: `/art/care/${d.id}.svg` } : {}),
    love: d.petLove, fullness: d.kind === 'gift' ? 0 : s.fullness, energy: d.kind === 'gift' ? 0 : s.energy,
    ...(d.kind === 'gift' ? { count: count ?? 0 } : {}),
  }
}

/** 一束花 / 3 束花, for her gift memory. */
export function giftPhrase(d: MenuDef, lang: Lang, n: number): string {
  if (!d.gift) return d.name[lang]
  return n <= 1 ? d.gift.one[lang] : d.gift.many[lang].replace('{n}', String(n))
}
