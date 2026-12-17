import type { OnboardingQuestion } from '../types.ts'
import { HOBBIES, PRESETS } from './presets/index.ts'

export const TRAITS = [
  { key: 'stubborn', label: '嘴硬', ends: ['有话直说', '死不承认'] },
  { key: 'clingy', label: '粘人', ends: ['独来独往', '超级粘人'] },
  { key: 'lazy', label: '懒', ends: ['勤快', '能躺绝不坐'] },
  { key: 'chatty', label: '话多', ends: ['惜字如金', '话痨'] },
] as const

export const KNOWLEDGE = [
  { value: 'kid', label: '小学生水平', emoji: '🎒', desc: '很多字不认识，算数只会加减乘除' },
  { value: 'teen', label: '普通高中生', emoji: '📚', desc: '课本上的东西知道一点，再深就不懂了' },
  { value: 'college', label: '大学生', emoji: '🎓', desc: '懂得挺多，但不是专家' },
  { value: 'smattering', label: '什么都懂一点', emoji: '🧩', desc: '知道得很杂，但样样都是半桶水' },
]

export const SLEEP = [
  { value: 'early', label: '早睡早起', emoji: '🌅', desc: '22:30 睡，6:30 起', sleep: 22 * 60 + 30, wake: 6 * 60 + 30 },
  { value: 'normal', label: '正常作息', emoji: '🌙', desc: '0 点多睡，7 点半起', sleep: 24 * 60 + 15, wake: 7 * 60 + 40 },
  { value: 'owl', label: '夜猫子', emoji: '🦉', desc: '1 点半睡，9 点半起', sleep: 25 * 60 + 30, wake: 9 * 60 + 30 },
  { value: 'sleepy', label: '睡不醒', emoji: '😪', desc: '0 点半睡，10 点半才起，还要睡午觉', sleep: 24 * 60 + 30, wake: 10 * 60 + 30 },
]

export const RELATIONS = [
  { value: 'friend', label: '好朋友', emoji: '🤝', desc: '' },
  { value: 'roommate', label: '住在一起的室友', emoji: '🏠', desc: '' },
  { value: 'childhood', label: '青梅竹马', emoji: '🌱', desc: '' },
  { value: 'pet', label: '主人和小宠物', emoji: '🐾', desc: '她管你叫主人也行' },
  { value: 'lover', label: '恋人', emoji: '💗', desc: '' },
]

export function questions(): OnboardingQuestion[] {
  return [
    { id: 'userName', title: '她该怎么叫你？', type: 'text', placeholder: '比如：小明、老板、主人', optional: true, default: '',
      hint: '不填的话她就直接叫你「你」' },
    { id: 'species', title: '你想养什么？', type: 'single', optional: true, default: 'dafeifish',
      hint: '选「自己写」的话，把你想养的生物写进去就行',
      options: [...PRESETS.map(p => ({ value: p.key, label: p.label, emoji: p.emoji, desc: p.desc })),
        { value: 'custom', label: '自己写', emoji: '✏️', desc: '比如：企鹅、小恐龙、蘑菇精' }] },
    { id: 'name', title: '给她起个名字', type: 'text', optional: true, default: '', placeholder: '不填就用默认名字' },
    { id: 'relation', title: '你们是什么关系？', type: 'single', optional: true, default: 'friend', options: RELATIONS },
    { id: 'personality', title: '她的性格', type: 'slider', optional: true, min: 0, max: 100,
      hint: '每一条拖一拖，不动就是中间', labels: ['一点也不', '非常'],
      options: TRAITS.map(t => ({ value: t.key, label: t.label, desc: t.ends.join(' ↔ ') })),
      default: Object.fromEntries(TRAITS.map(t => [t.key, 50])) },
    { id: 'knowledge', title: '她懂多少东西？', type: 'single', optional: true, default: 'teen', options: KNOWLEDGE,
      hint: '超出这个水平的东西她是真的不懂；不过让她干活的时候，她会去查' },
    { id: 'food', title: '她最喜欢吃什么？', type: 'text', optional: true, default: '', placeholder: '不填的话大肥鱼爱吃大白饭' },
    { id: 'hobbies', title: '她平时喜欢干嘛？', type: 'multi', optional: true, default: [], hint: '可以多选，不选就随缘',
      options: HOBBIES.map(h => ({ value: h.key, label: h.label, emoji: h.emoji })) },
    { id: 'sleep', title: '她的作息', type: 'single', optional: true, default: 'normal', options: SLEEP.map(({ value, label, emoji, desc }) => ({ value, label, emoji, desc })) },
    { id: 'extra', title: '还有什么想加的？', type: 'text', optional: true, default: '',
      placeholder: '比如：怕黑、喜欢下雨天、说话带点东北口音' },
  ]
}
