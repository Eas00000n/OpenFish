// i18n-prompts: her own words about her body, feeding, gifts and pokes, written per language (notes for the model, tool results, memories).
import type { BodyBand, Lang } from '../../types.ts'
import type { BodyKind } from '../bands.ts'

type V = Record<string, string | number>
const fill = (s: string, v: V) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m))

const BAND: Record<Lang, Record<BodyKind, Record<BodyBand, string>>> = {
  'zh-CN': {
    fullness: { very_low: '饿得没力气', low: '饿了', mid: '不饿', high: '饱饱的', very_high: '撑了' },
    energy: { very_low: '困得睁不开眼', low: '累了', mid: '还行', high: '精神不错', very_high: '精神满满' },
    closeness: { very_low: '有点生分', low: '还不太熟', mid: '熟了', high: '很亲近', very_high: '特别亲' },
  },
  'zh-TW': {
    fullness: { very_low: '餓到沒力氣', low: '餓了', mid: '不餓', high: '飽飽的', very_high: '撐了' },
    energy: { very_low: '睏到睜不開眼', low: '累了', mid: '還行', high: '精神不錯', very_high: '精神滿滿' },
    closeness: { very_low: '有點生疏', low: '還不太熟', mid: '熟了', high: '很親近', very_high: '特別親' },
  },
  en: {
    fullness: { very_low: 'starving', low: 'hungry', mid: 'not hungry', high: 'full', very_high: 'stuffed' },
    energy: { very_low: "can't keep your eyes open", low: 'tired', mid: 'okay', high: 'pretty awake', very_high: 'full of energy' },
    closeness: { very_low: 'a bit distant', low: 'still getting to know each other', mid: 'comfortable', high: 'close', very_high: 'really close' },
  },
  ja: {
    fullness: { very_low: 'ぺこぺこで力が出ない', low: 'おなかすいた', mid: 'おなかは平気', high: 'おなかいっぱい', very_high: '食べすぎた' },
    energy: { very_low: 'ねむくて目が開かない', low: '疲れた', mid: 'まずまず', high: 'なかなか元気', very_high: '元気いっぱい' },
    closeness: { very_low: 'ちょっとよそよそしい', low: 'まだこれから', mid: '打ち解けた', high: 'とてもなかよし', very_high: 'だいすき' },
  },
}
export const bandWord = (l: Lang, kind: BodyKind, b: BodyBand) => BAND[l][kind][b]

interface BodyText {
  line: string // {e} {eb} {f} {fb} {c} {cb}
  hint: Partial<Record<'fullness_low' | 'fullness_very_low' | 'fullness_very_high' | 'energy_low' | 'energy_very_low' | 'closeness_very_low', string>>
  sep: string
  hungry: string // proactive reason: {n} {U}
  // group chat, 2–4 words
  short: Partial<Record<'fullness_low' | 'fullness_very_low' | 'fullness_very_high' | 'energy_low' | 'energy_very_low' | 'closeness_very_low', string>>
}

export const BODY: Record<Lang, BodyText> = {
  'zh-CN': {
    line: '身体：精力 {e}（{eb}），饱食 {f}（{fb}），亲近 {c}（{cb}）。',
    hint: {
      fullness_low: '你饿了：找机会自然地提一句想吃东西，别每条都说',
      fullness_very_low: '饿得没力气，有点烦，话少，会直说想吃东西',
      fullness_very_high: '吃撑了，不想再吃，给吃的会推掉',
      energy_low: '有点累，回得懒一点',
      energy_very_low: '困得不行，想去歇着，说话迷糊',
      closeness_very_low: '跟{U}有点生分，没那么热情',
    },
    sep: '；',
    hungry: '你饿了（饱食 {n}），可以跟{U}撒个娇要点吃的，或者说说你想吃什么。',
    short: { fullness_low: '有点饿', fullness_very_low: '饿得没力气', fullness_very_high: '吃撑了', energy_low: '有点累', energy_very_low: '困得不行', closeness_very_low: '有点生分' },
  },
  'zh-TW': {
    line: '身體：精力 {e}（{eb}），飽食 {f}（{fb}），親近 {c}（{cb}）。',
    hint: {
      fullness_low: '你餓了：找機會自然地提一句想吃東西，別每則都講',
      fullness_very_low: '餓到沒力氣，有點煩，話少，會直接說想吃東西',
      fullness_very_high: '吃撐了，不想再吃，給吃的會推掉',
      energy_low: '有點累，回得懶一點',
      energy_very_low: '睏到不行，想去休息，講話迷迷糊糊',
      closeness_very_low: '跟{U}有點生疏，沒那麼熱情',
    },
    sep: '；',
    hungry: '你餓了（飽食 {n}），可以跟{U}撒個嬌要點吃的，或說說你想吃什麼。',
    short: { fullness_low: '有點餓', fullness_very_low: '餓到沒力氣', fullness_very_high: '吃撐了', energy_low: '有點累', energy_very_low: '睏到不行', closeness_very_low: '有點生疏' },
  },
  en: {
    line: 'Body: energy {e} ({eb}), fullness {f} ({fb}), closeness {c} ({cb}).',
    hint: {
      fullness_low: "You're hungry: find a natural moment to mention wanting food, not in every text",
      fullness_very_low: "Starving, a bit cranky, few words; you'll say straight out that you want food",
      fullness_very_high: "Stuffed, you don't want more; you'll turn food down",
      energy_low: 'A bit tired, lazier replies',
      energy_very_low: 'Exhausted, want to lie down, a bit foggy',
      closeness_very_low: "A bit distant with {U}, not that warm",
    },
    sep: '; ',
    hungry: "You're hungry (fullness {n}). You could ask {U} for something to eat, a bit cutely, or say what you're craving.",
    short: { fullness_low: 'a bit hungry', fullness_very_low: 'starving', fullness_very_high: 'stuffed', energy_low: 'a bit tired', energy_very_low: 'exhausted', closeness_very_low: 'a bit distant' },
  },
  ja: {
    line: '体調：元気 {e}（{eb}）、満腹 {f}（{fb}）、なかよし {c}（{cb}）。',
    hint: {
      fullness_low: 'おなかがすいている：自然なタイミングで何か食べたいと一言言ってみよう（毎回は言わない）',
      fullness_very_low: 'ぺこぺこで力が出ず、ちょっと不機嫌で口数少なめ。おなかすいたと素直に言う',
      fullness_very_high: 'おなかいっぱいでこれ以上食べられない。食べ物を渡されても断る',
      energy_low: 'ちょっと疲れていて、返事が少しゆるめ',
      energy_very_low: 'すごく眠くて横になりたくて、話し方がぼんやりしている',
      closeness_very_low: '{U}とは少し距離があって、まだそこまで距離が近くない',
    },
    sep: '；',
    hungry: 'おなかがすいている（満腹 {n}）。{U}にちょっと甘えて何か食べ物をねだったり、今食べたいものを話してみよう。',
    short: { fullness_low: 'ちょっとおなかすいた', fullness_very_low: 'ぺこぺこ', fullness_very_high: '食べすぎた', energy_low: 'ちょっと疲れた', energy_very_low: 'すごく眠い', closeness_very_low: 'ちょっとよそよそしい' },
  },
}

/** The 2-line body note: numbers and band words, then hints only in the bands that change how she acts. */
export function bodyNote(l: Lang, b: { energy: number; fullness: number; closeness: number; bands: Record<BodyKind, BodyBand> }, U: string, o: { asleep?: boolean } = {}): string {
  const T = BODY[l]
  const line = fill(T.line, { e: b.energy, eb: bandWord(l, 'energy', b.bands.energy), f: b.fullness, fb: bandWord(l, 'fullness', b.bands.fullness), c: b.closeness, cb: bandWord(l, 'closeness', b.bands.closeness) })
  const hints = hintKeys(b.bands, o).map(k => fill(T.hint[k]!, { U }))
  return hints.length ? `${line}\n${hints.join(T.sep)}${l === 'en' ? '.' : '。'}` : line
}

export function hintKeys(bands: Record<BodyKind, BodyBand>, o: { asleep?: boolean } = {}): (keyof BodyText['hint'])[] {
  const out: (keyof BodyText['hint'])[] = []
  if (bands.fullness === 'low') out.push('fullness_low')
  else if (bands.fullness === 'very_low') out.push('fullness_very_low')
  else if (bands.fullness === 'very_high') out.push('fullness_very_high')
  if (!o.asleep) {
    if (bands.energy === 'low') out.push('energy_low')
    else if (bands.energy === 'very_low') out.push('energy_very_low')
  }
  if (bands.closeness === 'very_low') out.push('closeness_very_low')
  return out
}

/** Group chat: the same hints in 2–4 words. */
export function bodyShort(l: Lang, bands: Record<BodyKind, BodyBand>, o: { asleep?: boolean } = {}): string[] {
  return hintKeys(bands, o).map(k => BODY[l].short[k]!)
}

// ---------- feeding, gifts, pokes ----------
interface CareText {
  handFood: string; handDrink: string; handGift: string // the chat bubble the model reads: {U} {name}{emoji}
  ate: string; drank: string // {what}: 饱食 40→65 / 精力 30→70 / both
  fav: string; like: string; meh: string
  full: string; dislike: string; asleep: string; declined: string; tooMuch: string
  kept: string; keptFirst: string; many: string; clock: string; giftAsleep: string
  roomFood: string; roomDrink: string; roomFull: string; roomDislike: string; roomAsleep: string; roomCap: string
  giftAsleepNote: string
  fullness: string; energy: string; closeness: string // labels inside {what}
  arrow: (a: number, b: number) => string
  join: string
  poke: string; pokeParts: Record<'head' | 'body' | 'feet' | 'tail', string>; woke: string; annoyed: string
  toolAte: string; toolNoFull: string; toolNoEnergy: string; toolNoCap: string; toolAsleep: string
  memory: string // {date} {U} {gift}
  date: (ts: number) => string
}

const zhDate = (ts: number) => { const d = new Date(ts); return `${d.getMonth() + 1}月${d.getDate()}日` }

export const CARE: Record<Lang, CareText> = {
  'zh-CN': {
    handFood: '（{U}递给你：{name}{emoji}）', handDrink: '（{U}递给你：{name}{emoji}）', handGift: '（{U}送了你：{name}{emoji}）',
    ate: '吃了：{what}', drank: '喝了：{what}',
    fav: '，你最爱吃的', like: '，你挺喜欢的', meh: '',
    full: '没吃：你吃不下了', dislike: '没吃：你不吃这个', asleep: '没吃：你刚才在睡觉，{U}放在你旁边了', declined: '没收：你不想要这个', tooMuch: '没吃：这一会儿已经吃了太多了',
    kept: '收下了：{what}', keptFirst: '收下了：{what}，今天第一次收到这个', many: '，一下子收到太多礼物，拆不过来了', clock: '没收：你最讨厌闹钟了', giftAsleep: '收下了：你刚才在睡觉，{U}放在你枕头边了',
    roomFood: '刚才{U}在房间里喂了你{name}：{what}', roomDrink: '刚才{U}在房间里给你喝了{name}：{what}',
    roomFull: '刚才{U}在房间里想喂你{name}，你吃不下了', roomDislike: '刚才{U}在房间里想喂你{name}，你不吃，推回去了',
    roomAsleep: '你睡着的时候{U}在你旁边放了{name}', roomCap: '刚才{U}在房间里又想喂你{name}，这一会儿吃得太多了，你没吃',
    giftAsleepNote: '你睡着的时候{U}送了你{name}，放在枕头边了',
    fullness: '饱食', energy: '精力', closeness: '亲近',
    arrow: (a, b) => `${a}→${b}`, join: '，',
    poke: '刚才{U}在房间里戳了你 {n} 下', pokeParts: { head: '摸头 {n} 下', body: '戳肚子 {n} 下', feet: '挠脚 {n} 下', tail: '拽尾巴 {n} 下' },
    woke: '把你戳醒了一下，你又睡回去了', annoyed: '戳得你有点烦',
    toolAte: '吃了{what}：{change}', toolNoFull: '没吃成：你已经撑了（饱食 {f}）', toolNoEnergy: '没喝成：你精神已经满满的了（精力 {e}）', toolNoCap: '没吃成：这一个钟头里已经吃喝太多了', toolAsleep: '你在睡觉，没吃',
    memory: '{date}{U}送了我{gift}', date: zhDate,
  },
  'zh-TW': {
    handFood: '（{U}遞給你：{name}{emoji}）', handDrink: '（{U}遞給你：{name}{emoji}）', handGift: '（{U}送了你：{name}{emoji}）',
    ate: '吃了：{what}', drank: '喝了：{what}',
    fav: '，你最愛吃的', like: '，你滿喜歡的', meh: '',
    full: '沒吃：你吃不下了', dislike: '沒吃：你不吃這個', asleep: '沒吃：你剛才在睡覺，{U}放在你旁邊了', declined: '沒收：你不想要這個', tooMuch: '沒吃：這一下已經吃太多了',
    kept: '收下了：{what}', keptFirst: '收下了：{what}，今天第一次收到這個', many: '，一下子收到太多禮物，拆不完了', clock: '沒收：你最討厭鬧鐘了', giftAsleep: '收下了：你剛才在睡覺，{U}放在你枕頭邊了',
    roomFood: '剛才{U}在房間裡餵了你{name}：{what}', roomDrink: '剛才{U}在房間裡給你喝了{name}：{what}',
    roomFull: '剛才{U}在房間裡想餵你{name}，你吃不下了', roomDislike: '剛才{U}在房間裡想餵你{name}，你不吃，推回去了',
    roomAsleep: '你睡著的時候{U}在你旁邊放了{name}', roomCap: '剛才{U}在房間裡又想餵你{name}，這一下吃太多了，你沒吃',
    giftAsleepNote: '你睡著的時候{U}送了你{name}，放在枕頭邊了',
    fullness: '飽食', energy: '精力', closeness: '親近',
    arrow: (a, b) => `${a}→${b}`, join: '，',
    poke: '剛才{U}在房間裡戳了你 {n} 下', pokeParts: { head: '摸頭 {n} 下', body: '戳肚子 {n} 下', feet: '搔腳 {n} 下', tail: '拉尾巴 {n} 下' },
    woke: '把你戳醒了一下，你又睡回去了', annoyed: '戳得你有點煩',
    toolAte: '吃了{what}：{change}', toolNoFull: '沒吃成：你已經撐了（飽食 {f}）', toolNoEnergy: '沒喝成：你精神已經滿滿的了（精力 {e}）', toolNoCap: '沒吃成：這一個小時裡已經吃喝太多了', toolAsleep: '你在睡覺，沒吃',
    memory: '{date}{U}送了我{gift}', date: zhDate,
  },
  en: {
    handFood: '({U} hands you: {name}{emoji})', handDrink: '({U} hands you: {name}{emoji})', handGift: '({U} gives you: {name}{emoji})',
    ate: 'You ate it: {what}', drank: 'You drank it: {what}',
    fav: ', your absolute favourite', like: ', you like it', meh: '',
    full: "You didn't eat it: you're too full", dislike: "You didn't eat it: you don't eat that", asleep: "You didn't eat it: you were asleep, {U} left it beside you", declined: "You didn't take it: you don't want this", tooMuch: "You didn't eat it: you've had too much in the last hour",
    kept: 'You kept it: {what}', keptFirst: 'You kept it: {what}, the first one of these today', many: ', so many presents at once you can\'t unwrap them all', clock: "You didn't take it: you hate alarm clocks", giftAsleep: 'You kept it: you were asleep, {U} put it by your pillow',
    roomFood: 'Just now in your room {U} fed you {name}: {what}', roomDrink: 'Just now in your room {U} gave you {name} to drink: {what}',
    roomFull: 'Just now in your room {U} tried to feed you {name}; you were too full', roomDislike: "Just now in your room {U} tried to feed you {name}; you don't eat that and pushed it back",
    roomAsleep: 'While you were asleep {U} left {name} beside you', roomCap: "Just now in your room {U} tried to feed you {name} again; you'd had too much already and didn't eat it",
    giftAsleepNote: 'While you were asleep {U} gave you {name}; it\'s by your pillow',
    fullness: 'fullness', energy: 'energy', closeness: 'closeness',
    arrow: (a, b) => `${a}→${b}`, join: ', ',
    poke: 'Just now in your room {U} poked you {n} times', pokeParts: { head: 'patted your head {n}×', body: 'poked your tummy {n}×', feet: 'tickled your feet {n}×', tail: 'tugged your tail {n}×' },
    woke: 'it woke you for a moment, then you fell back asleep', annoyed: 'it got a bit annoying',
    toolAte: 'You had {what}: {change}', toolNoFull: "Didn't eat it: you're stuffed (fullness {f})", toolNoEnergy: "Didn't drink it: you're already full of energy (energy {e})", toolNoCap: "Didn't have it: you've eaten and drunk too much in the last hour", toolAsleep: "You're asleep, you didn't have it",
    memory: '{date}: {U} gave me {gift}', date: ts => new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
  },
  ja: {
    handFood: '（{U}が差し出した：{name}{emoji}）', handDrink: '（{U}が差し出した：{name}{emoji}）', handGift: '（{U}からのプレゼント：{name}{emoji}）',
    ate: '食べた：{what}', drank: '飲んだ：{what}',
    fav: '、いちばん大好きなやつ', like: '、けっこう好きなやつ', meh: '',
    full: '食べなかった：もうおなかいっぱい', dislike: '食べなかった：これは苦手で食べられない', asleep: '食べなかった：さっき寝ていて、{U}がそばに置いてくれた', declined: '受け取らなかった：これはいらない', tooMuch: '食べなかった：さっきから食べすぎている',
    kept: '受け取った：{what}', keptFirst: '受け取った：{what}、今日初めてもらった', many: '、一度にプレゼントが多すぎて開けきれない', clock: '受け取らなかった：目覚まし時計は大嫌い', giftAsleep: '受け取った：さっき寝ていて、{U}が枕元に置いてくれた',
    roomFood: 'さっき部屋で{U}が{name}を食べさせてくれた：{what}', roomDrink: 'さっき部屋で{U}が{name}を飲ませてくれた：{what}',
    roomFull: 'さっき部屋で{U}が{name}をくれようとしたけど、おなかいっぱいで食べられなかった', roomDislike: 'さっき部屋で{U}が{name}をくれようとしたけど、苦手だから押し返した',
    roomAsleep: '寝ているあいだに{U}がそばに{name}を置いてくれた', roomCap: 'さっき部屋で{U}がまた{name}をくれようとしたけど、食べすぎだからやめておいた',
    giftAsleepNote: '寝ているあいだに{U}が{name}をくれて、枕元に置いてくれた',
    fullness: '満腹', energy: '元気', closeness: 'なかよし',
    arrow: (a, b) => `${a}→${b}`, join: '、',
    poke: 'さっき部屋で{U}に {n} 回つんつんされた', pokeParts: { head: '頭をなでられた {n} 回', body: 'おなかをつんつんされた {n} 回', feet: '足をくすぐられた {n} 回', tail: 'しっぽを引っ張られた {n} 回' },
    woke: '一瞬目が覚めたけど、また寝てしまった', annoyed: 'ちょっとうざかった',
    toolAte: '{what}をいただいた：{change}', toolNoFull: '食べられなかった：もうおなかいっぱい（満腹 {f}）', toolNoEnergy: '飲めなかった：もう元気いっぱい（元気 {e}）', toolNoCap: '食べられなかった：ここ1時間で食べ飲みしすぎている', toolAsleep: '寝ているので食べなかった',
    memory: '{date}に{U}から{gift}をもらった', date: zhDate,
  },
}

export const careText = (l: Lang, k: keyof Omit<CareText, 'arrow' | 'pokeParts' | 'date'>, v: V = {}) => fill(CARE[l][k] as string, v)
