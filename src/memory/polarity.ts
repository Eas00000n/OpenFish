// i18n-prompts: polarity and state-flip patterns that read memory texts (Chinese and English), not user-visible text.
import { toSimplified, tokenize, STOP } from './text.ts'

export interface PolarityConflict {
  isConflict: boolean
  reasons: string[]
}

const ZH_STATE_FLIP = [
  '戒掉', '戒了', '不再', '改喝', '改吃', '改用', '改为', '改去', '改到', '改在',
  '改听', '改期', '换成', '换了', '转投', '取消', '弃用', '退掉', '放弃', '暂停',
  '停止', '搬到', '搬离', '离开', '停业', '改变主意',
] as const

const EN_STATE_FLIP_RE =
  /\b(?:quit|stopped|gave\s+up|no\s+longer|not\s+anymore|switched\s+(?:from|to)|changed\s+to|cancel(?:led|ed)|abandoned)\b/i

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

/** Content words of a memory text with stop words and polarity/state-flip terms stripped, for subject-overlap checks. */
export function subjectTerms(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of tokenize((text || '').replace(/^TA/, '')).w) {
    if (!STOP.has(w) && !POLARITY_STOP.has(w)) out.add(w)
  }
  return out
}
