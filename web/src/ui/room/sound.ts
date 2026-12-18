// Little sounds of her room, made with Web Audio (nothing to download), like the live page's. The button on the stage
// turns them off; the choice is remembered on this device.
const KEY = 'openfish:roomMute'
let muted = (() => { try { return localStorage.getItem(KEY) === '1' } catch { return false } })()
let ac: AudioContext | null = null
export const isMuted = () => muted
export function setMuted(m: boolean) { muted = m; try { localStorage.setItem(KEY, m ? '1' : '0') } catch { /* private mode */ } }

type Ctx = AudioContext
function tone(a: Ctx, t0: number, f0: number, f1: number, dur: number, vol: number, type: OscillatorType = 'sine', att = .006) {
  const o = a.createOscillator(), g = a.createGain()
  o.type = type
  o.frequency.setValueAtTime(f0, t0)
  if (f1) o.frequency.exponentialRampToValueAtTime(f1, t0 + dur)
  g.gain.setValueAtTime(.0001, t0)
  g.gain.exponentialRampToValueAtTime(vol, t0 + att)
  g.gain.exponentialRampToValueAtTime(.0001, t0 + dur)
  o.connect(g).connect(a.destination)
  o.start(t0); o.stop(t0 + dur + .03)
}
const SFX = {
  body: (a: Ctx, t: number, k: number) => { tone(a, t, 320 * k, 880 * k, .12, .2); tone(a, t + .07, 900 * k, 1300 * k, .08, .07) }, // a squeaky boing
  head: (a: Ctx, t: number, k: number) => { tone(a, t, 988 * k, 0, .12, .13, 'triangle'); tone(a, t + .1, 1319 * k, 0, .18, .13, 'triangle') }, // a pat
  feet: (a: Ctx, t: number, k: number) => { for (let i = 0; i < 5; i++) tone(a, t + i * .055, (i % 2 ? 1500 : 1150) * k, (i % 2 ? 1700 : 1300) * k, .05, .09) }, // ticklish
  tail: (a: Ctx, t: number, k: number) => { tone(a, t, 180 * k, 900 * k, .13, .24); tone(a, t + .11, 260 * k, 1200 * k, .1, .1) }, // a water bloop
  sleep: (a: Ctx, t: number, k: number) => { tone(a, t, 240 * k, 190 * k, .4, .08, 'sine', .09) }, // a sleepy murmur
  mad: (a: Ctx, t: number, k: number) => { tone(a, t, 330 * k, 150 * k, .3, .12, 'triangle'); tone(a, t + .015, 350 * k, 160 * k, .3, .08, 'triangle') }, // a grumble
  munch: (a: Ctx, t: number, k: number) => { for (let i = 0; i < 3; i++) tone(a, t + i * .13, (360 - i * 20) * k, (220 - i * 10) * k, .07, .2, 'triangle') },
  gulp: (a: Ctx, t: number, k: number) => { for (let i = 0; i < 3; i++) tone(a, t + i * .15, 260 * k, 520 * k, .09, .16) },
  yum: (a: Ctx, t: number, k: number) => { tone(a, t, 784 * k, 0, .1, .1, 'triangle'); tone(a, t + .09, 988 * k, 0, .1, .1, 'triangle'); tone(a, t + .18, 1319 * k, 0, .2, .11, 'triangle') },
  nope: (a: Ctx, t: number, k: number) => { tone(a, t, 520 * k, 440 * k, .12, .1, 'triangle'); tone(a, t + .14, 440 * k, 330 * k, .2, .1, 'triangle') },
  gift: (a: Ctx, t: number, k: number) => { [659, 880, 1175, 1760].forEach((f, i) => tone(a, t + i * .08, f * k, 0, i === 3 ? .3 : .1, .1, 'triangle')) },
  coin: (a: Ctx, t: number, k: number) => { tone(a, t, 1568 * k, 0, .08, .11, 'triangle'); tone(a, t + .07, 2093 * k, 0, .36, .11, 'triangle') },
}
export type Sfx = keyof typeof SFX
export function sfx(name: Sfx) {
  if (muted) return
  try {
    if (!ac) { const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext; if (!C) return; ac = new C() }
    if (ac.state === 'suspended') void ac.resume()
    SFX[name](ac, ac.currentTime + .01, .92 + Math.random() * .16)
  } catch { /* no audio here */ }
}
