// Client calls of the 「聊天软件」 settings (package I). Same error words as api.ts.
import { ApiError, type ChannelInfo, type ChannelKind, type ChannelPatch } from './api.ts'
import { t, uiLang } from './i18n.ts'

async function call<T>(method: string, path: string, pet: string, body?: unknown): Promise<T> {
  const url = `/api/channels${path}${path.includes('?') ? '&' : '?'}pet=${encodeURIComponent(pet)}&lang=${encodeURIComponent(uiLang())}`
  let res: Response
  try {
    res = await fetch(url, { method, credentials: 'same-origin', headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw new ApiError(0, t('连不上 OpenFish，可能是电脑上的程序关了，或者网络断了'))
  }
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { /* not json */ }
  if (!res.ok) throw new ApiError(res.status, data?.error || t('出错了（{status}）', { status: res.status }))
  return data as T
}

export const channelsApi = {
  list: (pet: string) => call<ChannelInfo[]>('GET', '', pet),
  save: (pet: string, kind: ChannelKind, p: ChannelPatch) => call<ChannelInfo>('PUT', `/${kind}`, pet, p),
  remove: (pet: string, kind: ChannelKind) => call<ChannelInfo>('DELETE', `/${kind}`, pet),
  pair: (pet: string, kind: ChannelKind) => call<ChannelInfo>('POST', `/${kind}/pair`, pet),
  cancelPair: (pet: string, kind: ChannelKind) => call<ChannelInfo>('DELETE', `/${kind}/pair`, pet),
  unpair: (pet: string, kind: ChannelKind) => call<ChannelInfo>('DELETE', `/${kind}/owner`, pet),
  login: (pet: string, kind: ChannelKind) => call<ChannelInfo>('POST', `/${kind}/login`, pet),
  code: (pet: string, kind: ChannelKind, code: string) => call<ChannelInfo>('POST', `/${kind}/login`, pet, { code }),
  logout: (pet: string, kind: ChannelKind) => call<ChannelInfo>('POST', `/${kind}/logout`, pet),
}
