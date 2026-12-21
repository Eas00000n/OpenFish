import type { KnowledgeLevel, OnboardingQuestion } from '../types.ts'
import { getLang, tFor, tk, type Lang } from '../i18n/index.ts'
import { HOBBIES, OFFERED, PRESETS } from './presets/index.ts'
import { FOOD_CHOICES } from './presets/foods.ts'
import './lang/index.ts'

export const TRAITS = [
  { key: 'stubborn', label: tk('嘴硬'), ends: [tk('有话直说'), tk('死不承认')] },
  { key: 'clingy', label: tk('粘人'), ends: [tk('独来独往'), tk('超级粘人')] },
  { key: 'lazy', label: tk('懒'), ends: [tk('勤快'), tk('能躺绝不坐')] },
  { key: 'chatty', label: tk('话多'), ends: [tk('惜字如金'), tk('话痨')] },
] as const

export type { KnowledgeLevel }
export const KNOWLEDGE: { value: KnowledgeLevel; label: string; emoji: string; desc: string; excludes?: Record<string, string[]> }[] = [
  { value: 'kid', label: tk('傻子（小孩）'), emoji: '🍼', desc: tk('懂得很少，像个小孩子，说话简单；不能和「恋人」一起选'), excludes: { relation: ['lover'] } },
  { value: 'normal', label: tk('正常人（大学学历）'), emoji: '🎓', desc: tk('日常的事和自己那一行懂，别的只知道个大概') },
  { value: 'ai', label: tk('AI 助手（不设上限）'), emoji: '🧠', desc: tk('模型懂多少她就懂多少，说话还是她自己') },
]

/** Values saved by earlier versions still work: the low ones become kid, everything else normal. */
export function knowledgeLevel(v: unknown): KnowledgeLevel {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (/^(kid|child|baby|primary|elementary|low|dumb|fool|傻)/.test(s)) return 'kid'
  if (/^(ai|assistant|full|unlimited|none|expert|max)/.test(s)) return 'ai'
  return 'normal'
}

export const SLEEP = [
  { value: 'early', label: tk('早睡早起'), emoji: '🌅', desc: tk('22:30 睡，6:30 起'), sleep: 22 * 60 + 30, wake: 6 * 60 + 30 },
  { value: 'normal', label: tk('正常作息'), emoji: '🌙', desc: tk('0 点多睡，7 点半起'), sleep: 24 * 60 + 15, wake: 7 * 60 + 40 },
  { value: 'owl', label: tk('夜猫子'), emoji: '🦉', desc: tk('1 点半睡，9 点半起'), sleep: 25 * 60 + 30, wake: 9 * 60 + 30 },
  { value: 'sleepy', label: tk('睡不醒'), emoji: '😪', desc: tk('0 点半睡，10 点半才起，还要睡午觉'), sleep: 24 * 60 + 30, wake: 10 * 60 + 30 },
]

export const RELATIONS: { value: string; label: string; emoji: string; desc: string; excludes?: Record<string, string[]> }[] = [
  { value: 'friend', label: tk('好朋友'), emoji: '🤝', desc: '' },
  { value: 'roommate', label: tk('住在一起的室友'), emoji: '🏠', desc: '' },
  { value: 'childhood', label: tk('青梅竹马'), emoji: '🌱', desc: '' },
  { value: 'pet', label: tk('主人和小宠物'), emoji: '🐾', desc: tk('她管你叫主人也行') },
  { value: 'lover', label: tk('恋人'), emoji: '💗', desc: tk('不能和「傻子（小孩）」一起选'), excludes: { knowledge: ['kid'] } },
]

/** Option labels start with a capital in English ('Hot pot'); she says the same names in lower case. */
type Opt = { value: string; label: string; desc?: string; emoji?: string; excludes?: Record<string, string[]> }

/** In the UI language (onboarding happens before she has one of her own), or the one the page asks for. */
export function questions(lang: Lang = getLang()): OnboardingQuestion[] {
  const t = (zh: string) => tFor(lang, zh)
  const cap = (x: string) => (lang === 'en' ? x.charAt(0).toUpperCase() + x.slice(1) : x)
  const tr = <T extends Opt>(o: T): T => ({ ...o, label: t(o.label), ...(o.desc ? { desc: t(o.desc) } : {}) })
  return [
    { id: 'userName', title: t('她该怎么叫你？'), type: 'text', placeholder: t('比如：小明、老板、主人'), optional: true, default: '',
      hint: t('不填的话她就直接叫你「你」') },
    { id: 'species', title: t('她是什么样的角色？'), type: 'single', optional: true, default: 'dafeifish',
      hint: t('默认是大肥鱼，也可以选猫娘哈基米；选「自己写」可以设定任何你喜欢的角色'),
      placeholder: t('比如：傲娇猫娘、温柔学姐、毒舌女仆、二次元同桌'),
      options: [...PRESETS.filter(p => OFFERED.includes(p.key)).map(p => tr({ value: p.key, label: p.label, emoji: p.emoji, ...(p.desc ? { desc: p.desc } : {}) })),
        { value: 'custom', label: t('自己写'), emoji: '✨', desc: t('比如：猫娘、傲娇青梅竹马、温柔学姐、毒舌女仆') }] },
    { id: 'name', title: t('给她起个名字'), type: 'text', optional: true, default: '', placeholder: t('不填就用默认名字') },
    { id: 'relation', title: t('你们是什么关系？'), type: 'single', optional: true, default: 'friend', options: RELATIONS.map(tr) },
    { id: 'personality', title: t('她的性格'), type: 'slider', optional: true, min: 0, max: 100,
      hint: t('每一条拖一拖，不动就是中间'), labels: [t('一点也不'), t('非常')],
      options: TRAITS.map(x => ({ value: x.key, label: t(x.label), desc: x.ends.map(e => t(e)).join(' ↔ ') })),
      default: Object.fromEntries(TRAITS.map(x => [x.key, 50])) },
    { id: 'knowledge', title: t('她懂多少东西？'), type: 'single', optional: true, default: 'normal', options: KNOWLEDGE.map(tr),
      hint: t('以后在设置里也能改。让她干活的时候，不懂的她会去查') },
    { id: 'food', title: t('她最喜欢吃什么？'), type: 'single', optional: true, default: '',
      hint: t('不选的话大肥鱼爱吃大白饭、哈基米爱吃小鱼干；选「自己写」可以写别的'), placeholder: t('比如：螺蛳粉、芒果糯米饭'),
      options: [...FOOD_CHOICES.map(f => ({ value: f.id, label: cap(t(f.zh)), emoji: f.emoji })),
        { value: 'custom', label: t('自己写'), emoji: '✏️', desc: t('写一样她最爱吃的') }] },
    { id: 'hobbies', title: t('她平时喜欢干嘛？'), type: 'multi', optional: true, default: [], hint: t('可以多选，不选就随缘'),
      options: HOBBIES.map(h => ({ value: h.key, label: t(h.label), emoji: h.emoji })) },
    { id: 'sleep', title: t('她的作息'), type: 'single', optional: true, default: 'normal', options: SLEEP.map(({ value, label, emoji, desc }) => tr({ value, label, emoji, desc })) },
    { id: 'extra', title: t('还有什么想加的？'), type: 'text', optional: true, default: '',
      placeholder: t('比如：怕黑、喜欢下雨天、说话带点东北口音') },
  ]
}
