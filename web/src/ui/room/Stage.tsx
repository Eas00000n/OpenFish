// Her room picture that reacts (SPEC4 §7, after the owner's live page): click her and she squashes, pulls a face and says
// something; her head, feet and tail each have their own lines. Food and presents fly to her from the tray and she eats,
// refuses, keeps or sleeps through them, as the server says. Pokes are sent to the server in batches, so she remembers.
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { CareEvent, CareItem, Lang, PetStatus, PokeReport, WeatherCond } from '../../api.ts'
import { r4 } from '../../api-r4.ts'
import { errText, toast, useStore } from '../../store.ts'
import { isHakimi, isWhale, petName, reducedMotion } from '../../util.ts'
import { t } from '../../i18n.ts'
import { Avatar } from '../Avatar.tsx'
import { bgUrl, footOrigin, isPj, monthArt, partAt, pick, sceneOf, spot, url, useLiveArt, type LiveArt, type Part } from './art.ts'
import { carePools, pokePools, say, siteLines, type Talk } from './lines.ts'
import { isMuted, setMuted, sfx, type Sfx } from './sound.ts'

export interface StageHandle { give(item: CareItem, button: HTMLElement, answer: Promise<CareEvent>): void }

const FX: Record<string, string> = { sleep: 'zzz', sick: 'steam', game_tv: 'glow', game_pc: 'glow', anime: 'glow', music: 'notes', eat: 'steam', cook: 'steam' }
const SKY: Record<WeatherCond, string> = { clear: 'clear', cloudy: 'cloud', fog: 'fog', drizzle: 'rain', rain: 'rain', snow: 'snow', storm: 'rain' }
export const COND_EMOJI: Record<WeatherCond, string> = { clear: '☀️', cloudy: '⛅', fog: '🌫️', drizzle: '🌦️', rain: '🌧️', snow: '🌨️', storm: '⛈️' }

export function phaseOf(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60
  return h >= 20 || h < 5.5 ? 'night' : h >= 17.5 ? 'dusk' : h < 7.5 ? 'dawn' : 'day'
}
export function useClock(ms = 60_000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const tm = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(tm) }, [ms])
  return now
}
/** 「大肥鱼现在在吃饭」, for screen readers and the group's windows. */
export function statusLine(name: string, status: PetStatus | null) {
  if (status?.asleep) return t('{name}现在在睡觉', { name })
  if (status?.text) return t('{name}现在：{what}', { name, what: status.text })
  return t('{name}现在在屋里', { name })
}

interface Pic { k: string; bg: string; me: string; layered: boolean }
type Particle = { k: string; c?: string; x: number; y: number; vx: number; vy: number; a: number; m: number; s: number }

export const Stage = forwardRef<StageHandle, { petId: string; onWardrobe?: () => void; tall?: boolean }>(function Stage({ petId, onWardrobe, tall }, ref) {
  const status = useStore(s => s.per[petId]?.status ?? null)
  const profile = useStore(s => s.per[petId]?.profile ?? null)
  const typing = useStore(s => !!s.per[petId]?.typing)
  const lastCare = useStore(s => s.per[petId]?.lastCare ?? null)
  const wardrobe = useStore(s => s.per[petId]?.wardrobe ?? null)
  const weather = useStore(s => s.weather)
  const lang = useStore(s => (s.pets.find(p => p.id === petId)?.lang ?? s.per[petId]?.config?.lang ?? 'zh-CN') as Lang)
  const char: 'whale' | 'hakimi' | 'other' = isHakimi(profile) ? 'hakimi' : isWhale(profile) ? 'whale' : 'other'
  const artChar: 'whale' | 'hakimi' = char === 'hakimi' ? 'hakimi' : 'whale'
  const art = useLiveArt(artChar)
  const now = useClock()
  const name = petName(profile)

  // ---- what to draw ----
  const [ov, setOv] = useState(false) // woken by pokes: grumpy for 25 s, then back to sleep
  const outfit = status?.outfit
  const hasArt = outfit ? !!outfit.art : char !== 'other'
  const defaultArt = char === 'hakimi' ? 'starry' : monthArt()
  const real = sceneOf(status)
  const scene = ov ? 'grumpy' : real
  const asleep = !!status?.asleep && !ov
  let pic: Pic | null = null
  if (hasArt && art) {
    const k = ov ? pick(art, 'grumpy', '') ?? pick(art, 'wake', '') ?? pick(art, real, outfit?.art ?? defaultArt) : pick(art, scene, isPj(scene) ? '' : outfit?.art ?? defaultArt)
    if (k) pic = art.flat.has(k) || !art.lay[k] ? { k, bg: url(k, undefined, art.base), me: '', layered: false } : { k, bg: bgUrl(art, k), me: url(k, 'base', art.base), layered: true }
  }
  const guest = art !== undefined && !pic // other creatures, a scene without art, or no layered art: the empty room and her avatar

  // two slots: the next picture fades in over the old one once it has loaded
  const [slots, setSlots] = useState<[Pic | null, Pic | null]>([null, null])
  const [front, setFront] = useState(0)
  const want = useRef('')
  const target = pic ? pic.bg + '|' + pic.me : ''
  useEffect(() => {
    if (!pic) return
    const cur = slots[front]
    if (cur && cur.bg + '|' + cur.me === target) return
    want.current = target
    const srcs = [pic.bg, pic.me].filter(Boolean)
    let left = srcs.length
    const p = pic
    const go = () => {
      if (--left || want.current !== target) return
      const back = cur ? 1 - front : front
      setSlots(s => { const n: [Pic | null, Pic | null] = [...s]; n[back] = p; return n })
      setFront(back)
      if (art && p.layered) for (const f of art.faces[p.k] ?? art.lay[p.k]?.faces ?? []) new Image().src = url(p.k, f, art.base)
    }
    for (const s of srcs) { const im = new Image(); im.onload = im.onerror = go; im.src = s }
  }, [target])
  const shown = slots[front]

  // ---- her face for a moment ----
  const [face, setFace] = useState<{ list: string[]; until: number } | null>(null)
  const faceT = useRef(0)
  const showFace = (list: string[] | null, ms: number) => {
    clearTimeout(faceT.current)
    setFace(list ? { list, until: Date.now() + ms } : null)
    if (list) faceT.current = window.setTimeout(() => setFace(null), ms)
  }
  const faceOf = (p: Pic | null) => {
    if (!p?.layered || !face || !art) return p?.me ?? ''
    const have = art.faces[p.k] ?? art.lay[p.k]?.faces ?? []
    const f = face.list.find(x => have.includes(x))
    return f ? url(p.k, f, art.base) : p.me
  }

  // ---- size of the stage (the crop decides where she is) ----
  const box = useRef<HTMLDivElement>(null)
  const [sz, setSz] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setSz({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setSz({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // ---- her lines (her own language) ----
  const talk = useRef<Talk>({ site: null, lang, last: '' })
  useEffect(() => {
    let stale = false
    talk.current.lang = lang
    talk.current.site = null
    if (char === 'whale' || char === 'hakimi') void siteLines(lang, char).then(l => { if (!stale && talk.current.lang === lang) talk.current.site = l })
    return () => { stale = true }
  }, [lang, char])
  const [bubble, setBubble] = useState<{ text: string; n: number; on: boolean }>({ text: '', n: 0, on: false })
  const sayT = useRef(0)
  const speak = (text: string) => {
    clearTimeout(sayT.current)
    setBubble(b => ({ text, n: b.n + 1, on: true }))
    sayT.current = window.setTimeout(() => setBubble(b => ({ ...b, on: false })), 2600)
  }

  // ---- squash, ping, particles ----
  const rm = reducedMotion()
  const bump = (c: 'poke' | 'mad') => {
    const el = box.current
    if (!el) return
    el.classList.remove('poke', 'mad'); void el.offsetWidth; el.classList.add(c)
  }
  const ping = (x: number, y: number) => {
    if (rm || !box.current) return
    const p = document.createElement('i')
    p.className = 'ping'; p.style.left = x + 'px'; p.style.top = y + 'px'
    box.current.appendChild(p); setTimeout(() => p.remove(), 500)
  }
  const cv = useRef<HTMLCanvasElement>(null)
  const parts = useRef<Particle[]>([])
  const fxRef = useRef('')
  fxRef.current = ov ? '' : FX[scene] ?? ''
  useEffect(() => {
    if (rm) return
    const c = cv.current, el = box.current
    if (!c || !el) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    let raf = 0, tick = 0
    const size = () => { const d = devicePixelRatio || 1; c.width = el.clientWidth * d; c.height = el.clientHeight * d; ctx.setTransform(d, 0, 0, d, 0, 0) }
    size()
    const ro = new ResizeObserver(size); ro.observe(el)
    const heart = (p: Particle, f: number) => {
      const s = p.s * (1 + f * .3), x = p.x + Math.sin(p.a / 10) * 4, y = p.y
      ctx.fillStyle = p.c!; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, y + s * .4)
      ctx.bezierCurveTo(x - s * .95, y - s * .2, x - s * .5, y - s * .9, x, y - s * .32); ctx.bezierCurveTo(x + s * .5, y - s * .9, x + s * .95, y - s * .2, x, y + s * .4); ctx.fill(); ctx.stroke()
    }
    const star = (p: Particle, f: number) => {
      const s = p.s * (1 - f * .5)
      ctx.fillStyle = p.c!; ctx.beginPath()
      for (let i = 0; i < 8; i++) { const r = i % 2 ? s * .4 : s, a = i * Math.PI / 4 + p.a / 26; ctx.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r) }
      ctx.closePath(); ctx.fill()
    }
    const frame = () => {
      const w = el.clientWidth, h = el.clientHeight, fx = fxRef.current
      ctx.clearRect(0, 0, w, h); tick++
      const k = Math.max(.6, Math.min(1.2, w / 420)) // smaller particles on a small stage
      if (fx === 'zzz' && tick % 70 === 0) parts.current.push({ k: 'z', x: w * (.53 + Math.random() * .06), y: h * .4, vx: .22, vy: -.32, a: 0, m: 230, s: (13 + Math.random() * 9) * k })
      if (fx === 'steam' && tick % 16 === 0) parts.current.push({ k: 'o', x: w * (.45 + Math.random() * .1), y: h * .6, vx: (Math.random() - .5) * .15, vy: -.28, a: 0, m: 150, s: (5 + Math.random() * 7) * k })
      if (fx === 'notes' && tick % 55 === 0) parts.current.push({ k: Math.random() < .5 ? '♪' : '♫', x: w * (.47 + Math.random() * .1), y: h * .42, vx: (Math.random() - .4) * .3, vy: -.4, a: 0, m: 200, s: (15 + Math.random() * 8) * k })
      parts.current = parts.current.filter(p => ++p.a < p.m)
      for (const p of parts.current) {
        p.x += p.vx; p.y += p.vy
        const f = p.a / p.m, al = f < .15 ? f / .15 : 1 - (f - .15) / .85
        ctx.globalAlpha = Math.max(0, al) * .9
        if (p.k === 'h') heart(p, f)
        else if (p.k === 's') star(p, f)
        else if (p.k === 'o') { ctx.fillStyle = '#fff'; ctx.globalAlpha *= .35; ctx.beginPath(); ctx.arc(p.x + Math.sin(p.a / 12) * 4, p.y, p.s * (1 + f), 0, 7); ctx.fill() }
        else { ctx.fillStyle = '#fff'; ctx.font = '700 ' + Math.round(p.s * (1 + f * .5)) + 'px sans-serif'; ctx.fillText(p.k, p.x + Math.sin(p.a / 16) * 5, p.y) }
      }
      ctx.globalAlpha = 1
      raf = requestAnimationFrame(frame)
    }
    const vis = () => { cancelAnimationFrame(raf); if (!document.hidden) raf = requestAnimationFrame(frame) }
    document.addEventListener('visibilitychange', vis)
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener('visibilitychange', vis) }
  }, [rm])
  const hearts = (x: number, y: number, n: number) => {
    if (rm) return
    for (let i = 0; i < n; i++) parts.current.push({ k: 'h', c: i % 2 ? '#ffd1dc' : '#ff8fae', x: x + (Math.random() - .5) * 70, y: y - 10 - Math.random() * 26, vx: (Math.random() - .5) * .5, vy: -.55 - Math.random() * .45, a: -i * 5, m: 85 + Math.random() * 30, s: 9 + Math.random() * 6 })
  }
  const stars = (x: number, y: number, n: number) => {
    if (rm) return
    for (let i = 0; i < n; i++) { const a = Math.PI * 2 * i / n + Math.random() * .5, v = .9 + Math.random() * 1.1; parts.current.push({ k: 's', c: i % 3 ? '#ffe9a3' : '#fff', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - .25, a: 0, m: 42 + Math.random() * 26, s: 6 + Math.random() * 6 }) }
  }

  // ---- pokes ----
  const pk = useRef({ times: [] as number[], quiet: 0, ovUntil: 0, ovTimer: 0, report: [] as PokeReport['pokes'], woke: false, annoyed: false })
  useEffect(() => {
    const flush = () => {
      const p = pk.current
      if (!p.report.length) return
      const rep: PokeReport = { pokes: p.report.splice(0), ...(p.woke ? { woke: true } : {}), ...(p.annoyed ? { annoyed: true } : {}) }
      p.woke = p.annoyed = false
      r4.poke(rep, petId).catch(() => { /* an older server: she just won't remember */ })
    }
    const tm = setInterval(flush, 2000)
    return () => { clearInterval(tm); flush(); clearTimeout(pk.current.ovTimer) }
  }, [petId])
  const guestRef = useRef<HTMLDivElement>(null)
  /** Where on her the point is, and the art key it was measured on. */
  const partOf = (x: number, y: number): Part | null => {
    if (!shown?.layered || !art) return null
    return partAt(art, shown.k, x, y, sz.w, sz.h)
  }
  const poke = (x: number, y: number) => {
    const p = pk.current, nowMs = Date.now()
    if (nowMs < p.quiet) return
    ping(x, y)
    p.times = p.times.filter(tm => nowMs - tm < 6000); p.times.push(nowMs)
    const n = p.times.length, sc = scene
    const part = guest ? null : partOf(x, y)
    p.report.push({ part: guest ? 'any' : part ?? (shown?.layered ? 'off' : 'any'), ts: nowMs })
    if (sc === 'sleep' && !ov && n >= 6) { // poked awake: up for a little while, then back to sleep
      setOv(true); p.ovUntil = nowMs + 25_000; p.times = []; p.woke = true
      bump('mad'); sfx('mad'); speak(say(talk.current, pokePools('grumpy', null, false, char))); showFace(['peek', 'angry'], 25_000)
      clearTimeout(p.ovTimer)
      p.ovTimer = window.setTimeout(() => { setOv(false); showFace(null, 0); speak(say(talk.current, pokePools('sleep', null, false, char))) }, 25_000)
      return
    }
    if (!ov && sc !== 'sleep' && n >= 8) {
      bump('mad'); sfx('mad'); showFace(['angry'], 2600); speak(say(talk.current, char !== 'other' ? ['angry', 'g:angry'] : ['g:angry']))
      p.times = []; p.quiet = nowMs + 2500; p.annoyed = true
      return
    }
    bump('poke')
    const r = Math.random()
    sfx(sc === 'sleep' ? 'sleep' : ov ? 'mad' : (part ?? 'body') as Sfx)
    if (sc === 'sleep') showFace(n >= 3 ? ['peek', 'frown'] : part === 'head' ? (r < .6 ? ['smile', 'frown'] : ['frown']) : part === 'feet' || part === 'tail' ? ['frown', 'peek'] : r < .3 ? ['smile', 'frown'] : ['frown'], 1900)
    else if (ov) showFace(['angry', 'surprise', 'peek'], Math.max(1900, p.ovUntil - nowMs))
    else if (part === 'head') showFace(['happy', 'surprise'], 1900)
    else if (part === 'feet') showFace(r < .6 ? ['happy', 'surprise'] : ['surprise', 'happy'], 1900)
    else if (part === 'tail') showFace(r < .5 ? ['angry', 'surprise'] : ['surprise', 'angry'], 1900)
    else showFace(n === 1 ? ['surprise', 'happy'] : r < .5 ? ['happy', 'surprise'] : ['surprise', 'happy'], 1900)
    speak(say(talk.current, pokePools(sc, part, ov, char)))
  }
  const onPointer = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const r = box.current!.getBoundingClientRect()
    poke(e.clientX - r.left, e.clientY - r.top)
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    const [x, y] = target2(1, 0)
    poke(x, y - (sz.h * .12))
  }

  // ---- handing her things ----
  /** Where something lands: her mouth (food) or her arms (a present); the avatar for other creatures. */
  const target2 = (v: 1 | 2, drop: number): [number, number] => {
    if (guest && guestRef.current && box.current) {
      const g = guestRef.current.getBoundingClientRect(), b = box.current.getBoundingClientRect()
      return [g.left - b.left + g.width / 2, g.top - b.top + g.height * (v === 2 ? .62 : .7)]
    }
    return spot(art ?? null, shown?.layered ? shown.k : null, v, drop, sz.w, sz.h)
  }
  type Then = 'eat' | 'pop' | 'rest' | 'fling' | 'back' | 'linger'
  /** The sticker flies from `from` to (x, y) on the stage; `land` once it is there; then what happens to it. */
  const toss = (from: DOMRect, content: Node, x: number, y: number, btn: HTMLElement | null) => {
    const sr = box.current!.getBoundingClientRect()
    const m = document.createElement('i')
    m.className = 'morsel'; m.appendChild(content)
    m.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px`
    if (rm || !m.animate) {
      return { landed: Promise.resolve(), then: (_t: Then) => { btn?.classList.remove('gone') } }
    }
    document.body.appendChild(m)
    btn?.classList.add('gone')
    const back = () => btn?.classList.remove('gone')
    const dx = sr.left + x - (from.left + from.width / 2), dy = sr.top + y - (from.top + from.height / 2)
    const T = `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px)`
    const end = (kf: Keyframe[], o: KeyframeAnimationOptions, d: number) => { m.animate(kf, o).onfinish = () => { m.remove(); setTimeout(back, d) } }
    const home = (ms: number, spin: number) => end([{ transform: T + ' scale(.95)' }, { transform: `translate(0,0) rotate(${spin}deg) scale(1)` }], { duration: ms, easing: 'cubic-bezier(.5,0,.6,1)', fill: 'forwards' }, 0)
    const landed = new Promise<void>(res => {
      m.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${(dx * .5).toFixed(1)}px,${(dy * .55 - 50).toFixed(1)}px) scale(1.2) rotate(-10deg)`, offset: .5 },
        { transform: T + ' scale(.95)' }], { duration: 460, easing: 'cubic-bezier(.3,.5,.4,1)', fill: 'forwards' }).onfinish = () => res()
    })
    const then = (how: Then) => {
      if (how === 'eat') end([{ transform: T + ' scale(.95)' }, { transform: T + ' scale(.68) rotate(8deg)', offset: .3 }, { transform: T + ' scale(.4) rotate(-6deg)', offset: .62 }, { transform: T + ' scale(0)' }], { duration: 470, easing: 'steps(1,end)', fill: 'forwards' }, 350)
      else if (how === 'pop') end([{ transform: T + ' scale(.95)', opacity: 1 }, { transform: T + ' scale(1.3) rotate(6deg)', opacity: 1, offset: .35 }, { transform: T + ' scale(.5)', opacity: 0 }], { duration: 420, easing: 'ease-out', fill: 'forwards' }, 350)
      else if (how === 'rest') end([{ transform: T + ' scale(.95)', opacity: 1 }, { transform: T + ' translateY(16px) scale(.7) rotate(-8deg)', opacity: 0 }], { duration: 700, easing: 'ease-in', fill: 'forwards' }, 350)
      else if (how === 'fling') home(380, -300)
      else setTimeout(() => home(520, -20), how === 'linger' ? 700 : 420)
    }
    return { landed, then }
  }
  /** What she does once it reached her (the server already said what). quiet: no line (it came from the chat). */
  const react = (ev: CareEvent, x: number, y: number, quiet: boolean): Then => {
    const cross = ov, line = () => { if (!quiet) speak(say(talk.current, carePools(ev, scene, cross, char), { food: ev.name })) }
    if (ev.kind === 'gift') {
      if (ev.outcome === 'asleep') { bump('poke'); sfx('sleep'); showFace(['smile', 'frown'], 1900); line(); return 'rest' }
      if (ev.outcome === 'declined') {
        if (scene === 'sleep') { bump('poke'); sfx('sleep'); showFace(['frown', 'peek'], 1900); line(); return 'linger' }
        bump('mad'); sfx('mad'); showFace(['angry', 'surprise'], 2400); line(); return 'fling'
      }
      bump('poke'); sfx(ev.item === 'token' ? 'coin' : 'gift'); stars(x, y, ev.item === 'token' ? 12 : 8)
      if (cross) showFace(['surprise', 'angry', 'peek'], Math.max(1900, pk.current.ovUntil - Date.now()))
      else showFace(ev.many ? ['surprise', 'happy'] : ['happy', 'surprise'], 2400)
      line(); return 'pop'
    }
    switch (ev.outcome) {
      case 'ate': case 'drank': {
        bump('poke'); sfx(ev.kind === 'drink' ? 'gulp' : 'munch')
        if (cross) showFace(['angry', 'surprise', 'peek'], Math.max(1900, pk.current.ovUntil - Date.now()))
        else showFace((ev.love ?? 1) > 0 ? ['happy', 'surprise'] : ['surprise', 'happy'], 2400)
        setTimeout(() => { line(); if ((ev.love ?? 1) > 0 && !cross) { sfx('yum'); hearts(x, y - 30, (ev.love ?? 1) * 3) } }, rm ? 0 : 380)
        return 'eat'
      }
      case 'dislike': bump('mad'); sfx('mad'); showFace(['angry', 'surprise'], 2400); line(); return 'fling'
      case 'asleep': bump('poke'); sfx('sleep'); showFace(Math.random() < .6 ? ['smile', 'frown'] : ['frown', 'peek'], 1900); line(); return 'linger'
      default: bump('poke'); sfx('nope'); showFace(['surprise'], 1900); line(); return 'back' // full, or too much within the hour
    }
  }
  const morselOf = (icon: string | undefined, emoji: string) => {
    if (icon) { const im = document.createElement('img'); im.src = icon; im.alt = ''; return im }
    const s = document.createElement('span'); s.textContent = emoji; return s
  }
  useImperativeHandle(ref, () => ({
    give(item, btn, answer) {
      if (!box.current) return
      const tile = (btn.querySelector('.care-tile') as HTMLElement | null) ?? btn
      // where it goes, guessed before the answer (the answer decides what happens there)
      const fullness = status?.fullness ?? 100 - (status?.hunger ?? 0)
      const how = item.kind === 'gift' ? '' : asleep ? 'sleep' : item.love < 0 ? 'no' : item.kind === 'food' && fullness >= 92 ? 'full' : 'eat'
      const [x, y0] = item.kind === 'gift' ? target2(1, 0) : target2(2, .2)
      const y = Math.min(sz.h - 30, y0 + (how === 'sleep' ? 46 : how === 'no' || how === 'full' ? 30 : 0))
      const content = tile.querySelector('img, .emoji')?.cloneNode(true) ?? morselOf(item.icon, item.emoji)
      const fly = toss(tile.getBoundingClientRect(), content, x, y, btn)
      Promise.all([answer, fly.landed]).then(([ev]) => fly.then(react(ev, x, y, false)), e => { fly.then('back'); toast(errText(e), 'error') })
    },
  }))
  // fed or given something from the chat (or she ate what was offered in words): it flies in from below, no canned line
  const seen = useRef(lastCare?.id ?? '')
  useEffect(() => {
    const ev = lastCare
    if (!ev || ev.id === seen.current) return
    seen.current = ev.id
    if (ev.from === 'room' || Date.now() - ev.ts > 15_000 || !box.current) return
    const b = box.current.getBoundingClientRect()
    const [x, y] = ev.kind === 'gift' ? target2(1, 0) : target2(2, .2)
    const size = Math.max(34, Math.min(52, b.width / 9))
    const fly = toss(new DOMRect(b.left + b.width / 2 - size / 2, b.bottom - size - 6, size, size), morselOf(ev.icon, ev.emoji), x, y, null)
    void fly.landed.then(() => fly.then(react(ev, x, y, true)))
  }, [lastCare?.id])

  // ---- sound button ----
  const [mute, setMute] = useState(isMuted())
  const toggleSound = () => { const m = !mute; setMuted(m); setMute(m); if (!m) sfx('head') }

  // ---- labels ----
  const phase = asleep || scene === 'grumpy' ? 'night' : phaseOf(new Date(now))
  const w = weather?.now
  const sky = w ? SKY[w.cond] : 'clear'
  const choice = outfit && wardrobe?.choices.find(c => c.id === outfit.id)
  // asleep (or just woken) she is drawn in her pyjamas: the label says so, not the day's outfit
  const pj = !!pic && pic.k.endsWith('-pj')
  const outfitName = pj ? t('睡衣') : choice?.name ?? outfit?.name ?? ''
  const hint = guest ? t('（点一下{name}会有反应）', { name }) : t('（点一下她会有反应）')
  const meSrc = shown ? faceOf(shown) : ''
  const origin = shown?.layered && art ? footOrigin(art, shown.k, sz.w, sz.h) : '50% 100%'

  return (
    <div ref={box} className={'stage room-stage ' + phase + (asleep ? ' asleep' : '') + (tall ? ' tall' : '')} data-scene={scene} data-sky={sky} data-fx={ov ? '' : FX[scene] ?? ''}>
      {slots.map((s, i) => s && (
        <div key={i} className={'art' + (i === front ? ' on' : '')} data-k={s.k}>
          <img className={'bg' + (s.layered ? '' : ' mv')} src={s.bg} alt="" draggable={false} />
          {s.layered && <img className="me mv" src={i === front ? meSrc : s.me} alt="" draggable={false} style={{ transformOrigin: i === front ? origin : undefined }} />}
        </div>
      ))}
      {guest && (
        <div className="art on guest-room">
          <img className="bg" src="/art/scenes/room.webp" alt="" draggable={false} />
          <div className="guest"><div ref={guestRef} className="me mv guest-me"><Avatar profile={profile} size={120} className="guest-avatar" /></div></div>
        </div>
      )}
      <div className="tint" />
      <div className="lamp" />
      <div className="glow" />
      <div className="sky" />
      <canvas ref={cv} aria-hidden="true" />
      <div className="hit" role="button" tabIndex={0} aria-label={statusLine(name, status) + hint} onPointerDown={onPointer} onKeyDown={onKey} />
      <p className={'say' + (bubble.on ? ' on' : '')} role="status" aria-live="polite">{bubble.text}</p>
      {typing && !asleep && scene !== 'grumpy' && <div className="typing" aria-hidden="true"><i /><i /><i /></div>}
      <div className="stage-chips">
        {(outfit || w) && (
          <button type="button" className="chip outfit-chip" onClick={onWardrobe} disabled={!onWardrobe}
            aria-label={pj ? t('现在穿着睡衣。打开衣柜') : outfitName ? t('今天穿：{name}。打开衣柜', { name: outfitName }) : t('打开衣柜')} title={t('衣柜')}>
            {w && <span className="wx">{COND_EMOJI[w.cond] === '☀️' && !w.isDay ? '🌙' : COND_EMOJI[w.cond]} {Math.round(w.tempC)}°</span>}
            {outfit && <span className="of"><span aria-hidden="true">{pj ? '🌙' : outfit.emoji}</span> {outfitName}</span>}
          </button>
        )}
        <button type="button" className={'chip snd' + (mute ? ' off' : '')} onClick={toggleSound} aria-pressed={!mute}
          aria-label={mute ? t('打开音效') : t('关掉音效')} title={mute ? t('打开音效') : t('关掉音效')}>
          <svg className="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
            {mute ? <path d="M16 9.5l5 5M21 9.5l-5 5" /> : <path d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" />}
          </svg>
        </button>
      </div>
    </div>
  )
})
