// Tries the `browser` ScreenDriver on a local test page: click, type, keys, scroll, popup, text(), at(),
// and screenshots while her window is covered, minimised and hidden.
// Run: npm run demo -- [outdir]   (screenshots go to outdir, default desktop/out/demo)
import { app, BrowserWindow } from 'electron'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createBrowserDriver } from '../src/browser-driver.ts'

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>测试页</title>
<style>body{font:20px sans-serif;margin:0}#top{position:sticky;top:0;background:#fff;padding:10px;border-bottom:1px solid #ccc}
#clock{font:bold 60px monospace}button{font-size:22px;padding:10px 20px}input{font-size:22px;width:300px}.row{height:120px;border-bottom:1px solid #eee;padding:10px}</style></head>
<body><div id="top"><span id="clock">0</span>
<button id="like" aria-label="点赞" style="position:absolute;left:400px;top:20px">❤ 赞</button>
<input id="q" style="position:absolute;left:560px;top:28px" placeholder="搜一搜">
<a id="pop" href="/second" target="_blank" style="position:absolute;left:900px;top:30px">新窗口链接</a>
<div data-e2e="video-player-digg" style="position:absolute;left:1100px;top:20px"><div><svg width="40" height="40"><path d="M0 0h40v40H0z" fill="red"/></svg></div></div>
<input type="password" style="position:absolute;left:1160px;top:28px;width:100px"></div>
<iframe src="/frame?x=1" style="position:fixed;right:10px;bottom:10px;width:120px;height:60px"></iframe>
<div id="log">日志：</div>${Array.from({ length: 60 }, (_, i) => `<div class="row">第 ${i + 1} 行</div>`).join('')}
<script>
const t0 = Date.now(); setInterval(() => clock.textContent = ((Date.now() - t0) / 1000).toFixed(1), 100)
const L = (s) => { log.textContent += ' ' + s; window.events = (window.events || []).concat(s) }
like.onclick = () => L('click')
like.ondblclick = () => L('dblclick')
addEventListener('keydown', (e) => L('key:' + e.key + (e.metaKey ? '+meta' : '') + (e.ctrlKey ? '+ctrl' : '')))
addEventListener('scroll', () => window.scrolled = scrollY)
addEventListener('contextmenu', (e) => { e.preventDefault(); L('right') })
</script></body></html>`

const outDir = resolve(process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('.cjs')) ?? join(__dirname, 'demo'))
mkdirSync(outDir, { recursive: true })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let fails = 0
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`)
  if (!ok) fails++
}

app.whenReady().then(async () => {
  app.dock?.hide()
  const srv = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(req.url?.startsWith('/frame') ? 'frame' : req.url === '/second' ? '<title>第二页</title><h1>弹出的页面在同一个窗口里打开了</h1>' : PAGE)
  }).listen(0, '127.0.0.1')
  await new Promise((r) => srv.once('listening', r))
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/`
  const d = createBrowserDriver({ assets: __dirname, name: () => '大肥鱼', onCommand: (c) => console.log('bar:', c) })
  const evalPage = (js: string) => d.window()!.contentView.children[0] && (d.window()!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(js)
  const shot = async (name: string) => {
    const s = await d.screenshot()
    writeFileSync(join(outDir, name + '.jpg'), s.data)
    return s
  }

  await d.open(url)
  d.setActivity({ id: 'demo', kind: 'browse', title: '测试', goal: '', state: 'running', note: '', remarks: 0, startedAt: Date.now() })
  await sleep(500)
  const s1 = await shot('1-open')
  check(s1.width === 1280 && s1.height === 800 && s1.mime === 'image/jpeg', `截图 ${s1.width}x${s1.height} ${s1.mime} ${s1.data.length} 字节`)
  check((await d.info()).title === '测试页', '标题 ' + (await d.info()).title)

  const at = await d.at!(440, 40)
  check(at?.label === '点赞' && at.tag === 'button', 'at() 找到点赞按钮 ' + JSON.stringify(at))
  check((await d.at!(600, 40))?.editable === true, 'at() 认出输入框')
  const digg = await d.at!(1120, 40)
  check(!!digg?.label?.includes('video-player-digg'), 'at() 没有文字的按钮也能从祖先的 data-e2e 认出来 ' + JSON.stringify(digg))
  check((await d.at!(1200, 40))?.role === 'password', 'at() 认出密码框')
  await d.act({ type: 'click', x: 440, y: 40 })
  await d.act({ type: 'double_click', x: 440, y: 40 })
  await d.act({ type: 'right_click', x: 300, y: 400 })
  await d.act({ type: 'click', x: 650, y: 45 })
  await d.act({ type: 'type', text: '大肥鱼 hello' })
  check((await evalPage('q.value')) === '大肥鱼 hello', '打字 ' + (await evalPage('q.value')))
  await d.act({ type: 'key', keys: 'Escape' })
  await d.act({ type: 'click', x: 300, y: 500 })
  await d.act({ type: 'key', keys: 'ArrowDown' })
  await d.act({ type: 'key', keys: 'space' })
  await d.act({ type: 'key', keys: 'cmd+a' })
  const ev: string[] = await evalPage('window.events')
  check(ev.includes('click') && ev.includes('dblclick') && ev.includes('right'), '鼠标事件 ' + ev.join(','))
  check(ev.includes('key:Escape') && ev.includes('key:ArrowDown') && ev.includes('key: '), '按键事件')
  await sleep(300)
  const before = await evalPage('scrollY')
  await d.act({ type: 'scroll', x: 640, y: 500, dx: 0, dy: 600 })
  await sleep(600)
  const after = await evalPage('scrollY')
  check(after > before + 200, `滚动 ${before} -> ${after}`)
  await shot('2-scrolled')
  const text = await d.text!()
  check(text.includes('测试页') && text.includes('行') && text.includes('/frame') && !text.includes('x=1') && text.length <= 4000, `text() ${text.length} 字：` + text.slice(0, 60).replace(/\n/g, ' / '))

  // Covered by another window
  const cover = new BrowserWindow({ ...d.window()!.getBounds(), show: false, backgroundColor: '#ff0000' })
  cover.showInactive()
  await sleep(800)
  const c1 = await shot('3-covered-a')
  await sleep(1200)
  const c2 = await shot('3-covered-b')
  check(!c1.data.equals(c2.data), '被别的窗口盖住时截图还在更新')
  cover.destroy()

  // Minimised
  d.window()!.minimize()
  await sleep(1500)
  try {
    const m1 = await shot('4-minimised-a')
    await sleep(1200)
    const m2 = await shot('4-minimised-b')
    check(!m1.data.equals(m2.data), '最小化时截图还在更新')
    await d.act({ type: 'scroll', x: 640, y: 500, dx: 0, dy: 300 })
    await sleep(500)
    check((await evalPage('scrollY')) > after, '最小化时还能滚动')
  } catch (e) {
    check(false, '最小化时截图：' + (e as Error).message)
  }
  d.window()!.restore()

  // Hidden (window.hide)
  d.window()!.hide()
  await sleep(1200)
  try {
    const h1 = await shot('5-hidden-a')
    await sleep(1200)
    const h2 = await shot('5-hidden-b')
    check(!h1.data.equals(h2.data), '隐藏时截图还在更新')
  } catch (e) {
    check(false, '隐藏时截图：' + (e as Error).message)
  }
  d.window()!.showInactive()

  // 暂停 holds her hands until 继续
  d.setPaused(true)
  let moved = false
  const p = d.act({ type: 'move', x: 10, y: 10 }).then(() => (moved = true))
  await sleep(300)
  check(!moved, '暂停时她的动作会等着')
  d.setPaused(false)
  await p
  check(moved, '继续以后动作接着做')
  // Popup opens in the same window
  await d.act({ type: 'click', x: 940, y: 40 })
  await sleep(800)
  check((await d.info()).url?.endsWith('/second'), '弹窗在同一个窗口打开 ' + (await d.info()).url)
  check(d.window() && app.getAppMetrics().length > 0 && BrowserWindow.getAllWindows().length === 0, '没有多出别的窗口')
  await shot('6-popup')

  await d.close()
  srv.close()
  console.log(fails ? `\n${fails} 项没通过` : '\n全部通过', '截图在', outDir)
  app.exit(fails ? 1 : 0)
})
