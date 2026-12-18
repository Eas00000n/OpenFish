// Records a Playwright page as a clip: a stream of JPEG frames at the page's full device scale (CDP screenshots in a
// tight loop, about 25 a second), each with its time, plus marks for what happened (clicks, bubbles arriving, …) and
// the path of the pointer. The film (film.mjs) cuts, frames and moves the camera over these clips; the sound track
// (sound.mjs) puts its effects on the marks. Times are seconds from the start of the clip.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const RECTS = { room: '.room-stage', meters: '.meters', care: '.care-grid', composer: '.composer', wardrobe: '.wardrobe', approval: '.approval-actions', born: '.born', card: '.setup-card, form.question', stats: '.st-chart' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)

/** Page-side watcher: reports new chat bubbles, approval cards, taps on her room… with the page's own clock. */
const WATCH = `(() => {
  const rules = [
    ['bubble', '.msg.pet'], ['user', '.msg.user'], ['typing', '.typing-bubble'], ['approval', '.approval-actions'],
    ['ping', '.room-stage .ping'], ['born', '.born'], ['thought', '.thought-body, .thought.open'], ['pop', '.popover, .care-pop, .go-menu, .wardrobe'],
  ]
  const seen = new WeakSet()
  const hit = (el) => {
    for (const [name, sel] of rules) {
      const list = el.matches?.(sel) ? [el] : [...(el.querySelectorAll?.(sel) ?? [])]
      for (const x of list) { if (seen.has(x)) continue; seen.add(x); window.__vev?.(name, Date.now(), (x.textContent || '').slice(0, 40)) }
    }
  }
  const start = () => new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) hit(n) })
    .observe(document.body, { childList: true, subtree: true })
  if (document.body) start(); else addEventListener('DOMContentLoaded', start)
})()`

/** Install on a fresh page before its first navigation. */
export async function prepare(page) {
  await page.exposeBinding('__vev', (_src, name, t, text) => page.__rec?.event(name, t, text))
  await page.addInitScript(WATCH)
}

export class Clip {
  constructor(page, name, dir, { dsf, kind }) {
    Object.assign(this, { page, name, kind, dsf })
    this.dir = join(dir, name)
    rmSync(this.dir, { recursive: true, force: true })
    mkdirSync(this.dir, { recursive: true })
    this.frames = []
    this.marks = []
    this.cursor = []
    this.writes = []
    this.held = false
    this.stopped = false
  }
  now() { return (Date.now() - this.t0) / 1000 }
  async start() {
    const vp = this.page.viewportSize()
    this.size = { w: vp.width, h: vp.height }
    this.cdp = await this.page.context().newCDPSession(this.page)
    this.t0 = Date.now()
    this.page.__rec = this
    this.loop = (async () => {
      while (!this.stopped) {
        if (this.held) { await sleep(40); continue }
        const ta = Date.now()
        let data
        try {
          ({ data } = await this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90, optimizeForSpeed: true, clip: { x: 0, y: 0, width: vp.width, height: vp.height, scale: this.dsf } }))
        } catch (e) { if (this.stopped) break; await sleep(30); continue }
        const tb = Date.now()
        const i = this.frames.length
        this.writes.push(writeFile(join(this.dir, `f${String(i).padStart(6, '0')}.jpg`), Buffer.from(data, 'base64')))
        this.frames.push(+(((ta + tb) / 2 - this.t0) / 1000).toFixed(4))
      }
    })()
    // where the parts the camera looks at are, twice a second (the film frames shots on them)
    this.rects = []
    const look = async () => {
      const r = await this.page.evaluate((sels) => {
        const o = {}
        for (const [k, sel] of Object.entries(sels)) {
          const e = [...document.querySelectorAll(sel)].find((x) => x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden')
          if (e) { const b = e.getBoundingClientRect(); o[k] = [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10) }
        }
        return o
      }, RECTS).catch(() => null)
      if (r) this.rects.push([+this.now().toFixed(3), r])
    }
    await look()
    this.looker = setInterval(() => { void look() }, 500)
    await sleep(120)
    return this
  }
  mark(name, extra) { const m = { name, t: +this.now().toFixed(3), ...(extra ?? {}) }; this.marks.push(m); return m }
  event(name, t, text) { if (this.t0 && t >= this.t0) this.marks.push({ name, t: +((t - this.t0) / 1000).toFixed(3), text, page: true }) }
  hold(on) { this.held = on; this.mark(on ? 'hold' : 'resume') }
  pointer(x, y, down = false) { this.cursor.push([+this.now().toFixed(3), Math.round(x * 10) / 10, Math.round(y * 10) / 10, down ? 1 : 0]) }
  async stop() {
    this.mark('end')
    clearInterval(this.looker)
    this.stopped = true
    await this.loop
    await Promise.all(this.writes)
    this.page.__rec = null
    await this.cdp.detach().catch(() => {})
    writeFileSync(join(this.dir, 'clip.json'), JSON.stringify({ name: this.name, kind: this.kind, dsf: this.dsf, size: this.size, frames: this.frames, marks: this.marks, cursor: this.cursor, rects: this.rects }))
    const d = this.frames.at(-1) ?? 0
    console.log(`  clip ${this.name}: ${this.frames.length} frames, ${d.toFixed(1)} s, ${(this.frames.length / Math.max(d, 0.1)).toFixed(1)} fps`)
  }
}

/** A pointer that moves like a person: eased glides, a short press. Every position goes into the clip. */
export function hand(page) {
  const vp = () => page.viewportSize()
  let at = null
  const rec = () => page.__rec
  const h = {
    get at() { return at },
    async glide(x, y, ms) {
      if (!at) { at = { x: vp().width * 0.62, y: vp().height * 0.72 }; await page.mouse.move(at.x, at.y); rec()?.pointer(at.x, at.y) }
      const d = Math.hypot(x - at.x, y - at.y)
      ms ??= Math.min(900, 280 + d * 0.9)
      const n = Math.max(6, Math.round(ms / 22))
      const from = { ...at }
      const t0 = Date.now()
      for (let i = 1; i <= n; i++) {
        const e = ease(i / n)
        // a slight arc, like a wrist
        const px = from.x + (x - from.x) * e
        const py = from.y + (y - from.y) * e - Math.sin(Math.PI * e) * Math.min(40, d * 0.06)
        await page.mouse.move(px, py)
        rec()?.pointer(px, py)
        const due = t0 + (ms * i) / n
        if (due > Date.now()) await sleep(due - Date.now())
      }
      at = { x, y }
    },
    async press(hold = 90) {
      rec()?.pointer(at.x, at.y, true)
      rec()?.mark('click', { x: at.x, y: at.y })
      await page.mouse.down()
      await sleep(hold)
      await page.mouse.up()
      rec()?.pointer(at.x, at.y, false)
    },
    async click(target, o = {}) {
      const loc = typeof target === 'string' ? page.locator(target).first() : target
      await loc.scrollIntoViewIfNeeded().catch(() => {})
      const b = await loc.boundingBox()
      if (!b) throw new Error('nothing to click: ' + target)
      const fx = o.fx ?? 0.5, fy = o.fy ?? 0.5
      await h.glide(b.x + b.width * fx, b.y + b.height * fy, o.ms)
      await sleep(o.settle ?? 120)
      await h.press()
      await sleep(o.after ?? 250)
    },
    async at2(x, y, o = {}) { await h.glide(x, y, o.ms); await sleep(o.settle ?? 100); await h.press(); await sleep(o.after ?? 200) },
    async drag(x1, y1, x2, y2, ms = 700) {
      await h.glide(x1, y1)
      rec()?.pointer(x1, y1, true)
      await page.mouse.down()
      const n = Math.round(ms / 22)
      const t0 = Date.now()
      for (let i = 1; i <= n; i++) {
        const e = ease(i / n)
        const px = x1 + (x2 - x1) * e, py = y1 + (y2 - y1) * e
        await page.mouse.move(px, py)
        rec()?.pointer(px, py, true)
        const due = t0 + (ms * i) / n
        if (due > Date.now()) await sleep(due - Date.now())
      }
      await page.mouse.up()
      rec()?.pointer(x2, y2, false)
      at = { x: x2, y: y2 }
    },
    /** Out of the way (the pointer leaves the picture slowly). */
    async rest(x, y) { await h.glide(x ?? vp().width * 0.97, y ?? vp().height * 0.97, 700) },
    async type(loc, text, delay = 85) {
      for (const ch of text) {
        await loc.pressSequentially(ch)
        rec()?.mark('key')
        await sleep(delay * (0.6 + Math.random() * 0.8))
      }
    },
  }
  return h
}
