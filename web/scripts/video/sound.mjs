// The film's sound, made here from nothing but arithmetic (no samples, no downloads, nothing to license): a calm piece
// in D major at 90 bpm (a four-bar loop D – Bm – G – A, a small pentatonic motif that comes back in each act and
// resolves on D at the end) and soft interface sounds placed on the events of the picture.
// Everything stays consonant on purpose: every pitched effect is a note of D major pentatonic.
import { writeFileSync } from 'node:fs'

export const SR = 48000
export const BPM = 90
export const BEAT = 60 / BPM
export const BAR = BEAT * 4

const midi = (m) => 440 * Math.pow(2, (m - 69) / 12)
const N = { D2: 38, E2: 40, 'F#2': 42, G2: 43, A2: 45, B2: 47, D3: 50, E3: 52, 'F#3': 54, G3: 55, A3: 57, B3: 59, 'C#4': 61, D4: 62, E4: 64, 'F#4': 66, G4: 67, A4: 69, B4: 71, 'C#5': 73, D5: 74, E5: 76, 'F#5': 78, G5: 79, A5: 81, B5: 83, 'C#6': 85, D6: 86, E6: 88, 'F#6': 90, A6: 93, B6: 95, D7: 98, E7: 100 }
const PENTA_HI = [N.A5, N.B5, N.D6, N.E6, N['F#6'], N.A6]

// ------------------------------------------------------------------ small synth kit
let seed = 20261218
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
const noise = () => rnd() * 2 - 1

class Stereo {
  constructor(n) { this.L = new Float32Array(n); this.R = new Float32Array(n); this.n = n }
  /** Add a mono buffer at time t (s), panned (-1..1, equal power) with gain. */
  put(t, buf, pan = 0, gain = 1) {
    const i0 = Math.round(t * SR)
    const a = (pan + 1) * Math.PI / 4
    const gl = Math.cos(a) * gain * Math.SQRT2, gr = Math.sin(a) * gain * Math.SQRT2
    for (let i = 0; i < buf.length; i++) { const j = i0 + i; if (j < 0 || j >= this.n) continue; this.L[j] += buf[i] * gl; this.R[j] += buf[i] * gr }
  }
  putSt(t, L, R, gain = 1) {
    const i0 = Math.round(t * SR)
    for (let i = 0; i < L.length; i++) { const j = i0 + i; if (j < 0 || j >= this.n) continue; this.L[j] += L[i] * gain; this.R[j] += R[i] * gain }
  }
  mix(o, g = 1) { for (let i = 0; i < this.n; i++) { this.L[i] += o.L[i] * g; this.R[i] += o.R[i] * g } }
}

/** One-pole low pass / high pass in place. */
function lp(buf, fc) { const a = 1 - Math.exp(-2 * Math.PI * fc / SR); let y = 0; for (let i = 0; i < buf.length; i++) { y += a * (buf[i] - y); buf[i] = y } return buf }
function hp(buf, fc) { const a = Math.exp(-2 * Math.PI * fc / SR); let y = 0, x0 = 0; for (let i = 0; i < buf.length; i++) { const x = buf[i]; y = a * (y + x - x0); x0 = x; buf[i] = y } return buf }
/** State-variable band pass with a moving centre (f(i) in Hz), q ~ 0.5..5 */
function bp(buf, f, q = 1.2) {
  let low = 0, band = 0
  for (let i = 0; i < buf.length; i++) {
    const fc = typeof f === 'function' ? f(i / SR) : f
    const F = 2 * Math.sin(Math.PI * Math.min(fc, SR / 6) / SR)
    const high = buf[i] - low - band / q
    band += F * high; low += F * band
    buf[i] = band
  }
  return buf
}

/** Electric piano (two-operator FM with a faint tine), the voice of the motif. */
function ep(freq, dur, vel = 1) {
  const n = Math.round((dur + 2.2) * SR), out = new Float32Array(n)
  let pc = 0, pm = 0, pt = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const idx = 0.25 + 1.6 * Math.exp(-t / 0.35)
    const m = Math.sin(pm) * idx
    const rel = t > dur ? Math.exp(-(t - dur) / 0.45) : 1
    const env = Math.min(1, t / 0.004) * Math.exp(-t / 1.6) * rel
    const tine = Math.sin(pt) * 0.06 * Math.exp(-t / 0.08)
    out[i] = (Math.sin(pc + m) + tine) * env * vel
    pc += 2 * Math.PI * freq / SR; pm += 2 * Math.PI * freq / SR; pt += 2 * Math.PI * freq * 7 / SR
  }
  return out
}
/** A soft bell (a few inharmonic partials). */
function bell(freq, dur = 3, vel = 1) {
  const parts = [[1, 1, 2.6], [2, 0.42, 1.5], [2.76, 0.22, 0.9], [4.07, 0.1, 0.5], [5.43, 0.05, 0.3]]
  const n = Math.round(dur * SR), out = new Float32Array(n)
  for (const [r, a, d] of parts) { const w = 2 * Math.PI * freq * r / SR; for (let i = 0; i < n; i++) { const t = i / SR; out[i] += Math.sin(w * i) * a * Math.exp(-t / d) * Math.min(1, t / 0.002) } }
  for (let i = 0; i < n; i++) out[i] *= vel * 0.55
  return out
}
/** Plucked string (Karplus–Strong), warm. */
function pluck(freq, dur = 1.6, vel = 1, bright = 0.5) {
  const n = Math.round(dur * SR), out = new Float32Array(n)
  const L = Math.max(2, Math.round(SR / freq)), ring = new Float32Array(L)
  for (let i = 0; i < L; i++) ring[i] = noise()
  lp(ring, 1500 + bright * 3000)
  let p = 0
  const decay = 0.996
  for (let i = 0; i < n; i++) {
    const a = ring[p], b = ring[(p + 1) % L]
    const y = (a + b) * 0.5 * decay
    ring[p] = y; p = (p + 1) % L
    out[i] = a * vel * Math.min(1, i / 40)
  }
  return lp(out, 2600)
}
/** Pad: detuned saws through a gentle low pass, slow in and out. Returns [L, R]. */
function pad(notes, dur, vel = 1, cutoff = 900) {
  const n = Math.round((dur + 2.5) * SR), L = new Float32Array(n), R = new Float32Array(n)
  for (const m of notes) {
    const f = midi(m)
    for (const [det, buf] of [[-7, L], [5, L], [7, R], [-4, R], [0, L], [0, R]]) {
      const w = f * Math.pow(2, det / 1200) / SR
      let ph = rnd()
      for (let i = 0; i < n; i++) { ph += w; if (ph >= 1) ph -= 1; buf[i] += (2 * ph - 1) * 0.16 }
    }
  }
  for (const buf of [L, R]) {
    lp(buf, cutoff); lp(buf, cutoff * 1.4)
    for (let i = 0; i < n; i++) {
      const t = i / SR
      const env = Math.min(1, t / 0.6) * (t > dur ? Math.max(0, 1 - (t - dur) / 2.4) : 1)
      buf[i] *= env * vel / Math.sqrt(notes.length)
    }
  }
  return [L, R]
}
function bass(freq, dur, vel = 1) {
  const n = Math.round((dur + 0.4) * SR), out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const env = Math.min(1, t / 0.025) * (t > dur ? Math.exp(-(t - dur) / 0.12) : 1) * (0.75 + 0.25 * Math.exp(-t / 0.4))
    const ph = 2 * Math.PI * freq * t
    out[i] = (Math.sin(ph) + 0.22 * Math.sin(2 * ph) + 0.06 * Math.sin(3 * ph)) * env * vel
  }
  return out
}
function kick(vel = 1) {
  const n = Math.round(0.45 * SR), out = new Float32Array(n)
  let ph = 0
  for (let i = 0; i < n; i++) { const t = i / SR; const f = 46 + 70 * Math.exp(-t / 0.035); ph += 2 * Math.PI * f / SR; out[i] = Math.sin(ph) * Math.exp(-t / 0.16) * vel * Math.min(1, i / 30) }
  return out
}
function shaker(vel = 1, len = 0.05) {
  const n = Math.round(len * 2.5 * SR), out = new Float32Array(n)
  for (let i = 0; i < n; i++) { const t = i / SR; out[i] = noise() * Math.min(1, t / 0.006) * Math.exp(-t / len) }
  hp(out, 5000); lp(out, 11000)
  for (let i = 0; i < n; i++) out[i] *= vel
  return out
}
function rim(vel = 1) {
  const n = Math.round(0.12 * SR), out = new Float32Array(n)
  for (let i = 0; i < n; i++) { const t = i / SR; out[i] = (noise() * 0.5 + Math.sin(2 * Math.PI * 1650 * t) * 0.6) * Math.exp(-t / 0.018) }
  bp(out, 1900, 1.5)
  for (let i = 0; i < n; i++) out[i] *= vel
  return out
}
function whoosh(dur, f0, f1, vel = 1, q = 0.9) {
  const n = Math.round(dur * SR), out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = noise()
  bp(out, (t) => f0 * Math.pow(f1 / f0, Math.min(1, t / dur)), q)
  for (let i = 0; i < n; i++) { const x = i / n; out[i] *= Math.sin(Math.PI * Math.pow(x, 0.7)) * vel }
  return out
}
function blip(freq, len = 0.09, vel = 1, drop = 1.45) {
  const n = Math.round((len * 4) * SR), out = new Float32Array(n)
  let ph = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const f = freq * (1 + (drop - 1) * Math.exp(-t / 0.012))
    ph += 2 * Math.PI * f / SR
    out[i] = (Math.sin(ph) + 0.18 * Math.sin(2 * ph)) * Math.exp(-t / len) * Math.min(1, t / 0.0015) * vel
  }
  return out
}
function tick(vel = 1, f = 3200) {
  const n = Math.round(0.03 * SR), out = new Float32Array(n)
  for (let i = 0; i < n; i++) { const t = i / SR; out[i] = (noise() * 0.6 + Math.sin(2 * Math.PI * f * t) * 0.5) * Math.exp(-t / 0.004) }
  bp(out, f, 1.2)
  for (let i = 0; i < n; i++) out[i] *= vel
  return out
}

/** Freeverb (Jezar's tunings), stereo, in place on a copy; returns [L, R] of the wet signal only. */
function reverb(L, R, room = 0.82, damp = 0.35) {
  const k = SR / 44100
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], alls = [556, 441, 341, 225]
  const fb = room * 0.28 + 0.7, d1 = damp * 0.4, d2 = 1 - d1
  const run = (inp, spread) => {
    const n = inp.length, out = new Float32Array(n)
    const cs = combs.map((c) => ({ b: new Float32Array(Math.round((c + spread) * k)), p: 0, s: 0 }))
    const as = alls.map((c) => ({ b: new Float32Array(Math.round((c + spread) * k)), p: 0 }))
    for (let i = 0; i < n; i++) {
      const x = inp[i] * 0.015
      let y = 0
      for (const c of cs) { const o = c.b[c.p]; c.s = o * d2 + c.s * d1; c.b[c.p] = x + c.s * fb; if (++c.p >= c.b.length) c.p = 0; y += o }
      for (const a of as) { const o = a.b[a.p]; const v = -y + o; a.b[a.p] = y + o * 0.5; if (++a.p >= a.b.length) a.p = 0; y = v }
      out[i] = y * 3
    }
    return out
  }
  return [run(L, 0), run(R, 23)]
}

// ------------------------------------------------------------------ the music
const PROG = [
  { bass: N.D2, pad: [N['F#3'], N.A3, N['C#4'], N.E4], arp: [N.D4, N['F#4'], N.A4, N['C#5'], N.E5, N.A4] },
  { bass: N.B2, pad: [N['F#3'], N.A3, N.D4, N['F#4']], arp: [N.B3, N.D4, N['F#4'], N.A4, N.D5, N['F#4']] },
  { bass: N.G2, pad: [N['F#3'], N.B3, N.D4, N.G4], arp: [N.G3, N.B3, N.D4, N['F#4'], N.B4, N.D4] },
  { bass: N.A2, pad: [N.E3, N.A3, N.B3, N.E4], arp: [N.A3, N.B3, N.E4, N.A4, N.B4, N.E4] },
]
// the motif (beats within a 4-bar phrase): [beat, note, length]
const CALL = [[0, N['F#5'], 1], [1, N.A5, 0.5], [1.5, N.B5, 0.5], [2, N.A5, 2], [4, N['F#5'], 1], [5, N.E5, 1], [6, N.D5, 2]]
const ANSWER = [[8, N.D6, 1], [9, N.B5, 0.5], [9.5, N.A5, 0.5], [10, N.B5, 2], [12, N.A5, 1.5], [13.5, N.E5, 0.5], [14, N.E5, 2]]
const ANSWER2 = [[8, N.B5, 1], [9, N.D6, 1], [10, N.E6, 2], [12, N['F#6'], 1], [13, N.E6, 1], [14, N.D6, 1], [15, N.B5, 1]]

/**
 * plan: { dur, start (s, when the first bar begins), energy: [[bar, level]] (0 calm … 3 busy), motifs: [bar…] (phrase starts),
 *         end: bar where the closing cadence lands on D }
 */
export function music(plan) {
  const n = Math.round((plan.dur + 1) * SR)
  const dry = new Stereo(n), send = new Stereo(n)
  const bars = Math.ceil((plan.dur - plan.start) / BAR) + 1
  const levelAt = (b) => { let l = 0; for (const [bb, v] of plan.energy) if (b >= bb) l = v; return l }
  const tb = (b, beat = 0) => plan.start + b * BAR + beat * BEAT
  for (let b = 0; b < bars; b++) {
    const end = plan.end
    if (b > end + 1) break
    // the closing cadence: G – A – D (held)
    const ch = b === end - 2 ? PROG[2] : b === end - 1 ? PROG[3] : b >= end ? PROG[0] : PROG[b % 4]
    const lv = b >= end ? 0 : levelAt(b)
    const hold = b === end ? BAR * 3 : BAR
    const [pl, pr] = pad(ch.pad, hold, lv === 0 ? 0.30 : 0.26, lv >= 2 ? 1300 : 950)
    dry.putSt(tb(b), pl, pr, 0.55); send.putSt(tb(b), pl, pr, 0.45)
    if (b >= end && b > end) continue
    if (lv >= 1 || b === end) {
      dry.put(tb(b), bass(midi(ch.bass), b === end ? BAR * 2.5 : BAR * 0.98, 0.5), 0, 0.5)
    }
    if (lv >= 1 && b < end) {
      // the arpeggio: quarters when calm, eighths when lively
      const step = lv >= 2 ? 0.5 : 1
      for (let k = 0, x = 0; x < 4; x += step, k++) {
        const m = ch.arp[k % ch.arp.length]
        const v = (lv >= 2 ? 0.20 : 0.17) * (x % 1 === 0 ? 1 : 0.7)
        const pan = ((k % 3) - 1) * 0.35
        const pk = pluck(midi(m), 1.4, v, 0.4)
        dry.put(tb(b, x), pk, pan, 0.8); send.put(tb(b, x), pk, pan, 0.35)
      }
    }
    if (lv >= 2 && b < end) {
      for (const x of [0, 2]) dry.put(tb(b, x), kick(0.55), 0, 0.5)
      const st = lv >= 3 ? 0.25 : 0.5
      for (let x = 0; x < 4; x += st) dry.put(tb(b, x), shaker((x % 1 === 0.5 ? 0.11 : 0.07) * (lv >= 3 ? 1 : 0.9)), 0.25, 1)
      if (lv >= 3) for (const x of [1, 3]) { const r = rim(0.16); dry.put(tb(b, x), r, -0.1, 1); send.put(tb(b, x), r, -0.1, 0.4) }
    }
  }
  // the motif, at each phrase start; later phrases answer higher
  plan.motifs.forEach((bar, i) => {
    const notes = [...CALL, ...(i % 2 ? ANSWER2 : ANSWER)]
    for (const [beat, m, len] of notes) {
      if (bar + beat / 4 >= plan.end - 0.01) continue
      const v = ep(midi(m), len * BEAT, 0.42)
      const t = tb(bar, beat)
      dry.put(t, v, 0.12, 0.85); send.put(t, v, 0.12, 0.6)
    }
  })
  // the resolution at the end: the call once more, landing on D, then a bell chord
  {
    const e = plan.end
    for (const [beat, m, len] of [[-4, N['F#5'], 1], [-3, N.A5, 0.5], [-2.5, N.B5, 0.5], [-2, N.A5, 1], [-1, N.E5, 1], [0, N.D5, 4]]) {
      const v = ep(midi(m), len * BEAT, 0.36); dry.put(tb(e, beat), v, 0.1, 0.85); send.put(tb(e, beat), v, 0.1, 0.6)
    }
    for (const [m, d] of [[N.D5, 0], [N['F#5'], 0.06], [N.A5, 0.12], [N.D6, 0.18]]) { const v = bell(midi(m), 5, 0.3); dry.put(tb(e) + d, v, (d - 0.09) * 3, 0.7); send.put(tb(e) + d, v, 0, 0.8) }
  }
  const [wl, wr] = reverb(send.L, send.R, 0.86, 0.3)
  for (let i = 0; i < n; i++) { dry.L[i] += wl[i] * 0.55; dry.R[i] += wr[i] * 0.55 }
  // keep the bottom light: nothing below ~45 Hz, and a gentle dip of the low mids under the pad
  for (const buf of [dry.L, dry.R]) { hp(buf, 45); hp(buf, 45) }
  return dry
}

// ------------------------------------------------------------------ the interface sounds
let popTurn = 0
const SFX = {
  pop: (e) => { const m = PENTA_HI[(popTurn++ * 2) % 4]; return blip(midi(m), 0.07, 0.42, 1.35) },
  send: () => { const w = whoosh(0.22, 700, 2600, 0.20, 0.8); const b = blip(midi(N.D6), 0.06, 0.20, 1.2); for (let i = 0; i < b.length; i++) w[Math.min(w.length - 1, i + Math.round(0.15 * SR))] += b[i]; return w },
  click: () => tick(0.30, 2600),
  key: () => tick(0.10 + rnd() * 0.04, 3600 + rnd() * 800),
  tap: () => { const a = blip(midi(N.A4), 0.12, 0.55, 1.5); const b = blip(midi(N.D5), 0.09, 0.25, 1.3); for (let i = 0; i < b.length; i++) a[i] += b[i]; return a },
  toss: () => whoosh(0.42, 2400, 700, 0.22, 0.7),
  land: () => { const a = pluck(midi(N.D5), 1.2, 0.55, 0.7); const b = pluck(midi(N.A5), 1.2, 0.4, 0.7); const out = new Float32Array(a.length + 4000); for (let i = 0; i < a.length; i++) { out[i] += a[i]; out[i + 3600] += b[i] } return out },
  hearts: () => { const out = new Float32Array(Math.round(2.2 * SR)); [N.A6, N.B6, N.D7].forEach((m, k) => { const b = bell(midi(m), 1.6, 0.16); const o = Math.round(k * 0.085 * SR); for (let i = 0; i < b.length && i + o < out.length; i++) out[i + o] += b[i] }); return out },
  nope: () => { const a = blip(midi(N['F#4']), 0.1, 0.45, 1.1); const b = blip(midi(N.D4), 0.14, 0.45, 1.1); const out = new Float32Array(a.length + 7000); for (let i = 0; i < a.length; i++) out[i] += a[i]; for (let i = 0; i < b.length; i++) out[i + 6000] += b[i]; return out },
  card: () => { const a = ep(midi(N.A5), 0.3, 0.30), b = ep(midi(N.D6), 0.6, 0.30); const out = new Float32Array(b.length + 7000); for (let i = 0; i < a.length; i++) out[i] += a[i]; for (let i = 0; i < b.length; i++) out[i + 6500] += b[i]; return out },
  notify: () => { const a = pluck(midi(N.E6), 1, 0.45, 0.8), b = pluck(midi(N.A6), 1.2, 0.45, 0.8); const out = new Float32Array(b.length + 6000); for (let i = 0; i < a.length; i++) out[i] += a[i]; for (let i = 0; i < b.length; i++) out[i + 5200] += b[i]; return out },
  shimmer: () => { const out = new Float32Array(Math.round(2 * SR)); [N.D7, N.B6, N.A6, N['F#6'], N.E6, N.D6].forEach((m, k) => { const b = bell(midi(m), 1.4, 0.12); const o = Math.round(k * 0.045 * SR); for (let i = 0; i < b.length && i + o < out.length; i++) out[i + o] += b[i] }); return out },
  hatch: () => { const out = new Float32Array(Math.round(3.5 * SR)); [N.D5, N['F#5'], N.A5, N.D6, N['F#6'], N.A6].forEach((m, k) => { const b = bell(midi(m), 2.4, 0.22); const o = Math.round(k * 0.07 * SR); for (let i = 0; i < b.length && i + o < out.length; i++) out[i + o] += b[i] }); return out },
  page: () => { const w = whoosh(1.0, 300, 1400, 0.16, 0.5); lp(w, 3000); return w },
  logo: () => { const out = new Float32Array(Math.round(5 * SR)); [[N.D4, 0, 0.32], [N.A4, 0.03, 0.26], [N['F#5'], 0.07, 0.22], [N.A5, 0.11, 0.16], [N.D6, 0.15, 0.12]].forEach(([m, d, v]) => { const b = bell(midi(m), 4.8, v); const o = Math.round(d * SR); for (let i = 0; i < b.length && i + o < out.length; i++) out[i + o] += b[i] }); return out },
  wake: () => { const a = ep(midi(N.A4), 0.15, 0.3), b = ep(midi(N['F#4']), 0.3, 0.3); const out = new Float32Array(b.length + 8000); for (let i = 0; i < a.length; i++) out[i] += a[i]; for (let i = 0; i < b.length; i++) out[i + 7200] += b[i]; return out },
}

/** events: [{ t, type, pan, gain }] → a stereo bus (with a little room of its own). */
export function effects(dur, events) {
  const n = Math.round((dur + 1) * SR)
  const dry = new Stereo(n), send = new Stereo(n)
  popTurn = 0
  for (const e of events.sort((a, b) => a.t - b.t)) {
    const f = SFX[e.type]
    if (!f) continue
    const buf = f(e)
    const g = e.gain ?? 1
    dry.put(e.t, buf, e.pan ?? 0, g)
    send.put(e.t, buf, e.pan ?? 0, g * (e.type === 'key' || e.type === 'click' ? 0.1 : 0.4))
  }
  const [wl, wr] = reverb(send.L, send.R, 0.7, 0.4)
  for (let i = 0; i < n; i++) { dry.L[i] += wl[i] * 0.5; dry.R[i] += wr[i] * 0.5 }
  return dry
}

/** Music under the effects, faded at both ends, written as 32-bit float WAV (loudness is set by ffmpeg afterwards). */
export function mixdown(file, dur, mus, fx, { fadeIn = 0.6, fadeOut = 2.5, musicGain = 0.42, fxGain = 0.9 } = {}) {
  const n = Math.round(dur * SR)
  const L = new Float32Array(n), R = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const f = Math.min(1, t / fadeIn) * Math.min(1, Math.max(0, (dur - t) / fadeOut))
    const g = Math.sin(f * Math.PI / 2)
    L[i] = ((mus.L[i] ?? 0) * musicGain + (fx.L[i] ?? 0) * fxGain) * g
    R[i] = ((mus.R[i] ?? 0) * musicGain + (fx.R[i] ?? 0) * fxGain) * g
  }
  // gentle bus glue: a slow soft-knee compressor on the sum, so effects never jump far out of the bed
  let env = 0
  const att = Math.exp(-1 / (0.01 * SR)), rel = Math.exp(-1 / (0.25 * SR))
  for (let i = 0; i < n; i++) {
    const x = Math.max(Math.abs(L[i]), Math.abs(R[i]))
    env = x > env ? att * env + (1 - att) * x : rel * env + (1 - rel) * x
    const th = 0.35
    const gr = env > th ? Math.pow(th / env, 0.5) : 1
    L[i] *= gr; R[i] *= gr
  }
  const data = Buffer.alloc(n * 8)
  for (let i = 0; i < n; i++) { data.writeFloatLE(L[i], i * 8); data.writeFloatLE(R[i], i * 8 + 4) }
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12)
  h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 8, 28); h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34)
  h.write('data', 36); h.writeUInt32LE(data.length, 40)
  writeFileSync(file, Buffer.concat([h, data]))
}
