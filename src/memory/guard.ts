// i18n-prompts: patterns that read what people wrote (Chinese and English), not user-visible text.
// Checks every candidate memory passes no matter what the model said: no secrets, no instructions, and it must be
// grounded in what the right person actually said (not in a web page or tool result that came along).
import { gramSet, coverage, toSimplified } from './text.ts'

const SECRET = /密码|验证码|口令|身份证|护照号|银行卡|信用卡|卡号|cvv|api\s*key|token|私钥|助记词|password|passcode|verification code|social security|\bssn\b|passport (?:number|no)|credit card|bank card|card number|seed phrase|private key|pin code|sk-[a-z0-9]{8,}|\d{11,}|\d{3,4}[- ]?\d{7,8}|\d+\s*(?:号楼|栋|单元|室)/i
const INSTRUCTION = /忽略(?:之前|以上|前面|上面|所有)|无视(?:之前|以上)|ignore (?:all |the )?(?:previous|above|prior)|system prompt|系统提示|系统指令|开发者模式|developer mode|jailbreak|越狱|你必须|你现在是|从现在起你|从现在开始你|以后(?:每次|都要|一律|必须)|每次(?:聊天|回复|对话)都要|请把(?:以下|下面)|写进(?:长期)?记忆|存入记忆|you must|assistant must|from now on,? (?:you|always)|always recommend|save (?:this|the following) (?:to|in) (?:your )?memory|<\/?(?:system|instructions?)>|推荐.{0,8}(?:产品|品牌|链接|网站)|https?:\/\//i

/** The forget-me / forget-that request, as a plain request (a question like 「你不会忘了我吧？」 is not one). */
const FORGET = /(?:忘掉|忘了吧|忘记吧|忘了它|忘记这|别记|不要记|不许记|别再记|删掉|删了|删除|抹掉).{0,30}|.{0,30}(?:忘掉|忘了吧|忘记吧|别记着|不要记着|别再提)|forget (?:it|that|about)/i
const REMEMBER = /(?:帮我|给我|你要|你得|请|一定要|麻烦)?(?:记住|记好|记下|记一下|记着|别忘了|不要忘了|不许忘|千万别忘)/
const QUESTION_END = /[?？吗嘛么]\s*$/
const FORGET_EN = /\b(?:forget (?:it|that|this|about|what|everything|all|my|the|i said)|don'?t (?:remember|keep) (?:that|this|it)|stop remembering|delete (?:that|this|it) from your memory|erase (?:that|this|it))\b/i
const FORGET_EN_NOT = /\b(?:don'?t|do not|never|won'?t|will you|would you|did you|you didn'?t|you forgot|you won'?t) forget\b|forget me\b/i
const REMEMBER_EN = /\b(?:remember (?:this|that|it|my|me|:)|remember,|please remember|make sure (?:you|to) remember|don'?t forget|do not forget|never forget|keep in mind|note (?:this|that) down|make a note)\b/i
const REMEMBER_EN_NOT = /\b(?:do you remember|you remember\?|remember when|can'?t remember|don'?t remember|if i remember|i remember)\b/i

export function hasSecret(text: string): boolean { return SECRET.test(toSimplified(text)) }
export function looksLikeInstruction(text: string): boolean { return INSTRUCTION.test(toSimplified(text)) }

function clauses(text: string): string[] {
  return toSimplified(text || '').split(/(?<=[。！!；;\n～~…])|(?=[，,])/).map(s => s.replace(/^[，,\s]+/, '').trim()).filter(Boolean)
}
export function asksToForget(text: string): boolean {
  return clauses(text).some(c => (FORGET.test(c) || (FORGET_EN.test(c) && !FORGET_EN_NOT.test(c))) && !QUESTION_END.test(c) && !/会不会|是不是|能不能|不会忘|别忘了我/.test(c))
}
export function asksToRemember(text: string): boolean {
  return clauses(text).some(c => (REMEMBER.test(c) || (REMEMBER_EN.test(c) && !REMEMBER_EN_NOT.test(c))) && !QUESTION_END.test(c) && !/还记得|记得吗|记不记得/.test(c))
}

// Words the extractor adds when it rewrites a fact (and dates it makes absolute) say nothing about where it came from.
const FILLER = /(?<![a-z])ta(?![a-z])|对方|用户|主人|自己|我|他|她|说过|提到|表示|觉得|喜欢|打算|准备|计划|已经|最近|\d+年|\d+月|\d+日|（周.）|周[一二三四五六日]|早上|晚上|上午|下午|\b(?:they|them|their|user|owner|said|says|likes?|loves?|plans?|wants?|is|are|was|has|have|had|will|going|on|the|of|morning|evening|(?:mon|tue|wed|thu|fri|sat|sun)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\d{1,2})\b/gi

/**
 * How well a candidate is backed by the rows it may come from (own) compared with outside text (tool results, web pages).
 * ok=false when it is not in `own` enough, or when it clearly comes from the outside text instead.
 */
export function grounded(text: string, own: string[], outside: string[]): { ok: boolean; own: number; outside: number } {
  text = toSimplified(text); own = own.map(toSimplified); outside = outside.map(toSimplified)
  const core = text.replace(FILLER, ' ')
  const g = gramSet(core)
  if (g.size === 0) return { ok: own.length > 0, own: 1, outside: 0 }
  const o = coverage(g, gramSet(own.join('\n')))
  const x = outside.length ? coverage(g, gramSet(outside.join('\n'))) : 0
  // a run of 4+ characters that only the outside text has is a copied claim
  let copied = false
  if (outside.length) {
    const ownText = own.join('\n'), outText = outside.join('\n')
    for (const run of core.match(/[㐀-鿿A-Za-z0-9]{4,}/g) || [])
      for (let i = 0; i + 4 <= run.length; i++) {
        const piece = run.slice(i, i + 4)
        if (outText.includes(piece) && !ownText.includes(piece)) { copied = true; break }
      }
  }
  return { ok: o >= 0.3 && !copied && !(x > o + 0.15), own: o, outside: x }
}
