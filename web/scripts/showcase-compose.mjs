// Turns the raw captures of showcase.mjs into docs/showcase/: numbered pictures (some side by side), overview sheets,
// README.md and a gallery index.html that needs nothing but itself. Everything is drawn by Chromium from small HTML pages.
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

// One entry per picture, in tour order. shot: a raw capture; side: raw captures side by side with a short label each.
export const TOUR = [
  { part: '第一次打开', items: [
    { id: 'first-look', shot: 'first-look', title: '先挑语言和颜色', text: '第一次打开先选界面语言（简体、繁體、English）和颜色（浅色、深色、深海蓝），下面的小对话马上按选的样子变。' },
    { id: 'first-model', shot: 'first-model-all', title: '给她接上脑子：选模型', text: '第二步选 AI 服务商：常用的几家放在前面，「还有 9 家」展开全部。填 key、挑模型、定「回复前想多久」。' },
    { id: 'first-species', shot: 'first-q-species', title: '孵蛋：她是什么', text: '十个小问题决定她长成什么样。第一题可以选默认的大肥鱼，也可以点「自己写」，写企鹅、小恐龙都行。' },
    { id: 'first-personality', shot: 'first-q-personality', title: '孵蛋：她的性格', text: '嘴硬、粘人、懒、话多四根滑条，拖到哪儿她就是哪样。每答一题，左边的蛋就多裂一点。' },
    { id: 'first-food', shot: 'first-q-food-custom', title: '孵蛋：她最爱吃什么', text: '新的食物格子，一眼挑一个；格子里没有就点「自己写」，比如螺蛳粉。她以后会念叨这口吃的。' },
    { id: 'first-avatar', shot: 'first-avatar', title: '挑头像，孵出来', text: '最后选一张头像（也能用自己的图），点「让她孵出来」，蛋会晃一晃然后裂开。' },
    { id: 'first-born', shot: 'first-born', title: '她孵出来了', text: '蛋裂开，她出来了：名字、一句话介绍和她说的第一句话。点「去跟她说话」就进聊天，左边聊天，右边是她的房间。' },
  ] },
  { part: '和她聊天', items: [
    { id: 'chat-bubbles', shot: 'chat-bubbles', title: '一句话拆成几个小气泡', text: '她像真人发消息一样，一句一句地蹦出来，还会回表情包。照片直接拖进输入框或点左下角图片按钮发给她。' },
    { id: 'chat-photo', shot: 'chat-photo-attach', title: '发一张照片给她', text: '点输入框左边的图片按钮，选一张晚饭照片；发出去前能在输入框上方看到小图，点 × 可以拿掉。' },
    { id: 'chat-thinking', shot: 'chat-thinking', title: '看她在想什么', text: '每段回复上面有「她在想什么」，点开就是她回话前的小心思，默认收起。设置 → 外观里可以整个关掉。' },
    { id: 'chat-stickers', shot: 'chat-stickers', title: '表情包', text: '点输入框旁边的笑脸，挑一张大肥鱼表情包发过去；她也会在自己的话里夹表情包回你。' },
    { id: 'chat-help', shot: 'chat-help', title: '问她「怎么用」', text: '问她这个软件怎么用，她会去翻自己的使用说明（右边「她手上在忙」里能看到「查说明」），再用自己的话讲给你听。' },
    { id: 'chat-approval', shot: 'chat-approval', title: '她想动设置，先问你', text: '让她「调到 512k」，她会弹出一张卡片说要把什么改成什么、会有什么影响。点「允许」才会真的改。' },
    { id: 'chat-proactive', shot: 'chat-proactive', title: '她会主动找你', text: '你不说话的时候，她也会自己冒出来找你聊两句。多久找一次在设置 → 像个真人 → 主动找你里调。' },
  ] },
  { part: '喂她、照顾她', items: [
    { id: 'chat-feed', side: [['chat-feed-tray', '输入框旁的「喂她」'], ['chat-feed-card', '递过去，她吃得很开心']], title: '在聊天里喂她', text: '点输入框旁边的「喂她」，挑一样吃的。聊天里会出现一张「给她：大白饭」的小卡片，写着饱食和亲近各加了多少，她也会接着回你。' },
    { id: 'chat-monster', shot: 'chat-monster', title: '困了就来罐魔爪', text: '她没精神的时候递一罐魔爪，右边「精力」那根条马上涨上去，她也活过来了。' },
    { id: 'room', shot: 'room-desktop', title: '她的房间', text: '右边是她的房间，一直在动：天气小标签、今天穿的衣服，下面是精力 / 饱食 / 亲近三根条和她今天做过的事。' },
    { id: 'room-poke', side: [['room-poke', '点她的头'], ['room-poke-tail', '戳她的尾巴']], title: '点她一下', text: '在房间里点她，点不同的地方表情不一样，头上还会冒一句话。手机上点底部的「直播」进房间。' },
    { id: 'room-feed', side: [['room-feed-flying', '吃的飞过去'], ['room-fed', '吃到了'], ['room-refuse', '香菜？不吃']], title: '在房间里喂她', text: '房间下面的格子点一下，吃的会飞到她嘴边；递香菜这种她不爱吃的，她会扭头不要。肚子那一排圆点就是她吃了几顿。' },
    { id: 'room-gift', side: [['room-gift', '送花'], ['room-gift-clock', '送闹钟？拿走']], title: '送她东西', text: '「送她点什么」里有花、猫咪玩偶、闹钟……喜欢的她会收下，闹钟她就不要了。送过的东西会留在房间里。' },
  ] },
  { part: '天气和衣柜', items: [
    { id: 'weather', shot: 'settings-weather', title: '告诉她你在哪', text: '设置 → 天气，搜城市（或者点「定位我」），她就按当地天气穿衣服，聊天时也知道冷不冷、下没下雨。' },
    { id: 'wardrobe', shot: 'room-wardrobe', title: '她的衣柜', text: '点房间左下角写着衣服名字的小标签打开衣柜：上面是今天的天气，「跟着天气穿」开着她每天自己挑；也可以点一件让她一直穿。' },
    { id: 'outfits', side: [['outfit-snowcape', '鲸鱼帽斗篷'], ['outfit-scarf', '白大衣和红围巾'], ['outfit-cardigan', '针织开衫'], ['outfit-hoodie', '灰色卫衣'], ['outfit-tophat', '小礼帽洋装'], ['outfit-summer', '夏天的白裙子'], ['outfit-pj', '睡衣']], cols: 4, title: '同一个房间，七套衣服', text: '同一个场景换上不同的衣服：冷了穿斗篷和围巾，热了换白裙子，晚上换睡衣。房间是会动的画面，这里是其中一帧。' },
    { id: 'chat-outfit', shot: 'chat-outfit', title: '在聊天里让她换衣服', text: '跟她说「今天降温了，穿暖和点」，她会自己去换（右边「帮小明换衣服」），房间里的衣服也跟着变。' },
  ] },
  { part: '作息', items: [
    { id: 'sleep', side: [['settings-sleep', '设置 → 作息'], ['chat-bedtime', '在聊天里跟她说']], title: '几点睡、几点起', text: '设置 → 作息里定睡觉和起床时间，下面会用一句话说清楚「每天几点睡、睡几个小时」。也可以直接在聊天里跟她说，她会帮你改。' },
    { id: 'asleep', side: [['room-asleep', '换上睡衣睡着了'], ['room-asleep-poke', '戳一下'], ['room-grumpy', '戳醒了，有点生气']], title: '睡着的她', text: '到点她就换上睡衣睡觉，头上飘着 Z。睡着时戳她会嘟囔，戳多了会被吵醒，一脸不高兴。' },
    { id: 'woken', shot: 'chat-woken', title: '半夜把她叫醒', text: '她睡着时发消息，她会迷迷糊糊地回，带着起床气。设置 → 作息里还能看到「只是今晚」的临时改动，点「取消」就恢复。' },
  ] },
  { part: '记忆', items: [
    { id: 'memory', side: [['memory', '她记得的事'], ['memory-archive', '翻聊天记录']], title: '她记得什么', text: '左边导航的「记忆」：按关于你、你的喜好、说好的事分好类，每条可以钉住、改、让她忘掉；「翻聊天记录」能搜到以前聊过的每一句。' },
  ] },
  { part: '好几条鱼', items: [
    { id: 'hatch-more', side: [['pets-hatch-species', '再养一条：写「企鹅」'], ['pets-born', '阿呆孵出来了']], title: '再养一条', text: '聊天列表顶上的蛋形按钮「再养一条」，同样回答几个问题。外观和模型大家共用，不用再设一遍。' },
    { id: 'group', side: [['group-chat-1', '@ 了两条，她们自己拌起嘴来'], ['group-chat', '小明请客，大家各说各的']], title: '群聊', text: '聊天列表顶上的两个小人按钮建群。在群里 @ 谁谁就回你，她们之间也会互相接话、拆台；右边是每条鱼的小房间窗口和群设置。' },
  ] },
  { part: '让她自己去玩', items: [
    { id: 'activity-menu', shot: 'activity-menu', title: '让她去刷抖音', text: '输入框旁边的「让她去…」：刷抖音、逛 B 站、看贴吧，或者给她一个网址。需要先在设置里打开「电脑操作」。' },
    { id: 'activity', shot: 'activity', title: '边刷边跟你说', text: '她在自己的浏览器窗口里刷视频，看到好玩的就在聊天里吐槽两句，觉得值得还会把画面发给你。右上角是正在看的画面和「停下」。（截图里的视频页是自己做的替身页面）' },
  ] },
  { part: '用了多少', items: [
    { id: 'stats', shot: 'stats-pet', title: 'Token 统计', text: '左边导航的「统计」：今天 / 7 天 / 30 天 / 全部，一共用了多少、命中缓存多少；上面能只看某一条鱼，鼠标放到柱子上看那天的细数。（过去几天的数字是为演示生成的）' },
  ] },
  { part: '聊天软件', items: [
    { id: 'channels-code', shot: 'channels-code', title: '连上 Telegram', text: '设置 → 聊天软件：Telegram、QQ、微信三张卡片，每张都写着怎么连。填好机器人 token 后点「配对」，会给一个 6 位配对码，在 Telegram 里发给她就配好了。' },
    { id: 'channels-chat', shot: 'channels-chat', title: '在 Telegram 上找她', text: '从 Telegram 发来的消息在这里也看得到，标着「来自 Telegram」。还是同一个她，记得你们在哪儿聊过什么。（截图用的是本地模拟的 Telegram，没有连真的）' },
  ] },
  { part: '设置', items: [
    { id: 'brain', shot: 'settings-brain', title: '脑容量', text: '设置 → 脑容量：她每次回话最多读多少内容。下面写着大概能装下多少字的聊天，还有现在用了多少、缓存命中多少。' },
    { id: 'pet-settings', shot: 'settings-pet', title: '她懂多少、用哪个模型', text: '设置 → 她：换头像、认知档位（傻子 / 正常人 / AI 助手）、她说哪种话，还能给这一条鱼单独用一个模型。' },
    { id: 'phone-pair', shot: 'settings-phone', title: '手机配对', text: '设置 → 手机配对：手机和电脑连同一个 Wi-Fi，扫码再输入配对码，就能在手机上找她。（图里的地址和配对码是编的）' },
    { id: 'avatar', shot: 'settings-avatar', title: '换头像', text: '设置 → 她 → 换头像，十几张大肥鱼可选，也能上传自己的图。' },
  ] },
  { part: '样子和语言', items: [
    { id: 'themes', side: [['theme-light', '浅色'], ['theme-dark', '深色'], ['theme-navy', '深海蓝']], cols: 3, title: '三种颜色', text: '设置 → 外观，或者第一次打开时挑：浅色、深色、深海蓝。只记在这台设备上。' },
    { id: 'languages', side: [['lang-zh-CN', '简体中文'], ['lang-zh-TW', '繁體中文'], ['lang-en', 'English']], cols: 3, title: '三种语言', text: '界面有简体、繁體和 English（图里是统计页）。她自己说哪种话另外在设置 → 她里选。' },
    { id: 'phone', side: [['phone-list', '聊天列表'], ['phone-chat', '聊天'], ['phone-room', '直播：她的房间'], ['phone-stats', '统计']], cols: 4, title: '手机上', text: '手机打开就是手机的样子：底部五个标签，聊天、直播（她的房间）、记忆、统计、设置。' },
  ] },
  { part: '桌面版', items: [
    { id: 'desktop', window: 'desktop-page', title: '桌面版 OpenFish', text: '双击就能用的桌面应用，自带服务，不用开终端。（窗口内容是桌面版里截的；系统不让截整个窗口，外框是照 macOS 样子画上去的）' },
    { id: 'icon', icon: true, title: '新图标和托盘菜单', text: '新图标是浅天蓝底上一只白色胖鲸鱼。右边是 Dock 和菜单栏托盘菜单的示意图，菜单里的字是从桌面版里读出来的。' },
  ] },
  { part: '联系作者', items: [
    { id: 'contact', side: [['contact', '电脑：导航最下面的「联系作者」'], ['phone-contact', '手机：设置最下面']], widths: [3, 1], title: '联系作者', text: '想说点什么、遇到问题，从这里找作者：X 主页、GitHub、问题反馈，下面还能一键复制版本信息。' },
  ] },
]

// The overview sheets: one raw capture per tile (or a finished picture, by its id), with a short label.
export const OVERVIEW = [
  { name: 'overview-1', title: '孵一条自己的鱼，和她聊天', tiles: [['first-q-food-custom', '孵蛋：挑她最爱吃的'], ['first-born', '她孵出来了'], ['chat-bubbles', '一句话拆成几个小气泡'], ['chat-thinking', '看她在想什么'], ['chat-approval', '她想动设置，先问你'], ['chat-feed-card', '在聊天里喂她']] },
  { name: 'overview-2', title: '她的房间：喂她、送她东西、换衣服、睡觉', tiles: [['room-poke', '点她一下'], ['room-feed-flying', '吃的飞过去'], ['room-refuse', '香菜？不吃'], ['room-gift-clock', '送闹钟？拿走'], ['room-asleep', '换上睡衣睡着了'], ['room-grumpy', '戳醒了，有点生气']] },
  { name: 'overview-3', title: '好几条鱼、群聊、刷抖音、统计、聊天软件、桌面版', tiles: [['group-chat-1', '群聊，她们自己拌嘴'], ['activity', '边刷抖音边跟你说'], ['stats-pet', 'Token 统计'], ['channels-chat', '在 Telegram 上找她'], ['#outfits', '七套衣服'], ['#desktop', '桌面版 OpenFish']] },
]

const FONT = `-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`
const BASE_CSS = `*{box-sizing:border-box;margin:0}body{font-family:${FONT};background:#f3efe6;color:#2b2a27}`

async function render(browser, html, path, { width, scale = 1, dir }) {
  const ctx = await browser.newContext({ viewport: { width, height: 400 }, deviceScaleFactor: scale })
  const p = await ctx.newPage()
  const f = join(dir, '_compose.html')
  writeFileSync(f, html)
  await p.goto(pathToFileURL(f).href)
  await p.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))))
  await p.evaluate(() => document.fonts.ready)
  await p.locator('#sheet').screenshot({ path })
  await ctx.close()
  rmSync(f)
}

const src = (raw, name) => pathToFileURL(join(raw, name + '.png')).href

/** Pictures side by side, each with a label under it. Phone and stage shots stay at their size; desktop shots shrink to fit. */
function sideHtml(raw, side, { cols, widths } = {}) {
  const n = cols ?? side.length
  const tmpl = widths ? widths.map((w) => w + 'fr').join(' ') : `repeat(${n}, 1fr)`
  return `<!doctype html><meta charset="utf-8"><style>${BASE_CSS}
  #sheet{display:grid;grid-template-columns:${tmpl};gap:28px;padding:36px;align-items:start;width:100vw}
  figure{display:flex;flex-direction:column;align-items:center;gap:14px}
  img{width:100%;border-radius:14px;box-shadow:0 2px 6px rgba(0,0,0,.08),0 12px 32px rgba(0,0,0,.10);display:block}
  figcaption{font-size:22px;font-weight:600;color:#3d3a34}
  </style><div id="sheet">${side.map(([f, l]) => `<figure><img src="${src(raw, f)}"><figcaption>${esc(l)}</figcaption></figure>`).join('')}</div>`
}

function windowHtml(raw, shot) {
  return `<!doctype html><meta charset="utf-8"><style>${BASE_CSS}
  body{background:transparent}
  #sheet{padding:70px 90px 90px;background:linear-gradient(135deg,#bcd8f7 0%,#e7e0f5 50%,#f7e3d3 100%);width:1620px}
  .win{position:relative;border-radius:12px;overflow:hidden;box-shadow:0 0 0 .5px rgba(0,0,0,.25),0 22px 70px rgba(0,0,0,.28),0 8px 20px rgba(0,0,0,.12)}
  .win img{display:block;width:1440px}
  .tl{position:absolute;top:12px;left:14px;display:flex;gap:8px}
  .tl i{width:12px;height:12px;border-radius:50%;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.18)}
  </style><div id="sheet"><div class="win"><img src="${src(raw, shot)}"><div class="tl"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div></div></div>`
}

function iconHtml(root, raw) {
  const icon = pathToFileURL(join(root, 'desktop/assets/icon.png')).href
  const trayIcon = pathToFileURL(join(root, 'desktop/assets/trayTemplate@2x.png')).href
  let tray = []
  try { tray = JSON.parse(readFileSync(join(raw, 'tray-menu.json'), 'utf8')) ?? [] } catch {}
  if (!tray.length) tray = ['打开 OpenFish', '-', '大肥鱼', '-', '退出 OpenFish']
  const tiles = ['#d9d4cb', '#c9d6e3', '#e3d3c9', '#d0dfd0', '#e0d6e8']
  const dockTile = (bg) => `<div class="tile" style="background:${bg}"></div>`
  return `<!doctype html><meta charset="utf-8"><style>${BASE_CSS}
  #sheet{width:1600px;padding:60px;display:grid;grid-template-columns:520px 1fr;gap:56px;align-items:center;background:#f3efe6}
  .big{width:520px;height:520px;filter:drop-shadow(0 18px 30px rgba(40,80,140,.25))}
  .sizes{display:flex;gap:26px;align-items:flex-end;margin-top:26px;justify-content:center}
  .sizes img{display:block}.sizes small{display:block;text-align:center;font-size:15px;color:#8a857a;margin-top:6px}
  .right{display:flex;flex-direction:column;gap:46px}
  .desk{position:relative;height:560px;border-radius:18px;overflow:hidden;background:linear-gradient(160deg,#7fb0e8 0%,#a9c5ef 45%,#e9cdb9 100%);box-shadow:0 10px 30px rgba(0,0,0,.12)}
  .bar{height:30px;background:rgba(255,255,255,.55);backdrop-filter:blur(10px);display:flex;align-items:center;justify-content:flex-end;gap:16px;padding:0 16px;font-size:14px;color:#222}
  .bar img{width:18px;height:18px;opacity:.85}
  .menu{position:absolute;top:36px;right:110px;width:250px;background:rgba(246,246,246,.92);border-radius:10px;padding:5px;box-shadow:0 0 0 .5px rgba(0,0,0,.2),0 10px 30px rgba(0,0,0,.22);font-size:14px}
  .menu div{padding:4px 10px;border-radius:5px;color:#1d1d1f}
  .menu div.on{background:#3b82f6;color:#fff}
  .menu hr{border:0;border-top:1px solid rgba(0,0,0,.12);margin:5px 8px}
  .dock{position:absolute;bottom:16px;left:50%;transform:translateX(-50%);display:flex;gap:12px;padding:10px 14px;border-radius:24px;background:rgba(255,255,255,.38);backdrop-filter:blur(14px);box-shadow:0 0 0 .5px rgba(255,255,255,.5)}
  .tile{width:68px;height:68px;border-radius:16px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.05)}
  .app{position:relative}.app img{width:68px;height:68px;display:block}
  .app .badge{position:absolute;top:-6px;right:-6px;background:#ff3b30;color:#fff;font-size:13px;font-weight:700;border-radius:11px;min-width:22px;height:22px;display:flex;align-items:center;justify-content:center;padding:0 6px}
  .app .dot{position:absolute;bottom:-8px;left:50%;width:5px;height:5px;margin-left:-2.5px;border-radius:50%;background:#333}
  .note{font-size:16px;color:#6f6a60}
  </style><div id="sheet"><div><img class="big" src="${icon}"><div class="sizes">${[128, 64, 32, 16].map((s) => `<div><img src="${icon}" width="${s}" height="${s}"><small>${s}px</small></div>`).join('')}</div></div>
  <div class="right"><div class="desk"><div class="bar"><img src="${trayIcon}"><span>12月18日 周五 20:30</span></div>
  <div class="menu">${tray.map((x, i) => (x === '-' ? '<hr>' : `<div class="${i === 0 ? 'on' : ''}">${esc(x)}</div>`)).join('')}</div>
  <div class="dock">${dockTile(tiles[0])}${dockTile(tiles[1])}${dockTile(tiles[2])}<div class="app"><img src="${icon}"><span class="badge">2</span><span class="dot"></span></div>${dockTile(tiles[3])}${dockTile(tiles[4])}</div></div>
  <p class="note">示意图：Dock 里的其他图标和桌面是画的占位，托盘菜单里的字取自桌面版。</p></div></div>`
}

function overviewHtml(o, tiles) {
  return `<!doctype html><meta charset="utf-8"><style>${BASE_CSS}
  #sheet{width:2400px;padding:60px 64px 70px;background:#f3efe6}
  h1{font-size:46px;font-weight:700;margin-bottom:8px}
  p.sub{font-size:22px;color:#7a7468;margin-bottom:40px}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:36px}
  figure{background:#fff;border-radius:20px;padding:14px 14px 18px;box-shadow:0 2px 6px rgba(0,0,0,.06),0 12px 30px rgba(0,0,0,.08)}
  .ph{height:${o.tiles.every(([f]) => /^room-/.test(f)) ? 900 : 460}px;border-radius:12px;overflow:hidden;background:#f6f3ec;display:flex;align-items:center;justify-content:center}
  .ph img{max-width:100%;max-height:100%;display:block}
  figcaption{font-size:28px;font-weight:600;margin-top:14px;padding-left:4px}
  </style><div id="sheet"><h1>OpenFish · ${esc(o.title)}</h1><p class="sub">截图里的对话是用模拟模型按剧本生成的，用来展示功能</p><div class="grid">
  ${tiles.map(([url, label]) => `<figure><div class="ph"><img src="${url}"></div><figcaption>${esc(label)}</figcaption></figure>`).join('')}</div></div>`
}

export async function compose({ browser, raw, out, root }) {
  mkdirSync(out, { recursive: true })
  for (const f of readdirSync(out)) if (/\.(png|html|md)$/.test(f)) rmSync(join(out, f))
  const tmp = raw
  const list = []
  let n = 0
  for (const part of TOUR) for (const it of part.items) {
    const missing = (it.side ?? (it.shot ? [[it.shot]] : it.window ? [[it.window]] : [])).map(([f]) => f).filter((f) => !existsSync(join(raw, f + '.png')))
    if (missing.length) { console.log(`  skip ${it.id}: no ${missing.join(', ')}`); continue }
    const file = `${String(++n).padStart(2, '0')}-${it.id}.png`
    const path = join(out, file)
    if (it.shot) writeFileSync(path, readFileSync(join(raw, it.shot + '.png')))
    else if (it.side) {
      const phoneish = it.side.every(([f]) => /^(room-|outfit-|phone-)/.test(f) && !/room-desktop|room-wardrobe-desktop/.test(f))
      const width = it.widths ? 2400 : phoneish ? Math.min(2400, 36 * 2 + (it.cols ?? it.side.length) * (/^outfit-/.test(it.side[0][0]) ? 560 : 420)) : it.side.length >= 3 ? 2700 : 2400
      await render(browser, sideHtml(raw, it.side, it), path, { width, scale: phoneish ? 1.5 : 1, dir: tmp })
    } else if (it.window) await render(browser, windowHtml(raw, it.window), path, { width: 1620, scale: 2, dir: tmp })
    else if (it.icon) await render(browser, iconHtml(root, raw), path, { width: 1600, scale: 1.5, dir: tmp })
    list.push({ ...it, part: part.part, file })
  }
  const byId = Object.fromEntries(list.map((x) => [x.id, x]))
  const overviews = []
  for (const o of OVERVIEW) {
    const tiles = o.tiles.map(([f, label]) => [f.startsWith('#') ? (byId[f.slice(1)] && pathToFileURL(join(out, byId[f.slice(1)].file)).href) : existsSync(join(raw, f + '.png')) && src(raw, f), label]).filter(([u]) => u)
    const file = `${o.name}.png`
    await render(browser, overviewHtml(o, tiles), join(out, file), { width: 2400, scale: 1, dir: tmp })
    overviews.push({ ...o, file })
  }
  writeFileSync(join(out, 'README.md'), readme(list, overviews))
  writeFileSync(join(out, 'index.html'), await gallery(browser, out, list, overviews))
  return list
}

const NOTE = '截图里的对话是用模拟模型按剧本生成的，用来展示功能'
const NOTE2 = '统计页里过去几天的数字、她的精力 / 饱食这些身体数值，都是为了演示事先设好的；天气用的是录好的天气数据，Telegram 是本地模拟的，没有连网。'

function readme(list, overviews) {
  let s = `${NOTE}。\n\n${NOTE2}\n\n# OpenFish 功能展示\n\n一共 ${list.length} 张，按第一次用的顺序排。双击 \`index.html\` 可以一张张大图看。\n\n`
  for (const o of overviews) s += `![${o.title}](${o.file})\n\n`
  let part = ''
  for (const it of list) {
    if (it.part !== part) { part = it.part; s += `## ${part}\n\n` }
    s += `### ${it.file.slice(0, 2)}. ${it.title}\n\n![${it.title}](${it.file})\n\n${it.text}\n\n`
  }
  s += `---\n\n重新生成这些图：在仓库根目录运行 \`node web/scripts/showcase.mjs\`（用模拟模型和临时数据文件夹，不联网，不碰你自己的数据）。\n`
  return s
}

/** The gallery: one HTML file with every picture inside (as JPEG), each linked to its full-size PNG next to it. */
async function gallery(browser, out, list, overviews) {
  const ctx = await browser.newContext()
  const p = await ctx.newPage()
  const jpeg = async (file, w) => {
    const png = readFileSync(join(out, file))
    const W = png.readUInt32BE(16)
    await p.setViewportSize({ width: Math.min(w, W), height: 300 })
    await p.setContent(`<style>body{margin:0;background:#fff}img{display:block;width:100%}</style><img src="data:image/png;base64,${png.toString('base64')}">`)
    await p.evaluate(() => document.images[0].decode())
    const jpg = await p.locator('img').screenshot({ type: 'jpeg', quality: 84 })
    return 'data:image/jpeg;base64,' + jpg.toString('base64')
  }
  const ov = []
  for (const o of overviews) ov.push(`<a class="ov" href="${o.file}"><img src="${await jpeg(o.file, 1600)}" alt="${esc(o.title)}"></a>`)
  let body = '', part = '', toc = ''
  for (const it of list) {
    if (it.part !== part) { part = it.part; body += `<h2 id="p-${esc(it.id)}">${esc(part)}</h2>`; toc += `<a href="#p-${esc(it.id)}">${esc(part)}</a>` }
    body += `<figure id="${esc(it.id)}"><a href="${it.file}"><img loading="lazy" src="${await jpeg(it.file, 1800)}" alt="${esc(it.title)}"></a><figcaption><b><span class="n">${it.file.slice(0, 2)}</span>${esc(it.title)}</b><span>${esc(it.text)}</span></figcaption></figure>`
  }
  await ctx.close()
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OpenFish 功能展示</title>
<style>
:root{--bg:#f3efe6;--card:#fff;--text:#2b2a27;--muted:#7a7468;--accent:#1f6f5c}
@media (prefers-color-scheme:dark){:root{--bg:#1b1a18;--card:#262522;--text:#ece8df;--muted:#a59f92;--accent:#6fc3aa}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:${FONT};line-height:1.6}
header{max-width:1200px;margin:0 auto;padding:56px 24px 12px}
h1{font-size:40px;margin:0 0 6px}.note{color:var(--muted);margin:0 0 4px}
nav{position:sticky;top:0;z-index:2;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(8px);padding:10px 24px;display:flex;gap:8px;flex-wrap:wrap;justify-content:center;border-bottom:1px solid color-mix(in srgb,var(--muted) 25%,transparent)}
nav a{color:var(--text);text-decoration:none;font-size:14px;padding:4px 12px;border-radius:999px;background:var(--card)}
nav a:hover{color:var(--accent)}
main{max-width:1200px;margin:0 auto;padding:12px 24px 80px}
.ov{display:block;margin:22px 0}.ov img{width:100%;border-radius:16px;display:block;box-shadow:0 8px 30px rgba(0,0,0,.08)}
h2{font-size:26px;margin:60px 0 14px;scroll-margin-top:70px}
figure{margin:0 0 34px;background:var(--card);border-radius:18px;overflow:hidden;box-shadow:0 2px 6px rgba(0,0,0,.05),0 14px 34px rgba(0,0,0,.07)}
figure img{display:block;width:100%;height:auto;background:#fff}
figcaption{padding:16px 22px 20px;display:flex;flex-direction:column;gap:4px}
figcaption b{font-size:19px}figcaption span{color:var(--muted)}
.n{display:inline-block;min-width:34px;color:var(--accent);font-variant-numeric:tabular-nums}
footer{color:var(--muted);text-align:center;padding:30px;font-size:14px}
</style>
<header><h1>OpenFish 功能展示</h1><p class="note">${NOTE}。</p><p class="note">${NOTE2}</p><p class="note">一共 ${list.length} 张。点图片打开原图。</p></header>
<nav>${toc}</nav>
<main>${ov.join('')}${body}</main>
<footer>重新生成：在仓库根目录运行 node web/scripts/showcase.mjs</footer></html>`
}
