// The stage for web/scripts/showcase.mjs: a real OpenFish server on a throwaway data folder, a scripted model in front
// of the mock model (test/mock-llm.ts), recorded weather answers (test/weather/fixtures), a fake Telegram server, a
// stand-in "short video" window for her computer use, and the web UI from source through Vite. Nothing goes online.
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { root, startVite } from './browser.mjs'

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p.type === 'text' ? p.text : '')).join('') : '')
const userWords = (s) => s.replace(/<([^>\s]+)>[\s\S]*?<\/\1>/g, '').trim()
const petName = (msgs) => {
  const s = textOf(msgs.find((m) => m.role === 'system')?.content ?? '')
  return s.match(/你是「([^」]{1,20})」/)?.[1] ?? s.match(/You(?: are|'re) [“"]([^”"]{1,20})[”"]/)?.[1] ?? ''
}
const tok = (s) => Math.ceil(String(s).length / 2)

/** Short thoughts in her voice for turns that have no scripted one (the mock's own thought carries a hash). */
const THOUGHTS = ['他来找我了，先回一句，懒得打太多字。', '嗯……回短一点，像平时那样。', '有点想吃东西，但先回他。', '这个好回，随便说两句。']

/**
 * The scripted model. Entries are tried in order; the first whose `when` is in the newest user message (and whose
 * `pet` matches, if given) answers. `reply` uses // between bubbles like the real model; `tool` makes a tool call
 * whose result is answered with `after`. `once` entries answer one time only. Unscripted turns go to the mock model;
 * in group chats unscripted turns stay silent (SKIP).
 */
export async function startScriptedModel(inner) {
  const script = []
  const toolCalls = new Map() // tool_call_id -> entry
  let n = 0
  const log = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.method === 'GET' && /\/models$/.test(req.url)) return send(200, { object: 'list', data: [{ id: 'deepseek-flash', object: 'model' }, { id: 'deepseek-v4-pro', object: 'model' }] })
    // forward first: the mock model checks the request like the real provider does and counts tokens and cache hits
    const fw = await fetch(inner.url + req.url, { method: req.method, headers: { 'content-type': 'application/json', authorization: req.headers.authorization ?? '' }, body: raw || undefined })
    const out = await fw.json()
    if (!fw.ok || !/\/chat\/completions$/.test(req.url)) return send(fw.status, out)
    const body = JSON.parse(raw)
    const msgs = body.messages
    const sys = textOf(msgs[0]?.content ?? '')
    const last = msgs[msgs.length - 1]
    const lastText = textOf(last.content)
    const msg = out.choices[0].message
    const room = raw.includes('# 群聊规则') || raw.includes('# Group chat rules')
    const me = petName(msgs)
    const set = (o) => {
      msg.content = (o.content ?? '').replace(/(?<!:)\/\//g, '\n//\n')
      delete msg.tool_calls
      if (o.tool_calls) msg.tool_calls = o.tool_calls
      if ('reasoning_content' in msg || o.think) msg.reasoning_content = o.think ?? THOUGHTS[n % THOUGHTS.length]
      out.choices[0].finish_reason = o.tool_calls ? 'tool_calls' : 'stop'
      out.usage.completion_tokens = tok(msg.content + (msg.reasoning_content ?? '') + JSON.stringify(o.tool_calls ?? ''))
      out.usage.total_tokens = out.usage.prompt_tokens + out.usage.completion_tokens
    }
    n++
    if (body.response_format?.type === 'json_object') {
      // memory / room facts: nothing made up from the mock's filler (the memory page is filled with real entries instead)
      const empty = (v) => (Array.isArray(v) ? [] : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, empty(x)])) : typeof v === 'string' ? '' : v)
      try { msg.content = JSON.stringify(empty(JSON.parse(msg.content))) } catch { msg.content = '{}' }
      delete msg.reasoning_content
      return send(200, out)
    }
    // her computer-use turns (a JSON decision per screenshot)
    if (/"actions"/.test(sys) || /"summary"/.test(lastText)) {
      const e = script.find((x) => x.activity && !x.used && (!x.pet || x.pet === me))
      if (/"summary"/.test(lastText)) set({ content: JSON.stringify({ summary: '刷了一会儿：橘猫偷吃鱼干、番茄炒蛋教程、鲸鱼唱歌的科普。', say: ['不刷了，眼睛要掉出来了'] }) })
      else if (e) { e.used = true; set({ content: JSON.stringify(e.activity) }) }
      else set({ content: JSON.stringify({ seen: '', say: [], share: false, actions: [{ type: 'watch', seconds: 6 }], state: 'ok', memo: '' }) })
      delete msg.reasoning_content
      return send(200, out)
    }
    if (msgs.length === 2 && /^(她是.{1,30}名字叫|She is|她是)/.test(lastText)) { msg.content = ''; return send(200, out) } // keep the template persona
    if (last.role === 'tool') {
      const e = toolCalls.get(last.tool_call_id)
      if (e) { set({ content: /没同意|拒绝|denied/.test(lastText) && e.denied ? e.denied : e.after ?? '好啦', think: e.thinkAfter }); log.push(`${me}: tool result -> ${msg.content.slice(0, 40)}`); return send(200, out) }
      set({ content: msg.content })
      return send(200, out)
    }
    const words = room ? lastText : lastText
    const e = script.find((x) => !x.used && (!x.pet || x.pet === me) && (x.room === undefined || x.room === room) && (typeof x.when === 'string' ? words.includes(x.when) : x.when.test(words)))
    if (e) {
      if (e.once !== false) e.used = true
      if (e.tool) {
        const id = 'call_show' + n
        toolCalls.set(id, e)
        set({ content: e.reply ?? '', think: e.think, tool_calls: [{ id, type: 'function', function: { name: e.tool, arguments: JSON.stringify(e.args ?? {}) } }] })
      } else set({ content: e.reply, think: e.think })
      log.push(`${me}${room ? '@room' : ''}: ${e.when} -> ${String(e.reply ?? e.tool).slice(0, 40)}`)
      return send(200, out)
    }
    if (room) { log.push(`${me}@room SKIP: ${lastText.replace(/\s+/g, ' ').slice(-160)}`); set({ content: 'SKIP' }); return send(200, out) }
    log.push(`${me}: unscripted「${userWords(lastText).slice(0, 30)}」`)
    set({ content: msg.content })
    return send(200, out)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    add: (...entries) => script.push(...entries),
    log,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }),
  }
}

/** A stand-in for her browser window: a short-video page drawn by us (no real site), photographed by a Playwright page. */
export function standInFeed(page) {
  const html = readFileSync(new URL('./showcase-feed.html', import.meta.url), 'utf8')
  let video = 0
  const d = {
    kind: 'browser',
    available: async () => ({ ok: true }),
    async open() { await page.setContent(html); await page.evaluate((v) => window.show(v), video) },
    async screenshot() {
      const data = await page.screenshot({ type: 'jpeg', quality: 80 })
      const vp = page.viewportSize()
      return { data, mime: 'image/jpeg', width: vp.width, height: vp.height }
    },
    async act(a) {
      if ((a.type === 'key' && a.keys === 'ArrowDown') || (a.type === 'scroll' && a.dy > 0)) { video++; await page.evaluate((v) => window.show(v), video) }
    },
    async info() { return { title: '短视频（演示页）', url: 'https://example.com/feed' } },
    async close() {},
    async text() { return page.evaluate(() => document.body.innerText) },
  }
  return d
}

export async function startStack({ work, fresh }) {
  const home = join(work, 'home')
  mkdirSync(home, { recursive: true })
  const { startMock } = await import(join(root, 'test/mock-llm.ts'))
  const inner = await startMock({ port: 0, quiet: true })
  const model = await startScriptedModel(inner)
  // the provider the pages show is DeepSeek; its address is our scripted model (env wins over the config file, never saved)
  process.env.OPENFISH_PROVIDER = 'deepseek'
  process.env.OPENFISH_BASE_URL = model.url
  process.env.OPENFISH_API_KEY = 'sk-showcase-0000000000000000'
  process.env.OPENFISH_IDLE_CHECK_MS ??= '3600000'
  process.env.OPENFISH_REMARK_FLUSH_MS ??= '4000'
  const { startFakeTelegram } = await import(join(root, 'test/channels/fake-telegram.ts'))
  const telegram = await startFakeTelegram()
  process.env.OPENFISH_TELEGRAM_API = telegram.url
  if (!existsSync(join(home, 'config.json')))
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      server: { lan: false, port: 0 }, provider: { id: 'deepseek', model: 'deepseek-flash', vision: true },
      tools: { workspace: join(work, 'files'), approval: 'ask' },
      human: { proactive: 'off', typingSpeed: 40, debounceMs: 900, thinking: 'low' },
      ui: { language: 'zh-CN', theme: 'light', showThinking: true },
      computer: { enabled: true, desktop: false, maxMinutes: 30, selfStart: false },
    }))
  // recorded weather answers: Shanghai, a drizzly 8 °C day; city search and 「定位我」 answer from the recordings too
  const { fakeNet, fx } = await import(join(root, 'test/weather/helpers.ts'))
  const net = fakeNet({ // the first key a URL contains answers: the place search before the forecast
    'geocoding-api.open-meteo.com': (url) => ({ body: fx(/London/i.test(decodeURIComponent(url)) ? 'geo-london.json' : /台北|臺北|Taipei/i.test(decodeURIComponent(url)) ? 'geo-taipei.json' : /广州|Guangzhou/i.test(decodeURIComponent(url)) ? 'geo-guangzhou.json' : 'geo-shanghai.json') }),
    'api.open-meteo.com': { body: fx('open-meteo.json') },
    'ipwho.is': { body: fx('ipwho.json') },
    'ip-api.com': { body: fx('ipapi.json') },
    'wttr.in': { body: fx('wttr.json') },
  })
  const { getWeather } = await import(join(root, 'src/weather/index.ts'))
  getWeather(home, { request: net.request }) // the server picks up this one (one service per data folder)
  const { startOpenFish } = await import(join(root, 'src/main.ts'))
  const { launch, loadPlaywright } = await import('./browser.mjs')
  const pw = loadPlaywright()
  const browser = await launch(pw.chromium)
  const feedPage = await (await browser.newContext({ viewport: { width: 720, height: 900 } })).newPage()
  const srv = await startOpenFish({ home, port: 0, quiet: true, screens: { browser: standInFeed(feedPage) } })
  process.env.OPENFISH_API = srv.url
  const vite = await startVite()
  const api = async (m, p, b) => {
    const r = await fetch(srv.url + p, { method: m, headers: { 'content-type': 'application/json', origin: srv.url }, body: b === undefined ? undefined : JSON.stringify(b) })
    const txt = await r.text()
    if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${txt}`)
    return txt ? JSON.parse(txt) : null
  }
  return {
    home, srv, vite, url: vite.url, api, model, telegram, browser, pw, net,
    async stop() {
      await browser.close().catch(() => {})
      await vite.close().catch(() => {})
      await srv.stop().catch(() => {})
      await telegram.close().catch(() => {})
      await model.close(); await inner.close()
    },
  }
}
