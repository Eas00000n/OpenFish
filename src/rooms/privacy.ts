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
const GENERAL = /叫|名字|昵称|外号|爱吃|喜欢吃|喜欢喝|爱喝|不吃|不爱吃|讨厌吃|口味|喜欢(?:看|玩|听|猫|狗|颜色|的颜色)|爱(?:看|玩|听)|爱好|兴趣|养了|宠物|最喜欢的|favou?rite|\bname|called|\blikes?\b|\bloves? (?:to|eating|playing|watching)|hobby|hates? eating|\bpet\b/i
const SENSITIVE = [SECRET, HEALTH, LOVE, MONEY, WORK, HARD, PLACE]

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

/** Memory lines for a room prompt or the room's recall tool; '' on any doubt or error. */
export function recallForRoom(pet: App, roomId: string, query: string, max = 6): string[] {
  try {
    const q = query.trim().slice(0, 200)
    if (!q) return []
    const items = pet.memory.list(q)
    if (!Array.isArray(items)) return []
    return items.slice(0, 40).filter((m) => roomSafe(m, roomId)).slice(0, max).map((m) => m.text.trim().slice(0, 160))
  } catch {
    return []
  }
}
