// i18n-prompts: food names are zh-CN keys; en, zh-TW and ja live in src/life/lang/ (checked in test/life/hatch-food.test.ts).
// Hatch question 7 (「她最喜欢吃什么？」): common foods to pick from. The sheet keeps the zh-CN name, so the persona,
// the tagline, her day and the feeding menu (package A: love 2 for her favourite) all speak the same food.

export interface FoodChoice { id: string; zh: string; emoji: string; aliases?: string[] }

export const FOOD_CHOICES: readonly FoodChoice[] = [
  { id: 'rice', zh: '大白饭', emoji: '🍚', aliases: ['白ごはん', '白いごはん', 'ご飯', 'ごはん', '白米'] },
  { id: 'hotpot', zh: '火锅', emoji: '🍲', aliases: ['お鍋', '鍋'] },
  { id: 'dumplings', zh: '饺子', emoji: '🥟', aliases: ['餃子', 'ギョーザ', 'ぎょうざ'] },
  { id: 'ramen', zh: '拉面', emoji: '🍜', aliases: ['ラーメン', 'らーめん'] },
  { id: 'friedchicken', zh: '炸鸡', emoji: '🍗', aliases: ['唐揚げ', 'からあげ', 'フライドチキン'] },
  { id: 'yam', zh: '烤红薯', emoji: '🍠', aliases: ['焼き芋', '焼きいも', 'やきいも'] },
  { id: 'sushi', zh: '寿司', emoji: '🍣', aliases: ['お寿司', 'すし', 'おすし'] },
  { id: 'malatang', zh: '麻辣烫', emoji: '🌶️', aliases: ['マーラータン'] },
  { id: 'crayfish', zh: '小龙虾', emoji: '🦞', aliases: ['ザリガニ'] },
  { id: 'tomatoegg', zh: '番茄炒蛋', emoji: '🍅', aliases: ['トマトと卵の炒め物'] },
  { id: 'burger', zh: '汉堡', emoji: '🍔', aliases: ['ハンバーガー'] },
  { id: 'cake', zh: '草莓蛋糕', emoji: '🍰', aliases: ['いちごケーキ', 'イチゴケーキ', 'ショートケーキ'] },
  { id: 'milktea', zh: '奶茶', emoji: '🧋', aliases: ['タピオカミルクティー', 'ミルクティー'] },
  { id: 'watermelon', zh: '西瓜', emoji: '🍉', aliases: ['スイカ', 'すいか'] },
  { id: 'chocolate', zh: '巧克力', emoji: '🍫', aliases: ['チョコレート', 'チョコ'] },
  { id: 'jianbing', zh: '煎饼果子', emoji: '🫓', aliases: ['中華クレープ'] },
]

/** A choice by id or by its name (zh-CN key or Japanese alias); undefined for anything typed by hand. */
export function foodChoice(idOrName: string | undefined | null): FoodChoice | undefined {
  const v = (idOrName ?? '').trim()
  if (!v) return undefined
  return FOOD_CHOICES.find(f => f.id === v || f.zh === v || f.aliases?.includes(v))
}

/** Emoji for a food name, if it is one of the choices (the feeding menu's 'fav' item). */
export const foodEmoji = (name: string): string | undefined => foodChoice(name)?.emoji
