import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fetchBilibiliVideo, parseBilibiliUrl, pickLowestAudioUrl } from '../../src/tools/bilibili.ts'
import { webFetchTool } from '../../src/tools/fetch.ts'
import { netPolicy } from '../../src/tools/net.ts'
import { makeApp } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const BIG_PNG = Buffer.concat([PNG, Buffer.alloc(3500)])

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

const ffmpegAvailable = hasFfmpeg()

let server: http.Server
let base = ''
let audioFixture: Buffer = Buffer.alloc(0)
let fixtureDir = ''
let t: ReturnType<typeof makeApp>

let playurlHits = 0
let audioReferers: (string | string[] | undefined)[] = []
let geminiAudioHits: { path: string; apiKey: string | string[] | undefined; body: any }[] = []
let openAiAudioHits: { path: string; auth: string | string[] | undefined; body: any }[] = []

function resetHits() {
  playurlHits = 0
  audioReferers = []
  geminiAudioHits = []
  openAiAudioHits = []
}

before(async () => {
  t = makeApp()
  netPolicy.allow.add('127.0.0.1')
  if (ffmpegAvailable) {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfish-bili-fix-'))
    const m4aPath = path.join(fixtureDir, 'sine.m4a')
    execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', '-b:a', '32k', m4aPath])
    audioFixture = fs.readFileSync(m4aPath)
  }

  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', base)
    if (u.pathname === '/x/web-interface/view') {
      const bvid = u.searchParams.get('bvid') || 'BV1GJ411x7h7'
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      return res.end(JSON.stringify({
        code: 0,
        data: {
          bvid,
          aid: 80433022,
          cid: 137649199,
          title: '测试音乐 MV',
          desc: '一段用于单元测试的视频简介',
          tname: '音乐综合',
          pubdate: 1700000000,
          duration: 120,
          pic: `${base}/cover.png`,
          owner: { name: '测试UP主' },
          stat: { view: 1234, danmaku: 56, like: 78, coin: 9, favorite: 10 },
          pages: [
            { cid: 137649199, page: 1, part: '第一P', duration: 60 },
            { cid: 137649200, page: 2, part: '第二P', duration: 60 },
          ],
        },
      }))
    }
    if (u.pathname === '/x/player/playurl') {
      playurlHits++
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      return res.end(JSON.stringify({
        code: 0,
        data: {
          dash: {
            audio: [
              { id: 30280, bandwidth: 192000, baseUrl: `${base}/audio/high.m4s` },
              { id: 30216, bandwidth: 48000, baseUrl: `${base}/audio/low.m4s` },
            ],
          },
        },
      }))
    }
    if (u.pathname === '/audio/low.m4s' || u.pathname === '/audio/high.m4s') {
      audioReferers.push(req.headers.referer)
      res.writeHead(200, { 'content-type': 'audio/mp4' })
      return res.end(audioFixture)
    }
    if (u.pathname === '/cover.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(BIG_PNG)
    }
    if (u.pathname.startsWith('/v1beta/models/') && u.pathname.endsWith(':generateContent')) {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        geminiAudioHits.push({
          path: u.pathname,
          apiKey: req.headers['x-goog-api-key'],
          body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
        })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return res.end(JSON.stringify({
          candidates: [
            { content: { parts: [{ text: '稳定明亮的 440Hz 正弦波纯音。' }] } },
          ],
        }))
      })
      return
    }
    if (u.pathname === '/v1/chat/completions') {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        openAiAudioHits.push({
          path: u.pathname,
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
        })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return res.end(JSON.stringify({
          choices: [{ message: { content: 'OpenAI 兼容接口听到了清晰纯音。' } }],
        }))
      })
      return
    }
    if (u.pathname === '/short-video') {
      res.writeHead(302, { location: `${base}/video/BV1GJ411x7h7?p=2` })
      return res.end()
    }
    if (u.pathname === '/video/BV1GJ411x7h7') {
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end('<html><body>mock video</body></html>')
    }
    if (u.pathname === '/short-other') {
      res.writeHead(302, { location: `${base}/not-video` })
      return res.end()
    }
    if (u.pathname === '/not-video') {
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end('<html><body>plain page</body></html>')
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(() => {
  server.close()
  netPolicy.allow.clear()
  if (fixtureDir) fs.rmSync(fixtureDir, { recursive: true, force: true })
  t.cleanup()
})

test('parseBilibiliUrl supports BV, av, mobile, short links, page and start time', () => {
  assert.deepEqual(
    parseBilibiliUrl('https://www.bilibili.com/video/BV1GJ411x7h7?p=2&t=1m15s'),
    { kind: 'video', bvid: 'BV1GJ411x7h7', page: 2, startSeconds: 75, url: 'https://www.bilibili.com/video/BV1GJ411x7h7?p=2&t=1m15s' },
  )
  assert.deepEqual(
    parseBilibiliUrl('https://m.bilibili.com/video/av80433022?t=30'),
    { kind: 'video', aid: '80433022', page: 1, startSeconds: 30, url: 'https://m.bilibili.com/video/av80433022?t=30' },
  )
  assert.deepEqual(
    parseBilibiliUrl('https://b23.tv/abc123'),
    { kind: 'short', url: 'https://b23.tv/abc123' },
  )
  assert.equal(parseBilibiliUrl('https://b23.tv/'), null)
  assert.equal(parseBilibiliUrl('https://example.com/video/BV1GJ411x7h7'), null)
})

test('pickLowestAudioUrl sorts DASH tracks by bandwidth ascending and falls back to durl', () => {
  const picked = pickLowestAudioUrl({
    dash: {
      audio: [
        { bandwidth: 192000, baseUrl: 'https://cdn.example/high.m4s' },
        { bandwidth: 64000, base_url: 'https://cdn.example/low.m4s', backup_url: ['https://bak.example/low.m4s'] },
      ],
    },
  })
  assert.deepEqual(picked, {
    urls: ['https://cdn.example/low.m4s', 'https://bak.example/low.m4s', 'https://cdn.example/high.m4s'],
    ext: '.m4s',
  })
  assert.deepEqual(
    pickLowestAudioUrl({ durl: [{ url: 'https://cdn.example/full.mp4' }] }),
    { urls: ['https://cdn.example/full.mp4'], ext: '.mp4' },
  )
})

test('fetchBilibiliVideo analyzes lowest-bandwidth DASH audio via Gemini inline_data', { skip: !ffmpegAvailable && 'ffmpeg not installed' }, async () => {
  resetHits()
  const prev = structuredClone(t.app.config.get().provider)
  try {
    t.app.config.patch({
      provider: {
        ...prev,
        id: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: 'test-gemini-key',
        model: 'models/gemini-4-helium',
        activeProfile: undefined,
        profiles: [],
      },
    })
    const res = await fetchBilibiliVideo(t.app, 'https://www.bilibili.com/video/BV1GJ411x7h7?p=2', {
      includeMedia: true,
      apiBase: base,
      geminiBaseUrl: `${base}/v1beta`,
    })
    assert.ok(res)
    assert.equal(playurlHits, 1)
    assert.deepEqual(audioReferers, ['https://www.bilibili.com/video/BV1GJ411x7h7?p=2'])
    assert.equal(geminiAudioHits.length, 1)
    assert.equal(geminiAudioHits[0].apiKey, 'test-gemini-key')
    assert.equal(geminiAudioHits[0].body.contents[0].parts[0].inline_data.mime_type, 'audio/mp3')
    assert.match(res.text, /测试音乐 MV/)
    assert.match(res.text, /分P：P2\/2 - 第二P/)
    assert.match(res.text, /音频听感/)
    assert.match(res.text, /440Hz 正弦波纯音/)
    assert.match(res.text, /实际听过音频片段/)
    assert.equal(res.images.length, 1)
  } finally {
    t.app.config.patch({ provider: prev })
  }
})

test('fetchBilibiliVideo uses OpenAI-compatible input_audio when provider is openai audio model', { skip: !ffmpegAvailable && 'ffmpeg not installed' }, async () => {
  resetHits()
  const prev = structuredClone(t.app.config.get().provider)
  try {
    t.app.config.patch({
      provider: {
        ...prev,
        id: 'openai',
        baseUrl: `${base}/v1`,
        apiKey: 'test-openai-key',
        model: 'gpt-4o-audio-preview',
        activeProfile: undefined,
        profiles: [],
      },
    })
    const res = await fetchBilibiliVideo(t.app, 'https://www.bilibili.com/video/BV1GJ411x7h7', {
      includeMedia: false,
      apiBase: base,
      openAiBaseUrl: `${base}/v1`,
    })
    assert.ok(res)
    assert.equal(geminiAudioHits.length, 0)
    assert.equal(openAiAudioHits.length, 1)
    assert.equal(openAiAudioHits[0].auth, 'Bearer test-openai-key')
    const part = openAiAudioHits[0].body.messages[0].content[1]
    assert.equal(part.type, 'input_audio')
    assert.equal(part.input_audio.format, 'mp3')
    assert.ok(part.input_audio.data.length > 100)
    assert.match(res.text, /OpenAI 兼容接口听到了清晰纯音/)
  } finally {
    t.app.config.patch({ provider: prev })
  }
})

test('fetchBilibiliVideo skips playurl for non-audio providers and reports honestly', async () => {
  resetHits()
  const prev = structuredClone(t.app.config.get().provider)
  try {
    t.app.config.patch({
      provider: {
        ...prev,
        id: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        apiKey: 'test-ds-key',
        model: 'deepseek-flash',
        activeProfile: undefined,
        profiles: [],
      },
    })
    const res = await fetchBilibiliVideo(t.app, 'https://www.bilibili.com/video/BV1GJ411x7h7', {
      includeMedia: true,
      apiBase: base,
    })
    assert.ok(res)
    assert.equal(playurlHits, 0)
    assert.equal(geminiAudioHits.length, 0)
    assert.equal(openAiAudioHits.length, 0)
    assert.equal(res.images.length, 1)
    assert.match(res.text, /未能获取或解析音频/)
  } finally {
    t.app.config.patch({ provider: prev })
  }
})

test('fetchBilibiliVideo resolves b23.tv redirects and returns null for non-video targets', async () => {
  resetHits()
  const prev = structuredClone(t.app.config.get().provider)
  try {
    t.app.config.patch({
      provider: {
        ...prev,
        id: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        apiKey: 'test-ds-key',
        model: 'deepseek-flash',
        activeProfile: undefined,
        profiles: [],
      },
    })
    const ok = await fetchBilibiliVideo(t.app, 'https://b23.tv/short-video', {
      includeMedia: false,
      apiBase: base,
      shortBase: base,
    })
    assert.ok(ok)
    assert.equal(ok.url, 'https://www.bilibili.com/video/BV1GJ411x7h7?p=2')
    assert.match(ok.text, /测试音乐 MV/)
    assert.match(ok.text, /分P：P2\/2 - 第二P/)

    const bad = await fetchBilibiliVideo(t.app, 'https://b23.tv/short-other', {
      includeMedia: false,
      apiBase: base,
      shortBase: base,
    })
    assert.equal(bad, null)

    const tool = webFetchTool(t.app)
    assert.match(tool.description, /Bilibili|B站/)
    assert.equal(tool.label({ url: 'https://www.bilibili.com/video/BV1GJ411x7h7' }), '看网页：bilibili.com')
  } finally {
    t.app.config.patch({ provider: prev })
  }
})
