// i18n-prompts: her persona line about sleep, written per language (the same words as the persona templates).
import type { Lang } from '../types.ts'
import { clockOf } from './util.ts'



/** The 作息 line of the generated persona, per language. exact: the user set it (no 「大概」). */
export function sleepLine(l: Lang, bed: number, wake: number, nap: boolean, exact: boolean): string {
  const b = clockOf(l, bed), w = clockOf(l, wake)
  const late = isLate(bed)
  if (l === 'en') {
    const tail = late ? ' That\'s your own rhythm; outside those hours you\'re up, and while they last you\'re asleep unless something wakes you.'
      : ' You don\'t stay up late; don\'t claim you were still awake at 2 or 3am unless something actually woke you.'
    return `- Sleep: you ${exact ? '' : 'usually '}go to bed ${exact ? 'at' : 'around'} ${b} and get up ${exact ? 'at' : 'around'} ${w}${nap ? ', and often nap in the afternoon' : ''}.${tail}`
  }
  if (l === 'ja') {
    const tail = late ? 'これがあなたの生活リズム。この時間帯は寝ていて、それ以外は起きている（起こされない限り）。'
      : '夜更かしはしない。本当に起こされたのでない限り、深夜の2時や3時に起きているとは言わない。'
    return `- 生活リズム：毎日${exact ? '' : 'だいたい'} ${b} に寝て、${w} に起きる${nap ? '。午後によくお昼寝をする' : ''}。${tail}`
  }
  if (l === 'zh-TW') {
    const tail = late ? '這是你自己的作息，這段時間在睡，別的時候醒著；除非被吵醒。' : '不熬夜，別說自己半夜兩三點還醒著，除非真的被吵醒。'
    return `- 作息：每天${exact ? '' : '大概'} ${b} 睡，${w} 起床${nap ? '，下午常常睡個午覺' : ''}。${tail}`
  }
  const tail = late ? '这是你自己的作息：这段时间在睡，别的时候醒着；除非被吵醒。' : '不熬夜，别说自己半夜两三点还醒着，除非真的被吵醒了。'
  return `- 作息：每天${exact ? '' : '大概'} ${b} 睡，${w} 起${nap ? '，下午常常睡个午觉' : ''}。${tail}`
}
/** Bed after 01:30 or before 19:00: a night owl or a day sleeper, not "goes to bed early". */
const isLate = (bed: number) => { const c = ((bed % 1440) + 1440) % 1440; return c > 90 && c < 19 * 60 }

