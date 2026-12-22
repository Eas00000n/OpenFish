// i18n-prompts: polarity and state-flip patterns that read memory texts (Chinese and English), not user-visible text.
import { toSimplified, tokenize, stem, STOP } from './text.ts'

export interface PolarityConflict {
  isConflict: boolean
  reasons: string[]
}

export interface TargetProfile {
  cjk: string
  en: string[]
}

const ZH_STATE_FLIP = [
  '戒掉', '戒了', '不再', '改喝', '改吃', '改用', '改为', '改去', '改到', '改在',
  '改听', '改期', '换成', '换了', '转投', '取消', '弃用', '退掉', '放弃', '暂停',
  '停止', '搬到', '搬离', '离开', '停业', '改变主意',
  '分手', '跳槽', '辞职', '离职',
] as const

const EN_STATE_FLIP_RE =
  /\b(?:quit|stopped|gave\s+up|no\s+longer|not\s+anymore|switched\s+(?:from|to)|changed\s+to|cancel(?:led|ed)|abandoned|moved\s+to|relocated\s+to|broke\s+up|rescheduled|resigned)\b/i

const ZH_SAFE_NEG_RE = /不怎么|不容易|不会|不用担心|睡不着|听不见/g
const ZH_NEGATED_AFFIRM_RE = /(?:不|没|没有|不太|不怎么|不再)(?:喜欢|爱喝|爱吃|爱用|打算|准备|计划|决定)/g
const ZH_AFFIRM_RE = /喜欢|爱喝|爱吃|爱用|很爱|最爱|常用|每天都|一定要|首选|打算|准备|计划|决定/
const ZH_NEG_RE = /讨厌|反胃|接受不了|不喜欢|不爱|不吃|不喝|不用|不去|不听|不想|没打算|没有打算|不再|戒掉|戒了|放弃/

const EN_NEGATED_AFFIRM_RE =
  /\b(?:don'?t|doesn'?t|didn'?t|never|no\s+longer|not)\s+(?:really\s+)?(?:love|enjoy|like|prefer|want|plan(?:ning)?\s+to)\b/gi
const EN_AFFIRM_RE = /\b(?:love|loves|loved|enjoy|enjoys|enjoyed|like|likes|prefer|prefers|always|plan(?:s|ning)?\s+to)\b/i
const EN_NEG_RE = /\b(?:hate|hates|dislike|dislikes|(?:don'?t|doesn'?t|didn'?t)\s+(?:like|love|drink|eat|use|want)|never|quit|stopped|no\s+longer)\b/i

const ZH_TRANSITION_RE = /(?:以前|原本|以前一直|平时|本来).{0,16}(?:现在|最近|刚|已经|改成|换成|决定)/
const EN_TRANSITION_RE = /\bused\s+to\b.{0,32}\b(?:now|recently|instead|anymore)\b/i

// General polarity / state-flip / frequency words (stemmed for EN) excluded when comparing shared subjects.
const POLARITY_STOP = new Set([
  ...ZH_STATE_FLIP,
  '喜欢', '爱喝', '爱吃', '爱用', '很爱', '最爱', '常用', '一定', '首选', '打算', '准备', '计划', '决定',
  '讨厌', '反胃', '接受', '不吃', '不喝', '不用', '不去', '不听', '不想', '改变', '主意',
  '以前', '原本', '平时', '本来', '现在', '最近', '已经',
  'lov', 'enjoi', 'lik', 'prefer', 'alway', 'plan', 'hat', 'dislik', 'never', 'quit', 'stop',
  'switch', 'chang', 'cancel', 'cancell', 'abandon', 'everi', 'anymor', 'longer', 'use', 'want', 'drink', 'eat',
  'resign', 'reschedul', 'relocat',
])

const normalize = (text: string) => toSimplified((text || '').toLowerCase()).replace(/’/g, "'").trim()
const hasZhStateFlip = (s: string) => ZH_STATE_FLIP.some(term => s.includes(term))
const hasZhAff = (s: string) => ZH_AFFIRM_RE.test(s.replace(ZH_NEGATED_AFFIRM_RE, ''))
const hasZhNeg = (s: string) => ZH_NEG_RE.test(s.replace(ZH_SAFE_NEG_RE, ''))
const hasEnAff = (s: string) => EN_AFFIRM_RE.test(s.replace(EN_NEGATED_AFFIRM_RE, ''))
const hasEnNeg = (s: string) => EN_NEG_RE.test(s)

/** Detects whether two memory texts express conflicting polarity or a state transition. */
export function detectPolarityConflict(textA: string, textB: string): PolarityConflict {
  const a = normalize(textA)
  const b = normalize(textB)
  if (!a || !b || a === b) return { isConflict: false, reasons: [] }

  const reasons: string[] = []

  if (hasZhStateFlip(a) !== hasZhStateFlip(b)) reasons.push('zh_state_flip')
  if (EN_STATE_FLIP_RE.test(a) !== EN_STATE_FLIP_RE.test(b)) reasons.push('en_state_flip')

  const zhAffA = hasZhAff(a), zhNegA = hasZhNeg(a)
  const zhAffB = hasZhAff(b), zhNegB = hasZhNeg(b)
  if ((zhAffA && !zhNegA && zhNegB) || (zhAffB && !zhNegB && zhNegA)) reasons.push('zh_polarity_flip')

  const enAffA = hasEnAff(a), enNegA = hasEnNeg(a)
  const enAffB = hasEnAff(b), enNegB = hasEnNeg(b)
  if ((enAffA && !enNegA && enNegB) || (enAffB && !enNegB && enNegA)) reasons.push('en_polarity_flip')

  if (ZH_TRANSITION_RE.test(a) !== ZH_TRANSITION_RE.test(b)) reasons.push('zh_transition')
  if (EN_TRANSITION_RE.test(a) !== EN_TRANSITION_RE.test(b)) reasons.push('en_transition')

  return { isConflict: reasons.length > 0, reasons }
}

export function hasPolarityConflict(textA: string, textB: string): boolean {
  return detectPolarityConflict(textA, textB).isConflict
}

// Generic time / weekday terms excluded when checking topic overlap for explicit state flips or transitions.
const TIME_STOP = new Set([
  '周一', '周二', '周三', '周四', '周五', '周六', '周日', '周天',
  '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日', '星期天',
  '礼拜一', '礼拜二', '礼拜三', '礼拜四', '礼拜五', '礼拜六', '礼拜日', '礼拜天',
  '每周', '每月', '每年', '每天', '平日', '工作日', '周末',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'mondai', 'tuesdai', 'wednesdai', 'thursdai', 'fridai', 'saturdai', 'sundai',
  'daili', 'weekli', 'monthli', 'weekdai', 'weekend',
])

const EXPLICIT_FLIP_REASONS = new Set(['zh_state_flip', 'en_state_flip', 'zh_transition', 'en_transition'])

const ZH_CORRECTION_RE = /其实不是|说错了|记错了|搞错了|弄错了|更正|纠正|改成|改到|改为|换成了|换成|改期|取消了|取消/
const EN_CORRECTION_RE = /\b(?:actually\s+not|misspoke|misremembered|correction|corrected\s+to|changed\s+to|rescheduled(?:\s+to)?|replaced\s+with|cancel(?:led|ed))\b/i

const ZH_ORDINAL_RE = /第[一二三四五六七八九十两\d]+[次回遍趟天周月年个]/g
const EN_ORDINAL_RE = /\b(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))\b/gi

const ZH_RESIDENCE_RE = /住在|居住|定居|搬到|搬去|搬离|搬家|移居/
const ZH_RESIDENCE_MOVE_RE = /搬到|搬去|搬离|搬家|移居/
const EN_RESIDENCE_RE = /\b(?:live|lives|lived|living|reside|resides|moved\s+to|relocated\s+to)\b/i
const EN_RESIDENCE_MOVE_RE = /\b(?:moved\s+to|relocated\s+to)\b/i

const ZH_WORK_RE = /工作|上班|公司|职业|岗位|跳槽|辞职|离职|入职|转行/
const ZH_WORK_CHANGE_RE = /跳槽|辞职|离职|入职|转行|换了工作|换工作/
const EN_WORK_RE = /\b(?:work|works|worked|working|job|company|resigned|switched\s+jobs)\b/i
const EN_WORK_CHANGE_RE = /\b(?:resigned|quit\s+(?:the\s+|my\s+|their\s+)?job|switched\s+jobs|new\s+job|changed\s+jobs)\b/i

export function hasExplicitFlipReason(reasons: readonly string[]): boolean {
  return reasons.some(r => EXPLICIT_FLIP_REASONS.has(r))
}

/** True when a text itself carries an explicit state-flip or transition cue. */
export function hasExplicitFlipCue(text: string): boolean {
  const s = normalize(text)
  if (!s) return false
  return hasZhStateFlip(s) || EN_STATE_FLIP_RE.test(s) || ZH_TRANSITION_RE.test(s) || EN_TRANSITION_RE.test(s)
}

/** Explicit correction or rescheduling wording (e.g. 其实不是/说错了/改成/改期/取消). */
export function hasCorrectionCue(text: string): boolean {
  const s = normalize(text)
  if (!s) return false
  return ZH_CORRECTION_RE.test(s) || EN_CORRECTION_RE.test(s)
}

/** True when both texts carry ordinal/occurrence markers that differ (e.g. 第一次 vs 第二次). */
export function hasDistinctOrdinal(textA: string, textB: string): boolean {
  const a = normalize(textA)
  const b = normalize(textB)
  if (!a || !b) return false
  const ord = (s: string) => new Set([
    ...(s.match(ZH_ORDINAL_RE) || []),
    ...(s.match(EN_ORDINAL_RE) || []),
  ])
  const oa = ord(a)
  const ob = ord(b)
  if (!oa.size || !ob.size) return false
  if (oa.size !== ob.size) return true
  for (const x of oa) if (!ob.has(x)) return true
  return false
}

/** True when two texts share at least one non-time content/topic term. */
export function hasTopicOverlap(textA: string, textB: string): boolean {
  const ta = topicTerms(textA)
  const tb = topicTerms(textB)
  for (const w of ta) if (tb.has(w)) return true
  return false
}

/** True when two texts express a state transition in the same well-defined domain (residence or job). */
export function sameStateDomain(textA: string, textB: string): boolean {
  const a = normalize(textA)
  const b = normalize(textB)
  if (!a || !b) return false
  const resA = ZH_RESIDENCE_RE.test(a) || EN_RESIDENCE_RE.test(a)
  const resB = ZH_RESIDENCE_RE.test(b) || EN_RESIDENCE_RE.test(b)
  if (resA && resB) {
    const moveA = ZH_RESIDENCE_MOVE_RE.test(a) || EN_RESIDENCE_MOVE_RE.test(a)
    const moveB = ZH_RESIDENCE_MOVE_RE.test(b) || EN_RESIDENCE_MOVE_RE.test(b)
    if (moveA || moveB) return true
  }
  const workA = ZH_WORK_RE.test(a) || EN_WORK_RE.test(a)
  const workB = ZH_WORK_RE.test(b) || EN_WORK_RE.test(b)
  if (workA && workB) {
    const chgA = ZH_WORK_CHANGE_RE.test(a) || EN_WORK_CHANGE_RE.test(a)
    const chgB = ZH_WORK_CHANGE_RE.test(b) || EN_WORK_CHANGE_RE.test(b)
    if (chgA || chgB) return true
  }
  return false
}

const EN_LIGHT_WORDS = new Set(['a', 'an', 'the', 'to', 'on', 'in', 'at', 'drink', 'eat'])

/** Content words of a memory text with stop words and polarity/state-flip terms stripped, for subject-overlap checks. */
export function subjectTerms(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of tokenize((text || '').replace(/^TA/, '')).w) {
    if (!STOP.has(w) && !POLARITY_STOP.has(w)) out.add(w)
  }
  return out
}

/** Topic terms for state-flip/transition matching (excludes generic time/weekday words). */
function topicTerms(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of subjectTerms(text)) {
    if (!TIME_STOP.has(w)) out.add(w)
  }
  return out
}

/**
 * Extract a normalized target + qualifier representation for plain polarity comparison.
 * Strips subject pronouns, polarity/preference verbs, and degree adverbs while preserving
 * qualifiers (temperature, time, flavor, activity, object).
 */
export function extractTargetProfile(text: string): TargetProfile {
  let s = normalize(text)
  if (!s) return { cjk: '', en: [] }

  // Strip leading subject (ZH and EN)
  s = s.replace(/^(?:ta|他|她|它|我|你|用户|对方)\s*/u, '')
  s = s.replace(/^(?:the\s+user|user|i|he|she|they)\b\s*/i, '')

  // Strip English polarity / preference verbs, negations, and light degree adverbs
  s = s
    .replace(/\b(?:do|does|did)\s*n'?t\s+(?:really\s+|very\s+|quite\s+)?(?:like|love|enjoy|prefer|want(?:\s+to)?)\b/gi, ' ')
    .replace(/\b(?:do|does|did)\s*n'?t\b/gi, ' ')
    .replace(/\b(?:never|not|no\s+longer)\s+(?:really\s+|very\s+|quite\s+)?(?:like|likes|love|loves|enjoy|enjoys|prefer|prefers|want|wants)\b/gi, ' ')
    .replace(/\b(?:really|very|quite|totally|absolutely|super)\s+(?:like|likes|liked|love|loves|loved|enjoy|enjoys|enjoyed|prefer|prefers|preferred|hate|hates|hated|dislike|dislikes|disliked)\b/gi, ' ')
    .replace(/\b(?:like|likes|liked|love|loves|loved|enjoy|enjoys|enjoyed|prefer|prefers|preferred|hate|hates|hated|dislike|dislikes|disliked)\b/gi, ' ')
    .replace(/\b(?:never|not|no\s+longer)\b/gi, ' ')
    .replace(/\b(?:really|very|quite|totally|absolutely|super|at\s+all)\b/gi, ' ')

  // Strip Chinese polarity / preference verbs, negations, and degree adverbs (preserving qualifiers)
  s = s
    .replace(/(?:一点也|完全|根本|实在|真的|非常|特别|比较|十分|超级|极其|有点|不太|不怎么|挺|很|太|最|真)?(?:不喜欢|讨厌|反胃|接受不了|不爱|喜欢|最爱|很爱)/gu, '')
    .replace(/爱(?=[喝吃用看听玩去])/gu, '')
    .replace(/(?:不再|不太|不怎么|不(?=[喝吃用去听看玩买做养会有能要抽]))/gu, '')
    .replace(/没(?=有)/gu, '')
    .replace(/[的]/gu, '')
    .replace(/[了呢吧啊呀嘛哦哈]+$/gu, '')

  let cjk = (s.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || []).join('')
  cjk = cjk.replace(/^[喝吃](?=.)/, '')

  const enSet = new Set<string>()
  for (const m of s.match(/[a-z0-9]+/g) || []) {
    if (m.length < 2) continue
    const w = /^[a-z]+$/.test(m) ? stem(m) : m
    if (!EN_LIGHT_WORDS.has(w)) enSet.add(w)
  }

  return { cjk, en: [...enSet].sort() }
}

/**
 * Determine whether two conflicting memories target the same subject + qualifiers.
 * - Explicit state-flips / transitions (e.g. 戒掉/改喝/取消/搬离/quit/switched to): require non-time topic overlap.
 * - Plain polarity flips (e.g. 喜欢 X vs 不喜欢 Y): require exact target + qualifier equivalence so
 *   distinct qualifiers (热咖啡 vs 冰咖啡, 周末爬山 vs 周末加班, 早上 vs 晚上) coexist safely.
 */
export function sameConflictTarget(textA: string, textB: string, reasons: readonly string[] = []): boolean {
  const isExplicitFlip = hasExplicitFlipReason(reasons)
  if (isExplicitFlip) {
    return hasTopicOverlap(textA, textB) || sameStateDomain(textA, textB)
  }

  const pa = extractTargetProfile(textA)
  const pb = extractTargetProfile(textB)
  if ((!pa.cjk && !pa.en.length) || (!pb.cjk && !pb.en.length)) return false
  if (pa.cjk !== pb.cjk) return false
  if (pa.en.length !== pb.en.length) return false
  for (let i = 0; i < pa.en.length; i++) {
    if (pa.en[i] !== pb.en[i]) return false
  }
  return true
}
