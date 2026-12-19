// i18n-prompts: her persona and notes are written per language here, not looked up with t().
// Her own texts in zh-TW and English: the pools she is drawn from (keyed by the zh-CN item), her day, status and notes.
// Server only: registered with addArea so the web bundle doesn't carry them.
import type { Lang } from '../../types.ts'
import { addArea, has, tFor } from '../../i18n/index.ts'
import en from './en.ts'
import zhTW from './zh-TW.ts'
import ja from './ja.ts'
import activityEn from './activity-en.ts'
import activityTW from './activity-zh-TW.ts'
import activityJa from './activity-ja.ts'

addArea('pet', { en, 'zh-TW': zhTW, ja })
addArea('pet-activity', { en: activityEn, 'zh-TW': activityTW, ja: activityJa })

/** "you" inside her own sentences (the UI's 你 is a capitalized label in English). */
export const youWord = (lang: Lang) => (lang === 'en' ? 'you' : lang === 'ja' ? 'あなた' : '你')

/** A pool item or a default name in her language; something the user typed stays as it is. */
export function localName(lang: Lang, zh: string): string {
  return zh && has(lang, zh) ? tFor(lang, zh) : zh
}

interface Note {
  now(date: string, time: string, gap: string, doing: string, mood: string, extras: string[]): string
  doing(text: string): string // what her day plan says she is doing
  acting(text: string, U: string): string // an activity (scrolling Douyin...)
  watching(x: string): string; playing(x: string): string; listening(x: string): string
  lately(into: string[], event?: string): string
  drowsy: string
}

/** 「你在看书」, but 「你窝在被子里玩手机」 (not 你在窝在) and 「你刚画了一张小画」 (not 你在画了). */
export function zhDoing(s: string, tw = false): string {
  if (/^[窝窩躺坐趴蹲靠站缩縮赖賴]在|^[躺坐趴蹲站][着著]/.test(s)) return `你${s}`
  if (/^[^，,]{0,10}了/.test(s)) return `${tw ? '你剛' : '你刚'}${s}`
  return `你在${s}`
}

/** The volatile 【现在】 note glued to the newest user message. */
export const NOTE: Record<Lang, Note> = {
  'zh-CN': {
    now: (date, time, gap, doing, mood, extras) => `【现在】${date} ${time}${gap}。${doing}，心情：${mood.replace(/^心情/, '')}${extras.length ? '，' + extras.join('、') : ''}。`,
    doing: text => zhDoing(text.replace(/^在/, '')),
    acting: (text, U) => `你${text.replace(/^在/, '正在').replace('跟你说', '跟' + U + '说')}`,
    watching: x => `在追《${x}》`, playing: x => `在玩《${x}》`, listening: x => `常听${x}`,
    lately: (into, ev) => `这阵子${into.join('，')}。${ev ? `今天早些时候：${ev}。` : ''}`,
    drowsy: '你还迷迷糊糊的：回得短一点，可以有点起床气；但对方真有急事、让你干活或者情绪不好时，马上清醒过来好好回。',
  },
  'zh-TW': {
    now: (date, time, gap, doing, mood, extras) => `【現在】${date} ${time}${gap}。${doing}，心情：${mood.replace(/^心情/, '')}${extras.length ? '，' + extras.join('、') : ''}。`,
    doing: text => zhDoing(text.replace(/^在/, ''), true),
    acting: (text, U) => `你${text.replace(/^在/, '正在').replace('跟你講', '跟' + U + '講')}`,
    watching: x => `在追《${x}》`, playing: x => `在玩《${x}》`, listening: x => `常聽${x}`,
    lately: (into, ev) => `最近${into.join('，')}。${ev ? `今天稍早：${ev}。` : ''}`,
    drowsy: '你還迷迷糊糊的：回短一點，可以有點起床氣；但對方真的有急事、要你做事或心情不好的時候，馬上清醒過來好好回。',
  },
  en: {
    now: (date, time, gap, doing, mood, extras) => `[Now] ${date}, ${time}${gap}. ${doing}. Mood: ${mood}${extras.length ? ', ' + extras.join(', ') : ''}.`,
    doing: text => `What you're doing: ${text}`,
    acting: text => `What you're doing: ${text}`,
    watching: x => `watching ${x}`, playing: x => `playing ${x}`, listening: x => `listening to a lot of ${x}`,
    lately: (into, ev) => `Lately you've been ${into.join(' and ')}.${ev ? ` Earlier today: ${ev}.` : ''}`,
    drowsy: "You're still half asleep: keep it short, a bit grumpy is fine; but if they have something urgent, want you to do something, or are upset, wake up properly and answer well.",
  },
  ja: {
    now: (date, time, gap, doing, mood, extras) => `【現在】${date} ${time}${gap}。${doing}、気分：${mood}${extras.length ? '、' + extras.join('、') : ''}。`,
    doing: text => `いましていること：${text}`,
    acting: (text, U) => `いましていること：${text.replaceAll('{U}', U)}`,
    watching: x => `『${x}』を観てる`, playing: x => `『${x}』をプレイしてる`, listening: x => `${x}をよく聴いてる`,
    lately: (into, ev) => `最近は${into.join('、')}。${ev ? `今日のさっき：${ev}。` : ''}`,
    drowsy: 'まだ寝ぼけていてぼんやりしている：返事は短めで、ちょっと寝起きが悪くてもいい。でも相手が本当に急いでいたり、お願いごとや落ち込んでいるときは、すぐ目を覚ましてちゃんと答える。',
  },
}

const POLISH_ZH = `你在帮人整理一个聊天角色的设定。下面是这个角色「关于你自己」那一段，是用模板拼出来的，读起来有点生硬，个别地方可能互相矛盾（比如最后「还特别交代了」那条和前面冲突）。
请把它改写得像在描述同一个活生生的人：
- 保留每一条事实：吃的、不吃的、爱好、作息的具体时间、小毛病、喜好、看法、旧事、长相、家人，一个都不能丢，名字和具体的词原样保留（作息时间写成一样的数字）。
- 「还特别交代了」的内容最重要：和前面冲突时以它为准，把它自然地融进相应的条目里。
- 保持原来的格式：第一行是「关于你自己（别人问起或者话题刚好聊到时才说，平时不用主动提）」，后面每条以「- 」开头。保留每条里「偶尔提」「被问到才说」这类限制。
- 只描述她，不要写她会说的台词或例句，不要加新的规则，不要加引号里的话，长度和原来差不多。
只输出改写后的这一段。`

/** Prompt that smooths the templated 「关于你自己」 block at hatch, per language. */
export const POLISH: Record<Lang, string> = {
  'zh-CN': POLISH_ZH,
  'zh-TW': `你在幫人整理一個聊天角色的設定。下面是這個角色「關於你自己」那一段，是用範本拼出來的，讀起來有點生硬，個別地方可能互相矛盾（例如最後「還特別交代」那條跟前面衝突）。
請把它改寫得像在描述同一個活生生的人：
- 保留每一條事實：吃的、不吃的、興趣、作息的具體時間、小毛病、喜好、看法、以前的事、長相、家人，一個都不能少，名字和具體的詞照原樣保留（作息時間寫成一樣的數字）。
- 「還特別交代」的內容最重要：跟前面衝突時以它為準，把它自然地融進對應的條目裡。
- 用繁體中文和台灣的說法。保持原本的格式：第一行是「關於你自己（別人問起或話題剛好聊到才講，平常不用主動提）」，後面每條以「- 」開頭。保留每條裡「偶爾提」「被問到才講」這類限制。
- 只描述她，不要寫她會講的台詞或例句，不要加新的規則，不要加引號裡的話，長度跟原本差不多。
只輸出改寫後的這一段。`,
  en: `You're helping tidy up the setup of a chat character. Below is the character's "About you" section. It was assembled from a template, so it reads stiffly, and a few points may contradict each other (for example the last "also specifically asked for this" item may clash with something earlier).
Rewrite it so it describes one real, living person:
- Keep every fact: foods she likes and won't eat, hobbies, the exact sleep times, flaws, likes, opinions, old stories, looks, family. Drop none of them, and keep names and specific words as they are (sleep times as the same numbers).
- The "also specifically asked for this" item matters most: where it clashes with something earlier, it wins; work it naturally into the matching item.
- Keep the format: the first line is "About you (only when someone asks or it comes up; no need to bring it up yourself)", every item after it starts with "- ". Keep limits such as "now and then" or "only when asked".
- Describe her only: no lines she would say, no example sentences, no new rules, nothing in quotes, about the same length as before. Natural English.
Output only the rewritten section.`,
  ja: `チャットキャラクターの設定文を自然に整えるお手伝いをしてください。下にあるのはこの子の「あなた自身について」の項目です。テンプレートで組み合わせたため少しぎこちなく、部分的に矛盾していることがあります（たとえば最後の「特別な希望」が前の項目とぶつかるなど）。
ひとりの生き生きとした女の子を表す自然な文章に書き直してください：
- 事実を1つも落とさない：好きな食べ物・苦手な食べ物、趣味、就寝・起床の具体的な時間、クセ、好き嫌い、こだわり、昔話、見た目、家族構成をすべて残し、名前や具体的な言葉・時刻の数字はそのまま保つ。
- 「特別な希望」が最優先：前の項目と矛盾する場合はそちらを優先し、当てはまる項目へ自然に溶け込ませる。
- 元の形式を保つ：1行目は「あなた自身について（聞かれたり話題になったときだけ話す。自分から毎回持ち出さない）」、その後の各項目は「- 」で始める。「たまにだけ」「聞かれたときだけ」といった制約も残す。
- 彼女の説明だけを書く：セリフや例文、新しいルール、カギ括弧のセリフは追加しない。長さは元と同じくらいで、自然な日本語にする。
書き直したそのセクションだけを出力してください。`,
}
export const polishHead = (lang: Lang) => (lang === 'en' ? 'About you' : lang === 'zh-TW' ? '關於你自己' : lang === 'ja' ? 'あなた自身について' : '关于你自己')
