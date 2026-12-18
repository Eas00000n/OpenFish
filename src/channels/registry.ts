// Finds the installed adapters: src/channels/<kind>/index.ts default-exporting a ChannelDefinition. A missing folder is skipped,
// a broken one is reported (the settings page shows it as unavailable) so one platform never stops the others.
import type { ChannelKind } from '../types.ts'
import type { ChannelDefinition } from './types.ts'

export const KINDS: ChannelKind[] = ['telegram', 'qq', 'wechat']

export interface Loaded { defs: ChannelDefinition[]; broken: { kind: ChannelKind; why: string }[] }

export async function loadDefinitions(log: (msg: string, e?: unknown) => void): Promise<Loaded> {
  const out: Loaded = { defs: [], broken: [] }
  for (const kind of KINDS) {
    // an absolute URL: this file may be bundled elsewhere (the vite config bundles the mock), import.meta.url stays this file
    const path = new URL(`./${kind}/index.ts`, import.meta.url).href
    try {
      const mod = await import(path)
      const def = mod?.default as ChannelDefinition | undefined
      if (!def || def.kind !== kind || typeof def.create !== 'function' || typeof def.describe !== 'function') {
        out.broken.push({ kind, why: 'no ChannelDefinition' })
        log(`聊天软件 ${kind}：index.ts 没有导出 ChannelDefinition`)
        continue
      }
      out.defs.push(def)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      if (code === 'ERR_MODULE_NOT_FOUND' && String((e as Error).message).includes(`${kind}/index.ts`)) continue
      out.broken.push({ kind, why: String((e as Error)?.message ?? e).slice(0, 200) })
      log(`聊天软件 ${kind} 加载失败`, e)
    }
  }
  out.defs.sort((a, b) => a.order - b.order)
  return out
}
