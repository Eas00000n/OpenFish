// Mock of /api/channels (SPEC4 §10): the real setup descriptions of every installed adapter (src/channels/<kind>/),
// with made-up states. MOCK_CHANNELS=empty: nothing set up. Default 'demo': Telegram connected and paired, QQ can't connect,
// WeChat not set up. Saving connects after 0.8 s; a pairing code is "used" by the owner after 5 s; a QR login is
// scanned after 4 s and done after 7 s; WeChat then asks for the digits on the phone (any 6 digits but 000000; MOCK_CHANNEL_CODE=0: no digits). Test hook: POST /api/mock/channels {kind, pet?, state?, text?, owner?: null, groups?}.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChannelInfo, ChannelKind, WireEvent } from '../../src/types.ts'
import type { ChannelDefinition } from '../../src/channels/types.ts'

interface Ctx { json(res: ServerResponse, d: unknown, code?: number): void; fail(res: ServerResponse, code: number, e: string): void; read(): Promise<any>; emit(e: WireEvent): void; petIds(): string[] }
type St = Omit<ChannelInfo, 'setup' | 'configured'> & { secret: Record<string, string> }

let defs: ChannelDefinition[] | null = null
const states = new Map<string, St>() // `${pet}:${kind}`
const timers: ReturnType<typeof setTimeout>[] = []
const later = (ms: number, f: () => void) => { const t = setTimeout(f, ms); t.unref?.(); timers.push(t) }
const mask = (k: string) => (k.length <= 8 ? '••••' : `${k.slice(0, 3)}••••${k.slice(-4)}`)
const BOT: Record<ChannelKind, string> = { telegram: '@xiaolan_bot', qq: 'QQ 机器人', wechat: '' }

async function load(): Promise<ChannelDefinition[]> {
  if (defs) return defs
  const { loadDefinitions } = await import('../../src/channels/registry.ts')
  defs = (await loadDefinitions(() => {})).defs
  return defs
}

function blank(): St {
  return { kind: 'telegram', enabled: true, config: {}, secret: {}, state: 'off', text: '', qr: null, owner: null, pairing: null, proactive: true, groups: [] }
}
function seed(pet: string, kind: ChannelKind, tl: (s: string, v?: Record<string, string>) => string): St {
  const s = { ...blank(), kind }
  if ((process.env.MOCK_CHANNELS ?? 'demo') !== 'demo' || pet !== 'main') return { ...s, text: tl('还没设置') }
  if (kind === 'telegram') {
    return { ...s, secret: { token: '123456789:AAFakeTokenOnlyForTheMockxxxxxxxxx' }, state: 'ok', text: tl('已连接'), botName: BOT.telegram,
      owner: { id: '4242', name: '阿明', since: Date.now() - 3 * 86400_000 }, groups: [{ id: '-1001', title: '鱼塘', at: Date.now() - 3600_000 }] }
  }
  if (kind === 'qq') return { ...s, secret: { secret: 'mock-qq-secret-0000' }, config: { appId: '102000000' }, state: 'error', text: tl('连不上 QQ，等一下会自己再试') }
  return { ...s, text: tl('还没设置') }
}

export async function channelsHandle(req: IncomingMessage, res: ServerResponse, url: URL, ctx: Ctx): Promise<boolean> {
  const p = url.pathname
  if (!p.startsWith('/api/channels') && p !== '/api/mock/channels') return false
  const { tFor, resolveLang, getLang } = await import('../../src/i18n/index.ts')
  const lang = url.searchParams.get('lang') ? resolveLang(url.searchParams.get('lang')!) : getLang()
  const tl = (s: string, v?: Record<string, string>) => tFor(lang, s, v)
  const all = await load()
  const pet = url.searchParams.get('pet') || 'main'
  const get = (kind: ChannelKind): St => {
    const k = `${pet}:${kind}`
    if (!states.has(k)) states.set(k, seed(pet, kind, tl))
    return states.get(k)!
  }
  const def = (kind: string) => all.find(d => d.kind === kind)
  const info = (d: ChannelDefinition): ChannelInfo => {
    const s = get(d.kind)
    const setup = d.describe(lang)
    const config: Record<string, string | boolean> = { ...s.config }
    for (const [k, v] of Object.entries(s.secret)) config[k] = mask(v)
    const configured = setup.fields.every(f => !f.required || !!config[f.key])
    const { secret: _s, ...rest } = s
    void _s
    const pairing = s.pairing && s.pairing.expiresAt > Date.now() ? s.pairing : null
    return { ...rest, setup, configured, config, pairing, ...(setup.unavailable ? { state: 'unavailable' as const, text: setup.unavailable } : {}) }
  }
  const push = (d: ChannelDefinition) => ctx.emit({ type: 'channel', channel: info(d), petId: pet } as WireEvent)

  if (p === '/api/mock/channels' && req.method === 'POST') {
    const b = await ctx.read()
    if (b.reset) states.clear()
    const d = def(b.kind)
    if (!d) { ctx.fail(res, 404, 'no such kind'); return true }
    const s = states.get(`${b.pet || 'main'}:${d.kind}`) ?? get(d.kind)
    if (b.state) s.state = b.state
    if (typeof b.text === 'string') s.text = b.text
    if (b.owner === null) s.owner = null
    if (Array.isArray(b.groups)) s.groups = b.groups
    push(d)
    ctx.json(res, info(d))
    return true
  }
  const seg = p.split('/').filter(Boolean).slice(2) // after api/channels
  const m = req.method ?? 'GET'
  if (!seg.length) {
    if (m !== 'GET') return false
    ctx.json(res, all.map(info))
    return true
  }
  const d = def(seg[0])
  if (!d) { ctx.fail(res, 404, tl('没有这个聊天软件')); return true }
  const s = get(d.kind)
  const sub = seg[1]
  if (!sub && m === 'GET') { ctx.json(res, info(d)); return true }
  if (!sub && m === 'PUT') {
    const b = await ctx.read()
    const setup = d.describe(lang)
    if (b.config) {
      const merged: Record<string, string | boolean> = { ...s.config, ...s.secret }
      for (const f of setup.fields) {
        if (!(f.key in b.config)) continue
        const v = b.config[f.key]
        if (f.kind === 'secret') { if (typeof v === 'string' && v.trim() && !v.includes('•')) merged[f.key] = v.trim() }
        else merged[f.key] = typeof v === 'string' ? v.trim() : !!v
      }
      const bad = d.validate?.(merged, lang)
      if (bad) { ctx.fail(res, 400, bad); return true }
      for (const f of setup.fields) {
        if (merged[f.key] === undefined) continue
        if (f.kind === 'secret') s.secret[f.key] = String(merged[f.key])
        else s.config[f.key] = merged[f.key]
      }
      s.state = 'connecting'
      s.text = tl('正在连接……')
      later(800, () => {
        s.state = setup.login === 'qr' && !s.botName ? 'login' : 'ok'
        s.text = s.state === 'ok' ? tl('已连接') : ''
        if (s.state === 'ok') s.botName = BOT[d.kind] || undefined
        push(d)
      })
    }
    if (typeof b.enabled === 'boolean') {
      s.enabled = b.enabled
      if (!b.enabled) { s.state = 'off'; s.text = tl('已关掉') } else if (!b.config) { s.state = 'ok'; s.text = tl('已连接') }
    }
    if (typeof b.proactive === 'boolean') s.proactive = b.proactive
    push(d)
    ctx.json(res, info(d))
    return true
  }
  if (!sub && m === 'DELETE') {
    states.set(`${pet}:${d.kind}`, { ...blank(), kind: d.kind, text: tl('还没设置') })
    push(d)
    ctx.json(res, info(d))
    return true
  }
  if (sub === 'pair' && m === 'POST') {
    if (!info(d).configured) { ctx.fail(res, 400, tl('先把上面的设置填好、连上，再配对。')); return true }
    const code = String(100000 + Math.floor(Math.random() * 900000))
    s.pairing = { code, expiresAt: Date.now() + 10 * 60_000, ...(d.pairLink && s.botName ? { link: d.pairLink(s.botName, code) ?? undefined } : {}) }
    later(5000, () => {
      if (s.pairing?.code !== code) return
      s.pairing = null
      s.owner = { id: '4242', name: '阿明', since: Date.now() }
      push(d)
    })
    push(d)
    ctx.json(res, info(d))
    return true
  }
  if (sub === 'pair' && m === 'DELETE') { s.pairing = null; push(d); ctx.json(res, info(d)); return true }
  if (sub === 'owner' && m === 'DELETE') { s.owner = null; push(d); ctx.json(res, info(d)); return true }
  if (sub === 'login' && m === 'POST') {
    const body = await ctx.read().catch(() => ({}))
    // the digits the phone showed (WeChat asks for them after the scan): any 6 digits but 000000 are right
    if (typeof body?.code === 'string' && s.qr?.askCode) {
      const ok = /^\d{6}$/.test(body.code.trim()) && body.code.trim() !== '000000'
      if (ok) {
        s.qr = { ...s.qr, askCode: false, state: 'scanned' }
        s.text = ''
        later(1500, () => { if (s.qr) { s.qr = null; s.state = 'ok'; s.text = tl('已连接'); s.botName = BOT[d.kind] || undefined; push(d) } })
      } else s.text = tl('数字不对，再看一眼手机上的数字，填一次。')
      push(d)
      ctx.json(res, info(d))
      return true
    }
    const qrcode = (await import('qrcode-generator')).default
    const q = qrcode(0, 'M')
    q.addData('https://example.invalid/openfish-mock-login')
    q.make()
    s.qr = { image: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(q.createSvgTag({ cellSize: 4, margin: 2, scalable: true })), state: 'wait', expiresAt: Date.now() + 120_000 }
    s.state = 'login'
    s.text = tl('用手机扫这个码登录')
    const ask = d.kind === 'wechat' && process.env.MOCK_CHANNEL_CODE !== '0' // WeChat: after the scan the phone shows digits to type in here
    later(4000, () => {
      if (!s.qr) return
      s.qr = { ...s.qr, state: 'scanned', ...(ask ? { askCode: true } : {}) }
      if (ask) s.text = tl('手机微信上出现了几位数字，把它填进来。')
      push(d)
    })
    if (!ask) later(7000, () => { if (s.qr) { s.qr = null; s.state = 'ok'; s.text = tl('已连接'); s.botName = BOT[d.kind] || undefined; push(d) } })
    push(d)
    ctx.json(res, info(d))
    return true
  }
  if (sub === 'logout' && m === 'POST') { s.qr = null; s.state = 'login'; s.text = ''; push(d); ctx.json(res, info(d)); return true }
  return false
}
