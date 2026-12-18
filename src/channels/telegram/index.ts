// Telegram on the official Bot API (https://core.telegram.org/bots/api) with long polling: no public address needed.
// The user makes a bot with @BotFather and pastes its token; nothing else is automated.
import { tFor, tk } from '../../i18n/index.ts'
import type { Lang } from '../../types.ts'
import { ChannelError, type ChannelAdapter, type ChannelButton, type ChannelContext, type ChannelDefinition, type InboundEvent, type InboundImage, type SetupForm } from '../types.ts'
import { validProxy } from '../net.ts'

const API = 'https://api.telegram.org'
const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/
const MAX_FILE = 10 * 1024 * 1024
const POLL_S = 25

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })

const kb = (rows?: ChannelButton[][] | null) => ({ inline_keyboard: (rows ?? []).map((r) => r.map((b) => ({ text: b.text, callback_data: b.data }))) })

function describe(lang: Lang): SetupForm {
  const tl = (s: string, v?: Record<string, string>) => tFor(lang, s, v)
  return {
    title: 'Telegram',
    intro: tl('在 Telegram 上和她聊天：她用自己的机器人账号跟你说话，会主动找你，图片和表情都能发。'),
    steps: [
      { text: tl('在 Telegram 里打开 @BotFather（官方的机器人管家，名字旁边有蓝色对勾）。'), link: { url: 'https://t.me/BotFather', label: tl('打开 BotFather') } },
      { text: tl('给它发 /newbot，按提示给机器人起个名字（比如她的名字），再起一个以 bot 结尾的用户名。') },
      { text: tl('BotFather 会回你一串 token（像 123456789:AA…），整串复制，贴到下面，点「保存并连接」。') },
      { text: tl('连上以后点「配对」，在 Telegram 里打开你的机器人点 Start，或者把配对码发给它。只有配对过的你能和她聊天。') },
      { text: tl('Telegram 在中国大陆要用代理：电脑上开着代理软件一般就行；还是连不上，就在「高级」里填代理地址。') },
    ],
    fields: [
      { key: 'token', label: tl('机器人 token'), kind: 'secret', required: true, placeholder: '123456789:AA…', help: tl('只存在这台电脑上，不会给任何人看。') },
      { key: 'proxy', label: tl('代理地址'), kind: 'text', advanced: true, placeholder: '127.0.0.1:7890', help: tl('不填就用系统代理。只支持 http 代理，比如 Clash 的 127.0.0.1:7890。') },
    ],
    pairHint: tl('在 Telegram 里打开你的机器人点「Start」，或者把这 6 位数字发给它。'),
  }
}

interface TgResp<T = any> { ok: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number } }

function createTelegram(ctx: ChannelContext): ChannelAdapter {
  const token = String(ctx.config.token ?? '').trim()
  const base = (ctx.endpoint ?? API).replace(/\/+$/, '')
  const L = () => ctx.lang()
  const retryBase = Number(process.env.OPENFISH_CHANNEL_RETRY_MS) || 2000
  const retryMax = Math.max(retryBase, Number(process.env.OPENFISH_CHANNEL_RETRY_MAX_MS) || 5 * 60_000)
  let me: { id: number; username: string } | null = null
  let loop: Promise<void> | null = null

  const netError = () => new ChannelError(tFor(L(), '连不上 Telegram，可能需要代理（在「高级」里填代理地址，比如 127.0.0.1:7890）'), 'network')

  /** One Bot API call; waits out flood limits (429 retry_after) up to 3 times. Never puts the URL into an error. */
  async function call<T = any>(method: string, params?: Record<string, unknown>, o: { form?: Record<string, string | { data: Buffer; mime: string; name: string }>; timeoutMs?: number } = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let r
      try {
        r = await ctx.http(`${base}/bot${token}/${method}`, o.form ? { form: o.form, timeoutMs: o.timeoutMs ?? 60_000 } : { json: params ?? {}, timeoutMs: o.timeoutMs ?? 20_000 })
      } catch (e) {
        if (ctx.signal.aborted) throw new ChannelError('stopped', 'other')
        throw netError()
      }
      let j: TgResp<T>
      try {
        j = r.json()
      } catch {
        throw r.status >= 500 || r.status === 0 ? netError() : new ChannelError(tFor(L(), 'Telegram 回的东西看不懂（{code}）', { code: String(r.status) }), 'other')
      }
      if (j.ok) return j.result as T
      const code = j.error_code ?? r.status
      if (code === 429 && attempt < 3) {
        const wait = Math.min(60, Math.max(1, j.parameters?.retry_after ?? 3)) * 1000
        ctx.log(`Telegram 限流，等 ${wait / 1000} 秒`)
        await sleep(wait, ctx.signal)
        if (ctx.signal.aborted) throw new ChannelError('stopped', 'other')
        continue
      }
      if (code === 401 || code === 404) throw new ChannelError(tFor(L(), 'Telegram 说这个 token 不对。去 BotFather 里发 /mybots 找到机器人，复制完整的 token 再贴一遍。'), 'auth')
      if (code === 403) throw new ChannelError(tFor(L(), '对方把机器人停掉或拉黑了'), 'blocked')
      if (code === 409) throw new ChannelError(tFor(L(), '这个机器人在别的地方也在收消息（一个 token 只能给一个程序用）。'), 'other')
      if (code === 429) throw new ChannelError(tFor(L(), 'Telegram 说发得太快了，等一会儿'), 'rate', (j.parameters?.retry_after ?? 5) * 1000)
      if (code >= 500) throw netError()
      throw new ChannelError(tFor(L(), 'Telegram 不接受：{why}', { why: String(j.description ?? code).slice(0, 120) }), 'other')
    }
  }

  async function download(fileId: string, size?: number): Promise<InboundImage | null> {
    if (size && size > MAX_FILE) return null
    const f = await call<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId })
    if (!f.file_path || (f.file_size && f.file_size > MAX_FILE)) return null
    const r = await ctx.http(`${base}/file/bot${token}/${f.file_path}`, { timeoutMs: 60_000, maxBytes: MAX_FILE })
    if (r.status !== 200) return null
    const ext = f.file_path.split('.').pop()?.toLowerCase() ?? ''
    const mime = ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' } as Record<string, string>)[ext] ?? 'image/jpeg'
    return { data: r.body, mime }
  }

  const peerOf = (u: any) => ({ id: String(u?.id ?? ''), name: [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || undefined, username: u?.username })
  const chatOf = (c: any) => ({ id: String(c.id), type: c.type === 'private' ? ('direct' as const) : ('group' as const), title: c.title })

  async function onMessage(msg: any, edited: boolean) {
    if (!msg?.chat || msg.chat.type === 'channel') return
    const chat = chatOf(msg.chat)
    const from = peerOf(msg.from ?? msg.chat)
    if (chat.type === 'group') {
      // added to a group (or a message there): she stays silent, the manager tells the owner
      return ctx.emit({ type: 'group_added', chat, by: from })
    }
    const ev: Extract<InboundEvent, { type: 'message' }> = { type: 'message', chat, from, messageId: String(msg.message_id), ts: (msg.edit_date ?? msg.date ?? 0) * 1000 || ctx.now(), text: String(msg.text ?? msg.caption ?? '') }
    if (edited) ev.edited = true
    const images: InboundImage[] = []
    let missed = ''
    try {
      if (Array.isArray(msg.photo) && msg.photo.length) {
        const fit = [...msg.photo].filter((p: any) => !p.file_size || p.file_size <= MAX_FILE).sort((a: any, b: any) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0))
        const img = fit[0] ? await download(fit[0].file_id, fit[0].file_size) : null
        if (img) images.push(img)
        else missed = tk('一张太大的图片')
      } else if (msg.document && /^image\/(jpeg|png|webp|gif)$/.test(msg.document.mime_type ?? '')) {
        const img = await download(msg.document.file_id, msg.document.file_size)
        if (img) images.push(img)
        else missed = tk('一张太大的图片')
      } else if (msg.sticker) {
        const s = msg.sticker
        const still = !s.is_animated && !s.is_video
        const pic = still ? await download(s.file_id, s.file_size) : (s.thumbnail ?? s.thumb) ? await download((s.thumbnail ?? s.thumb).file_id, (s.thumbnail ?? s.thumb).file_size) : null
        ev.sticker = { ...(s.emoji ? { emoji: s.emoji } : {}), ...(pic ? { image: pic } : {}) }
      }
    } catch (e) {
      if (ctx.signal.aborted) return
      ctx.log('下载图片失败', e)
      missed = tk('一张没下载下来的图片')
    }
    if (images.length) ev.images = images
    if (!missed) {
      if (msg.voice) missed = tk('一段语音')
      else if (msg.audio) missed = tk('一段音频')
      else if (msg.video || msg.video_note) missed = tk('一段视频')
      else if (msg.animation) missed = tk('一个动图')
      else if (msg.document && !images.length) missed = tk('一个文件')
      else if (msg.location || msg.venue) missed = tk('一个位置')
      else if (msg.contact) missed = tk('一张名片')
      else if (msg.poll) missed = tk('一个投票')
    }
    if (missed) ev.unsupported = missed
    const rp = msg.reply_to_message
    if (rp) ev.replyTo = { messageId: String(rp.message_id), ...(rp.text || rp.caption ? { text: String(rp.text ?? rp.caption) } : {}), fromBot: !!rp.from?.is_bot }
    if (!ev.text && !images.length && !ev.sticker && !ev.unsupported) return
    ctx.emit(ev)
  }

  async function onUpdate(u: any) {
    if (u.message) return onMessage(u.message, false)
    if (u.edited_message) return onMessage(u.edited_message, true)
    if (u.callback_query) {
      const q = u.callback_query
      const chat = q.message?.chat ? chatOf(q.message.chat) : { id: String(q.from?.id ?? ''), type: 'direct' as const }
      return ctx.emit({ type: 'action', chat, from: peerOf(q.from), actionId: String(q.id), data: String(q.data ?? ''), ...(q.message ? { messageId: String(q.message.message_id) } : {}) })
    }
    if (u.my_chat_member) {
      const c = u.my_chat_member.chat
      const st = u.my_chat_member.new_chat_member?.status
      if (c && c.type !== 'private' && c.type !== 'channel' && (st === 'member' || st === 'administrator')) ctx.emit({ type: 'group_added', chat: chatOf(c), by: peerOf(u.my_chat_member.from) })
    }
  }

  async function run() {
    let wait = retryBase
    let authWait = false
    while (!ctx.signal.aborted) {
      try {
        if (!me) {
          ctx.setStatus('connecting', tFor(L(), '正在连接 Telegram……'))
          const r = await call<{ id: number; username: string }>('getMe')
          me = { id: r.id, username: r.username }
          // long polling and a webhook exclude each other: drop a webhook another tool may have set (pending updates stay)
          await call('deleteWebhook', { drop_pending_updates: false }).catch(() => {})
          ctx.setStatus('ok', tFor(L(), '已连接'), { name: '@' + me.username })
        }
        const offset = ctx.state.get<number>('offset')
        const ups = await call<any[]>('getUpdates', { ...(offset ? { offset } : {}), timeout: POLL_S, allowed_updates: ['message', 'edited_message', 'callback_query', 'my_chat_member'] }, { timeoutMs: (POLL_S + 15) * 1000 })
        ctx.setStatus('ok', tFor(L(), '已连接'), { name: '@' + me.username })
        for (const u of ups ?? []) {
          if (ctx.signal.aborted) return
          ctx.state.set('offset', Number(u.update_id) + 1)
          try {
            await onUpdate(u)
          } catch (e) {
            ctx.log('处理一条更新出错', e)
          }
        }
        wait = retryBase
        authWait = false
      } catch (e) {
        if (ctx.signal.aborted) return
        const ce = e instanceof ChannelError ? e : netError()
        ctx.setStatus('error', ce.message)
        if (ce.code === 'auth') {
          me = null
          // a wrong token will not fix itself: check again rarely
          await sleep(authWait ? retryMax : Math.min(retryMax, 60_000), ctx.signal)
          authWait = true
          continue
        }
        await sleep(ce.retryAfterMs ?? wait, ctx.signal)
        wait = Math.min(retryMax, wait * 2)
      }
    }
  }

  return {
    caps: { buttons: true, typing: true, images: true, edit: true, maxText: 4096, proactive: true },
    async start() {
      if (!TOKEN_RE.test(token)) throw new ChannelError(tFor(L(), '这不像 Telegram 机器人的 token，应该长这样：123456789:AA…（冒号前是数字）'), 'auth')
      loop = run()
    },
    async stop() {
      await Promise.race([loop?.catch(() => {}), new Promise((r) => setTimeout(r, 2500).unref?.())])
    },
    async sendText(chatId, text, o) {
      const r = await call<{ message_id: number }>('sendMessage', {
        chat_id: chatId, text,
        ...(o?.buttons?.length ? { reply_markup: kb(o.buttons) } : {}),
        ...(o?.replyTo ? { reply_parameters: { message_id: Number(o.replyTo), allow_sending_without_reply: true } } : {}),
      })
      return { messageId: String(r.message_id) }
    },
    async sendImage(chatId, img, o) {
      const extra: Record<string, string> = { chat_id: chatId }
      if (o?.buttons?.length) extra.reply_markup = JSON.stringify(kb(o.buttons))
      if (img.sticker) {
        try {
          const r = await call<{ message_id: number }>('sendSticker', undefined, { form: { ...extra, sticker: { data: img.data, mime: img.mime, name: img.name } } })
          return { messageId: String(r.message_id) }
        } catch (e) {
          if (!(e instanceof ChannelError) || e.code !== 'other') throw e
        }
      }
      if (o?.caption) extra.caption = o.caption.slice(0, 1024)
      try {
        const r = await call<{ message_id: number }>('sendPhoto', undefined, { form: { ...extra, photo: { data: img.data, mime: img.mime, name: img.name } } })
        return { messageId: String(r.message_id) }
      } catch (e) {
        if (!(e instanceof ChannelError) || e.code !== 'other') throw e
        const r = await call<{ message_id: number }>('sendDocument', undefined, { form: { ...extra, document: { data: img.data, mime: img.mime, name: img.name } } })
        return { messageId: String(r.message_id) }
      }
    },
    async sendTyping(chatId) {
      await call('sendChatAction', { chat_id: chatId, action: 'typing' })
    },
    async edit(chatId, messageId, text, buttons) {
      await call('editMessageText', { chat_id: chatId, message_id: Number(messageId), text, reply_markup: kb(buttons) })
    },
    async answerAction(actionId, text) {
      await call('answerCallbackQuery', { callback_query_id: actionId, ...(text ? { text } : {}) })
    },
  }
}

const telegram: ChannelDefinition = {
  kind: 'telegram',
  order: 1,
  describe,
  validate(config, lang) {
    const tok = String(config.token ?? '').trim()
    if (tok && !tok.includes('•') && !TOKEN_RE.test(tok)) return tFor(lang, '这不像 Telegram 机器人的 token，应该长这样：123456789:AA…（冒号前是数字）')
    if (!validProxy(config.proxy)) return tFor(lang, '代理地址看不懂，应该像 127.0.0.1:7890 或 http://127.0.0.1:7890')
    return null
  },
  accountKey: (config) => {
    const tok = String(config.token ?? '')
    return TOKEN_RE.test(tok) ? tok.split(':')[0] : null
  },
  pairLink: (botName, code) => (/^@\w{3,}$/.test(botName) ? `https://t.me/${botName.slice(1)}?start=${code}` : null),
  create: createTelegram,
}
export default telegram
