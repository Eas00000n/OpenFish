// Looks at a finished film the way a director would, without ears: a contact sheet (one frame a second), every
// chapter title and every transition midpoint, a spectrogram and waveform of the sound, the loudness (EBU R128,
// true peak), and strips of frames around sound events (does the bubble appear on the pop?).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1 << 28 })

export async function check({ work, file }) {
  const film = join(work, 'film')
  const out = join(work, 'check')
  mkdirSync(out, { recursive: true })
  for (const name of file ? [file] : ['long', 'short', 'cut90']) {
    const mp4 = name.endsWith('.mp4') ? name : join(film, `${name}.mp4`)
    if (!existsSync(mp4)) { console.log('no', mp4); continue }
    const base = join(out, name.replace(/\.mp4$/, '').split('/').pop())
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', mp4]).toString())
    const v = probe.streams.find((s) => s.codec_type === 'video'), a = probe.streams.find((s) => s.codec_type === 'audio')
    const dur = Number(probe.format.duration)
    console.log(`${mp4}\n  ${v.width}×${v.height} ${v.r_frame_rate} ${v.codec_name} ${v.profile} ${v.pix_fmt} ${v.color_space ?? ''} · ${a.codec_name} ${a.sample_rate} Hz ${a.channels} ch · ${dur.toFixed(2)} s · ${(Number(probe.format.size) / 1048576).toFixed(1)} MB`)
    // contact sheet: one frame a second
    const cols = 6, rows = Math.ceil(dur / cols)
    ff(['-i', mp4, '-vf', `fps=1,scale=320:-1,tile=${cols}x${rows}:padding=4:color=white`, '-frames:v', '1', `${base}-contact.jpg`])
    // sound pictures
    ff(['-i', mp4, '-lavfi', 'showspectrumpic=s=1600x600:legend=1:scale=log:fscale=log:color=intensity', `${base}-spectrogram.png`])
    ff(['-i', mp4, '-lavfi', 'showwavespic=s=1600x300:split_channels=1:colors=#3f7fdc|#e08a3c', `${base}-waveform.png`])
    // loudness, EBU R128 with true peak
    const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', mp4, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' }).stderr
    const sum = r.slice(r.lastIndexOf('Summary:'))
    const I = /I:\s+(-?[\d.]+) LUFS/.exec(sum)?.[1], LRA = /LRA:\s+([\d.]+) LU/.exec(sum)?.[1], TP = /Peak:\s+(-?[\d.]+) dBFS/.exec(sum)?.[1]
    console.log(`  loudness ${I} LUFS integrated, LRA ${LRA} LU, true peak ${TP} dBTP`)
    // the timeline: titles and transitions
    const tlFile = join(film, `${name}.timeline.json`)
    if (existsSync(tlFile)) {
      const tl = JSON.parse(readFileSync(tlFile, 'utf8'))
      const at = []
      for (const s of tl) {
        if (s.type === 'title' || s.type === 'open' || s.type === 'end') at.push(['title ' + (s.line ?? s.type), s.t0 + Math.min(1.4, s.dur / 2)])
        at.push(['cut ' + s.id, s.t0])
      }
      const strip = join(out, `${name}-marks`)
      mkdirSync(strip, { recursive: true })
      const files = []
      at.forEach(([label, t], i) => { const f = join(strip, `${String(i).padStart(3, '0')}.jpg`); ff(['-ss', String(Math.max(0, t)), '-i', mp4, '-frames:v', '1', '-vf', 'scale=480:-1', f]); files.push(f) })
      sheet(files, `${base}-cuts.jpg`, 6, 480, 270)
      writeFileSync(`${base}-cuts.txt`, at.map(([l, t], i) => `${i}\t${t.toFixed(2)}\t${l}`).join('\n'))
    }
    // sound events against the picture: frames just before and just after a few of each kind
    const evFile = join(film, `${name}.events.json`)
    if (existsSync(evFile)) {
      const ev = JSON.parse(readFileSync(evFile, 'utf8'))
      const pick = []
      for (const type of ['pop', 'tap', 'land', 'send', 'shimmer', 'card', 'hatch']) pick.push(...ev.filter((e) => e.type === type).filter((_, i, l) => i === 0 || i === Math.floor(l.length / 2)))
      const files = []
      const dir = join(out, `${name}-events`)
      mkdirSync(dir, { recursive: true })
      for (const [i, e] of pick.entries()) for (const [j, d] of [-0.1, 0.0, 0.1, 0.25].entries()) {
        const f = join(dir, `${String(i).padStart(2, '0')}-${j}.jpg`)
        ff(['-ss', String(Math.max(0, e.t + d)), '-i', mp4, '-frames:v', '1', '-vf', 'scale=384:-1', f]); files.push(f)
      }
      sheet(files, `${base}-events.jpg`, 4, 384, 216)
      writeFileSync(`${base}-events.txt`, pick.map((e, i) => `${i}\t${e.t.toFixed(3)}\t${e.type}\t(frames at -0.10, 0, +0.10, +0.25 s)`).join('\n'))
    }
    console.log(`  pictures: ${base}-contact.jpg, -cuts.jpg, -events.jpg, -spectrogram.png, -waveform.png`)
  }
}

function sheet(files, out, cols, w, h) {
  for (let k = 0; k * cols * 8 < files.length; k++) {
    const part = files.slice(k * cols * 8, (k + 1) * cols * 8)
    const args = part.flatMap((f) => ['-i', f])
    const g = part.map((_, i) => `[${i}:v]scale=${w}:${h}[v${i}]`).join(';') + ';' + part.map((_, i) => `[v${i}]`).join('') + `xstack=inputs=${part.length}:fill=white:layout=` + part.map((_, i) => `${(i % cols) * w}_${Math.floor(i / cols) * h}`).join('|')
    ff([...args, '-filter_complex', part.length > 1 ? g : `[0:v]scale=${w}:${h}`, out.replace(/\.jpg$/, `-${k}.jpg`)])
  }
}
