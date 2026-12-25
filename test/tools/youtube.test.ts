import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { netPolicy } from '../../src/tools/net.ts'
import { webFetchTool } from '../../src/tools/fetch.ts'
import { extractPlayerMetadata, fetchYouTubeVideo, parseCaptionXml, parseYouTubeUrl } from '../../src/tools/youtube.ts'
import { makeApp } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const BIG_PNG = Buffer.concat([PNG, Buffer.alloc(3500)])

let server: http.Server
let base = ''
let mode: '429' | '200' = '429'
let geminiMode: 'ok' | '500' = 'ok'
let geminiRequests: { path: string; apiKey: string | string[] | undefined; body: any }[] = []
let t: ReturnType<typeof makeApp>

before(async () => {
  t = makeApp()
  netPolicy.allow.add('127.0.0.1')
  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', base)
    if (u.pathname.startsWith('/v1beta/models/') && u.pathname.endsWith(':generateContent')) {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        geminiRequests.push({ path: u.pathname, apiKey: req.headers['x-goog-api-key'], body })
        if (geminiMode === '500') {
          res.writeHead(500, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ error: { message: 'boom' } }))
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return res.end(JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'internal reasoning' },
                  { text: '温柔的钢琴独奏，节奏舒缓，画面为静态动画封面。' },
                ],
              },
            },
          ],
        }))
      })
      return
    }
    if (u.pathname === '/oembed') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      return res.end(JSON.stringify({
        title: 'Shin Kimagure Orange☆Road - OST 5 - 窓辺から (KYOSUKE NO.1)',
        author_name: 'Racso Gnuh',
        author_url: 'https://www.youtube.com/@RacsoGnuh',
        thumbnail_url: `${base}/thumb/hqdefault.jpg`,
      }))
    }
    if (u.pathname === '/watch') {
      if (mode === '429') {
        res.writeHead(429, { 'content-type': 'text/html' })
        return res.end('<html><body>Too Many Requests</body></html>')
      }
      const player = {
        videoDetails: {
          title: '橙路 OST 5 - 窓辺から',
          author: 'Racso Gnuh',
          shortDescription: '经典动画原声带 {包含花括号} 测试\n第二行简介',
          lengthSeconds: '215',
          viewCount: '123456',
          keywords: ['anime', 'ost'],
        },
        microformat: { playerMicroformatRenderer: { publishDate: '2020-05-01' } },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [
              { baseUrl: `${base}/api/timedtext?lang=en`, languageCode: 'en' },
              { baseUrl: `${base}/api/timedtext?lang=zh-Hans`, languageCode: 'zh-Hans' },
            ],
          },
        },
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(`<!doctype html><html><script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script></html>`)
    }
    if (u.pathname === '/api/timedtext') {
      res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8' })
      return res.end('<transcript><text start="0">你好 &amp; 欢迎</text><text start="2">这是中文&lt;字幕&gt;</text></transcript>')
    }
    if (u.pathname === '/thumb/maxresdefault.jpg') {
      res.writeHead(404).end()
      return
    }
    if (u.pathname === '/thumb/hqdefault.jpg') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(BIG_PNG)
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(() => {
  server.close()
  netPolicy.allow.clear()
  t.cleanup()
})

test('parseYouTubeUrl handles supported YouTube formats and rejects invalid ones', () => {
  assert.deepEqual(
    parseYouTubeUrl('https://www.youtube.com/watch?v=vcUQorDqZ68&t=12s'),
    { id: 'vcUQorDqZ68', url: 'https://www.youtube.com/watch?v=vcUQorDqZ68&t=12s', canonicalUrl: 'https://www.youtube.com/watch?v=vcUQorDqZ68', kind: 'watch' },
  )
  assert.equal(parseYouTubeUrl('https://youtu.be/vcUQorDqZ68?si=abc')?.id, 'vcUQorDqZ68')
  assert.equal(parseYouTubeUrl('https://youtube.com/shorts/vcUQorDqZ68')?.kind, 'shorts')
  assert.equal(parseYouTubeUrl('https://www.youtube.com/live/vcUQorDqZ68')?.kind, 'live')
  assert.equal(parseYouTubeUrl('https://music.youtube.com/watch?v=vcUQorDqZ68')?.id, 'vcUQorDqZ68')
  assert.equal(parseYouTubeUrl('https://www.youtube.com/embed/vcUQorDqZ68')?.id, 'vcUQorDqZ68')
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=short'), null)
  assert.equal(parseYouTubeUrl('https://example.com/watch?v=vcUQorDqZ68'), null)
})

test('extractPlayerMetadata and parseCaptionXml handle nested braces, language priority, and XML entities', () => {
  const html = `<script>var ytInitialPlayerResponse = {"videoDetails":{"title":"T","author":"A","shortDescription":"hi {world}","lengthSeconds":"65","viewCount":"999","keywords":["k1"]},"microformat":{"playerMicroformatRenderer":{"publishDate":"2026-01-02"}},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?lang=en","languageCode":"en"},{"baseUrl":"https://evil.example/api/timedtext?lang=zh","languageCode":"zh-CN"},{"baseUrl":"https://www.youtube.com/api/timedtext?lang=zh-Hans","languageCode":"zh-Hans"}]}}};</script>`
  const meta = extractPlayerMetadata(html)
  assert.equal(meta.title, 'T')
  assert.equal(meta.description, 'hi {world}')
  assert.equal(meta.lengthSeconds, 65)
  assert.equal(meta.viewCount, 999)
  assert.equal(meta.publishDate, '2026-01-02')
  assert.equal(meta.captionLang, 'zh-Hans')
  assert.equal(meta.captionUrl, 'https://www.youtube.com/api/timedtext?lang=zh-Hans')

  const xml = '<transcript><text start="0">Hello &amp; world</text><text start="1">Line &quot;2&quot;</text></transcript>'
  assert.equal(parseCaptionXml(xml), 'Hello & world\nLine "2"')

  const srv3 = '<timedtext><body><p t="0"><s>第一</s><s>句</s></p></body></timedtext>'
  assert.equal(parseCaptionXml(srv3), '第一句')
})

test('fetchYouTubeVideo falls back cleanly to oEmbed + thumbnail when watch page returns 429', async () => {
  mode = '429'
  const res = await fetchYouTubeVideo(t.app, 'https://www.youtube.com/watch?v=vcUQorDqZ68', {
    includeMedia: true,
    oembedEndpoints: [`${base}/oembed`],
    watchBase: base,
    thumbBase: `${base}/thumb`,
  })
  assert.ok(res)
  assert.match(res.text, /Shin Kimagure Orange☆Road/)
  assert.match(res.text, /Racso Gnuh/)
  assert.match(res.text, /429/)
  assert.match(res.text, /没有简介、字幕或音频/)
  assert.equal(res.images.length, 1)
  assert.match(res.text, new RegExp(res.images[0]))
})

test('fetchYouTubeVideo enriches metadata and Chinese captions when watch page returns 200', async () => {
  mode = '200'
  const res = await fetchYouTubeVideo(t.app, 'https://youtu.be/vcUQorDqZ68', {
    includeMedia: true,
    oembedEndpoints: [`${base}/oembed`],
    watchBase: base,
    thumbBase: `${base}/thumb`,
  })
  assert.ok(res)
  assert.match(res.text, /橙路 OST 5 - 窓辺から/)
  assert.match(res.text, /发布时间：2020-05-01/)
  assert.match(res.text, /时长：3:35/)
  assert.match(res.text, /观看数：123,456/)
  assert.match(res.text, /经典动画原声带 \{包含花括号\} 测试/)
  assert.match(res.text, /字幕摘录（zh-Hans）：/)
  assert.match(res.text, /你好 & 欢迎/)
  assert.match(res.text, /这是中文<字幕>/)
  assert.equal(res.images.length, 1)
})

test('webFetchTool returns non-null safe response for YouTube URLs', () => {
  const tool = webFetchTool(t.app)
  assert.match(tool.description, /YouTube/)
  assert.equal(tool.label({ url: 'https://www.youtube.com/watch?v=vcUQorDqZ68' }), '看网页：youtube.com')
})

test('fetchYouTubeVideo calls Gemini generateContent with file_data and start_offset when Gemini is active', async () => {
  mode = '429'
  geminiMode = 'ok'
  geminiRequests = []
  const prev = structuredClone(t.app.config.get().provider)
  try {
    t.app.config.patch({
      provider: {
        ...prev,
        id: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: 'test-yt-gemini-key',
        model: 'models/gemini-4-helium',
        activeProfile: undefined,
        profiles: [],
      },
    })
    const res = await fetchYouTubeVideo(t.app, 'https://www.youtube.com/watch?v=vcUQorDqZ68&t=30', {
      includeMedia: true,
      oembedEndpoints: [`${base}/oembed`],
      watchBase: base,
      thumbBase: `${base}/thumb`,
      geminiBaseUrl: `${base}/v1beta`,
    })
    assert.ok(res)
    assert.equal(geminiRequests.length, 1)
    assert.equal(geminiRequests[0].path, '/v1beta/models/gemini-4-helium:generateContent')
    assert.equal(geminiRequests[0].apiKey, 'test-yt-gemini-key')
    const part0 = geminiRequests[0].body.contents[0].parts[0]
    assert.equal(part0.file_data.file_uri, 'https://www.youtube.com/watch?v=vcUQorDqZ68')
    assert.equal(part0.video_metadata.start_offset, '30s')
    assert.equal(part0.video_metadata.end_offset, '270s')
    assert.equal(part0.video_metadata.fps, 0.5)
    assert.match(res.text, /音画感知（0:30–4:30，截取片段）：/)
    assert.match(res.text, /温柔的钢琴独奏/)
    assert.doesNotMatch(res.text, /internal reasoning/)
    assert.match(res.text, /实际听过音频并看过该视频片段/)
  } finally {
    t.app.config.patch({ provider: prev })
  }
})

test('fetchYouTubeVideo honors activeProfile and falls back cleanly on Gemini failure or non-Gemini provider', async () => {
  mode = '429'
  geminiRequests = []
  const prev = structuredClone(t.app.config.get().provider)
  try {
    // 1. activeProfile pointing to Gemini profile triggers Gemini even when top-level provider is deepseek.
    geminiMode = 'ok'
    t.app.config.patch({
      provider: {
        ...prev,
        id: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        apiKey: 'test-ds-key',
        model: 'models/gemini-4-helium',
        activeProfile: 'gem-prof',
        profiles: [
          {
            id: 'gem-prof',
            name: 'Gemini',
            providerId: 'gemini',
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
            apiKey: 'profile-gemini-key',
          },
        ],
      },
    })
    const profRes = await fetchYouTubeVideo(t.app, 'https://www.youtube.com/watch?v=vcUQorDqZ68', {
      includeMedia: false,
      oembedEndpoints: [`${base}/oembed`],
      watchBase: base,
      thumbBase: `${base}/thumb`,
      geminiBaseUrl: `${base}/v1beta`,
    })
    assert.ok(profRes)
    assert.equal(geminiRequests.length, 1)
    assert.equal(geminiRequests[0].apiKey, 'profile-gemini-key')
    assert.match(profRes.text, /实际听过音频并看过该视频片段/)

    // 2. Gemini 500 falls back cleanly to oEmbed note.
    geminiMode = '500'
    const failRes = await fetchYouTubeVideo(t.app, 'https://www.youtube.com/watch?v=vcUQorDqZ68', {
      includeMedia: false,
      oembedEndpoints: [`${base}/oembed`],
      watchBase: base,
      thumbBase: `${base}/thumb`,
      geminiBaseUrl: `${base}/v1beta`,
    })
    assert.ok(failRes)
    assert.equal(geminiRequests.length, 2)
    assert.match(failRes.text, /没有简介、字幕或音频/)

    // 3. Non-Gemini provider skips Gemini call altogether.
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
    const dsRes = await fetchYouTubeVideo(t.app, 'https://www.youtube.com/watch?v=vcUQorDqZ68', {
      includeMedia: false,
      oembedEndpoints: [`${base}/oembed`],
      watchBase: base,
      thumbBase: `${base}/thumb`,
      geminiBaseUrl: `${base}/v1beta`,
    })
    assert.ok(dsRes)
    assert.equal(geminiRequests.length, 2)
    assert.match(dsRes.text, /没有简介、字幕或音频/)
  } finally {
    t.app.config.patch({ provider: prev })
  }
})
