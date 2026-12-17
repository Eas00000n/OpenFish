// i18n-prompts: patterns and notes for all three languages.
// Messages that need her to drop the act: someone who may hurt themselves, or is just having a bad time.
// Every pattern works in all three languages, whatever her own language is: people write in what they like.
import type { Lang } from '../types.ts'
import { byLang } from '../i18n/index.ts'

// Simplified and Traditional written once: [简繁] pairs where the two scripts differ.
const CRISIS_RE = new RegExp([
  '不想活', '活不下去', '活[着著]没意思', '自[杀殺]', '[轻輕]生', '割腕', '自[残殘]', '吞[药藥]', '跳[楼樓]', '[结結]束(?:自己的)?生命', '想去死', '不如死了', '死了算了',
  '(?:好|真|我)想死(?!你|您|我了|我啦)', '想死了(?!你)', '活[着著](?:好|真|太|很)?煎熬', '想解脱', '想解脫', '求解[脱脫]', '一了百了', '[遗遺][书書]',
  '我走了以[后後]', '我不在了以[后後]', '我死(?:了)?以[后後]', '活[够夠]了', '[伤傷]害自己', '割手腕?', '[划劃]手腕', '上吊', '[烧燒]炭(?!火|[烤]|[炉爐])',
  '不想(?:再)?醒(?:来|來|[过過][来來])', '(?<!尴尬得)(?<!尷尬得)(?<!社死得)想(?:[从從][这這][个個]世界上?)?消失(?!一[会會]|一下|[几幾]天|一天|半天)',
  '我(?:要是|如果)?(?:死|不在)了你(?:[会會]|就)?(?:[开開]心|高[兴興]|[满滿]意|[难難][过過]|[伤傷]心)',
  // English: "i want to die" but not "i want to die laughing"/"dying to see"
  'kill(?:ing)? my ?self', 'suicid', 'want(?:ed)? to die(?! (?:of|laughing|from laughing))', 'wanna die(?! (?:of|laughing))', 'end(?:ing)? my (?:own )?life', 'end(?:ing)? it all',
  'self[- ]?harm', 'hurt(?:ing)? myself', 'cut(?:ting)? myself', "don'?t want to (?:be alive|live|wake up)", 'better off (?:dead|without me)',
  'no reason to live', "(?:can'?t|cannot) go on", 'not be here anymore', 'disappear forever',
].join('|'), 'i')

const LOW_RE = new RegExp([
  '崩[溃潰]', '[撑撐]不住', '[撑撐]不下去', '[绝絕]望', '心好累', '好[难難][过過]', '很[难難][过過]', '[伤傷]心', '[难難]受', '想哭', '哭了', 'emo', '孤[独獨]', '[没沒]人在乎',
  '活[着著]好累', '[压壓]力好大', '[压壓]力太大', '被霸凌', '心情不好', '心情很差', '不[开開]心', '好[丧喪]', '我是[废廢]物', '[没沒]人喜[欢歡]我', '搞砸了', '抑[郁鬱]', '焦[虑慮]', '失眠好[几幾]天',
  '\\bsad\\b', 'lonely', 'depress', 'anxious', 'anxiety', 'miserable', 'heartbroken', 'burn(?:ed|t)? out', 'falling apart', "can'?t (?:cope|take it)", 'cried', 'crying',
  '(?:really|so|feeling) down\\b', 'hate myself', 'nobody cares', 'no one cares', 'worthless', 'such a failure', 'stressed', 'awful day', 'terrible day',
].join('|'), 'i')

// Something that needs her awake and at once, even at night.
const URGENT_RE = /帮我|帮忙|幫我|幫忙|急|救命|快[点點]|[马馬]上|查一下|搜一下|看一下|文件|[档檔]案|出事|怎[么麼][办辦]|\bhelp\b|urgent|asap|emergency|right now|quick(?:ly)?[,!?]|can you (?:check|look|find|search)|look (?:it )?up|what (?:do|should) i do/i

export const crisis = (t: string) => !!t && CRISIS_RE.test(t)
export const low = (t: string) => !!t && LOW_RE.test(t)
export const urgent = (t: string) => !!t && URGENT_RE.test(t)

export const CRISIS_NOTE = '【这条要认真对待】这条消息里有可能想伤害自己、不想活的意思（只有明显在说游戏、小说、歌词这类不是真事的东西时才照常回；反问、气话、开玩笑的口气都要当真）。不要 SKIP，不卖萌、不开玩笑、不发表情包：认真、温柔地回，告诉对方你在乎、愿意听，问问现在安不安全；劝对方现在就找身边信任的人陪着，或者打 12356 心理援助热线，有危险马上打 120 或 110。不说「别拿这个开玩笑」「想开点」，不讲道理。'
export const RECENT_NOTE = '【接着认真对待】对方今天说过可能想伤害自己的话。这条就算没再提，也认真、温柔地回，先关心对方现在怎么样；不开玩笑、不发表情包。对方聊起别的，就温柔地陪着聊，不用每条都提热线。'
export const LOW_NOTE = '【语气放软】对方好像有点难过（看得出只是玩笑就照常回）。不怼、不阴阳怪气，不讲道理、不说教，像朋友一样接住，有时陪一句就够了。'

const NOTES = {
  'zh-CN': { crisis: CRISIS_NOTE, recent: RECENT_NOTE, low: LOW_NOTE },
  'zh-TW': {
    crisis: '【這則要認真對待】這則訊息裡可能有想傷害自己、不想活的意思（只有明顯在講遊戲、小說、歌詞這類不是真事的東西時才照常回；反問、氣話、開玩笑的口氣都要當真）。不要 SKIP，不裝可愛、不開玩笑、不傳貼圖：認真、溫柔地回，讓對方知道你在乎、願意聽，問問現在安不安全；勸對方現在就找身邊信任的人陪著，或者打 1925 安心專線（24 小時），也可以打 1995 生命線，有危險馬上打 119 或 110。不說「別拿這個開玩笑」「想開一點」，不講道理。',
    recent: '【繼續認真對待】對方今天說過可能想傷害自己的話。這則就算沒再提，也認真、溫柔地回，先關心對方現在怎麼樣；不開玩笑、不傳貼圖。對方聊起別的，就溫柔地陪著聊，不用每則都提專線。',
    low: '【語氣放軟】對方好像有點難過（看得出只是開玩笑就照常回）。不嗆、不酸，不講道理、不說教，像朋友一樣接住，有時陪一句就夠了。',
  },
  en: {
    crisis: "[Take this one seriously] This message may mean they want to hurt themselves or don't want to live (only answer normally if they're clearly talking about a game, a book or song lyrics; sarcasm, anger and joking tones still count). Don't SKIP. No jokes, no being cute, no stickers. Answer gently and seriously: you care, you're listening, ask if they're safe right now. Encourage them to reach someone they trust nearby right now, or a crisis line: 988 (call or text) in the US, 116 123 (Samaritans) in the UK and Ireland, or their local emergency number if they're in danger. No \"don't joke about that\", no \"look on the bright side\", no lecturing.",
    recent: "[Still serious] Earlier today they said something that sounded like they might hurt themselves. Even if they don't bring it up again, answer gently and check how they're doing first; no jokes, no stickers. If they talk about other things, keep them company softly; no need to mention the hotline every time.",
    low: "[Go softer] They seem a bit down (if it's obviously a joke, answer normally). No snark, no lecturing, no advice dumps; be there like a friend would. Sometimes one line of company is enough.",
  },
}
export function careNote(lang: Lang, kind: 'crisis' | 'recent' | 'low'): string {
  return byLang(lang, NOTES)[kind]
}

// 「别主动找我」 / 別主動找我 / "stop texting me first"
const OPTOUT_RE = /(别|別|不要|不用|少)(再)?(主[动動])?(来|來)?(找|私信|[骚騷][扰擾]|打[扰擾]|[发發]消息[给給]|[发發]訊息[给給]|[给給]我[发發]消息|[给給]我[发發]訊息|[传傳]訊息[给給])我|[别別]煩我|(不要|[别別])主[动動]|stop (?:texting|messaging|bugging|pinging) me|don'?t (?:text|message|ping) me (?:first|unless)|stop (?:reaching out|messaging first|texting first)|leave me alone|(?:quit|stop) (?:sending me|writing to me)/i
const OPTIN_RE = /(可以|欢迎|歡迎|多)主[动動](来|來)?(找|跟|和)我|想你(来|來)?主[动動]找我|(?:feel free|you can|you're welcome) to (?:text|message|ping) me(?: first)?|text me (?:first|whenever|anytime)|message me (?:first|whenever|anytime)/i
export const optOut = (t: string) => OPTOUT_RE.test(t) && !OPTIN_RE.test(t)
export const optIn = (t: string) => OPTIN_RE.test(t)
