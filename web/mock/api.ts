// Dev-only stand-in for the real server (same HTTP API), so the web can be built and tried without core.
// MOCK_FRESH=1 starts at the key/onboarding screens; otherwise she is already hatched and has some history.
import type { Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {
  AppEvent, Approval, ArchiveHit, ChatMessage, Config, ContextStats, LifeEvent, MemoryItem, OnboardingQuestion, PetProfile, PetStatus, ToolRun,
} from '../../src/types.ts'

const fresh = process.env.MOCK_FRESH === '1'
const now = () => Date.now()
let n = 0
const id = (p: string) => p + (++n).toString(36) + Math.random().toString(36).slice(2, 6)

const config: Config = {
  provider: { baseUrl: 'https://api.deepseek.com', apiKey: fresh ? '' : 'sk-****abcd', model: 'deepseek-chat', utilityModel: 'deepseek-chat', vision: false },
  context: { maxTokens: 256_000, reserveTokens: 24_000, keepRecentTokens: 32_000 },
  human: { typingSpeed: 8, debounceMs: 2500, proactive: 'normal', respectSleep: true },
  tools: { workspace: '~/OpenFish 工作区', approval: 'ask', disabled: [], searchProvider: 'duckduckgo', searchKey: '' },
  ui: { fontScale: 1, sound: false, notifications: false },
  server: { port: 5210, lan: true },
  onboarded: !fresh,
}
let profile: PetProfile | null = fresh ? null : { name: '大肥鱼', species: 'dafeifish', avatar: process.env.MOCK_AVATAR ?? '/art/avatar.webp', tagline: '有点懒、爱吃饭的鲸鱼女孩', userName: '你', bornAt: now() - 6 * 86400_000 }
let persona = '你是大肥鱼，一只有点懒、爱吃大白饭的鲸鱼女孩。\n说话像真人在手机上聊天：短句，口语，偶尔吐槽。\n不知道的事就说不知道。'

const SCENES: [string, string][] = [['eat', '捧着一大碗白饭在吃'], ['anime', '窝在沙发上看《孤独摇滚！》'], ['game_tv', '拿着手柄玩《动物餐厅》'], ['window', '坐在窗边发呆'], ['phone', '躺着刷手机'], ['cook', '在厨房研究一道新菜']]
let si = 0
const status: PetStatus = { activity: 'eat', text: SCENES[0][1], mood: '挺开心', moodEmoji: '', energy: 72, hunger: 35, affection: 64, asleep: false, since: now() - 20 * 60_000 }
const today: LifeEvent[] = [
  { ts: now() - 9 * 3600_000, text: '赖床到十点才起', activity: 'wake' },
  { ts: now() - 7 * 3600_000, text: '给阳台的植物浇水，发现冒了新芽', activity: 'plant' },
  { ts: now() - 4 * 3600_000, text: '玩《动物餐厅》终于过了卡了好几天的那关', activity: 'game_tv' },
  { ts: now() - 20 * 60_000, text: SCENES[0][1], activity: 'eat' },
]

const messages: ChatMessage[] = []
if (!fresh) {
  const lines: [ChatMessage['role'], string, string?][] = [
    ['user', '在干嘛'], ['pet', '在吃饭'], ['pet', '今天的饭煮得有点软，不过还行'],
    ['user', '帮我看看这段代码哪里错了\n```js\nconst a = [1,2,3]\na.map(x => x * 2\n```'],
    ['pet', '括号少了一个，map 那行最后要补一个 `)`'], ['pet', '你写代码是不是又熬夜了', 'peek'],
    ['user', '没有啦，明天考试'], ['pet', '那你快去复习'], ['pet', '考完了跟我说考得怎么样，https://example.com 这个网站的题可以刷一刷'],
  ]
  let t = now() - 3 * 86400_000
  for (let k = 0; k < 70; k++) {
    const [role, text, sticker] = lines[k % lines.length]
    t += k % 9 === 0 ? 5 * 3600_000 : 50_000
    messages.push({ id: id('m'), role, text: k < 60 ? `${text}` : text, images: [], sticker, ts: Math.min(t, now() - 5 * 60_000), turnId: 't' + Math.floor(k / 3) })
  }
}

const memories: MemoryItem[] = fresh ? [] : [
  ['profile', '你明天有考试，最近在复习', 8, true], ['preference', '你喜欢喝冰美式，不加糖', 6, false], ['profile', '你的生日是 3 月 14 日', 9, true],
  ['relationship', '你说过会带她去看海', 7, false], ['promise', '答应了考完试告诉她考得怎么样', 7, false], ['event', '上周你们一起看完了《孤独摇滚！》', 5, false],
  ['self', '她最近迷上了海苔', 4, false], ['skill', '学会了帮你查明天的天气', 3, false],
].map(([kind, text, importance, pinned]) => ({
  id: id('mem'), kind: kind as MemoryItem['kind'], text: text as string, importance: importance as number, confidence: .9,
  createdAt: now() - 86400_000, updatedAt: now() - 3600_000 * (importance as number), pinned: pinned as boolean, source: [],
}))

if (memories.length) {
  const coffee = memories.find(m => m.text.includes('冰美式'))!
  memories.push({ ...coffee, id: id('mem'), text: '你喜欢喝热拿铁', updatedAt: now() - 20 * 86400_000, supersededBy: coffee.id, pinned: false })
}

const ctx = (): ContextStats => {
  const parts = { persona: 3200, tools: 5400, misc: 9800, messages: 41000 + messages.length * 60, reserve: 24000 }
  return { max: 256_000, used: Object.values(parts).reduce((a, b) => a + b, 0) - parts.reserve, segment: 3, parts, cacheHitRate: .93, tokensTotal: 1_482_000, compactions: 2 }
}
let compactions = 2
const approvals: Approval[] = []
const files = new Map<string, { mime: string; bytes: Buffer }>()
const clients = new Set<ServerResponse>()
let paired = false
const timers: ReturnType<typeof setTimeout>[] = []

function emit(e: AppEvent) { for (const c of clients) c.write(`data: ${JSON.stringify(e)}\n\n`) }
const later = (ms: number, f: () => void) => { timers.push(setTimeout(f, ms)) }
function petSay(text: string, sticker?: string, proactive?: boolean) {
  const m: ChatMessage = { id: id('m'), role: 'pet', text, images: [], sticker, ts: now(), turnId: id('t'), proactive }
  messages.push(m); emit({ type: 'message', message: m })
}

function reply(user: ChatMessage) {
  const t = user.text
  let at = 900
  const step = (ms: number, f: () => void) => { at += ms; later(at, f) }
  step(0, () => emit({ type: 'typing', active: true }))
  if (/搜|查|天气/.test(t)) {
    const run: ToolRun = { id: id('tool'), turnId: user.turnId, name: 'web_search', label: `搜网页：${t.slice(0, 16)}`, args: { query: t }, state: 'running', startedAt: now() + at }
    step(200, () => { run.startedAt = now(); emit({ type: 'tool', run: { ...run } }); status.busyWith = '在搜网页'; emit({ type: 'status', status }) })
    step(2600, () => { emit({ type: 'tool', run: { ...run, state: 'ok', endedAt: now(), summary: '找到 5 条结果' } }); delete status.busyWith; emit({ type: 'status', status }) })
  }
  if (/写|文件|保存/.test(t)) {
    const a: Approval = { id: id('ap'), turnId: user.turnId, tool: 'write_file', title: '在工作文件夹里新建一个文件', detail: '文件：~/OpenFish 工作区/购物清单.txt\n内容：\n- 鸡蛋\n- 海苔\n- 草莓牛奶', risk: 'write' }
    step(600, () => { emit({ type: 'typing', active: false }); approvals.push(a); emit({ type: 'approval', approval: a }) })
    return
  }
  if (user.images.length) { step(1400, () => petSay('这张图我看了')); step(1200, () => petSay('拍得挺好的，光线很舒服')) }
  else if (user.sticker) step(1200, () => petSay('', 'giggle'))
  else {
    const opts = [['哈哈哈哈', '你怎么想到的'], ['嗯嗯', '然后呢'], ['欸这个我不太懂', '你给我讲讲？'], ['等下', '我饭还没吃完']]
    const pick = opts[messages.length % opts.length]
    for (const s of pick) step(900 + s.length * 120, () => petSay(s))
    if (messages.length % 3 === 0) step(800, () => petSay('', 'smug'))
  }
  step(300, () => emit({ type: 'typing', active: false }))
}

async function body(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks)
}
const json = (res: ServerResponse, data: unknown, code = 200) => {
  res.statusCode = code; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(data))
}
const fail = (res: ServerResponse, code: number, error: string) => json(res, { error }, code)
const mask = (k: string) => k ? 'sk-****' + k.slice(-4) : ''

async function questions(): Promise<OnboardingQuestion[]> {
  try { return (await import('../../src/life/questions.ts')).questions() } catch {
    return [
      { id: 'userName', title: '她该怎么叫你？', type: 'text', placeholder: '比如：小明', optional: true, default: '' },
      { id: 'food', title: '她最喜欢吃什么？', type: 'text', optional: true, placeholder: '大白饭' },
    ]
  }
}

function merge(a: any, b: any) { for (const k of Object.keys(b)) { if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k])) merge(a[k], b[k]); else a[k] = b[k] } }

async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url!, 'http://x')
  const p = url.pathname, m = req.method
  if (process.env.MOCK_PAIR === '1' && !paired && p.startsWith('/api/') && p !== '/api/pair') { fail(res, 401, '这台设备还没配对'); return true }
  if (p.startsWith('/files/')) {
    const f = files.get(p.slice(7))
    if (!f) { res.statusCode = 404; res.end(); return true }
    res.setHeader('content-type', f.mime); res.end(f.bytes); return true
  }
  if (!p.startsWith('/api/')) return false
  const read = async () => JSON.parse((await body(req)).toString() || '{}')

  if (p === '/api/boot') return json(res, {
    onboarded: config.onboarded, hasKey: !!config.provider.apiKey, profile, status: profile ? status : null,
    config: { ...config, provider: { ...config.provider, apiKey: mask(config.provider.apiKey) } }, context: ctx(), approvals, local: process.env.MOCK_PAIR !== '1',
  }), true
  if (p === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    res.write(': hi\n\n'); clients.add(res)
    const hb = setInterval(() => res.write(': ping\n\n'), 15000)
    req.on('close', () => { clearInterval(hb); clients.delete(res) })
    return true
  }
  if (p === '/api/messages' && m === 'GET') {
    const before = Number(url.searchParams.get('before')) || Infinity, limit = Number(url.searchParams.get('limit')) || 50
    return json(res, messages.filter(x => x.ts < before).slice(-limit)), true
  }
  if (p === '/api/messages' && m === 'POST') {
    const b = await read()
    if (String(b.text).includes('失败')) return fail(res, 500, '她那边出了点问题，消息没收到'), true
    const msg: ChatMessage = { id: id('m'), role: 'user', text: b.text ?? '', images: (b.images ?? []).map((i: string) => ({ id: i, url: '/files/' + i })), sticker: b.sticker, ts: now(), turnId: id('t'), clientId: b.clientId }
    messages.push(msg); emit({ type: 'message', message: msg }); reply(msg)
    return json(res, msg), true
  }
  if (p === '/api/uploads') {
    const bytes = await body(req), fid = id('f')
    files.set(fid, { mime: String(req.headers['content-type'] || 'image/jpeg'), bytes })
    return json(res, { id: fid, url: '/files/' + fid }), true
  }
  if (p === '/api/typing' || p === '/api/stop') {
    if (p === '/api/stop') { for (const t of timers.splice(0)) clearTimeout(t); emit({ type: 'typing', active: false }) }
    return json(res, { ok: true }), true
  }
  if (p === '/api/settings' && m === 'GET') return json(res, { ...config, provider: { ...config.provider, apiKey: mask(config.provider.apiKey) } }), true
  if (p === '/api/settings' && m === 'PATCH') {
    const b = await read()
    if (b.provider?.apiKey === '' || String(b.provider?.apiKey ?? '').includes('****')) delete b.provider.apiKey
    if (b.tools?.searchKey === '') delete b.tools.searchKey
    merge(config, b)
    return json(res, { ...config, provider: { ...config.provider, apiKey: mask(config.provider.apiKey) }, tools: { ...config.tools, searchKey: mask(config.tools.searchKey) } }), true
  }
  if (p === '/api/settings/test-key') {
    const b = await read()
    await new Promise(r => setTimeout(r, 700))
    const k = b.apiKey || config.provider.apiKey
    return json(res, k.startsWith('sk-') ? { ok: true, message: '能用！模型回话了' } : { ok: false, message: 'key 不对：应该是 sk- 开头的一串' }), true
  }
  if (p === '/api/onboarding' && m === 'GET') return json(res, await questions()), true
  if (p === '/api/onboarding' && m === 'POST') {
    const { answers } = await read()
    await new Promise(r => setTimeout(r, 1200))
    profile = { name: answers.name || '大肥鱼', species: answers.species || 'dafeifish', avatar: !answers.species || answers.species === 'dafeifish' ? '/art/avatar.webp' : '🐱', tagline: '有点懒、爱吃饭的鲸鱼女孩', userName: answers.userName || '你', bornAt: now() }
    config.onboarded = true
    return json(res, { profile, intro: `……这里是哪里？\n你就是${profile.userName === '你' ? '那个一直在外面说话的人' : profile.userName}吧。我是${profile.name}，以后请多关照。先说好，我有点懒。` }), true
  }
  if (p === '/api/persona') {
    if (m === 'PUT') { persona = (await read()).text; return json(res, { ok: true }), true }
    return json(res, { text: persona }), true
  }
  if (p === '/api/memory' && m === 'GET') {
    const q = url.searchParams.get('q') ?? ''
    return json(res, memories.filter(x => !q || x.text.includes(q))), true
  }
  if (p === '/api/memory' && m === 'POST') {
    const b = await read()
    const item: MemoryItem = { id: id('mem'), kind: b.kind, text: b.text, importance: b.importance ?? 5, confidence: 1, createdAt: now(), updatedAt: now(), pinned: !!b.pinned, source: [] }
    memories.unshift(item); emit({ type: 'memory', op: 'add', memory: item })
    return json(res, item), true
  }
  if (p.startsWith('/api/memory/')) {
    const mid = decodeURIComponent(p.slice(12)), i = memories.findIndex(x => x.id === mid)
    if (i < 0) return fail(res, 404, '这条记忆已经不在了'), true
    if (m === 'DELETE') { const [gone] = memories.splice(i, 1); emit({ type: 'memory', op: 'remove', memory: gone }); return json(res, { ok: true }), true }
    Object.assign(memories[i], await read(), { updatedAt: now() })
    return json(res, memories[i]), true
  }
  if (p === '/api/archive') {
    const q = url.searchParams.get('q') ?? ''
    const hits: ArchiveHit[] = messages.filter(x => q && x.text.includes(q)).slice(-30).reverse().map((x, i) => ({ seq: i, ts: x.ts, role: x.role, text: x.text, context: '' }))
    return json(res, hits), true
  }
  if (p === '/api/context' && m === 'GET') return json(res, ctx()), true
  if (p === '/api/context/compact') {
    emit({ type: 'compaction', phase: 'start' })
    later(2500, () => { compactions++; emit({ type: 'compaction', phase: 'done' }); emit({ type: 'context', context: { ...ctx(), compactions } }) })
    return json(res, { ok: true }), true
  }
  if (p === '/api/status') return json(res, status), true
  if (p === '/api/life/today') return json(res, today), true
  if (p.startsWith('/api/approvals/')) {
    const aid = decodeURIComponent(p.slice(15)), { decision } = await read()
    const i = approvals.findIndex(a => a.id === aid)
    if (i < 0) return fail(res, 404, '这个请求已经过期了'), true
    const [a] = approvals.splice(i, 1)
    emit({ type: 'approval_done', id: aid, decision })
    const run: ToolRun = { id: id('tool'), turnId: a.turnId, name: a.tool, label: '写文件：购物清单.txt', args: { path: '购物清单.txt' }, state: decision === 'allow' ? 'running' : 'denied', startedAt: now() }
    emit({ type: 'tool', run })
    if (decision === 'allow') later(1200, () => { emit({ type: 'tool', run: { ...run, state: 'ok', endedAt: now(), summary: '写好了，3 行' } }); petSay('写好了，放在工作文件夹里') })
    else later(800, () => petSay('好吧，那我不动了'))
    return json(res, { ok: true }), true
  }
  if (p === '/api/pair' && m === 'GET') {
    const cells = Array.from({ length: 21 * 21 }, (_, i) => (i * 7919 % 13) < 6 ? `<rect x="${i % 21}" y="${Math.floor(i / 21)}" width="1" height="1"/>` : '').join('')
    return json(res, { url: 'http://192.168.1.23:5210', pin: '482916', svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21" shape-rendering="crispEdges">${cells}</svg>` }), true
  }
  if (p === '/api/pair' && m === 'POST') {
    const { pin } = await read()
    if (pin !== '482916') return fail(res, 403, '配对码不对，再看一眼电脑上的数字'), true
    paired = true; res.setHeader('set-cookie', 'of_pair=1; Path=/; HttpOnly; SameSite=Lax'); return json(res, { ok: true }), true
  }
  return fail(res, 404, '没有这个接口'), true
}

export function mockApi(): Plugin {
  return {
    name: 'openfish-mock-api',
    apply: 'serve',
    configureServer(server) {
      // her day moves on, and now and then she speaks first
      setInterval(() => {
        si = (si + 1) % SCENES.length
        Object.assign(status, { activity: SCENES[si][0], text: SCENES[si][1], since: now(), energy: Math.max(10, status.energy - 3), hunger: Math.min(95, status.hunger + 4) })
        today.push({ ts: now(), text: SCENES[si][1], activity: SCENES[si][0] })
        emit({ type: 'status', status })
      }, Number(process.env.MOCK_SCENE_MS) || 45_000)
      if (process.env.MOCK_PROACTIVE_MS) setInterval(() => petSay('欸，你在吗', undefined, true), Number(process.env.MOCK_PROACTIVE_MS))
      server.middlewares.use((req, res, next) => {
        handle(req, res).then(done => { if (!done) next() }).catch(e => fail(res, 500, '模拟服务器出错：' + e.message))
      })
    },
  }
}
