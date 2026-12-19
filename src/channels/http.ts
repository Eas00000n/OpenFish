// /api/channels…: the 「聊天软件」 settings. Result is sent as JSON 200; undefined -> 404; a thrown error with .status -> that status.
import type { ChannelKind, ChannelPatch, Lang } from '../types.ts'
import { channelsOf, ChannelsError } from './manager.ts'
import { resolveLang, tFor, getLang } from '../i18n/index.ts'

export async function handleChannelsApi(
  hub: object,
  petId: string,
  r: { method: string; seg: string[]; query: URLSearchParams; body: any }, // seg: path after /api/channels
): Promise<unknown> {
  const ch = channelsOf(hub)
  const qlang = r.query.get('lang')
  const lang: Lang = qlang ? resolveLang(qlang) : getLang()
  if (!ch) throw new ChannelsError(503, tFor(lang, '聊天软件功能还没装好'))
  const [kind, sub] = r.seg as [ChannelKind | undefined, string | undefined]
  const m = r.method
  if (!kind) return m === 'GET' ? ch.list(petId, lang) : undefined
  if (r.seg.length > 2) return undefined
  if (!sub) {
    if (m === 'GET') return ch.info(petId, kind, lang)
    if (m === 'PUT') {
      const b = (r.body ?? {}) as ChannelPatch
      const p: ChannelPatch = {}
      if (b.config && typeof b.config === 'object' && !Array.isArray(b.config)) {
        p.config = {}
        for (const [k, v] of Object.entries(b.config)) if (typeof v === 'string' || typeof v === 'boolean') p.config[k] = v
      }
      if (typeof b.enabled === 'boolean') p.enabled = b.enabled
      if (typeof b.proactive === 'boolean') p.proactive = b.proactive
      if (typeof b.allowGroups === 'boolean') p.allowGroups = b.allowGroups
      if (b.groupToggle && typeof b.groupToggle === 'object' && typeof b.groupToggle.id === 'string' && typeof b.groupToggle.enabled === 'boolean') {
        p.groupToggle = { id: b.groupToggle.id, enabled: b.groupToggle.enabled }
      }
      return ch.patch(petId, kind, p, lang)
    }
    if (m === 'DELETE') return ch.remove(petId, kind)
    return undefined
  }
  if (sub === 'pair' && m === 'POST') return ch.pair(petId, kind, lang)
  if (sub === 'pair' && m === 'DELETE') return ch.cancelPair(petId, kind)
  if (sub === 'owner' && m === 'DELETE') return ch.unpair(petId, kind)
  if (sub === 'login' && m === 'POST') return ch.login(petId, kind, typeof r.body?.code === 'string' || typeof r.body?.code === 'number' ? String(r.body.code) : undefined)
  if (sub === 'logout' && m === 'POST') return ch.logout(petId, kind)
  return undefined
}
