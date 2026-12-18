// The OpenFish introduction film (docs/showcase/video/): the real app recorded in motion, framed and cut in the
// browser frame by frame, with music and interface sounds synthesised in code. Nothing goes online, no real chat app,
// no real key; the conversations come from a scripted mock model.
//
//   node web/scripts/video.mjs                 everything: record the scenes, then make both films
//   node web/scripts/video.mjs record          only record (ONLY=chat,room… for some scenes; needs WORK to keep the data)
//   node web/scripts/video.mjs film            only cut, render and mix again from the recorded clips
//   node web/scripts/video.mjs film --chapter=room   render one chapter alone (fast, for iterating)
//   node web/scripts/video.mjs film --short    only the short cut
//   node web/scripts/video.mjs film --cut      the 90-second cut: no music, a few soft interface sounds
//   node web/scripts/video.mjs stills [--every=1] [--ids=a,b] [--short]   drawn stills of the cut on one sheet (no encoding)
//   node web/scripts/video.mjs shots           write docs/showcase/video-shots.md from shots.mjs
//   node web/scripts/video.mjs check           frames, contact sheet, spectrogram and loudness of the last film
//
// WORK=<folder> keeps the recordings and the data folder between runs (default: video-work/ in the system temp folder).
import { mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { root } from './browser.mjs'

const args = process.argv.slice(2)
const cmd = args.find((a) => !a.startsWith('--')) ?? 'all'
const opt = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
const WORK = process.env.WORK || join(tmpdir(), 'openfish-video-work')
mkdirSync(WORK, { recursive: true })
const clips = join(WORK, 'clips')
mkdirSync(clips, { recursive: true })
const t0 = Date.now()

if (cmd === 'record' || cmd === 'all') {
  const { startStack } = await import('./showcase-stack.mjs')
  const { scenes, ORDER } = await import('./video/scenes.mjs')
  const fresh = !existsSync(join(WORK, 'home', 'config.json'))
  for (const k of Object.keys(process.env)) if (k.startsWith("OPENFISH_")) delete process.env[k] // never the owner's own settings
  // HOUR=16 records as if it were that hour (the server and the pages run in a matching time zone; her room is tinted
  // by the time of day). Off by default: at 14:00 her 睡不醒 schedule still has her waking up in bed, no outfits.
  if (!process.env.TZ && process.env.HOUR) {
    const off = ((Number(process.env.HOUR) - new Date().getUTCHours() + 36) % 24) - 12
    process.env.TZ = off === 0 ? 'Etc/GMT' : `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}` // (Etc/ signs are inverted)
  }
  console.log('time zone for the recording:', process.env.TZ, new Date().toString())
  const S = await startStack({ work: WORK, fresh })
  S.timezoneId = process.env.TZ
  const only = (process.env.ONLY || '').split(',').filter(Boolean)
  try {
    const list = scenes(S, clips)
    for (const name of ORDER) {
      if (only.length && !only.includes(name)) continue
      if (name === 'first' && !fresh) { console.log('scene first: skipped (the data folder already has her; use a new WORK to record it)'); continue }
      console.log('scene', name)
      const t = Date.now()
      await list[name]()
      console.log(`  ${((Date.now() - t) / 1000).toFixed(0)} s`)
    }
  } finally {
    console.log(S.model.log.slice(-40).join('\n'))
    await S.stop()
  }
}

if (cmd === 'film' || cmd === 'all') {
  const { makeFilms } = await import('./video/film.mjs')
  await makeFilms({ work: WORK, clips, root, chapter: opt.chapter, short: !!opt.short, long: !!opt.long, cut: !!opt.cut })
}

if (cmd === 'stills') {
  const { stills } = await import('./video/film.mjs')
  await stills({ work: WORK, clips, root, which: opt.short ? 'short' : 'film', every: opt.every ? Number(opt.every) : undefined, ids: opt.ids ? String(opt.ids).split(',') : undefined })
}

if (cmd === 'shots' || cmd === 'all' || cmd === 'film') {
  // the shot list, written from shots.mjs so the document and the film never disagree
  const { writeFileSync } = await import('node:fs')
  const { FILM, SHORT, BEAT_FRAMES, FPS } = await import('./video/shots.mjs')
  const sec = (b) => (b * BEAT_FRAMES) / FPS
  const what = (s) => s.type === 'open' ? '片头：图标慢慢浮现，名字和第一句话' : s.type === 'end' ? '片尾：图标、名字、一句话和小字说明' : s.type === 'title' ? '章节标题' : s.type === 'dock' ? '桌面版图标，窗口从图标里展开' : `录下的真实界面 ${s.clip}${Array.isArray(s.from) ? '，从「' + s.from[0] + '」起' : ''}${s.cam?.length > 1 ? '，镜头推近' : ''}`
  const table = (list) => {
    let t = 0
    const rows = list.map((s) => { const r = `| ${fmt(t)} | ${sec(s.beats).toFixed(1)} | ${s.actName ?? ''} | ${s.id} | ${what(s)} | ${s.line ?? s.title ?? s.tag ?? ''} |`; t += sec(s.beats); return r })
    return ['| 开始 | 秒 | 章节 | 镜头 | 画面 | 字幕 |', '|---|---|---|---|---|---|', ...rows, '', `一共 ${fmt(t)}。`].join('\n')
  }
  const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
  const md = `# OpenFish 介绍视频：分镜表

这张表由 \`web/scripts/video/shots.mjs\` 生成（\`node web/scripts/video.mjs shots\`），改镜头请改那个文件。

节奏：音乐 90 拍/分钟，一拍 0.667 秒；每个镜头的长度都是整拍，每一章都从小节线开始，所以剪辑点落在拍子上。
画面：浅色的天蓝底，界面放在一个浮着的窗口或手机里，镜头慢慢推近到要看的地方；字幕一屏只说一件事。
声音：没有配音。音乐和界面音效全部用代码合成（D 大调，主旋律在每一章回来一次，片尾落在 D 上），音效对准画面里发生的事（气泡、点她、吃的落到嘴边、换衣服……）。
对话是用模拟模型按剧本生成的，只为演示。

## 完整版（约 3 分钟）

${table(FILM)}

## 短版（约 30 秒）

${table(SHORT)}
`
  writeFileSync(join(root, 'docs/showcase/video-shots.md'), md)
  console.log('shot list: docs/showcase/video-shots.md')
}

if (cmd === 'check') {
  const { check } = await import('./video/check.mjs')
  await check({ work: WORK, root, file: opt.file })
}
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s`)
process.exit(0)
