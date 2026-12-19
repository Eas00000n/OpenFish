// QQ through the official QQ bot API (q.qq.com): the pet is a bot in the owner's QQ message list.
// Receiving: the WebSocket gateway (https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html):
//   GET /gateway → {url}; Hello(op 10, heartbeat_interval) → Identify(op 2, token "QQBot <access_token>", intents, shard [0,1])
//   → READY {session_id, user}; heartbeat op 1 {d: last s} ← op 11; after a drop: Resume(op 6) → RESUMED, or op 9 → identify again.
// Sending: POST /v2/users/{openid}/messages; pictures are uploaded first (POST /v2/users/{openid}/files, file_data base64 ≤ 5 MB).
// When she may write is decided in window.ts (reply window, active messages, recall messages).
import type { ChannelAdapter, ChannelContext, ChannelState, InboundEvent, OutImage, SendOpts, Sent } from '../types.ts'
import { ChannelError } from '../types.ts'
import { tFor } from '../../i18n/index.ts'
import { createApi, ERR, is, isIpAllowlist, QQApiError } from './api.ts'
import { connectWs, WsError, type WsConn } from './ws.ts'
import { toMessage } from './inbound.ts'
import * as W from './window.ts'

/** GROUP_AND_C2C_EVENT (1 << 25): private messages, friend add/remove, the user's active-message switch, group @ messages, bot added to a group. */
export const INTENTS = 1 << 25
export const MAX_TEXT = 1500 // QQ has no published number; long texts fail with 40054007, so the manager splits earlier
const MAX_UPLOAD = 5 * 1024 * 1024 // file_data (binary upload) limit
// retries: 2 s, 5 s, 15 s … up to 5 min (tests shorten them with the same variables the other adapters read)
function backoff(): number[] {
  const base = Number(process.env.OPENFISH_CHANNEL_RETRY_MS) || 2000
  const max = Math.max(base, Number(process.env.OPENFISH_CHANNEL_RETRY_MAX_MS) || 300_000)
  return [1, 2.5, 7.5, 15, 30, 60, 150].map((k) => Math.min(max, Math.round(base * k)))
}

export function createQQAdapter(ctx: ChannelContext): ChannelAdapter {
  const appId = String(ctx.config.appId ?? '').trim()
  const secret = String(ctx.config.appSecret ?? '').trim()
  const api = createApi(ctx, appId, secret)
  const tl = (zh: string, vars?: Record<string, string | number>) => tFor(ctx.lang(), zh, vars)

  let stopped = false
  let fatal = false
  let conn: WsConn | null = null
  let sessionId = ''
  let seq: number | null = null
  let beat: ReturnType<typeof setInterval> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let acked = true
  let attempt = 0
  let botName: string | undefined
  let lastStatus = ''
  const seen: string[] = [] // message ids already passed on (QQ may push one twice)
  let queue: Promise<void> = Promise.resolve() // keeps the order of incoming messages while pictures download

  const peers: Record<string, W.PeerState> = { ...(ctx.state.get<Record<string, W.PeerState>>('peers') ?? {}) }
  const peer = (id: string): W.PeerState => peers[id] ?? {}
  const setPeer = (id: string, p: W.PeerState) => {
    peers[id] = p
    const ids = Object.keys(peers)
    if (ids.length > 50) { // strangers write too: keep the 50 most recent
      ids.sort((a, b) => (peers[b].lastUserAt ?? 0) - (peers[a].lastUserAt ?? 0))
      for (const x of ids.slice(50)) if (x !== id) delete peers[x]
    }
    ctx.state.set('peers', peers)
  }

  function status(state: ChannelState, text: string) {
    const key = state + '|' + text + '|' + (botName ?? '')
    if (key === lastStatus) return
    if (state !== lastStatus.split('|')[0]) ctx.log(`QQ: ${state}`)
    lastStatus = key
    ctx.setStatus(state, text, botName ? { name: botName } : undefined)
  }
  /** The ok line, with what QQ currently allows for writing first. */
  function okText(): string {
    // the person who wrote last is almost always the owner (strangers get one line and are ignored)
    const list = Object.entries(peers).filter(([k]) => !k.startsWith('group:')).map(([, v]) => v).sort((a, b) => (b.lastUserAt ?? 0) - (a.lastUserAt ?? 0)).slice(0, 1)
    if (list.some((p) => p.userOff)) return tl('已连上 QQ。你在机器人资料卡里关了「主动消息」，她只在你发消息以后回你')
    const now = ctx.now()
    if (list.some((p) => p.blockedUntil && p.blockedUntil > now && p.blockedWhy !== 'rate'))
      return tl('已连上 QQ。QQ 现在不让她先发消息：你给她发一条以后 1 小时内她都能回你')
    return tl('已连上 QQ')
  }
  const refreshOk = () => { if (lastStatus.startsWith('ok|')) status('ok', okText()) }

  // ---------- connection ----------
  function clearTimers() {
    if (beat) clearInterval(beat)
    if (retry) clearTimeout(retry)
    beat = retry = null
  }
  function scheduleRetry(ms?: number) {
    if (stopped || fatal) return
    const steps = backoff()
    const wait = ms ?? steps[Math.min(attempt, steps.length - 1)]
    attempt++
    retry = setTimeout(() => { retry = null; void connect() }, wait)
    retry.unref?.()
  }
  function stopFor(text: string) {
    fatal = true
    clearTimers()
    status('error', text)
  }

  function failed(e: unknown) {
    if (stopped) return
    if (is(e, ERR.badSecret)) return stopFor(tl('AppID 或 AppSecret 不对：回 QQ 开放平台再复制一遍（AppSecret 忘了可以在那里重新生成）'))
    if (is(e, ERR.badApp)) return stopFor(tl('QQ 说没有这个机器人：AppID 不对，或者机器人被封禁、删除了'))
    if (is(e, ERR.banned)) return stopFor(tl('这个机器人被 QQ 封禁或下架了，暂时不能用'))
    if (isIpAllowlist(e)) {
      status('error', tl('QQ 不让这台电脑调用机器人：到 QQ 开放平台「开发管理 → 开发设置 → IP 白名单」里加上这台电脑的公网 IP'))
      return scheduleRetry(backoff().at(-1)) // the owner has to change a setting first: try now and then
    }
    const proxyTrouble = e instanceof WsError ? e.code === 'proxy' : (e as { code?: string })?.code === 'proxy'
    status('error', proxyTrouble ? tl('连不上 QQ：代理地址连不通，检查一下「高级」里的代理') : tl('连不上 QQ，过一会儿会自己再试'))
    scheduleRetry()
  }

  async function connect() {
    if (stopped || fatal) return
    status('connecting', tl('正在连接 QQ…'))
    let c: WsConn
    try {
      await api.tokens.get()
      const gw = await api.call<{ url?: string }>('GET', '/gateway')
      if (!gw?.url) throw new QQApiError(200, 0, 'no gateway url')
      c = await connectWs(gw.url, { proxy: ctx.proxy(), signal: ctx.signal, timeoutMs: 15_000 })
    } catch (e) {
      return failed(e)
    }
    if (stopped) return c.close(1000)
    conn = c
    acked = true
    c.onMessage = (text) => void onFrame(c, text)
    c.onClose = (code) => onClose(c, code)
  }

  function send(c: WsConn, op: number, d: unknown) {
    if (c.open) c.send(JSON.stringify({ op, d }))
  }

  async function onFrame(c: WsConn, text: string) {
    let p: any
    try { p = JSON.parse(text) } catch { return }
    if (typeof p?.s === 'number') seq = p.s
    switch (p?.op) {
      case 10: {
        const every = Math.max(1_000, Number(p.d?.heartbeat_interval) || 45_000)
        if (beat) clearInterval(beat)
        beat = setInterval(() => {
          if (!acked) return c.close(4009) // no answer to the last heartbeat: the line is dead, resume on a new one
          acked = false
          send(c, 1, seq)
        }, every)
        beat.unref?.()
        let token: string
        try { token = await api.tokens.get() } catch (e) { c.close(4900); return failed(e) }
        if (sessionId && seq !== null) send(c, 6, { token: `QQBot ${token}`, session_id: sessionId, seq })
        else send(c, 2, { token: `QQBot ${token}`, intents: INTENTS, shard: [0, 1], properties: { $os: process.platform, $browser: 'openfish', $device: 'openfish' } })
        return
      }
      case 11: acked = true; return
      case 1: send(c, 1, seq); return
      case 7: c.close(4009); return // the server asks us to reconnect (and resume)
      case 9: // invalid session: start a new one
        sessionId = ''
        seq = null
        c.close(4006)
        return
      case 0: {
        if (p.t === 'READY') {
          sessionId = String(p.d?.session_id ?? '')
          botName = typeof p.d?.user?.username === 'string' && p.d.user.username ? p.d.user.username : botName
          attempt = 0
          status('ok', okText())
        } else if (p.t === 'RESUMED') {
          attempt = 0
          status('ok', okText())
        } else dispatch(String(p.t ?? ''), p.d)
        return
      }
    }
  }

  function onClose(c: WsConn, code: number) {
    if (conn === c) conn = null
    if (beat) clearInterval(beat)
    beat = null
    if (stopped) return
    if (code === 4914 || code === 4915) return stopFor(tl('这个机器人被 QQ 封禁或下架了，暂时不能用'))
    if (code === 4013 || code === 4014) return stopFor(tl('这个机器人还没有收私聊消息的权限：去 QQ 开放平台看看机器人的状态'))
    if (code === 4004) api.tokens.clear() // token refused: get a fresh one
    // 4006/4007/4010–4012 and the 4900s cannot be resumed; 4008/4009, 1006 and the rest can
    if ([4001, 4002, 4006, 4007, 4010, 4011, 4012].includes(code) || (code >= 4900 && code <= 4913)) {
      sessionId = ''
      seq = null
    }
    status('connecting', tl('正在连接 QQ…'))
    scheduleRetry(attempt === 0 ? Math.min(1_000, backoff()[0]) : undefined)
  }

  // ---------- incoming ----------
  function dispatch(t: string, d: any) {
    if (!d || typeof d !== 'object') return
    if (t === 'C2C_MESSAGE_CREATE' || t === 'GROUP_AT_MESSAGE_CREATE' || t === 'GROUP_MESSAGE_CREATE') {
      const id = typeof d.id === 'string' ? d.id : ''
      if (!id || seen.includes(id)) return
      seen.push(id)
      if (seen.length > 300) seen.splice(0, seen.length - 300)
      if (t === 'C2C_MESSAGE_CREATE') {
        const openid = String(d.author?.user_openid ?? d.author?.id ?? '')
        if (openid) {
          const was = peer(openid)
          setPeer(openid, W.noteInbound(was, id, ctx.now()))
        }
      } else if (t === 'GROUP_AT_MESSAGE_CREATE' || t === 'GROUP_MESSAGE_CREATE') {
        const gid = String(d.group_openid ?? d.group_id ?? '')
        if (gid) {
          const gk = 'group:' + gid
          setPeer(gk, W.noteInbound(peer(gk), id, ctx.now()))
        }
      }
      queue = queue.then(async () => {
        const ev = await toMessage(ctx, t, d)
        if (ev && !stopped) ctx.emit(ev)
      }).catch(() => {})
      return
    }
    if (t === 'GROUP_ADD_ROBOT') {
      const gid = String(d.group_openid ?? '')
      if (gid) ctx.emit({ type: 'group_added', chat: { id: 'group:' + gid, type: 'group', title: tl('一个 QQ 群') }, ...(d.op_member_openid ? { by: { id: String(d.op_member_openid) } } : {}) } as InboundEvent)
      return
    }
    if (t === 'C2C_MSG_REJECT' || t === 'C2C_MSG_RECEIVE') {
      const openid = String(d.openid ?? d.user_openid ?? '')
      if (!openid) return
      // switched back on: also forget an earlier refusal, the user just said she may write first
      setPeer(openid, t === 'C2C_MSG_REJECT' ? { ...peer(openid), userOff: true } : { ...W.activeWorked(peer(openid)), userOff: false })
      refreshOk()
    }
  }

  // ---------- outgoing ----------
  const isGroup = (chatId: string) => chatId.startsWith('group:')
  const path = (chatId: string, what: 'messages' | 'files') =>
    isGroup(chatId)
      ? `/v2/groups/${encodeURIComponent(chatId.slice(6))}/${what}`
      : `/v2/users/${encodeURIComponent(chatId)}/${what}`

  function plain(e: unknown): ChannelError {
    if (e instanceof ChannelError) return e
    if (is(e, ERR.tooBig)) return new ChannelError(tl('图片太大，QQ 发不了'), 'too_big')
    if (is(e, ERR.badFormat)) return new ChannelError(tl('QQ 没让这条发出去（太长、格式不对或者内容不合规）'), 'other')
    if (is(e, ERR.activeRate)) return new ChannelError(tl('QQ 说发得太频繁了，过一会儿再发'), 'rate', 10 * 60_000)
    if (is(e, ERR.badSecret) || is(e, ERR.badApp)) return new ChannelError(tl('AppID 或 AppSecret 不对：回 QQ 开放平台再复制一遍（AppSecret 忘了可以在那里重新生成）'), 'auth')
    if (e instanceof QQApiError) return new ChannelError(tl('QQ 没让这条发出去（错误 {code}）', { code: e.code || e.status }), 'other')
    return new ChannelError(tl('连不上 QQ，过一会儿会自己再试'), 'network')
  }
  function notNow(why: 'user_off' | 'blocked' | 'no_contact'): ChannelError {
    return new ChannelError(why === 'user_off'
      ? tl('你在机器人资料卡里关了「主动消息」，她只能等你先发消息')
      : tl('QQ 现在不让她先发消息，等你下次给她发消息再说'), 'blocked')
  }

  /** Sends one message by the route QQ allows now, falling back reply → active → recall as QQ answers. */
  async function deliver(chatId: string, body: Record<string, unknown>): Promise<Sent> {
    for (let tries = 0; tries < 5; tries++) {
      const now = ctx.now()
      const p = peer(chatId)
      const r = W.route(p, now)
      if (r.kind === 'none' || (isGroup(chatId) && r.kind === 'wakeup')) throw notNow(r.kind === 'none' ? r.why : 'blocked')
      const b: Record<string, unknown> = { ...body }
      if (r.kind === 'reply') {
        b.msg_id = r.msgId
        b.msg_seq = r.seq
        setPeer(chatId, W.spendReply(p))
      } else if (r.kind === 'wakeup') b.is_wakeup = true
      try {
        const res = await api.call<{ id?: string }>('POST', path(chatId, 'messages'), b)
        if (r.kind === 'active') { setPeer(chatId, W.activeWorked(peer(chatId))); refreshOk() }
        if (r.kind === 'wakeup') setPeer(chatId, W.spendWake(peer(chatId), r.period))
        return { messageId: String(res?.id ?? '') }
      } catch (e) {
        if (stopped) throw plain(e)
        if (r.kind === 'reply' && is(e, ERR.replyExpired)) { setPeer(chatId, W.closeReply(peer(chatId))); continue }
        if (is(e, ERR.userRefused)) {
          setPeer(chatId, W.blockActive(peer(chatId), 'refused', ctx.now()))
          refreshOk()
          throw notNow('blocked')
        }
        if (r.kind === 'active' && is(e, ERR.activeRate)) {
          setPeer(chatId, W.blockActive(peer(chatId), 'rate', ctx.now()))
          throw plain(e)
        }
        if (r.kind === 'active' && is(e, ERR.activeNoPerm)) {
          setPeer(chatId, W.blockActive(peer(chatId), 'permission', ctx.now()))
          refreshOk()
          continue // a recall message may still be allowed
        }
        if (r.kind === 'wakeup' && (is(e, ERR.wakeUsed) || is(e, ERR.activeNoPerm) || is(e, ERR.activeRate))) {
          setPeer(chatId, W.spendWake(peer(chatId), r.period))
          continue
        }
        throw plain(e)
      }
    }
    throw notNow('blocked')
  }

  const adapter: ChannelAdapter = {
    caps: { buttons: false, typing: true, images: true, edit: false, maxText: MAX_TEXT, proactive: true },

    async start() {
      stopped = false
      fatal = false
      if (!appId || !secret) {
        status('error', tl('先填好 AppID 和 AppSecret'))
        return
      }
      void connect()
    },

    async stop() {
      stopped = true
      clearTimers()
      const c = conn
      conn = null
      if (c) c.close(1000)
    },

    async sendText(chatId: string, text: string, _o?: SendOpts): Promise<Sent> {
      const content = text.trim()
      if (!content) return { messageId: '' }
      return deliver(chatId, { msg_type: 0, content })
    },

    async sendImage(chatId: string, img: OutImage, o?: SendOpts & { caption?: string }): Promise<Sent> {
      const pre = W.route(peer(chatId), ctx.now())
      if (pre.kind === 'none') throw notNow(pre.why) // don't upload what cannot be sent
      if (img.data.length > MAX_UPLOAD) throw new ChannelError(tl('图片太大，QQ 发不了'), 'too_big')
      let info: { file_info?: string }
      try {
        info = await api.call('POST', path(chatId, 'files'), { file_type: 1, file_name: img.name || 'image.png', file_data: img.data.toString('base64'), srv_send_msg: false }, { timeoutMs: 60_000 })
      } catch (e) {
        throw plain(e)
      }
      if (!info?.file_info) throw new ChannelError(tl('QQ 没让这条发出去（错误 {code}）', { code: 'file_info' }), 'other')
      const sent = await deliver(chatId, { msg_type: 7, media: { file_info: info.file_info }, ...(o?.caption?.trim() ? { content: o.caption.trim() } : {}) })
      return sent
    },

    async sendTyping(chatId: string) {
      // QQ group API does not support msg_type: 6 input_notify
      if (isGroup(chatId)) return
      // "typing…" (msg_type 6) only exists as a reply; it takes one of the four replies, so only once per message of the user
      const p = peer(chatId)
      if (!W.replyOpen(p, ctx.now()) || (p.used ?? 0) > 0) return
      const r = W.route(p, ctx.now())
      if (r.kind !== 'reply') return
      setPeer(chatId, W.spendReply(p))
      try {
        await api.call('POST', path(chatId, 'messages'), { msg_type: 6, input_notify: { input_type: 1, input_second: 30 }, msg_id: r.msgId, msg_seq: r.seq })
      } catch (e) {
        if (is(e, ERR.replyExpired)) setPeer(chatId, W.closeReply(peer(chatId)))
      }
    },

    canSendNow(chatId: string) {
      return W.canSend(peer(chatId), ctx.now())
    },
  }
  return adapter
}
