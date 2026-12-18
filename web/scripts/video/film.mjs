// Cuts the recorded clips into the film: each output frame is drawn by Chromium from stage.html (the app's frames in a
// floating window or phone, the camera, the words, the pointer), photographed and piped into ffmpeg; the sound track
// comes from sound.mjs with every effect placed on the event it belongs to. The shots themselves are in shots.mjs.
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { cpus } from 'node:os'
import { FPS, BEAT_FRAMES, FILM, SHORT, CUT90 } from './shots.mjs'
import { music, effects, mixdown, SR } from './sound.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x))
const smooth = (x) => { x = clamp(x); return x * x * x * (x * (x * 6 - 15) + 10) } // smootherstep
const outCubic = (x) => 1 - Math.pow(1 - clamp(x), 3)
const lerp = (a, b, k) => a + (b - a) * k

// ------------------------------------------------------------------ clips
const cache = new Map()
function clipOf(dir, name) {
  if (cache.has(name)) return cache.get(name)
  const file = join(dir, name, 'clip.json')
  if (!existsSync(file)) throw new Error(`clip ${name} is not recorded yet (node web/scripts/video.mjs record, ONLY=…)`)
  const c = JSON.parse(readFileSync(file, 'utf8'))
  c.dir = join(dir, name)
  // a burst of bubbles at once is a page re-rendering old messages, not her talking
  const b = c.marks.filter((m) => m.name === 'bubble')
  for (const m of b) m.burst = b.some((o) => o !== m && Math.abs(o.t - m.t) < 0.03)
  cache.set(name, c)
  return c
}
/** A point in a clip: a number (seconds) or [mark name, nth (negative from the end), offset, text filter]. */
function when(c, spec) {
  if (typeof spec === 'number') return spec
  const [name, nth = 0, off = 0, text] = spec
  const list = c.marks.filter((m) => m.name === name && (!text || (m.text ?? '').includes(text)) && !m.burst)
  const m = nth < 0 ? list[list.length + nth] : list[nth]
  if (!m) throw new Error(`clip ${c.name}: no mark ${name}#${nth}${text ? ' ' + text : ''}`)
  return m.t + off
}
function frameAt(c, t) {
  const f = c.frames
  let lo = 0, hi = f.length - 1
  if (t <= f[0]) return 0
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (f[mid] <= t) lo = mid; else hi = mid - 1 }
  return lo
}
const frameFile = (c, i) => pathToFileURL(join(c.dir, `f${String(i).padStart(6, '0')}.jpg`)).href
function rectAt(c, name, t) {
  let best = null
  for (const [rt, r] of c.rects ?? []) { if (r[name] && (rt <= t || !best)) best = r[name]; if (rt > t && best) break }
  return best
}
function pointerAt(c, t) {
  const s = c.cursor
  if (!s.length || t < s[0][0]) return null
  let i = 0
  while (i + 1 < s.length && s[i + 1][0] <= t) i++
  const a = s[i], b = s[i + 1]
  if (!b || b[0] - a[0] > 0.25) return { x: a[1], y: a[2] }
  const k = (t - a[0]) / (b[0] - a[0])
  return { x: lerp(a[1], b[1], k), y: lerp(a[2], b[2], k) }
}

// ------------------------------------------------------------------ layout
const GEO = {
  desk: { w: 1280, h: 800, bottom: { s: 1.0, ax: 960, ay: 478 }, full: { s: 1.12, ax: 960, ay: 540 }, side: { s: 0.86, ax: 1250, ay: 540 } },
  phone: { w: 390, h: 844, side: { s: 1.0, ax: 1290, ay: 540 }, center: { s: 1.0, ax: 960, ay: 540 }, bottom: { s: 0.92, ax: 960, ay: 470 } },
}

/** The timeline: frames for every shot, words grouped into spans, acts. */
export function timeline(list, clipsDir) {
  let f = 0
  const shots = list.map((s, i) => {
    const n = Math.round((s.beats ?? 4) * BEAT_FRAMES)
    const o = { ...s, i, f0: f, n }
    f += n
    if (o.clip) {
      o.c = clipOf(clipsDir, o.clip)
      o.src0 = when(o.c, o.from ?? 0)
      o.kind = o.c.kind === 'phone' ? 'phone' : 'desk'
      o.layout ??= o.kind === 'phone' ? 'side' : 'bottom'
    }
    return o
  })
  const frames = f
  // caption spans: consecutive shots with the same words share one entrance and one exit
  const spans = []
  for (const s of shots) {
    const key = s.type === 'title' ? null : s.line ? JSON.stringify([s.layout, s.line, s.sub ?? '', s.label ?? '']) : null
    const last = spans[spans.length - 1]
    if (key && last && last.key === key && last.f1 === s.f0) { last.f1 = s.f0 + s.n; continue }
    if (key) spans.push({ key, f0: s.f0, f1: s.f0 + s.n, cap: { layout: s.layout, line: s.line, sub: s.sub, label: s.label } })
  }
  // acts (for the small chapter mark and the music)
  const acts = []
  for (const s of shots) if (s.act !== undefined && (!acts.length || acts[acts.length - 1].act !== s.act)) acts.push({ act: s.act, name: s.actName, f0: s.f0, energy: s.energy ?? 1 })
  for (let i = 0; i < acts.length; i++) acts[i].f1 = acts[i + 1]?.f0 ?? frames
  return { shots, frames, spans, acts }
}

// ------------------------------------------------------------------ one frame
function devState(s, f, extra = {}) {
  const t = (f - s.f0) / FPS
  const T = s.n / FPS
  const src = s.src0 + t * (s.speed ?? 1)
  const g = GEO[s.kind][s.layout] ?? GEO[s.kind].bottom
  const { w, h } = GEO[s.kind]
  // camera keyframes [beat, {z, fx, fy, dx, dy}]
  const keys = s.cam ?? [[0, {}]]
  const beat = t * FPS / BEAT_FRAMES
  // a keyframe may name a part of the screen instead ({ el: 'room', w: 800 }: the room picture 800 px wide, centred)
  const at = (k) => {
    if (k.el) {
      const r = rectAt(s.c, k.el, s.src0 + (k.atT ?? 0))
      if (r) {
        const z = (k.w / r[2]) / g.s
        return { z, fx: (r[0] + r[2] / 2) / w + (k.ox ?? 0), fy: (r[1] + r[3] / 2) / h + (k.oy ?? 0), dx: k.dx ?? 0, dy: k.dy ?? 0 }
      }
    }
    return { z: 1, fx: 0.5, fy: 0.5, dx: 0, dy: 0, ...k }
  }
  let cam = at(keys[0][1])
  for (let i = 0; i + 1 < keys.length; i++) {
    const [b0, k0] = keys[i], [b1, k1] = keys[i + 1]
    if (beat >= b1) { cam = at(k1); continue }
    if (beat >= b0) {
      const a = at(k0), b = at(k1), e = smooth((beat - b0) / (b1 - b0))
      cam = { z: Math.exp(lerp(Math.log(a.z), Math.log(b.z), e)), fx: lerp(a.fx, b.fx, e), fy: lerp(a.fy, b.fy, e), dx: lerp(a.dx, b.dx, e), dy: lerp(a.dy, b.dy, e) }
      break
    }
  }
  // a slow breath of the camera over every shot, so nothing is ever quite still
  const drift = 1 + (s.drift ?? 0.018) * (t / Math.max(T, 0.1))
  let S = g.s * cam.z * drift
  let x = g.ax + cam.dx - cam.fx * w * S
  let y = g.ay + cam.dy - cam.fy * h * S
  let o = 1
  // entrances and exits
  const enter = s.enter ?? 'cut', exit = s.exit ?? 'cut'
  if (enter === 'rise') { const k = outCubic(t / 0.8); o = clamp(t / 0.5); y += (1 - k) * 46; const sc = lerp(0.975, 1, k); x += (1 - sc) * w * S / 2; y += (1 - sc) * h * S / 2; S *= sc }
  if (enter === 'fade' || enter === 'x') o *= clamp(t / (enter === 'x' ? 0.4 : 0.35))
  const left = T - t
  if (exit === 'sink') { const k = smooth(1 - left / 0.55); o *= 1 - k; y -= k * 18; const sc = 1 - 0.02 * k; x += (1 - sc) * w * S / 2; y += (1 - sc) * h * S / 2; S *= sc }
  if (exit === 'fade') o *= clamp(left / 0.4)
  const i = frameAt(s.c, src)
  const dev = { kind: s.kind, w, h, x, y, s: S, o, src: frameFile(s.c, i), z: extra.z ?? 1 }
  // the pointer, the clicks and the taps
  const fx = []
  let cursor = null
  if (s.cursor !== false) {
    const p = pointerAt(s.c, src)
    if (p && s.kind === 'desk') {
      const fade = clamp((0.955 - p.x / w) / 0.03) * clamp((0.955 - p.y / h) / 0.03) * clamp(p.x / 6)
      if (fade > 0) cursor = { x: x + p.x * S, y: y + p.y * S, s: clamp(0.9 + 0.35 * (cam.z - 1), 0.9, 1.5), o: fade * o }
    }
    for (const c of s.c.cursor) {
      if (!c[3]) continue
      const age = src - c[0]
      if (age < 0 || age > 0.6) continue
      if (s.kind === 'desk') fx.push({ kind: 'ring', x: x + c[1] * S, y: y + c[2] * S, r: 9 + 30 * outCubic(age / 0.5), o: 0.75 * (1 - clamp(age / 0.5)) * o })
      else fx.push({ kind: 'touch', x: x + c[1] * S, y: y + c[2] * S, r: 30 * S * (1 + 0.25 * outCubic(age / 0.45)), o: (age < 0.06 ? age / 0.06 : 1 - clamp((age - 0.06) / 0.4)) * 0.9 * o })
    }
  }
  return { dev, cursor, fx }
}

function capState(span, f, layout) {
  const t = (f - span.f0) / FPS, left = (span.f1 - f) / FPS
  const kin = outCubic((t - 0.12) / 0.55), kout = smooth(1 - left / 0.4)
  return { ...span.cap, layout: layout ?? span.cap.layout, o: clamp((t - 0.12) / 0.45) * (1 - kout), dy: (1 - kin) * 16 - kout * 8 }
}

function frameState(tl, f, logoSvgOk) {
  const st = { dev: {}, cap: {}, fx: [], bg: { drift: Math.sin(f / FPS / 9) }, fade: 0 }
  const s = tl.shots.find((x) => f >= x.f0 && f < x.f0 + x.n)
  const t = (f - s.f0) / FPS, T = s.n / FPS
  // the film begins from white and ends on its card
  if (f < 12) st.fade = 1 - f / 12
  if (s.clip) {
    const d = devState(s, f, { z: 2 })
    st.dev.b = d.dev; st.cursor = d.cursor; st.fx.push(...d.fx)
    // a crossfade: the previous shot keeps playing underneath for a moment
    const prev = tl.shots[s.i - 1]
    if (s.enter === 'x' && prev?.clip && t < 0.4) { const p = devState(prev, f, { z: 1 }); p.dev.o = 1; st.dev.a = p.dev }
  }
  if (s.type === 'dock') dockState(s, f, st)
  // words
  const span = tl.spans.find((x) => f >= x.f0 && f < x.f1)
  if (span) st.cap.a = capState(span, f)
  if (s.type === 'title') {
    const kin = outCubic((t - 0.25) / 0.7), kout = smooth(1 - (T - t) / 0.45)
    st.cap.a = { layout: 'center title', num: s.num, line: s.title, rule: true, o: clamp((t - 0.25) / 0.5) * (1 - kout), dy: (1 - kin) * 18 - kout * 10 }
  }
  // the little act mark, top left, while an act is on screen (not on its own title)
  const act = tl.acts.find((a) => f >= a.f0 && f < a.f1)
  if (act?.name && s.type !== 'title' && s.type !== 'open' && s.type !== 'end') {
    const first = tl.shots.find((x) => x.act === act.act && x.type !== 'title')
    const a0 = first?.f0 ?? act.f0
    const tt = (f - a0) / FPS, left = (act.f1 - f) / FPS
    st.cap.chip = { layout: 'chip', line: `${String(act.act).padStart(2, '0')}　${act.name}`, o: clamp((tt - 0.3) / 0.6) * clamp(left / 0.4) * 0.9 }
  }
  if (s.type === 'open') openState(s, f, st)
  if (s.type === 'end') endState(s, f, st)
  if (s.type === 'text') {
    const kin = outCubic((t - 0.2) / 0.8), kout = smooth(1 - (T - t) / 0.5)
    st.cap.a = { layout: 'center', line: s.line, sub: s.sub, o: clamp((t - 0.2) / 0.6) * (1 - (s.keep ? 0 : kout)), dy: (1 - kin) * 16 - (s.keep ? 0 : kout * 8) }
  }
  return st
}

function openState(s, f, st) {
  const t = (f - s.f0) / FPS, T = s.n / FPS
  const k = outCubic(t / 1.6)
  const out = s.keep ? 0 : smooth(1 - (T - t) / 0.6)
  const lift = smooth((t - 1.5) / 1.1) // the logo rises to make room for the name
  st.logo = { x: 960, y: 500 - 70 * lift, s: lerp(0.86, 1, k) * (1 - 0.04 * out), o: clamp(t / 0.9) * (1 - out), blur: (1 - clamp(t / 1.1)) * 10 }
  const kn = outCubic((t - 1.9) / 0.9)
  st.name = { text: 'OpenFish', y: 600, o: clamp((t - 1.9) / 0.7) * (1 - out), dy: (1 - kn) * 14, ls: `${lerp(0.08, 0.01, kn)}em` }
  if (s.tag) { const kt = outCubic((t - 3.0) / 0.9); st.tag = { text: s.tag, y: 724, o: clamp((t - 3.0) / 0.7) * (1 - out), dy: (1 - kt) * 12 } }
}
function endState(s, f, st) {
  const t = (f - s.f0) / FPS
  const k = outCubic(t / 1.2)
  st.logo = { x: 960, y: 400, s: lerp(0.9, 1, k), o: clamp(t / 0.8) }
  const kn = outCubic((t - 0.5) / 0.9)
  st.name = { text: 'OpenFish', y: 540, o: clamp((t - 0.5) / 0.7), dy: (1 - kn) * 12 }
  if (s.tag) { const kt = outCubic((t - 1.0) / 0.9); st.tag = { text: s.tag, y: 664, o: clamp((t - 1.0) / 0.7), dy: (1 - kt) * 10 } }
  if (s.fine) st.fine = { html: s.fine, o: clamp((t - 1.6) / 0.8) }
  const T = s.n / FPS
  if (s.toWhite) st.fade = smooth(1 - (T - t) / s.toWhite)
}
/** The desktop app: its icon, then the window opening out of it (a clip plays inside). */
function dockState(s, f, st) {
  const t = (f - s.f0) / FPS, T = s.n / FPS
  const c = clipOf(s.clipsDir, s.window)
  const g = GEO.desk.bottom
  const open = smooth((t - 1.1) / 0.9)
  // the icon sits low and centred, then the window grows from it
  const iconS = 0.62
  st.logo = { x: 960, y: lerp(560, 905, smooth((t - 0.7) / 0.8)), s: lerp(iconS, 0.36, smooth((t - 0.7) / 0.8)) * (1 + 0.03 * Math.sin(Math.min(t, 0.9) / 0.9 * Math.PI)), o: clamp(t / 0.4) * (1 - smooth((t - 1.6) / 0.5)) }
  const S = lerp(0.06, g.s * (1 + 0.015 * (t / T)), open)
  const cx = 960, cy = lerp(905, g.ay, open)
  const src = (s.from ?? 0) + Math.max(0, t - 1.1)
  st.dev.b = { kind: 'desk', w: 1280, h: 800, x: cx - 640 * S, y: cy - 400 * S, s: S, o: clamp((t - 1.1) / 0.3), src: frameFile(c, frameAt(c, src)), z: 2 }
}

// ------------------------------------------------------------------ sound events
const SOUND_OF = { bubble: 'pop', send: 'send', key: 'key', approval: 'card', born: 'hatch', grumpy: 'wake', 'tg-msg': 'notify', code: 'card', thought: 'shimmer' }
function soundEvents(tl) {
  const ev = []
  for (const s of tl.shots) {
    const t0 = s.f0 / FPS, T = s.n / FPS
    if (s.type === 'title') ev.push({ t: t0 + 0.1, type: 'page', gain: 0.9 })
    if (s.type === 'open') ev.push({ t: t0 + 0.25, type: 'logo', gain: 1 })
    if (s.type === 'end') ev.push({ t: t0 + 0.05, type: 'logo', gain: 0.8 })
    if (s.type === 'dock') ev.push({ t: t0 + 1.05, type: 'send', gain: 0.8 }, { t: t0 + 0.05, type: 'click', gain: 0.6 })
    if (!s.clip || s.mute) continue
    const sp = s.speed ?? 1
    const inShot = (ct) => { const t = (ct - s.src0) / sp; return t >= 0.03 && t < T - 0.05 ? t0 + t : null }
    const panOf = (x) => (x === undefined ? 0 : clamp(((x / GEO[s.kind].w) - 0.5) * 0.7, -0.45, 0.45))
    // feeding and gifts are marked when the pointer sets off; the food leaves the tray on the click that follows
    const actAt = (m) => (/^(feed|gift)-/.test(m.name) ? (s.c.marks.find((x) => x.name === 'click' && x.t >= m.t)?.t ?? m.t) : m.t)
    const taps = s.c.marks.filter((m) => /^poke|^feed|^gift/.test(m.name)).map(actAt)
    for (const m of s.c.marks) {
      const t = inShot(actAt(m))
      if (t === null) continue
      const pan = panOf(m.x)
      if (m.name === 'bubble' && m.burst) continue
      if (SOUND_OF[m.name] && !(s.quiet ?? []).includes(m.name)) ev.push({ t, type: SOUND_OF[m.name], pan, gain: m.name === 'key' ? 0.8 : m.name === 'thought' ? 0.6 : 1 })
      if (m.name === 'click' && !taps.some((x) => Math.abs(x - m.t) < 0.25)) ev.push({ t, type: 'click', pan, gain: 0.8 })
      if (/^poke/.test(m.name)) ev.push({ t, type: 'tap', pan: 0, gain: m.name === 'poke-n' ? 0.55 : 1 })
      if (s.kind === 'phone' && /^(feed|gift)-/.test(m.name)) {
        const no = /coriander|clock/.test(m.name)
        ev.push({ t: t + 0.04, type: 'toss', pan: 0.2 })
        ev.push({ t: t + 0.48, type: no ? 'nope' : 'land', pan: 0 })
        if (!no) ev.push({ t: t + 0.86, type: 'hearts', pan: 0 })
      }
      if (s.kind === 'desk' && /^feed-/.test(m.name)) ev.push({ t: t + 0.35, type: 'land', pan: 0, gain: 0.8 })
      if (/^on-/.test(m.name)) ev.push({ t, type: 'shimmer', pan: 0, gain: 0.9 })
    }
  }
  return ev.filter((e) => e.t >= 0)
}

// ------------------------------------------------------------------ rendering
function ff(args, o = {}) { return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1 << 28, ...o }) }
const X264 = ['-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-profile:v', 'high', '-level:v', '4.1', '-pix_fmt', 'yuv420p', '-g', '60', '-bf', '2',
  '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv']

async function renderVideo(tl, file, { browser, logoSvg, range }) {
  const [a, b] = range ?? [0, tl.frames]
  const workers = Math.max(2, Math.min(6, Math.floor(cpus().length / 3)))
  const per = Math.ceil((b - a) / workers)
  const parts = []
  const t0 = Date.now()
  let done = 0
  await Promise.all(Array.from({ length: workers }, async (_, w) => {
    const f0 = a + w * per, f1 = Math.min(b, f0 + per)
    if (f0 >= f1) return
    const part = `${file}.part${w}.mp4`
    parts[w] = part
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
    const page = await ctx.newPage()
    await page.goto(pathToFileURL(join(here, 'stage.html')).href)
    await page.evaluate((svg) => window.setLogo(svg), logoSvg)
    await page.evaluate(() => document.fonts.ready)
    const cdp = await ctx.newCDPSession(page)
    const enc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', ...X264, '-an', part], { stdio: ['pipe', 'inherit', 'inherit'] })
    const closed = new Promise((r, j) => enc.on('close', (c) => (c ? j(new Error('ffmpeg ' + c)) : r())))
    for (let f = f0; f < f1; f++) {
      await page.evaluate((st) => window.apply(st), frameState(tl, f))
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 95, optimizeForSpeed: true })
      if (!enc.stdin.write(Buffer.from(data, 'base64'))) await new Promise((r) => enc.stdin.once('drain', r))
      done++
      if (w === 0 && f % 150 === 0) process.stdout.write(`\r  frames ${done}/${b - a}  ${(done / ((Date.now() - t0) / 1000)).toFixed(1)} fps   `)
    }
    enc.stdin.end()
    await closed
    await ctx.close()
  }))
  process.stdout.write('\n')
  const list = `${file}.txt`
  writeFileSync(list, parts.filter(Boolean).map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'))
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', file])
  for (const p of parts.filter(Boolean)) rmSync(p, { force: true })
  rmSync(list, { force: true })
}

/** Integrated loudness, true peak and range of a file, as ffmpeg's loudnorm measures them. */
export function measure(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], { encoding: 'utf8' })
  return JSON.parse(r.stderr.match(/\{[^{}]*"input_i"[^{}]*\}/)[0])
}

/** Music + effects → wav → two-pass loudness normalisation to −16 LUFS, true peak under −1.5 dBTP. */
function makeSound(tl, wavOut, { quiet = false } = {}) {
  if (quiet) return quietSound(tl, wavOut)
  const dur = tl.frames / FPS
  const barF = BEAT_FRAMES * 4
  const energy = tl.acts.map((a) => [Math.round(a.f0 / barF), a.energy])
  const motifs = []
  for (const a of tl.acts) {
    if (a.energy < 1) continue
    const b0 = Math.round(a.f0 / barF) + 1, b1 = Math.round(a.f1 / barF)
    for (let b = b0; b + 4 <= b1; b += 8) motifs.push(b)
  }
  const endShot = tl.shots.find((s) => s.type === 'end')
  const end = Math.round((endShot ? endShot.f0 : tl.frames - barF * 2) / barF)
  const mus = music({ dur, start: 0, energy, motifs, end })
  const events = soundEvents(tl)
  const fx = effects(dur, events)
  const raw = wavOut.replace(/\.wav$/, '.raw.wav')
  mixdown(raw, dur, mus, fx)
  // a gentle peak limiter first (only the odd transient touches it), so the loudness step can stay linear
  const lim = wavOut.replace(/\.wav$/, '.lim.wav')
  ff(['-i', raw, '-af', 'alimiter=limit=0.56:attack=4:release=80:level=false', '-c:a', 'pcm_f32le', lim])
  const m = measure(lim)
  const af = `loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`
  ff(['-i', lim, '-af', af, '-c:a', 'pcm_s24le', wavOut])
  rmSync(raw, { force: true }); rmSync(lim, { force: true })
  writeFileSync(wavOut.replace(/\.wav$/, '.events.json'), JSON.stringify(events.map((e) => ({ ...e, t: +e.t.toFixed(3) })), null, 0))
  return { events, first: m }
}

// No music: only the interface sounds that mark a moment (her tap, food landing, a new outfit, hatching, waking up,
// a message arriving, the logo), soft, with silence between; peaks set to about -15 dBFS, no loudness normalising.
const QUIET = { logo: 0.8, tap: 1, land: 1, nope: 1, shimmer: 1, hatch: 1, wake: 1, notify: 1, send: 0.7 }
function quietSound(tl, wavOut) {
  const dur = tl.frames / FPS
  const events = soundEvents(tl).filter((e) => QUIET[e.type]).map((e) => ({ ...e, gain: (e.gain ?? 1) * QUIET[e.type] }))
  // one sound per moment: drop a sound that comes within 0.6 s of the one before it
  const kept = []
  for (const e of events.sort((a, b) => a.t - b.t)) if (!kept.length || e.t - kept.at(-1).t > 0.6) kept.push(e)
  const fx = effects(dur, kept)
  let peak = 0
  for (const b of [fx.L, fx.R]) for (let i = 0; i < b.length; i++) peak = Math.max(peak, Math.abs(b[i]))
  const g = Math.pow(10, -15 / 20) / (peak || 1)
  const raw = wavOut.replace(/\.wav$/, '.raw.wav')
  mixdown(raw, dur, { L: [], R: [] }, fx, { fadeIn: 0.05, fadeOut: 0.6, musicGain: 0, fxGain: g })
  ff(['-i', raw, '-af', 'aresample=48000', '-c:a', 'pcm_s24le', wavOut])
  rmSync(raw, { force: true })
  writeFileSync(wavOut.replace(/\.wav$/, '.events.json'), JSON.stringify(kept.map((e) => ({ ...e, t: +e.t.toFixed(3) })), null, 0))
  return { events: kept }
}

export async function makeFilms({ work, clips, root, chapter, short, long, cut }) {
  const out = join(work, 'film')
  mkdirSync(out, { recursive: true })
  const { loadPlaywright, launch } = await import('../browser.mjs')
  const pw = loadPlaywright()
  const browser = await launch(pw.chromium)
  const logoSvg = readFileSync(join(root, 'design/logo/whale/tile.svg'), 'utf8')
  const jobs = []
  if (cut) jobs.push(['cut90', CUT90, 'OpenFish 介绍视频 90秒.mp4'])
  else {
    if (!short || long) jobs.push(['long', FILM, 'OpenFish 介绍视频.mp4'])
    if (short || !long) jobs.push(['short', SHORT, 'OpenFish 介绍视频（短版）.mp4'])
  }
  try {
    for (const [name, list, title] of jobs) {
      const shots = list.map((s) => ({ ...s, clipsDir: clips }))
      let tl = timeline(shots, clips)
      let range
      if (chapter && name === 'long') {
        const sel = tl.shots.filter((s) => s.actName === chapter || String(s.act) === String(chapter) || s.id === chapter)
        if (!sel.length) throw new Error('no chapter ' + chapter + ': ' + [...new Set(tl.shots.map((s) => s.actName).filter(Boolean))].join(', '))
        range = [sel[0].f0, sel.at(-1).f0 + sel.at(-1).n]
      }
      if (chapter && name === 'short') continue
      console.log(`film ${name}: ${tl.shots.length} shots, ${(tl.frames / FPS).toFixed(1)} s${range ? `, rendering ${((range[1] - range[0]) / FPS).toFixed(1)} s of it` : ''}`)
      checkBars(tl)
      const video = join(out, `${name}${range ? '-' + chapter : ''}.video.mp4`)
      const t0 = Date.now()
      await renderVideo(tl, video, { browser, logoSvg, range })
      console.log(`  picture in ${((Date.now() - t0) / 1000).toFixed(0)} s`)
      const wav = join(out, `${name}.wav`)
      const { events } = makeSound(tl, wav, { quiet: name === 'cut90' })
      const final = join(out, `${name}${range ? '-' + chapter : ''}.mp4`)
      const aIn = range ? ['-ss', String(range[0] / FPS), '-t', String((range[1] - range[0]) / FPS), '-i', wav] : ['-i', wav]
      ff(['-i', video, ...aIn, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-shortest', '-movflags', '+faststart', '-metadata', `title=${title.replace(/\.mp4$/, '')}`, final])
      rmSync(video, { force: true })
      const m = measure(final)
      console.log(`  ${final}\n  loudness ${m.input_i} LUFS, true peak ${m.input_tp} dBTP, LRA ${m.input_lra} LU; ${events.length} sound events`)
      writeFileSync(join(out, `${name}.timeline.json`), JSON.stringify(tl.shots.map((s) => ({ id: s.id, type: s.type ?? 'clip', act: s.actName, clip: s.clip, line: s.line ?? s.title, t0: +(s.f0 / FPS).toFixed(2), dur: +(s.n / FPS).toFixed(2) })), null, 1))
    }
  } finally { await browser.close() }
}

function checkBars(tl) {
  const bar = BEAT_FRAMES * 4
  for (const a of tl.acts) if (a.f0 % bar) console.log(`  note: act ${a.name ?? a.act} starts off the bar (${(a.f0 / bar).toFixed(2)} bars)`)
}

export { soundEvents, frameState, makeSound }

/** Quick look without encoding: frames of the timeline drawn as stills (each shot's middle, or every n seconds) on one sheet. */
export async function stills({ work, clips, root, which = 'film', every, ids }) {
  const out = join(work, 'stills')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const list = (which === 'short' ? SHORT : FILM).map((s) => ({ ...s, clipsDir: clips }))
  const tl = timeline(list, clips)
  const { loadPlaywright, launch } = await import('../browser.mjs')
  const browser = await launch(loadPlaywright().chromium)
  const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage()
  await page.goto(pathToFileURL(join(here, 'stage.html')).href)
  await page.evaluate((svg) => window.setLogo(svg), readFileSync(join(root, 'design/logo/whale/tile.svg'), 'utf8'))
  let frames = []
  if (every) for (let f = 0; f < tl.frames; f += Math.round(every * FPS)) frames.push(f)
  else for (const s of tl.shots) if (!ids || ids.includes(s.id)) frames.push(...(ids ? [s.f0 + 6, s.f0 + (s.n >> 1), s.f0 + s.n - 3] : [s.f0 + (s.n >> 1)]))
  const files = []
  for (const f of frames) {
    await page.evaluate((st) => window.apply(st), frameState(tl, f))
    const file = join(out, `s${String(f).padStart(5, '0')}.jpg`)
    await page.screenshot({ path: file, type: 'jpeg', quality: 85 })
    files.push(file)
  }
  await browser.close()
  const cols = 4, w = 480, h = 270
  const sheet = join(work, `stills-${which}.jpg`)
  const rows = Math.ceil(files.length / cols)
  for (let r = 0; r * 24 < rows; r++) {
    const part = files.slice(r * 24 * cols, (r + 1) * 24 * cols)
    const args = part.flatMap((f) => ['-i', f])
    const g = part.map((_, i) => `[${i}:v]scale=${w}:${h}[v${i}]`).join(';') + ';' + part.map((_, i) => `[v${i}]`).join('') + `xstack=inputs=${part.length}:fill=white:layout=` + part.map((_, i) => `${(i % cols) * w}_${Math.floor(i / cols) * h}`).join('|')
    ff([...args, '-filter_complex', part.length > 1 ? g : `[0:v]scale=${w}:${h}`, sheet.replace(/\.jpg$/, `-${r}.jpg`)])
  }
  console.log(`${files.length} stills in ${out}; sheets ${sheet.replace(/\.jpg$/, '-*.jpg')}`)
  return { tl, frames, files }
}
