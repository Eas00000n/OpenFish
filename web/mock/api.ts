// Dev-only stand-in for the real server (same HTTP API), so the web can be built and tried without core.
// MOCK_FRESH=1 starts at the key/onboarding screens; otherwise she is already hatched and has some history.
import type { Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {
  Activity, AppEvent, WireEvent, Approval, ArchiveHit, ChatMessage, Config, ContextStats, LifeEvent, MemoryItem, OnboardingQuestion, PetProfile, PetStatus, ProviderPreset, ToolRun,
  PetSummary, SkillInfo, Lang,
} from '../../src/types.ts'
import { readFileSync } from 'node:fs'
import { hubHandle, hubOn, hubPet, hubPetIds, list as petList, roomList, tick } from './hub.ts'
import { statsHandle } from './stats.ts'
import { channelsHandle } from './channels.ts'
import { avatarPicked, bindR4, onUserText, patchQuestions, r4Handle, sync, tick as r4tick, type R4Ctx } from './r4.ts'

const fresh = process.env.MOCK_FRESH === '1'
const now = () => Date.now()
let n = 0
const id = (p: string) => p + (++n).toString(36) + Math.random().toString(36).slice(2, 6)

const config: Config = {
  provider: { id: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: fresh ? '' : 'sk-test-abcd', model: 'deepseek-flash', utilityModel: 'deepseek-flash', vision: true, keys: fresh ? {} : { deepseek: 'sk-test-abcd' } },
  context: { maxTokens: 256_000, reserveTokens: 24_000, keepRecentTokens: 32_000 },
  human: { typingSpeed: 8, debounceMs: 2500, proactive: 'normal', respectSleep: true, thinking: 'low' },
  tools: { workspace: '~/OpenFish 工作区', approval: 'ask', disabled: [], searchProvider: 'duckduckgo', searchKey: '' },
  ui: { fontScale: 1, sound: false, notifications: false, theme: 'system', showThinking: true, language: (process.env.MOCK_LANG as Config['ui']['language']) || 'system' },
  computer: { enabled: true, desktop: false, maxMinutes: 30 },
  server: { port: 5210, lan: true },
  onboarded: !fresh,
}
let profile: PetProfile | null = fresh ? null : { name: '大肥鱼', species: 'dafeifish', avatar: process.env.MOCK_AVATAR ?? '/art/avatar.webp', tagline: '有点懒、爱吃饭的鲸鱼女孩', userName: '你', bornAt: now() - 6 * 86400_000 }
let knowledge = 'normal'
// names and key hints as src/core/providers.ts has them, so the UI's translations of them get exercised
const PROVIDERS: ProviderPreset[] = [
  { id: 'deepseek', name: 'DeepSeek（默认）', baseUrl: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys', keyHint: 'sk- 开头的一串', needsKey: true, thinking: ['off', 'low', 'high'],
    models: [{ id: 'deepseek-flash', contextTokens: 1_000_000, vision: true, thinking: ['off', 'low', 'high'] }, { id: 'deepseek-pro', contextTokens: 1_000_000, vision: true }] },
  { id: 'kimi', name: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', keyUrl: 'https://platform.moonshot.cn/console/api-keys', keyHint: 'sk- 开头', needsKey: true, thinking: ['off', 'high'],
    models: [{ id: 'kimi-k3', contextTokens: 256_000, vision: true }, { id: 'kimi-k3-thinking', contextTokens: 256_000, thinking: ['high'] }] },
  { id: 'qwen', name: '通义千问（阿里云百炼）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://bailian.console.aliyun.com/', keyHint: 'sk- 开头', needsKey: true, thinking: ['off', 'low', 'medium', 'high'],
    models: [{ id: 'qwen-max', contextTokens: 128_000 }, { id: 'qwen-plus', contextTokens: 1_000_000 }, { id: 'qwen-vl-max', contextTokens: 128_000, vision: true }] },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys', keyHint: '智谱开放平台的 API Key', needsKey: true, thinking: ['off', 'high'], models: [{ id: 'glm-5', contextTokens: 200_000 }] },
  { id: 'doubao', name: '火山方舟（豆包）', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', keyUrl: 'https://console.volcengine.com/ark', keyHint: '方舟控制台里创建的 API Key', needsKey: true, thinking: ['off', 'low', 'high'], models: [{ id: 'doubao-seed-2', contextTokens: 256_000, vision: true }] },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', keyHint: 'sk- 开头', needsKey: true, thinking: ['off', 'low', 'medium', 'high'], models: [{ id: 'gpt-5.2', contextTokens: 400_000, vision: true }] },
  { id: 'openrouter', name: 'OpenRouter（很多家模型）', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys', keyHint: 'sk-or- 开头', needsKey: true, thinking: ['off', 'low', 'medium', 'high'], models: [{ id: 'deepseek/deepseek-flash', contextTokens: 1_000_000 }] },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', keyUrl: 'https://cloud.siliconflow.cn/account/ak', keyHint: 'sk- 开头', needsKey: true, thinking: ['off', 'high'], models: [{ id: 'deepseek-ai/DeepSeek-V4', contextTokens: 128_000 }] },
  { id: 'ollama', name: 'Ollama（本机模型）', baseUrl: 'http://localhost:11434/v1', keyUrl: '', keyHint: '本机运行不需要 key', needsKey: false, thinking: ['off', 'high'], models: [{ id: 'qwen3:8b', contextTokens: 32_000 }] },
  { id: 'custom', name: '自定义（OpenAI 兼容接口）', baseUrl: '', keyUrl: '', keyHint: '填服务商给的 key；本机模型可以不填', needsKey: false, thinking: ['off', 'low', 'medium', 'high'], models: [] },
]
let persona = '你是大肥鱼，一只有点懒、爱吃大白饭的鲸鱼女孩。\n说话像真人在手机上聊天：短句，口语，偶尔吐槽。\n不知道的事就说不知道。'

const SCENES: [string, string][] = [['eat', '捧着一大碗白饭在吃'], ['anime', '窝在沙发上看《孤独摇滚！》'], ['game_tv', '拿着手柄玩《动物餐厅》'], ['window', '坐在窗边发呆'], ['phone', '躺着刷手机'], ['cook', '在厨房研究一道新菜']]
let si = 0
const status: PetStatus = { activity: 'eat', text: SCENES[0][1], mood: '挺开心', moodEmoji: '', energy: 72, hunger: 35, fullness: 65, affection: 64, asleep: false, since: now() - 20 * 60_000 }
const today: LifeEvent[] = [
  { ts: now() - 9 * 3600_000, text: '赖床到十点才起', activity: 'wake' },
  { ts: now() - 7 * 3600_000, text: '给阳台的植物浇水，发现冒了新芽', activity: 'plant' },
  { ts: now() - 4 * 3600_000, text: '玩《动物餐厅》终于过了卡了好几天的那关', activity: 'game_tv' },
  { ts: now() - 20 * 60_000, text: SCENES[0][1], activity: 'eat' },
]

const messages: ChatMessage[] = []
const recentActs: Activity[] = []
let current: Activity | null = null
let frameN = 0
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
    const first = role === 'pet' && lines[(k - 1 + lines.length) % lines.length][0] === 'user'
    messages.push({ id: id('m'), role, text, images: [], sticker, ts: Math.min(t, now() - 5 * 60_000), turnId: 't' + Math.floor(k / 3),
      thinking: first && k % 2 ? '他问我在干嘛。我正在吃饭呢，饭有点软，但是懒得重新煮了。\n照实说就好，不用说太多，他一般就是随口问问。\n要不要问他吃了没？算了，等他回了再说。' : undefined })
  }
  const actId = 'act-old'
  recentActs.push({ id: actId, kind: 'douyin', title: '刷抖音', goal: '刷一会儿抖音', state: 'done', note: '', remarks: 3, startedAt: now() - 40 * 60_000, endedAt: now() - 25 * 60_000, summary: '看了一堆猫和做饭视频' })
  for (const [k, text] of ['这个猫把杯子推下去之前还看了主人一眼，故意的吧', '哈哈哈哈这个做蛋炒饭的人锅都要甩飞了', '刷到一个说早睡的视频，好像在说我'].entries())
    messages.push({ id: id('m'), role: 'pet', text, images: [], ts: now() - (30 - k * 2) * 60_000, turnId: 'tact', activityId: actId })
  messages.sort((a, b) => a.ts - b.ts)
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

function emit(e: AppEvent | WireEvent) {
  if (e.type === 'status' && !('petId' in e && e.petId)) sync('main', mainPet())
  for (const c of clients) c.write(`data: ${JSON.stringify(e)}\n\n`)
}
// round 4 (mock/r4.ts): her body, feeding, gifts, sleep times, weather, wardrobe
const mainPet = () => ({ profile, status, messages, lang: ((config as any).lang ?? 'zh-CN') as Lang })
const r4ctx: R4Ctx = {
  emit, json: (res, d, code) => json(res, d, code), fail: (res, c, e) => fail(res, c, e), read: async () => ({}),
  pet: pid => pid === 'main' ? mainPet() : (hubPet(pid) as ReturnType<R4Ctx['pet']>) ?? null,
  petIds: () => ['main', ...hubPetIds()],
  pets: () => { if (hubOn && profile) emit({ type: 'pets', pets: petList(hubCtx) }) },
}
bindR4(r4ctx)
// several pets and groups (mock/hub.ts)
const hubCtx = {
  emit, json: (res: ServerResponse, d: unknown, code?: number) => json(res, d, code), fail: (res: ServerResponse, c: number, e: string) => fail(res, c, e),
  read: async () => ({}), main: () => ({ profile, status, messages, config, onboarded: config.onboarded }),
}
const later = (ms: number, f: () => void) => { timers.push(setTimeout(f, ms)) }
function petSay(text: string, sticker?: string, proactive?: boolean, extra?: Partial<ChatMessage>) {
  const m: ChatMessage = { id: id('m'), role: 'pet', text, images: [], sticker, ts: now(), turnId: id('t'), proactive, ...extra }
  messages.push(m); emit({ type: 'message', message: m })
  return m
}

// ---------- a pretend activity: frames from the room art, remarks in the chat ----------
const FRAMES = ['/art/live/phone-tophat.bg.webp', '/art/live/anime-tophat.bg.webp', '/art/live/game_pc-tophat.bg.webp', '/art/live/window-tophat.bg.webp']
const REMARKS = ['这个小狗被洗澡的表情也太委屈了', '又是做饭的，看饿了', '这个舞我看了三遍还是没学会', '评论区比视频还好笑', '刷到一个讲深海鱼的，有一条长得好像我']
let actTimer: ReturnType<typeof setInterval> | null = null
function emitAct() { if (current) emit({ type: 'activity', activity: { ...current } }) }
function runAct() {
  if (!current) return
  current.state = 'running'; current.note = current.kind === 'douyin' ? '在看一个猫的视频' : '在看首页推荐'; emitAct()
  let k = 0
  actTimer = setInterval(() => {
    if (!current) return
    frameN++
    current.frame = FRAMES[frameN % FRAMES.length] + '?f=' + frameN
    current.note = ['往下划了一个', '在看评论', '停在一个做饭视频上', '往下划了一个'][frameN % 4]
    if (frameN % 3 === 0) { petSay(REMARKS[k++ % REMARKS.length], undefined, false, { activityId: current.id, turnId: 'act' }); current.remarks++ }
    emitAct()
  }, Number(process.env.MOCK_ACT_MS) || 4000)
}
function endAct(state: Activity['state']) {
  if (actTimer) clearInterval(actTimer); actTimer = null
  if (!current) return
  current.state = state; current.endedAt = now(); emitAct()
  recentActs.unshift(current); current = null
}

function reply(user: ChatMessage) {
  const t = user.text
  let at = 900
  const step = (ms: number, f: () => void) => { at += ms; later(at, f) }
  step(0, () => emit({ type: 'typing', active: true }))
  let thoughtFor: ChatMessage | null = null
  const sayFirst = (text: string, sticker?: string) => {
    const m = petSay(text, sticker)
    if (!thoughtFor) { thoughtFor = m; later(400, () => { const x = { ...m, thinking: `他说「${t.slice(0, 20)}」。\n嗯……先回一句再说，别一下子说太多。` }; Object.assign(m, x); emit({ type: 'message', message: x }) }) }
  }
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
  if (user.images.length) { step(1400, () => sayFirst('这张图我看了')); step(1200, () => petSay('拍得挺好的，光线很舒服')) }
  else if (user.sticker) step(1200, () => sayFirst('', 'giggle'))
  else {
    const opts = [['哈哈哈哈', '你怎么想到的'], ['嗯嗯', '然后呢'], ['欸这个我不太懂', '你给我讲讲？'], ['等下', '我饭还没吃完']]
    const pick = opts[messages.length % opts.length]
    for (const s of pick) step(900 + s.length * 120, () => sayFirst(s))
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
const masked = () => ({ ...config, provider: { ...config.provider, apiKey: mask(config.provider.apiKey), keys: Object.fromEntries(Object.entries(config.provider.keys).map(([k, v]) => [k, mask(v)])) }, tools: { ...config.tools, searchKey: mask(config.tools.searchKey) } })

async function questions(lang?: string | null): Promise<OnboardingQuestion[]> {
  try { return (await import('../../src/life/questions.ts')).questions(lang === 'zh-CN' || lang === 'zh-TW' || lang === 'en' ? lang : undefined) } catch {
    return [
      { id: 'userName', title: '她该怎么叫你？', type: 'text', placeholder: '比如：小明', optional: true, default: '' },
      { id: 'food', title: '她最喜欢吃什么？', type: 'text', optional: true, placeholder: '大白饭' },
    ]
  }
}

const skills: SkillInfo[] = [
  { name: 'openfish-help', description: '关于 OpenFish 自己：每个设置在哪、怎么连手机、换头像、换模型、调脑容量', source: 'builtin', enabled: true },
  { name: 'recipes', description: '家常菜的做法，问她做饭的时候用', source: 'user', enabled: true },
  { name: 'broken-one', description: '', source: 'user', enabled: false, error: 'SKILL.md 开头要有 --- 包起来的 name 和 description' },
]
const petSummary = (): PetSummary => ({ id: 'main', profile, status: profile ? status : null, onboarded: config.onboarded, createdAt: now() - 6 * 86400_000, order: 0, muted: false, unread: 0,
  lang: (config as any).lang ?? 'zh-CN', provider: (config as any).petProvider ?? null, awake: true })

function merge(a: any, b: any) { for (const k of Object.keys(b)) { if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k])) merge(a[k], b[k]); else a[k] = b[k] } }

async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url!, 'http://x')
  const p = url.pathname, m = req.method
  // like the real server: questions, knowledge levels and errors come in the UI language ("system" = what the browser asks for)
  // (loaded at run time, so it is the same copy the server modules imported below use, not the one bundled into the vite config)
  const { resolveLang, setLang } = await import('../../src/i18n/index.ts')
  setLang(config.ui.language && config.ui.language !== 'system' ? config.ui.language : resolveLang(String(req.headers['accept-language'] || 'zh-CN').split(',')[0]))
  if (process.env.MOCK_PAIR === '1' && !paired && p.startsWith('/api/') && p !== '/api/pair') { fail(res, 401, '这台设备还没配对'); return true }
  if (p.startsWith('/files/')) {
    const f = files.get(p.slice(7))
    if (!f) { res.statusCode = 404; res.end(); return true }
    res.setHeader('content-type', f.mime); res.end(f.bytes); return true
  }
  if (!p.startsWith('/api/')) return false
  const read = async () => JSON.parse((await body(req)).toString() || '{}')
  if (await r4Handle(req, res, url, { ...r4ctx, read })) return true
  if (await statsHandle(req, res, url, { json, pets: () => petList(hubCtx) })) return true
  if (await channelsHandle(req, res, url, { json, fail: (r, c, e) => fail(r, c, e), read, emit, petIds: () => ['main', ...hubPetIds()] })) return true
  if (await hubHandle(req, res, url, { ...hubCtx, read })) return true
  if (p === '/api/boot' || p === '/api/status') sync('main', mainPet())

  if (p === '/api/boot') return json(res, {
    onboarded: config.onboarded, hasKey: !!config.provider.apiKey, profile, status: profile ? status : null,
    config: masked(), context: ctx(), approvals, local: process.env.MOCK_PAIR !== '1', knowledge, pets: hubOn && profile ? petList(hubCtx) : [petSummary()], rooms: hubOn && profile ? roomList() : [], language: config.ui.language,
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
    messages.push(msg); emit({ type: 'message', message: msg }); reply(msg); onUserText('main', msg.text)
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
  // ---- round 3 bits the settings page uses: one pet, its language and own model, skills ----
  if (p === '/api/pets' && m === 'GET') return json(res, [petSummary()]), true
  if (p.startsWith('/api/pets/') && m === 'PATCH') {
    const b = await read()
    if (b.lang) (config as any).lang = b.lang
    if (b.provider !== undefined) (config as any).petProvider = b.provider
    return json(res, petSummary()), true
  }
  // the hub sends a broken skill's reason in the UI language
  const skillList = async () => { const { t } = await import('../../src/i18n/index.ts'); return skills.map(x => x.error ? { ...x, error: t(x.error) } : x) }
  if (p === '/api/skills' && m === 'GET') return json(res, await skillList()), true
  if (p.startsWith('/api/skills/') && m === 'PATCH') {
    const b = await read(), s = skills.find(x => x.name === decodeURIComponent(p.slice(12)))
    if (!s) return fail(res, 404, '没有这个技能'), true
    if (s.error) return fail(res, 400, '这个技能坏了，修好之前开不了'), true
    s.enabled = !!b.enabled
    return json(res, await skillList()), true
  }
  if (p === '/api/settings' && m === 'GET') return json(res, masked()), true
  if (p === '/api/settings' && m === 'PATCH') {
    const b = await read()
    if (b.provider?.apiKey === '' || String(b.provider?.apiKey ?? '').includes('****')) delete b.provider.apiKey
    if (b.tools?.searchKey === '') delete b.tools.searchKey
    const pv = b.provider
    if (pv) {
      const pid = pv.id ?? config.provider.id
      if (pv.apiKey) config.provider.keys[pid] = pv.apiKey
      else if (pid !== config.provider.id) pv.apiKey = config.provider.keys[pid] ?? ''
      if (pid !== config.provider.id && pv.model === undefined) pv.model = PROVIDERS.find(x => x.id === pid)?.models[0]?.id ?? ''
      const lim = PROVIDERS.find(x => x.id === pid)?.models.find(x => x.id === (pv.model ?? config.provider.model))?.contextTokens
      if (lim && config.context.maxTokens > lim) config.context.maxTokens = lim
    }
    if (b.context?.maxTokens) b.context.maxTokens = Math.max(16_000, Math.min(b.context.maxTokens, 1_000_000))
    merge(config, b)
    return json(res, { ...masked(), knowledge }), true
  }
  if (p === '/api/settings/test-key') {
    const b = await read()
    await new Promise(r => setTimeout(r, 700))
    const k = b.apiKey || config.provider.keys[b.providerId] || ''
    if (b.providerId === 'ollama') return json(res, { ok: false, message: '连不上 localhost:11434：本机的 Ollama 好像没开' }), true
    return json(res, k.startsWith('sk-') ? { ok: true, message: `连上了，${b.model} 回话了，key 可以用` } : { ok: false, message: k ? 'key 不对：服务商说这个 key 无效（401）' : '还没填 key' }), true
  }
  if (p === '/api/providers') return json(res, PROVIDERS), true
  if (p === '/api/models') {
    const b = await read()
    await new Promise(r => setTimeout(r, 300))
    return json(res, { models: PROVIDERS.find(x => x.id === b.providerId)?.models ?? [], source: 'preset' }), true
  }
  if (p === '/api/knowledge' && m === 'PUT') {
    const b = await read()
    if (!['kid', 'normal', 'ai'].includes(b.level)) return fail(res, 400, '没有这一档'), true
    knowledge = b.level
    return json(res, { knowledge, note: b.level === 'kid' ? '小孩档位下，她只当你的家人' : '' }), true
  }
  if (p === '/api/avatars') {
    try {
      const list = JSON.parse(readFileSync(new URL('../public/art/avatars/index.json', import.meta.url), 'utf8')) as { id: string; name: string }[]
      return json(res, list.map(x => ({ ...x, url: `/art/avatars/${x.id}.webp` }))), true
    } catch { return json(res, [{ id: 'classic', name: '初见', url: '/art/avatar.webp' }]), true }
  }
  if (p === '/api/avatar' && m === 'PUT') {
    const b = await read()
    if (!profile) return fail(res, 400, '她还没出生'), true
    profile.avatar = b.id ? `/art/avatars/${b.id}.webp` : b.fileId ? '/files/' + b.fileId : b.emoji ?? profile.avatar
    avatarPicked('main')
    return json(res, profile), true
  }
  if (p === '/api/computer') return json(res, { browser: { ok: true }, desktop: { ok: false, why: '要在「系统设置 → 隐私与安全性」里给 OpenFish 打开「屏幕录制」和「辅助功能」' } }), true
  if (p === '/api/activity' && m === 'GET') return json(res, { current, recent: recentActs.slice(0, 10) }), true
  if (p === '/api/activity' && m === 'POST') {
    const b = await read()
    if (!config.computer.enabled) return fail(res, 400, '电脑操作没打开：去「设置 → 电脑操作」打开'), true
    if (current) endAct('stopped')
    current = { id: id('act'), kind: b.kind, title: b.kind === 'douyin' ? '刷抖音' : b.url?.includes('bilibili') ? '逛 B 站' : b.url?.includes('tieba') ? '看贴吧' : '看网页', goal: b.goal, state: 'starting', note: '正在打开窗口', remarks: 0, startedAt: now() }
    const a = current
    later(1500, () => {
      if (current !== a) return
      if (a.kind === 'douyin' && process.env.MOCK_LOGIN !== '0') { a.state = 'waiting_user'; a.note = '抖音要先登录。在她的窗口里，用手机抖音扫一下二维码，登好了点「我弄好了，继续」。'; a.frame = '/art/live/phone-snowcape.bg.webp?f=0'; emitAct() }
      else runAct()
    })
    return json(res, a), true
  }
  if (p.startsWith('/api/activity/')) {
    const [, , , aid, op] = p.split('/')
    if (!current || current.id !== aid) return json(res, { current }), true
    if (op === 'stop') { endAct('stopped'); later(600, () => petSay('好，不刷了，眼睛有点酸')) }
    if (op === 'resume') runAct()
    return json(res, { current }), true
  }
  if (p === '/api/onboarding' && m === 'GET') return json(res, await patchQuestions(await questions(url.searchParams.get('lang')))), true
  if (p === '/api/onboarding' && m === 'POST') {
    const { answers } = await read()
    await new Promise(r => setTimeout(r, 1200))
    if (answers.knowledge) knowledge = answers.knowledge
    profile = { name: answers.name || '大肥鱼', species: answers.species === 'custom' ? answers.speciesCustom || '大肥鱼' : answers.species || 'dafeifish', avatar: !answers.species || answers.species === 'dafeifish' ? '/art/avatar.webp' : '🥚', tagline: '有点懒、爱吃饭的鲸鱼女孩', userName: answers.userName || '你', bornAt: now() }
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
        if (!status.asleep) {
          Object.assign(status, { activity: SCENES[si][0], text: SCENES[si][1], since: now(), energy: Math.max(10, status.energy - 3), fullness: Math.max(5, (status.fullness ?? 65) - 4) })
          today.push({ ts: now(), text: SCENES[si][1], activity: SCENES[si][0] })
        }
        emit({ type: 'status', status })
        tick(hubCtx)
        r4tick(r4ctx)
      }, Number(process.env.MOCK_SCENE_MS) || 45_000)
      if (process.env.MOCK_PROACTIVE_MS) setInterval(() => petSay('欸，你在吗', undefined, true), Number(process.env.MOCK_PROACTIVE_MS))
      server.middlewares.use((req, res, next) => {
        handle(req, res).then(done => { if (!done) next() }).catch(e => fail(res, 500, '模拟服务器出错：' + e.message))
      })
    },
  }
}
