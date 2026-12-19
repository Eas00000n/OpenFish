// <home>/channels.json: every pet's chat-app accounts, with their secrets (bot tokens, login sessions), like config.json holds
// the provider key. Mode 0600, written atomically. Never sent to the page as is (see manager.info: secrets masked).
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChannelKind } from '../types.ts'

export interface OwnerRec { id: string; name: string; chatId: string; since: number }
export interface GroupRec { id: string; title: string; at: number; enabled?: boolean }
export interface AccountRec {
  config: Record<string, string | boolean>
  enabled: boolean
  proactive: boolean
  allowGroups?: boolean
  owner: OwnerRec | null
  state: Record<string, unknown> // the adapter's own (offsets, sessions)
  groups: GroupRec[]
}
interface FileShape { version: 1; pets: Record<string, Partial<Record<ChannelKind, AccountRec>>> }

export interface ChannelStore {
  get(petId: string, kind: ChannelKind): AccountRec | null
  put(petId: string, kind: ChannelKind, rec: AccountRec | null): void
  all(): { petId: string; kind: ChannelKind; rec: AccountRec }[]
  /** Save soon (adapter state changes often: offsets). */
  touch(): void
  flush(): void
}

export const newRec = (): AccountRec => ({ config: {}, enabled: true, proactive: true, owner: null, state: {}, groups: [] })

export function openChannelStore(home: string, log: (msg: string, e?: unknown) => void): ChannelStore {
  const file = join(home, 'channels.json')
  let data: FileShape = { version: 1, pets: {} }
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      if (raw && typeof raw === 'object' && raw.pets && typeof raw.pets === 'object') data = { version: 1, pets: raw.pets }
    } catch (e) {
      log('channels.json 读不出来，先当没有设置', (e as Error).message)
      try {
        renameSync(file, file + '.broken-' + Date.now())
      } catch {}
    }
  }
  let timer: NodeJS.Timeout | null = null
  const write = () => {
    if (timer) clearTimeout(timer)
    timer = null
    const tmp = file + '.tmp'
    try {
      writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 })
      renameSync(tmp, file)
      try {
        chmodSync(file, 0o600)
      } catch {}
    } catch (e) {
      log('channels.json 写不进去', (e as Error).message)
    }
  }
  return {
    get: (petId, kind) => {
      const r = data.pets[petId]?.[kind]
      if (!r) return null
      for (const [k, v] of Object.entries(newRec())) if ((r as any)[k] === undefined) (r as any)[k] = v
      return r // live: change it, then put() or touch()
    },
    put(petId, kind, rec) {
      const p = (data.pets[petId] ??= {})
      if (rec) p[kind] = rec
      else delete p[kind]
      if (!Object.keys(p).length) delete data.pets[petId]
      write()
    },
    all() {
      const out: { petId: string; kind: ChannelKind; rec: AccountRec }[] = []
      for (const [petId, p] of Object.entries(data.pets)) for (const kind of Object.keys(p) as ChannelKind[]) out.push({ petId, kind, rec: this.get(petId, kind)! })
      return out
    },
    touch() {
      if (!timer) {
        timer = setTimeout(write, 2000)
        timer.unref?.()
      }
    },
    flush: () => {
      if (timer) write()
    },
  }
}
