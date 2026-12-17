// i18n-prompts: the error details here only go back to the model as a retry hint (and to the log).
// The model's answer: one JSON object. Anything malformed is rejected here, never half-executed.

export type Step =
  | { type: 'next' }
  | { type: 'watch'; seconds: number }
  | { type: 'wait'; seconds: number }
  | { type: 'click' | 'double_click'; x: number; y: number; target?: string; public?: string }
  | { type: 'scroll'; x: number; y: number; dy: number; dx?: number }
  | { type: 'key'; keys: string; public?: string }
  | { type: 'type'; text: string; public?: string }
  | { type: 'open'; url: string }
  | { type: 'back' }

export interface Decision {
  seen: string
  say: string[]
  share: boolean
  actions: Step[]
  state: 'ok' | 'login' | 'captcha' | 'done' | 'stuck'
  memo: string
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : NaN)
const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const pub = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 40) : undefined)

/** First balanced {...} in the text (models sometimes wrap it in ``` or add a word). */
export function extractJson(raw: string): unknown {
  const s = raw.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '')
  const start = s.indexOf('{')
  if (start < 0) throw new Error('没有 JSON')
  let depth = 0, inStr = false, esc = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return JSON.parse(s.slice(start, i + 1))
  }
  throw new Error('JSON 不完整')
}

function step(a: any, w: number, h: number): Step {
  if (!a || typeof a !== 'object') throw new Error('动作不是对象')
  const t = String(a.type ?? '')
  const xy = () => {
    const x = num(a.x), y = num(a.y)
    if (!(x >= 0 && x < w && y >= 0 && y < h)) throw new Error(`坐标 (${a.x}, ${a.y}) 不在图里（图是 ${w}x${h}）`)
    return { x: Math.round(x), y: Math.round(y) }
  }
  switch (t) {
    case 'next':
    case 'back':
      return { type: t }
    case 'watch':
    case 'wait': {
      const s = num(a.seconds)
      if (!(s > 0)) throw new Error(`${t} 要写 seconds`)
      return { type: t, seconds: Math.min(t === 'watch' ? 180 : 30, s) }
    }
    case 'click':
    case 'double_click':
      return { type: t, ...xy(), target: str(a.target, 60) || undefined, public: pub(a.public) }
    case 'scroll': {
      const dy = num(a.dy ?? 0), dx = num(a.dx ?? 0)
      if (!Number.isFinite(dy) || !Number.isFinite(dx)) throw new Error('scroll 要写 dy')
      const p = a.x === undefined && a.y === undefined ? { x: Math.round(w / 2), y: Math.round(h / 2) } : xy()
      return { type: 'scroll', ...p, dy: Math.max(-3000, Math.min(3000, dy)), ...(dx ? { dx: Math.max(-3000, Math.min(3000, dx)) } : {}) }
    }
    case 'key': {
      const keys = str(a.keys, 40)
      if (!keys) throw new Error('key 要写 keys')
      return { type: 'key', keys, public: pub(a.public) }
    }
    case 'type': {
      const text = typeof a.text === 'string' ? a.text.slice(0, 300) : ''
      if (!text) throw new Error('type 要写 text')
      return { type: 'type', text, public: pub(a.public) }
    }
    case 'open': {
      const url = str(a.url, 500)
      if (!/^https?:\/\//i.test(url)) throw new Error('open 要一个 http(s) 网址')
      return { type: 'open', url }
    }
  }
  throw new Error(`不认识的动作 ${t || '（没写 type）'}`)
}

export function parseDecision(raw: string, w: number, h: number): Decision {
  const o = extractJson(raw) as any
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('要一个 JSON 对象')
  const say = (Array.isArray(o.say) ? o.say : typeof o.say === 'string' && o.say.trim() ? [o.say] : [])
    .filter((s: unknown) => typeof s === 'string' && s.trim())
    .slice(0, 3)
    .map((s: string) => s.trim().slice(0, 200))
  const list = Array.isArray(o.actions) ? o.actions : o.action ? [o.action] : []
  if (list.length > 4) throw new Error('一次最多 4 个动作')
  const actions = list.map((a: unknown) => step(a, w, h))
  const state = ['ok', 'login', 'captcha', 'done', 'stuck'].includes(o.state) ? o.state : 'ok'
  return { seen: str(o.seen, 300), say, share: o.share === true, actions, state, memo: str(o.memo, 200) }
}
