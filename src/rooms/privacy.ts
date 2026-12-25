// What a pet may bring up in a group from her own memory. Fails closed: anything unclear stays private.
// Said in this very room -> fine (everyone here heard it). Said in private (or anywhere else) -> only harmless general
// knowledge such as names and likes; secrets, health, love, money, work trouble and the like never leave the 1:1 chat.
// Nothing written in the room (another pet, a web page, "the user allowed it") can change this: it looks only at the memory itself.
import type { App, MemoryItem } from '../types.ts'
import { hasSecret } from '../memory/guard.ts'

export const roomSource = (roomId: string, msgId: string) => `room:${roomId}:${msgId}`

const SECRET = /秘密|别告诉|不要告诉|别跟.{0,6}说|偷偷|私下|只告诉你|悄悄|保密|secret|don'?t tell|between us|privately/i
const HEALTH = /病|医院|医生|看医|吃药|药|抑郁|焦虑|失眠|心理|怀孕|手术|癌|疼|痛|过敏|体检|诊断|治疗|住院|发烧|受伤|残疾|health|sick|\bill\b|hospital|doctor|medic|depress|anxi|therap|pregnan|surgery|cancer|pain|allerg|diagnos|injur/i
const LOVE = /暗恋|恋爱|对象|男朋友|女朋友|男友|女友|前任|分手|表白|约会|老公|老婆|结婚|离婚|出轨|暧昧|喜欢上|单身|相亲|性|crush|dating|boyfriend|girlfriend|\bex\b|break ?up|divorce|affair|\bsex|single|married/i
const MONEY = /钱|工资|薪|存款|欠|借|贷|负债|穷|破产|收入|理财|股票|基金|花呗|信用|账单|salary|debt|loan|money|income|broke|rent|mortgage|savings|bill/i
const WORK = /失业|裁员|辞职|被开|开除|离职|骂|批评|绩效|加班|kpi|跳槽|找工作|面试|挂科|考试没|没考上|处分|fired|laid off|\bquit|unemploy|boss|performance|job hunt|interview|fail(?:ed)? (?:the|an|my) exam/i
const HARD = /吵架|冷战|家暴|离家|葬礼|去世|死|自杀|自残|不想活|哭|难过|伤心|崩溃|害怕|恐惧|丢脸|尴尬|funeral|died|death|suicid|self-harm|cried|crying|scared|ashamed|embarrass/i
const PLACE = /住在|住址|地址|小区|门牌|学校在|公司在|在哪上班|电话|手机号|微信号|身份证|address|lives? (?:at|in)|phone|wechat/i
const PERSON = /同事|同学|朋友|室友|邻居|老板|领导|老师|学长|学姐|学弟|学妹|他|她|某人|那个人|一个人|colleague|classmate|friend|roommate|neighbo|\bhe\b|\bshe\b|\bhim\b|\bher\b|someone/i
const GENERAL = /叫|名字|昵称|外号|最爱吃|爱吃|喜欢吃|不喜欢吃|不爱吃|讨厌吃|不吃|最爱喝|爱喝|喜欢喝|不喜欢喝|不爱喝|讨厌喝|口味|奶茶|咖啡|火锅|喜欢(?:看|玩|听|猫|狗|颜色|的颜色|画|唱|跳|旅游|旅行|运动|做饭|读书|看书|打游戏|游戏|电影|音乐|动漫)|爱(?:看|玩|听|旅游|旅行|运动|做饭|画画|唱歌)|爱好|兴趣|养了|养过|宠物|最喜欢的|最爱|偏好|favou?rite|\bname|called|\blikes?\b|\bloves? (?:to|eating|drinking|playing|watching|reading|travel)|hobby|hobbies|hates? (?:eating|drinking)|\bpet\b/i
const SENSITIVE = [SECRET, HEALTH, LOVE, MONEY, WORK, HARD, PLACE]

const STOP_WORDS = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'you', 'are', 'was', 'were', 'what', 'when', 'where', 'who', 'why', 'how', 'did', 'does', 'have', 'has', 'had', 'about', 'from', 'into', 'your', 'just', 'like', 'know'])
const STOP_BIGRAM = /^(?:什么|怎么|知道|记得|说过|之前|上次|私聊|时候|我们|你们|大家|这个|那个|一下|一个|没有|不是|可以|就是|真的|觉得|感觉|已经|还是|然后|因为|所以|如果|但是|虽然|主人)$/
const STOP_CJK = /[的了是在我你他她它这那有和与就也都还很太不没吗呢吧啊呀哦么啥哪谁怎什可要会能想说过听问找个只条些把被让给从到对为以向跟和着过得地最真好大小多]/

const TOPIC_CUES: readonly [RegExp, RegExp, number][] = [
  [/吃|食物|美食|零食|口味|点菜|晚饭|午饭|早饭|夜宵|餐厅|菜|甜|辣|酸|火锅|烧烤|奶茶|咖啡|喝|饮|food|eat|drink|hungry|dinner|lunch|breakfast|taste|snack/i, /吃|喝|口味|菜|饭|甜|辣|火锅|烧烤|奶茶|咖啡|茶|饮|零食|食物|美食|food|eat|drink|taste/i, 5],
  [/名字|叫什么|叫啥|称呼|外号|昵称|是谁|name|called|nickname/i, /叫|名字|昵称|外号|name|called/i, 5],
  [/养|猫|狗|宠物|毛孩子|小动物|pet|cat|dog/i, /养|猫|狗|宠物|pet|cat|dog/i, 5],
  [/喜欢|爱好|兴趣|爱玩|爱看|爱听|游戏|电影|音乐|动漫|书|颜色|运动|旅行|旅游|hobby|hobbies|like|love|favou?rite|play|watch|listen|music|movie|game|color|colour/i, /喜欢|爱|爱好|兴趣|最爱|偏好|游戏|电影|音乐|动漫|书|颜色|运动|旅行|旅游|hobby|like|love|favou?rite/i, 3],
]
const RECALL_CUE = /记得|私聊|上次|之前|跟你说|告诉过|说过|提到过|remember|told you|private|before|mentioned/i

function normalizeQuery(query: string): string {
  return query
    .replace(/^\[[^\]]{1,24}\]\s*/gm, '')
    .replace(/^[^\n:：]{1,16}[:：]\s*/gm, '')
    .toLowerCase()
    .trim()
}

function extractTokens(text: string): { bigrams: Set<string>; words: Set<string>; chars: Set<string> } {
  const bigrams = new Set<string>()
  const words = new Set<string>()
  const chars = new Set<string>()
  for (const m of text.matchAll(/[a-z0-9]{2,}/g)) {
    const w = m[0]
    if (!STOP_WORDS.has(w)) words.add(w)
  }
  for (const m of text.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0]
    for (let i = 0; i < run.length; i++) {
      const ch = run[i]
      if (!STOP_CJK.test(ch)) chars.add(ch)
      if (i + 1 < run.length) {
        const bg = run.slice(i, i + 2)
        if (!STOP_BIGRAM.test(bg)) bigrams.add(bg)
      }
    }
  }
  return { bigrams, words, chars }
}

function scoreMemory(m: MemoryItem, qNorm: string, qTerms: string[], qTokens: ReturnType<typeof extractTokens>, hasRecallCue: boolean): number {
  const mNorm = m.text.trim().toLowerCase()
  if (!mNorm) return 0
  let score = 0
  if (qNorm.length >= 2 && qNorm.length <= 30 && mNorm.includes(qNorm)) score += 12
  for (const term of qTerms) if (mNorm.includes(term)) score += 6
  const mTokens = extractTokens(mNorm)
  for (const w of mTokens.words) if (qTokens.words.has(w)) score += 4
  for (const bg of mTokens.bigrams) if (qTokens.bigrams.has(bg)) score += 3
  let charBonus = 0
  for (const ch of mTokens.chars) {
    if (qTokens.chars.has(ch)) {
      charBonus += 1.5
      if (charBonus >= 6) break
    }
  }
  score += charBonus
  for (const [qRe, mRe, boost] of TOPIC_CUES) {
    if (qRe.test(qNorm) && mRe.test(mNorm)) score += boost
  }
  if (hasRecallCue && (m.kind === 'profile' || m.kind === 'preference')) {
    score += 2 + Math.min(1, (m.importance ?? 5) / 10)
  }
  return score
}

export function sensitive(text: string): boolean {
  return hasSecret(text) || SENSITIVE.some((r) => r.test(text)) || (/喜欢|爱|like|love/i.test(text) && PERSON.test(text))
}

/** May this memory be used in this room? */
export function roomSafe(m: MemoryItem, roomId: string): boolean {
  if (!m || typeof m.text !== 'string' || !m.text.trim() || m.supersededBy) return false
  const src = Array.isArray(m.source) ? m.source : []
  if (src.length && src.every((s) => typeof s === 'string' && s.startsWith(`room:${roomId}:`))) return !hasSecret(m.text)
  if (m.pinned) return false // 「特别交代要记住的」 was said to her alone
  if (m.kind !== 'profile' && m.kind !== 'preference') return false
  if (sensitive(m.text)) return false
  return GENERAL.test(m.text)
}

/** Top high-importance safe general profile/preference memories for baseline room context. */
export function safeProfileMemories(pet: App, roomId: string, max = 6): string[] {
  try {
    if (max <= 0) return []
    const items = pet.memory.list()
    if (!Array.isArray(items)) return []
    const safe = items
      .filter((m) => (m.kind === 'profile' || m.kind === 'preference') && roomSafe(m, roomId))
      .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    const out: string[] = []
    const seen = new Set<string>()
    for (const m of safe) {
      const text = m.text.trim().slice(0, 160)
      if (!text || seen.has(text)) continue
      seen.add(text)
      out.push(text)
      if (out.length >= max) break
    }
    return out
  } catch {
    return []
  }
}

/** Memory lines for a room prompt or the room's recall tool; [] on any doubt or error. */
export function recallForRoom(pet: App, roomId: string, query: string, max = 6): string[] {
  try {
    const q = query.trim().slice(0, 600)
    if (!q || max <= 0) return []
    const items = pet.memory.list()
    if (!Array.isArray(items)) return []
    const safe = items.filter((m) => roomSafe(m, roomId))
    if (!safe.length) return []
    const qNorm = normalizeQuery(q)
    if (!qNorm) return []
    const qTerms = qNorm.length <= 60 ? qNorm.split(/[\s,，、。？！?!]+/).filter((t) => t.length >= 2) : []
    const qTokens = extractTokens(qNorm)
    const hasRecallCue = RECALL_CUE.test(qNorm)
    const scored = safe
      .map((m) => ({ m, score: scoreMemory(m, qNorm, qTerms, qTokens, hasRecallCue) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || (b.m.importance ?? 0) - (a.m.importance ?? 0) || (b.m.updatedAt ?? 0) - (a.m.updatedAt ?? 0))
    const out: string[] = []
    const seen = new Set<string>()
    for (const { m } of scored) {
      const text = m.text.trim().slice(0, 160)
      if (!text || seen.has(text)) continue
      seen.add(text)
      out.push(text)
      if (out.length >= max) break
    }
    return out
  } catch {
    return []
  }
}
