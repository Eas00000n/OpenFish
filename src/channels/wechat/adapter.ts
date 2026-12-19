// WeChat adapter: QR login, long polling, reply windows. Protocol notes in ilink.ts.
//
// What WeChat allows (Tencent's protocol notes plus what other open-source hosts observed; see the report of package K):
// - She can only write to someone who wrote to her: every user message carries a `context_token`, and her messages must
//   carry it back. A token is good for about 24 hours and for about 10 messages of hers; a new user message gives a new one.
//   So proactive messages work only inside that window (canSendNow), and the status line says so in plain words.
// - The login is a QR scan with the user's own WeChat; the bot token may go stale (ret/errcode -14): then she asks for a new
//   scan and quietly tries the old token again once an hour (Tencent's own plugin pauses an hour, too).
import qrcode from 'qrcode-generator'
import { tFor, tk } from '../../i18n/index.ts'
import { ChannelError } from '../types.ts'
import type { ChannelAdapter, ChannelContext, ChannelQr, InboundEvent, InboundImage, OutImage, SendOpts, Sent } from '../types.ts'
import {
  API_BASE, CDN_BASE, IlinkError, REFUSED, STALE, answer, call, decrypt, downloadUrl, encrypt, headers, md5, newClientId, newFileKey, newKey,
  newUin, readKey, sniffImage, trustedHost, uinForToken, uploadUrl,
} from './ilink.ts'
import type { MessageItem, QrStatus, Session, WeixinMessage } from './ilink.ts'

export const WINDOW_MS = 24 * 3600_000 - 15 * 60_000 // a context token's life, with a margin
export const PER_TOKEN = 10 // messages of hers per user message
const MAX_IMAGE = 10 * 1024 * 1024

export interface WechatOpts {
  backoff?: number[] // waits after consecutive failures (ms)
  pollMs?: number // getupdates long-poll hold (server may suggest another)
  qrPollMs?: number // get_qrcode_status long-poll hold
  loginMs?: number // the whole QR login may take this long
  staleRetryMs?: number // after -14: try the old token again after this long
  qrRefreshes?: number // new QR codes after expiry before giving up
  codeInput?: boolean // the page takes the digits WeChat may show on the phone (ChannelQr.askCode → submitLoginCode); off: such a login ends with a plain sentence
}
const DEFAULTS: Required<WechatOpts> = {
  backoff: [1_000, 3_000, 5_000, 10_000, 20_000, 30_000],
  pollMs: 35_000, qrPollMs: 35_000, loginMs: 480_000, staleRetryMs: 5 * 60_000, qrRefreshes: 3, codeInput: true,
}

interface Saved { token: string; base: string; botId?: string; owner?: string } // state 'session' (token is masked in logs by the manager: every long state string is)
interface Peer { ct: string; at: number; used: number } // state 'peers': the latest context token per chat

export type WechatAdapter = ChannelAdapter & {
  /** The phone showed digits for the computer (PIN bind): pass them on with the next status poll. */
  submitLoginCode(code: string): void
}

export function createWechat(ctx: ChannelContext, opts: WechatOpts = {}): WechatAdapter {
  const o = { ...DEFAULTS, ...opts }
  const L = () => ctx.lang()
  const apiBase = (ctx.endpoint ?? API_BASE).replace(/\/$/, '')
  const cdnBase = ctx.endpoint ? apiBase + '/c2c' : CDN_BASE
  let stopped = false
  let loop: AbortController | null = null // the running poll loop
  let login: AbortController | null = null // the running QR login
  let pin = ''
  let lastStatus = ''
  const adapterUin = newUin()
  let typing = new Map<string, { ticket: string; at: number }>()
  const seen: string[] = []

  const session = (): Session | null => {
    const s = ctx.state.get<Saved>('session')
    return s?.token ? { base: s.base || apiBase, token: s.token, uin: uinForToken(s.token) } : null
  }
  const peers = (): Record<string, Peer> => ({ ...(ctx.state.get<Record<string, Peer>>('peers') ?? {}) })
  const savePeer = (id: string, p: Peer) => {
    const all = peers()
    all[id] = p
    // keep the 20 most recent chats
    const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 20)
    ctx.state.set('peers', Object.fromEntries(keep))
  }
  const open = (p?: Peer) => !!p && ctx.now() - p.at < WINDOW_MS && p.used < PER_TOKEN

  function status(state: Parameters<ChannelContext['setStatus']>[0], text: string) {
    const k = state + '|' + text
    if (k === lastStatus) return
    lastStatus = k
    ctx.setStatus(state, text)
  }
  /** 'ok' with a sentence about what WeChat lets her do right now (the most recent chat is the owner's in practice). */
  function okStatus() {
    const list = Object.values(peers()).sort((a, b) => b.at - a.at)
    const p = list[0]
    const lang = L()
    if (!p) return status('ok', tFor(lang, '已连上微信。先在微信里给她发一句话，微信才让她回你。'))
    if (ctx.now() - p.at >= WINDOW_MS) return status('ok', tFor(lang, '已连上微信。你超过一天没在微信里找她了，微信不让她先开口，她想说的话先留在 OpenFish 里；你在微信里发一句就好。'))
    if (p.used >= PER_TOKEN) return status('ok', tFor(lang, '已连上微信。她这回已经发了 {n} 条，微信要等你再说一句才让她接着发。', { n: PER_TOKEN }))
    status('ok', tFor(lang, '已连上微信。微信只让她在你上次发消息后的一天内回你，每次最多 {n} 条。', { n: PER_TOKEN }))
  }

  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve()
      const t = setTimeout(done, ms)
      function done() {
        clearTimeout(t)
        signal.removeEventListener('abort', done)
        resolve()
      }
      signal.addEventListener('abort', done, { once: true })
    })

  // ---------- QR login ----------
  function qrImage(content: string): string {
    const q = qrcode(0, 'M')
    q.addData(content)
    q.make()
    return 'data:image/svg+xml;base64,' + Buffer.from(q.createSvgTag({ cellSize: 6, margin: 3, scalable: true })).toString('base64')
  }
  async function fetchQr(signal: AbortSignal): Promise<{ qrcode: string; image: string }> {
    const old = ctx.state.get<Saved>('session')?.token
    const r = await ctx.http(`${apiBase}/ilink/bot/get_bot_qrcode?bot_type=3`, { method: 'POST', headers: headers(undefined, adapterUin), json: { local_token_list: old ? [old] : [] }, timeoutMs: 15_000, signal })
    const j = answer<{ qrcode?: string; qrcode_img_content?: string }>(r)
    if (!j.qrcode || !j.qrcode_img_content) throw new IlinkError(-998, 'no qrcode')
    return { qrcode: j.qrcode, image: qrImage(j.qrcode_img_content) }
  }

  async function runLogin(first: { qrcode: string; image: string }, signal: AbortSignal) {
    const deadline = ctx.now() + o.loginMs
    let cur = first
    let refreshes = 0
    let pollBase = apiBase
    let qr: ChannelQr = { image: cur.image, state: 'wait', expiresAt: deadline }
    const show = (state: ChannelQr['state'], askCode = false) => {
      if (qr.state !== state || !!qr.askCode !== askCode) {
        const { askCode: _, ...rest } = qr
        ctx.setQr((qr = { ...rest, state, ...(askCode ? { askCode } : {}) }))
      }
    }
    let carried = false // the last status poll carried digits
    const expire = () => {
      show('expired')
      status('login', tFor(L(), '二维码过期了，点「重新获取二维码」再来一次。'))
    }
    while (!signal.aborted) {
      if (ctx.now() > deadline) return expire()
      let st: QrStatus = { status: 'wait' }
      try {
        carried = !!pin
        const q = `qrcode=${encodeURIComponent(cur.qrcode)}${pin ? `&verify_code=${encodeURIComponent(pin)}` : ''}`
        const h = headers(undefined, adapterUin)
        const r = await ctx.http(`${pollBase}/ilink/bot/get_qrcode_status?${q}`, {
          headers: { 'iLink-App-Id': h['iLink-App-Id'], 'iLink-App-ClientVersion': h['iLink-App-ClientVersion'] }, timeoutMs: o.qrPollMs + 5_000, signal,
        })
        st = answer<QrStatus>(r, false)
      } catch (e) {
        if (signal.aborted) return
        if ((e as { code?: unknown }).code !== 'timeout') await sleep(1_500, signal) // network trouble: counts as "wait"
        continue
      }
      const s = String(st.status ?? 'wait')
      if (s === 'wait') continue
      if (s === 'scaned') {
        pin = ''
        show('scanned')
        status('login', tFor(L(), '扫好了，请在手机上点「确认」。'))
      } else if (s === 'scaned_but_redirect') {
        if (st.redirect_host && trustedHost(`https://${st.redirect_host}`, ctx.endpoint)) pollBase = `https://${st.redirect_host}`
        show('scanned')
      } else if (s.includes('need_verifycode')) {
        if (!o.codeInput) {
          // the settings page has no box for the digits yet: end this login honestly, the 扫码登录 button comes back
          show('expired')
          return status('login', tFor(L(), '手机微信要你在电脑上输入它显示的几位数字，OpenFish 还不能输入。过几分钟再点「重新获取二维码」重扫一次试试。'))
        }
        // the digits go along with the next poll only; the same answer again means they were wrong
        const wrong = carried
        pin = ''
        show('scanned', true)
        status('login', wrong ? tFor(L(), '数字不对，再看一眼手机上的数字，填一次。') : tFor(L(), '手机微信上出现了几位数字，把它填进来。'))
        while (!pin && !signal.aborted && ctx.now() <= deadline) await sleep(400, signal)
      } else if (s === 'expired' || s === 'verify_code_blocked') {
        pin = ''
        if (++refreshes > o.qrRefreshes) return expire()
        try {
          cur = await fetchQr(signal)
        } catch {
          return expire()
        }
        pollBase = apiBase
        ctx.setQr((qr = { image: cur.image, state: 'wait', expiresAt: deadline }))
        status('login', tFor(L(), '用手机微信扫这个二维码，然后在手机上点「确认」。'))
      } else if (s === 'confirmed') {
        if (!st.bot_token) return expire()
        const base = st.baseurl && trustedHost(st.baseurl, ctx.endpoint) ? st.baseurl.replace(/\/$/, '') : apiBase
        const prev = ctx.state.get<Saved>('session')
        const fresh = prev?.botId !== st.ilink_bot_id || !prev?.token
        ctx.state.set('session', { token: st.bot_token, base, botId: st.ilink_bot_id, owner: st.ilink_user_id } satisfies Saved)
        if (fresh) {
          ctx.state.set('cursor', undefined)
          ctx.state.set('peers', undefined)
          typing = new Map()
        }
        show('done')
        ctx.log('微信扫码登录成功')
        startLoop()
        return
      } else if (s === 'binded_redirect') {
        // this WeChat is already connected to this OpenFish: keep the token we have
        if (session()) {
          show('done')
          startLoop()
        } else {
          show('expired')
          status('error', tFor(L(), '这个微信已经连在别处了。先在手机微信里把之前连的断开，再扫一次。'))
        }
        return
      }
    }
  }

  // ---------- receiving ----------
  async function image(it: NonNullable<MessageItem['image_item']>, signal: AbortSignal): Promise<InboundImage | 'big' | null> {
    const url = downloadUrl(it.media ?? {}, cdnBase) ?? (it.url && /^https?:\/\//.test(it.url) ? it.url : null)
    if (!url) return null
    try {
      const r = await ctx.http(url, { timeoutMs: 30_000, maxBytes: MAX_IMAGE + 64, signal })
      if (r.status !== 200) return null
      const key = readKey(it.aeskey, it.media?.aes_key)
      const data = key ? decrypt(r.body, key) : r.body
      if (data.length > MAX_IMAGE) return 'big'
      return { data, mime: sniffImage(data) ?? 'image/jpeg' }
    } catch (e) {
      if ((e as { code?: unknown }).code === 'too_big') return 'big'
      ctx.log('微信图片下载失败', (e as Error).message)
      return null
    }
  }
  const textOf = (it?: MessageItem): string => (it?.type === 1 || it?.text_item ? it?.text_item?.text ?? '' : it?.voice_item?.text ?? '')

  async function handle(m: WeixinMessage, signal: AbortSignal) {
    if (m.message_type === 2) return // her own messages echoed back
    const from = m.from_user_id
    if (!from) return
    const id = String(m.message_id ?? m.client_id ?? `${from}:${m.create_time_ms ?? m.seq ?? ''}`)
    if (seen.includes(id)) return
    seen.push(id)
    if (seen.length > 300) seen.splice(0, 100)
    const chatId = m.group_id || from
    if (m.context_token) savePeer(chatId, { ct: m.context_token, at: ctx.now(), used: 0 })
    const texts: string[] = []
    const images: InboundImage[] = []
    const missing: string[] = []
    let replyTo: { messageId: string; text?: string } | undefined
    for (const it of m.item_list ?? []) {
      if (it.ref_msg && !replyTo) {
        const t = textOf(it.ref_msg.message_item) || it.ref_msg.title || ''
        replyTo = { messageId: String(it.ref_msg.svr_id ?? it.ref_msg.message_item?.msg_id ?? ''), ...(t ? { text: t } : {}) }
      }
      switch (it.type) {
        case 1:
          if (it.text_item?.text) texts.push(it.text_item.text)
          break
        case 2: {
          const img = it.image_item ? await image(it.image_item, signal) : null
          if (img === 'big') missing.push(tk('一张太大的图片'))
          else if (img) images.push(img)
          else missing.push(tk('一张图片'))
          break
        }
        case 3:
          if (it.voice_item?.text) texts.push(it.voice_item.text) // WeChat's own speech-to-text
          else missing.push(tk('一段语音'))
          break
        case 4:
          missing.push(tk('一个文件'))
          break
        case 5:
          missing.push(tk('一段视频'))
          break
        default:
          if (it.text_item?.text) texts.push(it.text_item.text)
      }
    }
    if (!texts.length && !images.length && !missing.length) return
    const e: InboundEvent = {
      type: 'message',
      chat: { id: chatId, type: m.group_id ? 'group' : 'direct' },
      from: { id: from, ...(from === ctx.state.get<Saved>('session')?.owner ? { name: tFor(L(), '你的微信') } : {}) },
      messageId: id,
      ts: m.create_time_ms || ctx.now(),
      text: texts.join('\n'),
      ...(images.length ? { images } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(missing.length ? { unsupported: missing[0] } : {}), // one zh-CN key: the manager translates it for her
    }
    ctx.emit(e)
  }

  // ---------- the long-poll loop ----------
  function startLoop() {
    loop?.abort()
    if (stopped) return
    const ac = new AbortController()
    loop = ac
    void runLoop(AbortSignal.any([ac.signal, ctx.signal]))
  }
  async function runLoop(signal: AbortSignal) {
    let fails = 0
    let hold = o.pollMs
    let notified = false
    let needsRenotify = false
    let staleConfirmed = false
    status('connecting', tFor(L(), '正在连微信……'))
    while (!signal.aborted) {
      const s = session()
      if (!s) return status('login', tFor(L(), '还没登录：点「扫码登录」，用手机微信扫一下。'))
      if (!notified) {
        notified = true
        call(ctx, s, '/ilink/bot/msg/notifystart', {}, 10_000, false).catch(() => {})
      }
      const t0 = ctx.now()
      try {
        const cursor = ctx.state.get<string>('cursor') ?? ''
        let r: { msgs?: WeixinMessage[]; get_updates_buf?: string; longpolling_timeout_ms?: number }
        try {
          r = await call(ctx, s, '/ilink/bot/getupdates', { get_updates_buf: cursor }, hold + 10_000)
        } catch (e) {
          if ((e as { code?: unknown }).code !== 'timeout' || signal.aborted) throw e
          r = {} // the server held longer than it said: same as an empty answer
        }
        if (Math.abs(ctx.now() - t0) > hold + 30_000) needsRenotify = true
        fails = 0
        staleConfirmed = false
        if (needsRenotify) {
          needsRenotify = false
          notified = true
          call(ctx, s, '/ilink/bot/msg/notifystart', {}, 10_000, false).catch(() => {})
        }
        if (r.longpolling_timeout_ms && r.longpolling_timeout_ms > 0) hold = Math.min(Math.max(r.longpolling_timeout_ms, 5_000), 120_000)
        if (r.get_updates_buf) ctx.state.set('cursor', r.get_updates_buf)
        for (const m of r.msgs ?? []) {
          if (signal.aborted) return
          try {
            await handle(m, signal)
          } catch (e) {
            ctx.log('处理一条微信消息出错', (e as Error).message)
          }
        }
        okStatus()
      } catch (e) {
        if (signal.aborted) return
        if (Math.abs(ctx.now() - t0) > hold + 30_000) {
          ctx.log('检测到系统休眠或时钟跳变，立即重连微信')
          fails = 0
          staleConfirmed = false
          notified = false
          needsRenotify = false
          status('connecting', tFor(L(), '正在连微信……'))
          continue
        }
        if (e instanceof IlinkError && e.code === STALE) {
          needsRenotify = true
          if (!staleConfirmed) {
            staleConfirmed = true
            ctx.log('微信返回登录过期（-14），稍后再确认一次')
            await sleep(Math.min(3_000, o.staleRetryMs), signal)
            continue
          }
          status('login', tFor(L(), '微信那边的登录过期了，点「扫码登录」重新扫一次。'))
          const st0 = ctx.now()
          await sleep(o.staleRetryMs, signal)
          if (!signal.aborted && Math.abs(ctx.now() - st0) > o.staleRetryMs + 30_000) {
            staleConfirmed = false
            notified = false
          }
          continue
        }
        needsRenotify = true
        fails++
        const wait = o.backoff[Math.min(fails - 1, o.backoff.length - 1)]
        const net = !(e instanceof IlinkError)
        if (fails === 1) {
          ctx.log('微信收消息失败', net ? (e as { code?: string }).code ?? 'network' : (e as Error).message)
          if (!lastStatus.startsWith('ok|')) status('connecting', tFor(L(), '正在连微信……'))
        } else if (fails === 2) {
          status('connecting', tFor(L(), '正在连微信……'))
        } else {
          status('error', net
            ? tFor(L(), '连不上微信的服务器，会自己再试。可能是网断了，或者要用代理（在「高级」里填）。')
            : tFor(L(), '微信的服务器暂时出错了，会自己再试。'))
        }
        const w0 = ctx.now()
        await sleep(wait, signal)
        if (!signal.aborted && Math.abs(ctx.now() - w0) > wait + 30_000) {
          ctx.log('检测到系统休眠或时钟跳变，立即重连微信')
          fails = 0
          notified = false
        }
      }
    }
  }

  // ---------- sending ----------
  function check(chatId: string): { s: Session; p: Peer } {
    const s = session()
    if (!s) throw new ChannelError(tFor(L(), '微信还没登录，先扫码。'), 'auth')
    const p = peers()[chatId]
    if (!p || ctx.now() - p.at >= WINDOW_MS) throw new ChannelError(tFor(L(), '微信只让她在你发消息后的一天内回你，现在发不出去。'), 'blocked')
    if (p.used >= PER_TOKEN) throw new ChannelError(tFor(L(), '这回她已经发了 {n} 条，微信要等你再说一句。', { n: PER_TOKEN }), 'rate')
    return { s, p }
  }
  function fail(e: unknown, chatId: string): never {
    if (e instanceof ChannelError) throw e
    if (e instanceof IlinkError) {
      if (e.code === STALE) {
        status('login', tFor(L(), '微信那边的登录过期了，点「扫码登录」重新扫一次。'))
        throw new ChannelError(tFor(L(), '微信那边的登录过期了，点「扫码登录」重新扫一次。'), 'auth')
      }
      if (e.code === REFUSED) {
        const p = peers()[chatId]
        if (p) savePeer(chatId, { ...p, used: PER_TOKEN })
        okStatus()
        throw new ChannelError(tFor(L(), '微信没让这条发出去：她这回说得太多了，或者离你上次发消息太久了。'), 'rate')
      }
      throw new ChannelError(tFor(L(), '微信的服务器暂时出错了，这条没发出去。'), 'other')
    }
    throw new ChannelError(tFor(L(), '连不上微信的服务器，这条没发出去。'), 'network')
  }
  async function sendItem(chatId: string, item: MessageItem): Promise<Sent> {
    const { s, p } = check(chatId)
    const clientId = newClientId()
    let r: { message_id?: string | number }
    try {
      r = await call(ctx, s, '/ilink/bot/sendmessage', {
        msg: { from_user_id: '', to_user_id: chatId, client_id: clientId, message_type: 2, message_state: 2, context_token: p.ct, item_list: [item] },
      })
    } catch (e) {
      fail(e, chatId)
    }
    const now = peers()[chatId] ?? p
    savePeer(chatId, { ...now, used: now.ct === p.ct ? now.used + 1 : now.used })
    okStatus()
    return { messageId: String(r.message_id ?? clientId) }
  }
  async function upload(chatId: string, s: Session, img: OutImage): Promise<{ param: string; key: Buffer; size: number }> {
    const key = newKey()
    const filekey = newFileKey()
    const enc = encrypt(img.data, key)
    let up: { upload_param?: string; upload_full_url?: string }
    try {
      up = await call(ctx, s, '/ilink/bot/getuploadurl', {
        filekey, media_type: 1, to_user_id: chatId, rawsize: img.data.length, rawfilemd5: md5(img.data), filesize: enc.length, no_need_thumb: true, aeskey: key.toString('hex'),
      })
    } catch (e) {
      fail(e, chatId)
    }
    const url = up.upload_full_url || (up.upload_param ? uploadUrl(cdnBase, up.upload_param, filekey) : '')
    if (!url) throw new ChannelError(tFor(L(), '微信不让传这张图片。'), 'other')
    for (let i = 1; i <= 3; i++) {
      try {
        const r = await ctx.http(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: enc, timeoutMs: 60_000 })
        const param = r.headers['x-encrypted-param']
        if (r.status === 200 && typeof param === 'string' && param) return { param, key, size: enc.length }
        if (r.status >= 400 && r.status < 500) break
      } catch (e) {
        if (i === 3) fail(e, chatId)
      }
    }
    throw new ChannelError(tFor(L(), '图片没传上去，这条没发出去。'), 'other')
  }

  const adapter: WechatAdapter = {
    caps: { buttons: false, typing: true, images: true, edit: false, maxText: 2000, proactive: true },
    async start() {
      stopped = false
      if (session()) startLoop()
      else status('login', tFor(L(), '还没登录：点「扫码登录」，用手机微信扫一下。'))
    },
    async stop() {
      stopped = true
      login?.abort()
      loop?.abort()
    },
    sendText(chatId: string, text: string, _o?: SendOpts) {
      return sendItem(chatId, { type: 1, text_item: { text } })
    },
    async sendImage(chatId: string, img: OutImage, o?: SendOpts & { caption?: string }) {
      if (o?.caption) await adapter.sendText(chatId, o.caption)
      const { s } = check(chatId)
      const up = await upload(chatId, s, img)
      return sendItem(chatId, {
        type: 2,
        image_item: { media: { encrypt_query_param: up.param, aes_key: Buffer.from(up.key.toString('hex')).toString('base64'), encrypt_type: 1 }, mid_size: up.size },
      })
    },
    async sendTyping(chatId: string) {
      const s = session()
      const p = peers()[chatId]
      if (!s || !p || ctx.now() - p.at >= WINDOW_MS) return
      try {
        let t = typing.get(chatId)
        if (!t || ctx.now() - t.at > 12 * 3600_000) {
          const r = await call<{ typing_ticket?: string }>(ctx, s, '/ilink/bot/getconfig', { ilink_user_id: chatId, context_token: p.ct }, 10_000)
          if (!r.typing_ticket) return
          typing.set(chatId, (t = { ticket: r.typing_ticket, at: ctx.now() }))
        }
        await call(ctx, s, '/ilink/bot/sendtyping', { ilink_user_id: chatId, typing_ticket: t.ticket, status: 1 }, 10_000, false)
      } catch {
        // "typing…" is decoration: never an error
      }
    },
    async startLogin() {
      login?.abort()
      const ac = new AbortController()
      login = ac
      const signal = AbortSignal.any([ac.signal, ctx.signal])
      pin = ''
      let first: { qrcode: string; image: string }
      try {
        first = await fetchQr(signal)
      } catch (e) {
        if (signal.aborted) return
        ctx.log('拿微信二维码失败', e instanceof IlinkError ? e.message : (e as { code?: string }).code ?? 'network')
        status('error', tFor(L(), '拿不到微信的二维码。看看网络，或者在「高级」里填代理，再点一次「扫码登录」。'))
        throw new ChannelError(tFor(L(), '拿不到微信的二维码。看看网络，或者在「高级」里填代理，再点一次「扫码登录」。'), 'network')
      }
      ctx.setQr({ image: first.image, state: 'wait', expiresAt: ctx.now() + o.loginMs })
      status('login', tFor(L(), '用手机微信扫这个二维码，然后在手机上点「确认」。'))
      void runLogin(first, signal).catch((e) => ctx.log('微信扫码登录出错', (e as Error).message))
    },
    async logout() {
      login?.abort()
      loop?.abort()
      const s = session()
      if (s) call(ctx, s, '/ilink/bot/msg/notifystop', {}, 1_500, false).catch(() => {})
      ctx.state.set('session', undefined)
      ctx.state.set('cursor', undefined)
      ctx.state.set('peers', undefined)
      typing = new Map()
      ctx.setQr(null)
      status('login', tFor(L(), '还没登录：点「扫码登录」，用手机微信扫一下。'))
    },
    canSendNow(chatId: string) {
      return !!session() && open(peers()[chatId])
    },
    submitLoginCode(code: string) {
      pin = String(code).replace(/\D/g, '').slice(0, 12)
    },
  }
  return adapter
}
