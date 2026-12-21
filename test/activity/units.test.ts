import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { decode, decodePng, diff, encodeJpeg, fitSize, prepare, resize, thumb, toDriver, toModel } from '../../src/activity/image.ts'
import { parseDecision, extractJson } from '../../src/activity/parse.ts'
import { judgeKey, judgeTarget, judgeTyping, judgeUrl, POPUP_TEXT } from '../../src/activity/safety.ts'
import { detectCaptcha, detectLogin, siteFor, videoInfo } from '../../src/activity/sites.ts'
import { pointToPx, pxToPoint } from '../../src/computer/geometry.ts'
import { sendKeys, escapeText } from '../../src/computer/windows.ts'
import { macCheck, helperPath } from '../../src/computer/mac.ts'

test('coordinates: model image -> driver pixels is exact, and back', () => {
  // 2560x1600 screenshot sent as 1280x800
  assert.deepEqual(fitSize(2560, 1600), { width: 1280, height: 800 })
  assert.deepEqual(fitSize(1512, 982), { width: 1232, height: 800 })
  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600 }, '不放大')
  assert.equal(toDriver(0, 1280, 2560), 1) // model pixel 0 covers driver pixels 0..1
  assert.equal(toDriver(640, 1280, 2560), 1281) // centre of model pixel 640 = driver pixels 1280..1281
  assert.equal(toDriver(1279, 1280, 2560), 2559)
  for (let x = 0; x < 1280; x += 37) assert.equal(toModel(toDriver(x, 1280, 2560), 1280, 2560), x)
  for (let x = 0; x < 1232; x += 41) assert.ok(Math.abs(toModel(toDriver(x, 1232, 1512), 1232, 1512) - x) <= 0)
  // macOS retina: screenshot pixels -> CGEvent points
  assert.equal(pxToPoint(3024 / 2, 3024, 1512), 756)
  assert.equal(pxToPoint(3023, 3024, 1512), 1511) // clamped inside the display
  assert.equal(pointToPx(756, 3024, 1512), 1512)
})

test('images: PNG and JPEG decode, resize, thumbnails tell change from no change', () => {
  // 2x2 RGB png: red, green / blue, white
  const raw = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255])
  const chunk = (type: string, body: Buffer) => {
    const b = Buffer.alloc(12 + body.length)
    b.writeUInt32BE(body.length, 0)
    b.write(type, 4, 'ascii')
    body.copy(b, 8)
    return b
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  const p = decodePng(png)
  assert.deepEqual([...p.data.slice(0, 8)], [255, 0, 0, 255, 0, 255, 0, 255])
  assert.deepEqual([...p.data.slice(12, 16)], [255, 255, 255, 255])
  const big = { width: 200, height: 100, data: new Uint8Array(200 * 100 * 4).fill(128) }
  const jpg = encodeJpeg(big)
  const back = decode(jpg, 'image/jpeg')
  assert.equal(back.width, 200)
  assert.equal(resize(back, 50, 25).width, 50)
  const t1 = thumb(back)
  const other = { ...big, data: big.data.map((v, i) => (i % 4 === 0 ? 250 : v)) }
  assert.ok(diff(t1, thumb(back)) < 0.001)
  assert.ok(diff(t1, thumb(decode(encodeJpeg(other), 'image/jpeg'))) > 0.05)
  const f = prepare({ data: jpg, mime: 'image/jpeg', width: 200, height: 100 })
  assert.equal(f.jpeg, jpg, '小于上限的 JPEG 原样发送')
  const f2 = prepare({ data: encodeJpeg({ width: 1600, height: 1000, data: new Uint8Array(1600 * 1000 * 4).fill(90) }), mime: 'image/jpeg', width: 1600, height: 1000 })
  assert.deepEqual([f2.width, f2.height, f2.driverW, f2.driverH], [1280, 800, 1600, 1000])
})

test('model output: lenient JSON extraction, strict validation', () => {
  assert.deepEqual(extractJson('好的\n```json\n{"a": "}{", "b": [1]}\n```'), { a: '}{', b: [1] })
  const d = parseDecision('{"seen":"猫","say":"哈哈哈","actions":[{"type":"click","x":"10","y":20},{"type":"watch","seconds":999}],"state":"weird"}', 100, 100)
  assert.deepEqual(d.say, ['哈哈哈'])
  assert.deepEqual(d.actions[0], { type: 'click', x: 10, y: 20, target: undefined, public: undefined })
  assert.equal((d.actions[1] as any).seconds, 180)
  assert.equal(d.state, 'ok')
  assert.throws(() => parseDecision('{"actions":[{"type":"rm -rf"}]}', 100, 100), /不认识的动作/)
  assert.throws(() => parseDecision('{"actions":[{"type":"open","url":"file:///etc/passwd"}]}', 100, 100), /http/)
  assert.throws(() => parseDecision('{"actions":[{"type":"click","x":-1,"y":5}]}', 100, 100), /不在图里/)
  assert.throws(() => parseDecision('我不想', 100, 100))
})

test('safety: public needs a yes, money/password never, unlabeled icons ask, site shortcut letters ask', () => {
  assert.equal(judgeTarget({ tag: 'div', text: '13.7万', label: 'video-player-digg' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'div', text: '', label: 'feed-follow-icon' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'button', text: '关注' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'button', text: '发送' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'AXButton', role: 'AXButton', text: '', label: 'Like' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'button', text: '立即购买' }).kind, 'never')
  assert.equal(judgeTarget({ tag: 'a', text: '设置', href: 'https://x.com/settings/account' }).kind, 'never')
  assert.equal(judgeTarget({ tag: 'input', text: '', role: 'password', editable: true }).kind, 'never')
  assert.equal(judgeTarget(null).kind, 'public', '看不清就问')
  assert.equal(judgeTarget({ tag: 'a', text: '点这里领奖', href: 'http://127.0.0.1:5210/' }).kind, 'never')
  assert.equal(judgeTarget({ tag: 'a', text: '展开', href: 'javascript:void(0)' }).kind, 'free')
  assert.equal(judgeTarget({ tag: 'a', text: '番茄炒蛋怎么做' }).kind, 'free')
  assert.equal(judgeTarget({ tag: 'div', text: '一大段'.repeat(30) }).kind, 'free', '长文字是容器')
  // bare icons: possibly a like; the plain video area is fine; closing a popup with its X is fine
  assert.equal(judgeTarget({ tag: 'path', text: '' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'svg', text: '' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'button', text: '' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'div', text: '', role: 'button' }).kind, 'public')
  assert.equal(judgeTarget({ tag: 'video', text: '' }).kind, 'free')
  assert.equal(judgeTarget({ tag: 'div', text: '' }).kind, 'free')
  assert.equal(judgeTarget({ tag: 'path', text: '' }, true).kind, 'free')
  assert.equal(judgeTarget({ tag: 'div', text: '', label: 'video-player-digg' }, true).kind, 'public', '关弹窗的借口不能点赞')
  // keys
  for (const k of [
    'ArrowDown', 'ArrowUp', 'Escape', 'space', 'PageDown', 'cmd+l',
    'ctrl+a', 'control+a', 'cmd+a', 'meta+a', 'ctrl+c', 'cmd+c', 'backspace', 'delete',
    'f', 'm', 'k', 'j', 'l', '[', ']', '0', '1', '5', '9',
  ]) assert.equal(judgeKey(k, false).kind, 'free', k)
  for (const k of ['z', 'Z', 'x', 'g', 'q', 'w', 'e']) {
    const v = judgeKey(k, false)
    assert.equal(v.kind, 'public', k)
  }
  assert.match((judgeKey('z', false) as any).what, /点赞快捷键/)
  assert.equal(judgeKey('y', false).kind, 'public', '别的字母也可能是快捷键')
  // Enter/Return: free after search typing, on non-editable focus, or in a search box; public only in non-search editable fields
  assert.equal(judgeKey('Enter', true).kind, 'free')
  assert.equal(judgeKey('Enter', false).kind, 'free', '没聚焦输入框时按回车是导航')
  assert.equal(judgeKey('Enter', false, undefined, { tag: 'video', text: '' }).kind, 'free')
  assert.equal(judgeKey('Enter', false, undefined, { tag: 'input', text: '', label: '搜索视频', editable: true }).kind, 'free')
  assert.equal(judgeKey('Enter', false, undefined, { tag: 'textarea', text: '', label: '留下你的精彩评论吧', editable: true }).kind, 'public')
  assert.equal(judgeKey('Return', false, undefined, { tag: 'input', text: '', editable: true }).kind, 'public')
  // typing
  assert.equal(judgeTyping('猫', { tag: 'input', text: '', label: '搜索你感兴趣的内容', editable: true }, false).kind, 'free')
  assert.equal(judgeTyping('douyin.com', null, true).kind, 'free')
  assert.equal(judgeTyping('哈哈', { tag: 'div', text: '', label: '留下你的精彩评论吧', editable: true }, false).kind, 'public')
  assert.equal(judgeTyping('123', { tag: 'input', text: '', role: 'password', editable: true }, false).kind, 'never')
  assert.equal(judgeUrl('https://www.bilibili.com/').kind, 'free')
  assert.equal(judgeUrl('https://pay.example.com/x').kind, 'never')
  assert.equal(judgeUrl('javascript:alert(1)').kind, 'never')
  for (const u of ['http://localhost:5210/', 'http://127.0.0.1:5210/api/approvals/x', 'http://192.168.1.1/', 'http://[::1]/', 'http://10.0.0.2/', 'http://nas.local/'])
    assert.equal(judgeUrl(u).kind, 'never', u)
})

test('sites: douyin text parsing, login and captcha markers (as seen on the real page)', () => {
  const real = '00:08 / 13:31\n登录后可发布弹幕\n发送\n倍速\n37.0万\n4214\n功夫兑水还能喝十年\n@一湘电影\n· 11月13日\n第22集：深度解析周星驰电影《功夫》\n#深度解析 #周星驰\n合集：周星驰电影'
  const v = videoInfo(real)
  assert.equal(v.author, '一湘电影')
  assert.equal(v.caption, '第22集：深度解析周星驰电影《功夫》')
  assert.equal(v.pos, 8)
  assert.equal(v.len, 13 * 60 + 31)
  assert.equal(videoInfo(real.replace('00:08', '00:09')).sig, v.sig, '播放进度不算换视频')
  assert.equal(detectLogin(real), false, '「登录后可发布弹幕」不是登录墙')
  assert.equal(detectLogin('登录后免费畅享高清视频\n扫码登录'), true)
  assert.equal(detectCaptcha('验证码登录\n获取验证码'), false, '登录框里的验证码不是人机验证')
  assert.equal(detectCaptcha('', '百度安全验证'), true)
  assert.equal(detectCaptcha('请完成下列验证后继续\n按住左边按钮拖动完成上方拼图'), true)
  assert.equal(detectCaptcha('[iframe] https://rmc.bytedance.com/verifycenter/captcha/v2'), true)
  assert.equal(siteFor('douyin').url, 'https://www.douyin.com/?recommend=1')
  assert.equal(siteFor('browse', 'https://tieba.baidu.com/f?kw=猫').name, '贴吧')
  assert.equal(siteFor('browse', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ').id, 'youtube')
  assert.equal(siteFor('browse', 'https://youtu.be/dQw4w9WgXcQ').id, 'youtube')
  assert.equal(siteFor('browse', 'https://x.com/home').id, 'x')
  assert.equal(siteFor('browse', 'https://twitter.com/openfish').id, 'x')
  assert.equal(siteFor('browse', 'https://www.instagram.com/reels/').id, 'instagram')
  assert.equal(siteFor('browse', 'https://example.com/').name, '网页')
  // YouTube header "Sign in" must not trigger login wall; X & Instagram walls should
  assert.equal(detectLogin('Home\nShorts\nSubscriptions\nSign in\nSign in to like videos, comment, and subscribe.'), false)
  assert.equal(detectLogin('Happening now\nJoin today.\nSign in to X'), true)
  assert.equal(detectLogin("Don't miss what's happening\nPeople on X are the first to know."), true)
  assert.equal(detectLogin('Log in to Instagram'), true)
  assert.equal(detectLogin('Sign up to see photos and videos from your friends.'), true)
  assert.equal(detectLogin('Log in to continue'), true)
  for (const p of ['Not Now', 'Accept all', 'Reject all', 'Turn on notifications', 'Open in app', 'Skip Ad', '跳过广告'])
    assert.ok(POPUP_TEXT.test(p), p)
})

test('windows: SendKeys mapping (untested on a real Windows machine)', () => {
  assert.equal(sendKeys('ArrowDown'), '{DOWN}')
  assert.equal(sendKeys('ctrl+l'), '^l')
  assert.equal(sendKeys('alt+ArrowLeft'), '%{LEFT}')
  assert.equal(escapeText('a+b(c)'), 'a{+}b{(}c{)}')
  assert.throws(() => sendKeys('ctrl+'), /不认识/)
})

test('macOS helper: permission check only (never moves the real mouse or captures the screen here)', { skip: process.platform !== 'darwin' || !helperPath() }, async () => {
  const g = (await macCheck())!
  assert.equal(typeof g.accessibility, 'boolean')
  assert.ok(g.pointW > 0 && g.pixelW >= g.pointW)
})
