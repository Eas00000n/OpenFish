// i18n-prompts: food names are zh-CN keys; en and zh-TW live in src/life/lang/ (checked in test/life/hatch-food.test.ts).
// Hatch question 7 (「她最喜欢吃什么？」): common foods to pick from. The sheet keeps the zh-CN name, so the persona,
// the tagline, her day and the feeding menu (package A: love 2 for her favourite) all speak the same food.

export interface FoodChoice { id: string; zh: string; emoji: string }

export const FOOD_CHOICES: readonly FoodChoice[] = [
  { id: 'rice', zh: '大白饭', emoji: '🍚' },
  { id: 'hotpot', zh: '火锅', emoji: '🍲' },
  { id: 'dumplings', zh: '饺子', emoji: '🥟' },
  { id: 'ramen', zh: '拉面', emoji: '🍜' },
  { id: 'friedchicken', zh: '炸鸡', emoji: '🍗' },
  { id: 'yam', zh: '烤红薯', emoji: '🍠' },
  { id: 'sushi', zh: '寿司', emoji: '🍣' },
  { id: 'malatang', zh: '麻辣烫', emoji: '🌶️' },
  { id: 'crayfish', zh: '小龙虾', emoji: '🦞' },
  { id: 'tomatoegg', zh: '番茄炒蛋', emoji: '🍅' },
  { id: 'burger', zh: '汉堡', emoji: '🍔' },
  { id: 'cake', zh: '草莓蛋糕', emoji: '🍰' },
  { id: 'milktea', zh: '奶茶', emoji: '🧋' },
  { id: 'watermelon', zh: '西瓜', emoji: '🍉' },
  { id: 'chocolate', zh: '巧克力', emoji: '🍫' },
  { id: 'jianbing', zh: '煎饼果子', emoji: '🫓' },
]

/** A choice by id or by its name (zh-CN key); undefined for anything typed by hand. */
export function foodChoice(idOrName: string | undefined | null): FoodChoice | undefined {
  const v = (idOrName ?? '').trim()
  if (!v) return undefined
  return FOOD_CHOICES.find(f => f.id === v || f.zh === v)
}

/** Emoji for a food name, if it is one of the choices (the feeding menu's 'fav' item). */
export const foodEmoji = (name: string): string | undefined => foodChoice(name)?.emoji
