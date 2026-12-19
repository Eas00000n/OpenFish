// HTTP for her body, the feed/gift menu, pokes and sleep times: /api/life/:id (server.ts sends the result as JSON).
import type { App, CareKind, Lang, CareRequest, PokeReport, SleepPatch } from '../types.ts'
import { t } from '../i18n/index.ts'

export interface LifeApiRequest { method: string; id: string; query: URLSearchParams; body: any }

const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status })
const KINDS: CareKind[] = ['food', 'drink', 'gift']
const LANGS: Lang[] = ['zh-CN', 'zh-TW', 'en', 'ja']
const PARTS = ['head', 'body', 'feet', 'tail', 'off', 'any']

/** undefined = no such route (404). Errors carry .status. */
export async function handleLifeApi(app: App, r: LifeApiRequest): Promise<unknown> {
  const life = app.life
  const m = r.method.toUpperCase()
  const b = r.body && typeof r.body === 'object' ? r.body : {}
  switch (`${m} ${r.id}`) {
    case 'GET body':
      return life.body?.() ?? undefined
    case 'GET care': {
      const l = r.query.get('lang') as Lang | null
      return life.careMenu?.(l && LANGS.includes(l) ? l : undefined) ?? []
    }
    case 'POST care': {
      if (!life.care) throw bad(t('这个功能还没装好'), 503)
      if (!KINDS.includes(b.kind) || typeof b.item !== 'string' || !b.item || b.item.length > 40) throw bad(t('不认识这样东西'))
      const req: CareRequest = { kind: b.kind, item: b.item, from: b.from === 'chat' ? 'chat' : 'room' }
      if (typeof b.clientId === 'string' && b.clientId.length <= 100) req.clientId = b.clientId
      return await life.care(req)
    }
    case 'POST poke': {
      const pokes = (Array.isArray(b.pokes) ? b.pokes : []).slice(0, 200)
        .filter((p: any) => p && PARTS.includes(p.part))
        .map((p: any) => ({ part: p.part, ts: Number.isFinite(p.ts) ? Number(p.ts) : Date.now() }))
      const rep: PokeReport = { pokes, ...(b.woke === true ? { woke: true } : {}), ...(b.annoyed === true ? { annoyed: true } : {}) }
      if (pokes.length || rep.woke || rep.annoyed) life.poke?.(rep)
      return { ok: true }
    }
    case 'GET sleep':
      if (!life.sleep) throw bad(t('这个功能还没装好'), 503)
      return life.sleep()
    case 'PUT sleep': {
      if (!life.setSleep) throw bad(t('这个功能还没装好'), 503)
      const p: SleepPatch = {}
      for (const k of ['bed', 'wake'] as const) if (typeof b[k] === 'string') p[k] = b[k]
      for (const k of ['nap', 'clearTonight', 'reset'] as const) if (typeof b[k] === 'boolean') p[k] = b[k]
      if (b.scope === 'always' || b.scope === 'tonight') p.scope = b.scope
      p.by = 'user'
      try { return life.setSleep(p) } catch (e) {
        if (e instanceof Error && !(e as { status?: number }).status) throw bad(e.message)
        throw e
      }
    }
  }
  return undefined
}
