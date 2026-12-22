import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createHub } from '../../src/core/hub.ts'
import { startServer } from '../../src/core/server.ts'
import { createRooms } from '../../src/rooms/index.ts'
import { fileTools } from '../../src/tools/files.ts'
import { createGuard } from '../../src/tools/guard.ts'
import { buildVideoStoryboard, extractLocalVideoPaths, probeVideoDuration } from '../../src/tools/x.ts'
import { fakeClock } from '../rooms/helpers.ts'
import { startMock } from '../mock-llm.ts'
import { bootCore, tmpHome } from './helpers.ts'

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

function makeSampleMp4(dir: string, seconds = 4): Buffer {
  const out = join(dir, 'sample.mp4')
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc=duration=${seconds}:size=320x240:rate=15`,
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      out,
    ],
    { windowsHide: true },
  )
  return readFileSync(out)
}

function postRaw(port: number, path: string, data: Buffer, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, any>; body: Buffer }>((ok, fail) => {
    const req = request(
      { host: '127.0.0.1', port, method: 'POST', path, headers: { host: `localhost:${port}`, ...headers } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
      },
    )
    req.on('error', fail)
    req.end(data)
  })
}

test('video storyboard: probeVideoDuration, buildVideoStoryboard, and POST /api/uploads/video-storyboard', async (t) => {
  if (!hasFfmpeg()) return t.skip('ffmpeg not installed')

  const tmp = mkdtempSync(join(tmpdir(), 'openfish-vid-test-'))
  const home = tmpHome()
  const mock = await startMock({ quiet: true })
  const hub = createHub(home, {
    quiet: true,
    makePet: (o) => {
      const { app, agent } = bootCore(o.dir, mock.url, { onboarded: true, provider: { apiKey: 'sk-test-video' }, server: { lan: true } })
      return { app, stop: async () => { await agent.shutdown() } }
    },
  })
  hub.start()
  hub.config.patch({ server: { lan: true } })
  const clock = fakeClock()
  const rooms = createRooms(hub, { clock, dbFile: ':memory:', autoStart: false, seed: 1, factsQuietMs: 60 * 60_000 })
  hub.rooms = rooms
  const app = hub.pet('main')!
  const srv = await startServer(hub, { port: 0, host: '127.0.0.1' })
  try {
    const mp4 = makeSampleMp4(tmp, 4)
    const dur = await probeVideoDuration(join(tmp, 'sample.mp4'))
    assert.ok(dur && dur >= 3.5 && dur <= 4.5, `unexpected duration: ${dur}`)

    const sb = await buildVideoStoryboard(mp4, undefined, undefined, { ext: '.mp4' })
    assert.ok(sb)
    assert.equal(sb.frames, 6)
    assert.equal(sb.cols, 3)
    assert.equal(sb.rows, 2)
    assert.ok(sb.data.length > 2048)
    assert.equal(sb.data[0], 0xff)
    assert.equal(sb.data[1], 0xd8)
    assert.equal(sb.data[2], 0xff)

    const emptyRes = await postRaw(srv.port, '/api/uploads/video-storyboard', Buffer.alloc(0), { 'content-type': 'video/mp4' })
    assert.equal(emptyRes.status, 400)

    const okRes = await postRaw(srv.port, '/api/uploads/video-storyboard', mp4, {
      'content-type': 'video/mp4',
      'x-file-ext': '.mp4',
    })
    assert.equal(okRes.status, 200)
    assert.equal(okRes.headers['content-type'], 'image/jpeg')
    assert.equal(okRes.headers['x-video-frames'], '6')
    assert.equal(okRes.headers['x-video-grid'], '3x2')
    assert.ok(okRes.body.length > 2048)
    assert.equal(okRes.body[0], 0xff)
    assert.equal(okRes.body[1], 0xd8)

    // Path extraction: quoted with spaces, unquoted, file:// URI, ignores missing/non-video.
    const spacedPath = join(tmp, 'my clip.mp4')
    readFileSync(join(tmp, 'sample.mp4'))
    const samplePath = join(tmp, 'sample.mp4')
    const uri = pathToFileURL(samplePath).href
    assert.deepEqual(extractLocalVideoPaths(`帮我看看 "${samplePath}" 和 C:\\nope\\missing.mp4`), [samplePath])
    assert.deepEqual(extractLocalVideoPaths(`帮我看看 ${uri}`), [samplePath])
    assert.deepEqual(extractLocalVideoPaths(`看看这个 ${samplePath}，挺好玩的`), [samplePath])
    assert.deepEqual(extractLocalVideoPaths(`不存在 ${spacedPath}`), [])

    // Private read_file supports local video storyboard extraction.
    const guard = createGuard(app)
    const rf = fileTools(app, guard).find((x) => x.name === 'read_file')!
    const rfRes = await rf.run({ path: samplePath }, { app, turnId: 't1', signal: new AbortController().signal })
    assert.ok(!rfRes.isError, rfRes.text)
    assert.equal(rfRes.images?.length, 1)
    assert.match(rfRes.text, /分镜图/)

    // Room chat: local owner pasting a video path gets auto-storyboard; non-local LAN client does NOT.
    const room = rooms.create({ name: '看片群', members: ['main'] })
    const localSend = await postRaw(
      srv.port,
      `/api/rooms/${room.id}/messages`,
      Buffer.from(JSON.stringify({ text: `来看这个本地视频 "${samplePath}"`, images: [] })),
      { 'content-type': 'application/json' },
    )
    assert.equal(localSend.status, 200)
    const localMsg = JSON.parse(localSend.body.toString('utf8'))
    assert.equal(localMsg.images.length, 1)
    assert.match(localMsg.text, /\[本地视频：sample\.mp4/)

    // Pair a simulated LAN client and verify it cannot read host video paths.
    const pairRes = await new Promise<{ json: any }>((ok, fail) => {
      const req = request({ host: '127.0.0.1', port: srv.port, method: 'GET', path: '/api/pair', headers: { host: `localhost:${srv.port}` } }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => ok({ json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
      })
      req.on('error', fail)
      req.end()
    })
    const lanHost = `192.168.1.9:${srv.port}`
    const paired = await postRaw(srv.port, '/api/pair', Buffer.from(JSON.stringify({ pin: pairRes.json.pin })), {
      host: lanHost,
      'content-type': 'application/json',
    })
    const cookie = String(paired.headers['set-cookie'][0]).split(';')[0]
    const lanSend = await postRaw(
      srv.port,
      `/api/rooms/${room.id}/messages`,
      Buffer.from(JSON.stringify({ text: `远程尝试读取 "${samplePath}"`, images: [] })),
      { host: lanHost, cookie, 'content-type': 'application/json' },
    )
    assert.equal(lanSend.status, 200)
    const lanMsg = JSON.parse(lanSend.body.toString('utf8'))
    assert.equal(lanMsg.images.length, 0, 'non-local request must not attach host local video files')
    assert.doesNotMatch(lanMsg.text, /\[本地视频：/)
  } finally {
    await rooms.shutdown()
    await srv.close()
    await hub.shutdown()
    await mock.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
