import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { netPolicy } from '../../src/tools/net.ts'
import { fetchXStatus, parseXStatusUrl, pickVideoVariant } from '../../src/tools/x.ts'
import { roomTools } from '../../src/rooms/tools.ts'
import { createStore, openRoomsDb } from '../../src/rooms/store.ts'
import { makeApp } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const BIG_PNG = Buffer.concat([PNG, Buffer.alloc(3500)])

let server: http.Server
let base = ''
let t: ReturnType<typeof makeApp>

before(async () => {
  t = makeApp()
  server = http.createServer((req, res) => {
    const u = req.url ?? ''
    if (u === '/niulaibaola/status/12345') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      return res.end(JSON.stringify({
        code: 200,
        tweet: {
          url: 'https://x.com/niulaibaola/status/12345',
          text: '可灵这质量可以做一部动画的片头了',
          author: { name: '焰火', screen_name: 'niulaibaola' },
          created_at: 'Mon Dec 21 13:46:56 +0000 2026',
          views: 3144,
          likes: 135,
          retweets: 13,
          replies: 7,
          quote: {
            author: { name: '大肥鱼', screen_name: 'openfish' },
            text: '原帖内容',
          },
          media: {
            photos: [{ url: `${base}/photo.png`, altText: '测试配图' }],
            videos: [{ url: `${base}/missing.mp4`, thumbnail_url: `${base}/thumb.png`, duration: 12.5 }],
          },
        },
      }))
    }
    if (u === '/photo.png' || u === '/thumb.png') {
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

test('parseXStatusUrl parses supported X/Twitter status URLs and rejects others', () => {
  assert.deepEqual(
    parseXStatusUrl('https://x.com/niulaibaola/status/2135009126329753720?a=1&s=20'),
    { user: 'niulaibaola', id: '2135009126329753720' },
  )
  assert.deepEqual(
    parseXStatusUrl('https://mobile.twitter.com/user_1/status/987654321/video/1'),
    { user: 'user_1', id: '987654321' },
  )
  assert.deepEqual(
    parseXStatusUrl('https://x.com/i/statuses/555'),
    { user: 'i', id: '555' },
  )
  assert.equal(parseXStatusUrl('https://x.com/niulaibaola'), null)
  assert.equal(parseXStatusUrl('https://example.com/u/status/123'), null)
})

test('pickVideoVariant skips m3u8 and picks mid-bitrate mp4', () => {
  const picked = pickVideoVariant({
    variants: [
      { url: 'https://video.twimg.com/a.m3u8', bitrate: 0, content_type: 'application/x-mpegURL' },
      { url: 'https://video.twimg.com/320.mp4', bitrate: 632_000, content_type: 'video/mp4' },
      { url: 'https://video.twimg.com/480.mp4', bitrate: 950_000, content_type: 'video/mp4' },
      { url: 'https://video.twimg.com/1080.mp4', bitrate: 10_368_000, content_type: 'video/mp4' },
    ],
  })
  assert.equal(picked, 'https://video.twimg.com/480.mp4')
})

test('fetchXStatus extracts text, quote, thumbnail fallback and photo', async () => {
  netPolicy.allow.add('127.0.0.1')
  const res = await fetchXStatus(t.app, 'https://x.com/niulaibaola/status/12345', {
    includeMedia: true,
    signal: new AbortController().signal,
    apiBases: [base],
  })
  assert.ok(res)
  assert.match(res.text, /焰火 \(@niulaibaola\)/)
  assert.match(res.text, /可灵这质量可以做一部动画的片头了/)
  assert.match(res.text, /引用 大肥鱼 \(@openfish\)：原帖内容/)
  assert.match(res.text, /仅获取到封面缩略图/)
  assert.match(res.text, /测试配图/)
  assert.equal(res.images.length, 2)
})

test('roomTools passes images returned by web_fetch', async () => {
  netPolicy.allow.add('127.0.0.1')
  const store = createStore(openRoomsDb('', ':memory:'))
  try {
    const tools = roomTools({ pet: t.app, store, roomId: 'r1', joinedSeq: () => 0, nameOf: (f) => f })
    const wf = tools.get('web_fetch')
    assert.ok(wf)
    const out = await wf.run({ url: `${base}/photo.png` }, new AbortController().signal)
    assert.equal(typeof out, 'object')
    assert.ok(typeof out === 'object' && out.images && out.images.length === 1)
  } finally {
    store.db.close()
  }
})
