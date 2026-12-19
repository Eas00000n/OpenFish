// QQ gateway events → InboundEvent. Shapes from the official docs:
// C2C_MESSAGE_CREATE https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html
// (author.user_openid, content, attachments[{url, content_type, size, asr_refer_text}], message_type 0/3/103, msg_elements,
//  message_scene.ext ["msg_idx=…", "ref_msg_idx=…"]). Group events are passed on as group chats; the manager keeps her silent there.
import type { ChannelContext, InboundEvent, InboundImage } from '../types.ts'
import { tFor } from '../../i18n/index.ts'

export const MAX_IMAGE = 10 * 1024 * 1024

/** QQ's own emoji arrive inline as <faceType=1,faceId="13",ext="<base64 json>">; keep their name, e.g. [微笑]. Also strip raw <@!id> mentions. */
export function cleanContent(s: string): string {
  return s.replace(/<faceType=[^>]*>/g, (tag) => {
    const ext = /ext="([^"]*)"/.exec(tag)?.[1]
    if (ext) {
      try {
        const j = JSON.parse(Buffer.from(ext, 'base64').toString('utf8'))
        if (typeof j?.text === 'string' && j.text) return j.text
      } catch {}
    }
    return '[表情]' // i18n-ok: her own reading of a QQ emoji
  }).replace(/<@!?\d+>/g, '').trim()
}

function fixUrl(u: string): string {
  if (u.startsWith('//')) return 'https:' + u
  if (!/^https?:\/\//i.test(u)) return 'https://' + u // group attachments have come without a scheme
  return u
}

function extOf(scene: any, key: string): string | undefined {
  const list: unknown[] = Array.isArray(scene?.ext) ? scene.ext : []
  for (const x of list) if (typeof x === 'string' && x.startsWith(key + '=')) return x.slice(key.length + 1)
  return undefined
}

async function download(ctx: ChannelContext, url: string, mime: string): Promise<InboundImage | null> {
  try {
    const r = await ctx.http(fixUrl(url), { timeoutMs: 30_000, maxBytes: MAX_IMAGE, signal: ctx.signal })
    if (r.status !== 200 || !r.body.length) return null
    const type = String(r.headers['content-type'] ?? '').split(';')[0].trim()
    return { data: r.body, mime: type.startsWith('image/') ? type : mime }
  } catch {
    return null
  }
}

// i18n-ok: words for her (InboundEvent.unsupported is zh-CN for the model)
const UNSUPPORTED: Record<string, string> = { voice: '一段语音', video: '一段视频', file: '一个文件' } // i18n-ok

/** A message event (private or group @) → 'message'. Images are downloaded here (≤ 10 MB each). */
export async function toMessage(ctx: ChannelContext, t: string, d: any): Promise<InboundEvent | null> {
  if (!d || typeof d !== 'object' || typeof d.id !== 'string') return null
  const group = t !== 'C2C_MESSAGE_CREATE'
  const author = d.author ?? {}
  const userId = String(author.user_openid ?? author.member_openid ?? author.id ?? '')
  if (!userId || author.bot === true) return null
  const chatId = group ? String(d.group_openid ?? d.group_id ?? '') : userId
  if (!chatId) return null
  let text = cleanContent(typeof d.content === 'string' ? d.content : '')
  const images: InboundImage[] = []
  const missing: string[] = []
  for (const a of Array.isArray(d.attachments) ? d.attachments : []) {
    const type = String(a?.content_type ?? '')
    if (type.startsWith('image/') || type === 'image') {
      if (Number(a.size) > MAX_IMAGE) { missing.push('一张太大的图片'); continue } // i18n-ok
      const img = typeof a.url === 'string' ? await download(ctx, a.url, type.startsWith('image/') ? type : 'image/jpeg') : null
      if (img) images.push(img)
      else missing.push('一张没下载下来的图片') // i18n-ok
    } else if (type === 'voice' && typeof a.asr_refer_text === 'string' && a.asr_refer_text.trim()) {
      text = [text, a.asr_refer_text.trim()].filter(Boolean).join('\n') // QQ's own speech-to-text of the voice message
    } else {
      missing.push(UNSUPPORTED[type] ?? (type.startsWith('video/') ? '一段视频' : '一个文件')) // i18n-ok
    }
  }
  let replyTo: Extract<InboundEvent, { type: 'message' }>['replyTo']
  const ref = extOf(d.message_scene, 'ref_msg_idx')
  if (Number(d.message_type) === 103 || ref) {
    const el = Array.isArray(d.msg_elements) ? d.msg_elements.find((x: any) => !ref || x?.msg_idx === ref) ?? d.msg_elements[0] : null
    replyTo = { messageId: String(ref ?? el?.msg_idx ?? ''), text: typeof el?.content === 'string' ? cleanContent(el.content) || undefined : undefined }
  }
  const ts = Date.parse(String(d.timestamp ?? ''))
  const groupTitle = (typeof d.group_name === 'string' && d.group_name.trim()) || tFor(ctx.lang(), '一个 QQ 群')
  return {
    type: 'message',
    chat: group ? { id: 'group:' + chatId, type: 'group', title: groupTitle } : { id: chatId, type: 'direct' }, // QQ events rarely carry a group name
    from: { id: userId, name: typeof author.username === 'string' && author.username ? author.username : typeof d.member_nickname === 'string' && d.member_nickname ? d.member_nickname : undefined },
    messageId: d.id,
    ts: Number.isFinite(ts) ? ts : ctx.now(),
    text,
    ...(images.length ? { images } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(missing.length ? { unsupported: [...new Set(missing)].join('、') } : {}), // i18n-ok
  }
}
