<p align="center"><b>简体中文</b> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.en.md">English</a> · <a href="README.ja.md">日本語</a></p>

<p align="center">
  <img src="docs/logo.png" width="112" alt="OpenFish 图标：浅蓝底上一只白色胖鲸鱼">
</p>

<h1 align="center">OpenFish</h1>

<p align="center">在自己电脑上养一条像人一样过日子的大肥鱼：她会吃饭、睡觉、换衣服、刷抖音，也会先来找你说话。</p>

<p align="center">
  <a href="https://github.com/Eas00000n/OpenFish/releases/latest"><b>下载最新版</b></a>
  ·
  <a href="#下载和安装">怎么安装</a>
  ·
  <a href="docs/showcase/README.md">45 张截图看全部功能</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
</p>

<p align="center">
  <img src="docs/showcase/overview-1.png" width="820" alt="孵一条自己的鱼，和她聊天">
</p>

---

## v0.7.1 更新亮点

- **内置第二角色「哈基米（Hakimi）」猫娘：** 64 张房间动态立绘、30 张表情包、11 张头像、6 套衣服与软萌人设，孵蛋或新建角色时可直接选用。
- **海外浏览平台与后台浏览：** 「让她去…」新增 **YouTube、X（Twitter）、Instagram**，支持读取 X 推文与视频分镜；支持后台浏览不弹窗打扰你的前台窗口。
- **群聊 → 私聊记忆桥接：** 角色在私聊中会记得群聊里的共同经历与话题，同时严格保持**私聊 → 群聊隐私墙**（悄悄话不会带进群里）。
- **Android、Linux 与部署体验升级：** 优化 Android 页面过渡流畅度与输入框体验；新增 Linux ARM64 Release CI 自动发布 AppImage；官方 Docker 镜像与 VPS 部署默认开启 `OPENFISH_LAN=1` 并支持无头环境配对。
- **延续自 v0.6.0 / v0.5.1：** 朋友圈（Moments）与多角色互动、每日秘密日记（Daily Diary）、无感新版本更新提示、Linux arm64 桌面版与 Docker 支持、记忆冲突保护与 FTS5 去重、[`MITNC-1.0`](LICENSE) 许可证。

---

## 和在 DeepSeek Harness 里养鱼有什么不一样

如果你在 DeepSeek Harness 里养过大肥鱼，你大概熟悉那种玩法：自己写好人设，然后和她聊天。她在聊天框里，你说一句，她回一句。

OpenFish 想做的是下一步：让她更像一个人。她有自己的一天，有身体，有房间，会困会饿，会按你那边的天气穿衣服；你不在的时候她也在过日子，想你了会先来找你。人设也不用你写，回答几个小问题她就孵出来了。

下面一样一样说。

### 她是一个人，不只是一个聊天窗口

<p align="center">
  <img src="docs/showcase/overview-2.png" width="720" alt="她的房间：点她、喂她、送她东西、换上睡衣睡着、被戳醒有点生气">
</p>

- **她有自己的一天。** 聊天旁边是她的房间，一直在动：现在在干嘛、心情怎么样、今天做过什么。
- **她会睡觉。** 到点换上睡衣睡觉，头上飘着 Z。几点睡、几点起可以在设置里随便定到哪一分钟，夜猫子、白天睡觉都行；也可以直接在聊天里跟她说「今晚 1 点睡」「以后 11 点半睡，7 点起」，她自己就改好了。
- **吵醒她会有起床气。** 她睡着的时候发消息，她会迷迷糊糊地回，带着点不高兴；急事她还是会马上回。
- **她会饿、会累。** 房间里有精力、饱食、亲近三根条，她自己也真的感觉得到：饿了会念叨想吃东西，累了回得懒一点，吃撑了你再给她也会推掉。
- **可以喂她、送她东西。** 房间下面点一样吃的，它会飞到她嘴边。最爱吃的她特别开心，香菜、苦瓜这种她会扔回来；困了递一罐魔爪，精力马上涨上去。送她花、猫咪玩偶、游戏卡带，她会收下，还记得是哪天送的；送闹钟她不要。
- **点她一下，她会有反应。** 戳头、戳脚、戳尾巴表情都不一样，头上还会冒一句话。戳多了会生气；睡着的时候戳多了会被戳醒。
- **她按你那边的天气穿衣服。** 在设置里告诉她你在哪个城市，冷了她穿鲸鱼帽斗篷，热了换白裙子，晚上换睡衣。聊天时她也知道今天冷不冷、下没下雨。
- **她有衣柜。** 点房间里写着衣服名字的小标签打开衣柜，可以让她每天跟着天气挑，也可以点一件让她一直穿；在聊天里说「今天降温了，穿暖和点」，她也会自己去换。
- **她会先来找你。** 你不说话的时候，她会自己冒出来聊两句；你让她定的提醒，到点她也会来叫你。多久找你一次可以调，从「从不」到「粘人」。
- **说话像人。** 一句话拆成几个小气泡，一句一句地蹦出来，有打字的停顿，还会回你表情包。

<p align="center">
  <img src="docs/showcase/23-outfits.png" width="720" alt="同一个房间，七套衣服：斗篷、围巾、白裙子、睡衣">
</p>

### 不用写人设：回答几个小问题，她就孵出来了

第一次打开，屏幕上是一颗蛋。回答几个小问题，每答一题蛋就多裂一点：

1. 她该怎么叫你？（比如：小明、老板、主人）
2. 你想养什么？（大肥鱼，或者「自己写」：企鹅、小恐龙、蘑菇精都行）
3. 给她起个名字
4. 你们是什么关系？（好朋友、住在一起的室友、青梅竹马、主人和小宠物、恋人）
5. 她的性格：嘴硬、粘人、懒、话多，四根滑条拖一拖
6. 她懂多少东西？（傻子（小孩）、正常人（大学学历）、AI 助手（不设上限））
7. 她最喜欢吃什么？（格子里挑一个，也能自己写，比如螺蛳粉）
8. 她平时喜欢干嘛？（可以多选）
9. 她的作息（早睡早起、正常作息、夜猫子、睡不醒）
10. 还有什么想加的？（比如：怕黑、喜欢下雨天、说话带点东北口音）

每一题都可以不填，跳过的地方由她自己随机长。最后挑一张头像，点「让她孵出来」，一整套人设就生成好了：性格、习惯、喜欢和讨厌的东西、小怪癖、经历、作息都有。就算两个人的回答一模一样，孵出来的也是两条不一样的鱼。

以后想改，「设置 → 人设」里还能直接改文字，但不改也完全能用。

<p align="center">
  <img src="docs/showcase/04-first-personality.png" width="720" alt="孵蛋时的性格题：四根滑条">
</p>

### 自带表情包

不用自己找图。点输入框旁边的笑脸，有 30 张大肥鱼表情包：早安、晚安、抱抱、比心、笑死、委屈、摸鱼、想你……她自己说话的时候也会夹着表情包回你。

<p align="center">
  <img src="docs/showcase/11-chat-stickers.png" width="720" alt="表情包面板">
</p>

### 让她刷抖音、逛 B 站，边看边跟你说她在想什么

点输入框旁边的「让她去…」，选「刷抖音」「逛 B 站」「看贴吧」「YouTube」「X（Twitter）」「Instagram」（也可以填一个网址让她去看）；也可以直接跟她说「去刷会儿抖音」。

- 她用的是她**自己的浏览器窗口**，和你的浏览器分开，不碰你的账号。
- 她边看边在聊天里说感受：好笑的、离谱的、看不懂的都会吐槽两句，觉得值得还会把画面发给你。她看的时候想到什么就说什么，一条一条实时冒出来，上面标着「看抖音时说的」这样的小字。
- 右边能看到她现在看到的画面、看了第几个、用了多少 token，随时点「停下」。
- **点赞、评论、关注这些别人看得到的事，每次都会先弹一张卡片问你，你点了允许她才做。** 你也可以开启「本轮自动允许」避免频繁点确认；她不输密码、不付钱、不帮人过验证码；遇到要登录或者验证码，她会停下来叫你。
- **声音开关与长视频连看。** 支持随时开关浏览器声音，也能开启连续观看长视频模式，看完整条视频再继续刷。
- 默认每次最多看 30 分钟，到点自己停下来，跟你说说看了什么。

这个只在桌面版里有（网页版没有她自己的浏览器窗口）。

<p align="center">
  <img src="docs/showcase/32-activity.png" width="720" alt="她在刷抖音，聊天里一条条说她的想法，右边是她正在看的画面">
</p>

<sub>截图里的对话是用模拟模型按剧本生成的，视频页面是做的替身页面。</sub>

### 还有这些

- **看她回话前想了什么。** 每段回复上面有「她在想什么」，默认折起来，点开就是她的小心思。不想看可以在设置里关掉。
- **她记得你。** 生日、喜好、说好的事会记成长期记忆，可以钉住、改、让她忘掉；「翻聊天记录」能搜到以前聊过的每一句。聊得再久，旧的聊天也会被整理好，重要的事不会丢。
- **好几条鱼，还能拉群、串门互聊。** 可以同时养好几条，各有各的人设、记忆和作息。除了拉群让她们互相接话、拆台（你在私聊里说的悄悄话不会被带到群里），现在还支持**跨鱼传话**和**围观互聊**模式，看她们自己互相打招呼、唠嗑。
- **四种语言、三种颜色。** 界面有简体中文、繁體中文、English、日本語；颜色有浅色、深色、深海蓝。每条鱼说哪种话也可以单独选。
- **新手引导教程。** 首次使用自带详细、可跳过的交互式教程，带你一步步熟悉房间、聊天、记忆和常用设置；随时可以在设置或帮助里重新打开。
- **在手机上找她（Android 客户端 & 网页配对）。** 除了在手机浏览器里扫码配对（同 Wi-Fi），现在还提供 **Android 客户端**（`OpenFish-0.7.1-android.apk`）：既支持**手机本机独立运行**（不用开电脑），也支持**局域网同步模式**（连接电脑，同步全部鱼、群聊和记忆），同样内置 4 种语言和交互式教程。
- **在 Telegram、QQ、微信里找她。** 不开 OpenFish 也能在聊天软件里和她聊，还是同一个她，记得的事一样；她想你了也会在那边先找你。只有配对过的那个账号能跟她说话。**官方 QQ 机器人现已支持在 QQ 群里 `@机器人` 对话**。微信是试验功能，用的是微信给 AI 助手开的官方接口（微信ClawBot），不是每个账号都有，以后也可能用不了。
- **看用了多少 token。** 「统计」页按天、按每条鱼列出用了多少，命中缓存多少。
- **多服务商、阶跃星辰、OpenCode Go、自定义请求头。** 默认 DeepSeek，也能用 OpenAI、Claude、Gemini、Kimi、通义千问、智谱、豆包、**阶跃星辰**（内置按量线路与 Step Plan 套餐线路）、**OpenCode Go** 预设、硅基流动、OpenRouter 等，或者自己电脑上跑的 Ollama、LM Studio，任何 OpenAI 兼容的接口都能填。支持**保存多个服务商配置**，让主模型、后台模型和每条鱼分别选择；也支持**自定义 HTTP 请求头**。
- **接入 MCP 工具。** 支持接入 stdio 或 HTTP 方式的 MCP 服务器，给她扩展更多外部工具和能力。
- **她懂这个软件。** 问她「脑容量怎么改」「手机怎么连」，她会去翻自己的说明书，用她自己的话告诉你在哪儿点。一些简单的设置（字的大小、颜色、脑容量、打字速度等）她还能帮你改，会先弹卡片问你，点了允许才改。
- **数据都在你自己电脑上。** 聊天、记忆、设置和 key 都存在本机。OpenFish 不收集数据，不会发给作者。

<p align="center">
  <img src="docs/showcase/30-group.png" width="720" alt="群聊：几条鱼互相接话">
</p>

---

## 下载和安装

不用会编程，跟着下面一步一步来就行。

### 第一步：看看你的设备是哪种

| 你的设备 | 下载这个文件 |
| --- | --- |
| Mac，M1 / M2 / M3 / M4 这类苹果芯片 | `OpenFish-版本号-mac-arm64.dmg` |
| Mac，Intel 芯片 | 暂时还不支持，抱歉 |
| Windows 10 或 Windows 11（64 位） | `OpenFish-版本号-win-x64.exe` |
| Linux 桌面版，Intel / AMD 处理器（x86_64） | `OpenFish-版本号-linux-x86_64.AppImage`（Release 附带时可直接下载，也可本地 `npm run dist:linux --prefix desktop` 构建） |
| Linux 桌面版，arm64 处理器（aarch64，如 64 位系统的树莓派 4/5） | `OpenFish-版本号-linux-arm64.AppImage`（每次发版自动发布至 Releases 与 Actions Artifacts） |
| Android 手机 / 平板 | `OpenFish-0.7.1-android.apk` |

**Mac 怎么看是哪种芯片：** 点屏幕最左上角的苹果图标 →「关于本机」。「芯片」那一行写着 Apple M1、M2 之类的，就是苹果芯片；写着「处理器 … Intel」的就是 Intel。另外需要 macOS 12 或更新的系统。

**Windows 一般都是 64 位**，不放心的话：开始菜单 → 设置 → 系统 → 系统信息（有的版本叫「关于」），「系统类型」那一行写着「64 位操作系统」就对了。

**Linux 怎么看是哪种架构：** 在终端里运行 `uname -m`：显示 `x86_64` 就用 `x86_64` 版，显示 `aarch64` 就用 `arm64` 版；32 位的树莓派系统（`armv7l`）暂时不支持。目前 `arm64` AppImage 每次发版都会自动发布到 GitHub Releases（同时可在 Actions Artifacts 获取）；`x86_64` AppImage 在 Release 附带时可直接下载，也可在 Linux 机器上用 `npm run dist:linux --prefix desktop` 本地打包。没有显示器、只想在树莓派或 Oracle ARM 云主机上 24 小时挂着的，直接看下面的 Linux / VPS 部署即可，不需要桌面版。

### 第二步：下载

1. 打开下载页：<https://github.com/Eas00000n/OpenFish/releases/latest>
2. 往下翻，找到「Assets」那一块（如果是收起来的，点一下展开）。
3. 点上面表格里对应你电脑的那个文件名，浏览器就开始下载了。别点「Source code」，那是给程序员的源代码。
4. 浏览器可能会说这个文件「不常下载」或者「可能有害」，这是因为 OpenFish 是个人做的免费软件，没有花钱买证书，不是真的有毒：
   - Edge：把鼠标移到那条下载记录上，点「…」→「保留」；如果又弹出一个框，点「显示更多」→「仍然保留」。
   - Chrome：点「保留」或「保留危险文件」。
   - Safari 如果问「是否允许从这个网站下载」，点「允许」。

### 第三步（Mac）：安装

1. 打开「下载」文件夹，双击刚下好的 `OpenFish-…-mac-arm64.dmg`。
2. 会弹出一个小窗口：左边是 OpenFish 的鲸鱼图标，右边是「Applications」（应用程序）文件夹。**用鼠标把鲸鱼拖到右边的文件夹上**，松手，等它复制完。窗口里还有一个 `打不开看这里.txt`，就是下面这几步。
3. 打开「应用程序」文件夹（访达窗口左边栏里就有），双击 OpenFish。
4. 第一次会被拦，弹出「无法验证开发者」或者「Apple 无法检查其是否包含恶意软件」。**点「完成」，不要点「移到废纸篓」。**
5. 打开「系统设置」→「隐私与安全性」，往下拉到「安全性」那里，会看到一句关于 OpenFish 被阻止的话，旁边有「仍要打开」。点它，输入你的开机密码。
6. 再双击 OpenFish，弹出的框里点「打开」（有的系统写的是「仍要打开」）。以后就能直接双击了，这几步只要做一次。
7. 访达左边栏里多出来的那个叫 OpenFish 的「磁盘」可以推出了（右键 → 推出），下载的 dmg 也可以删掉。

为什么会被拦：OpenFish 没有花钱买苹果的开发者证书，所以 macOS 第一次会先拦一下。

### 第三步（Windows）：安装

1. 打开「下载」文件夹，双击 `OpenFish-…-win-x64.exe`。
2. 如果弹出蓝色的「Windows 已保护你的电脑」：**点「更多信息」，再点下面出现的「仍要运行」。** 这也是因为没有买微软的证书，不是病毒。
3. 杀毒软件（比如 360、火绒）拦了的话，选「允许」或者「信任」。
4. 安装程序会一页一页问你。其中一页是装在哪个文件夹：用默认的就行；想装到别的盘（比如 D 盘），点「浏览…」选一个文件夹。其他页面直接点「下一步」，最后点「安装」。
5. 装好以后 OpenFish 会自己打开，桌面和开始菜单里也会有它。

### 第三步（Android）：安装

1. 在手机浏览器里打开下载页，下载 `OpenFish-0.7.1-android.apk`。
2. 点击下载好的 APK 文件安装。如果系统提示「不允许安装未知来源的应用」，按提示开启浏览器或文件管理器的安装权限即可。
3. 打开后可按需选择模式：
   - **独立模式（手机本机运行）**：不用开电脑，在手机上填好模型 key 就能直接孵蛋、聊天、互动。
   - **局域网同步模式（连接电脑）**：手机和电脑连同一个 Wi-Fi，扫码或输入配对码连上电脑版 OpenFish，所有的鱼、群聊和记忆都在。
4. Android 版同样支持简体中文、繁體中文、English、日本語，并自带可跳过的交互式新手教程。

桌面版独有的「她自己的浏览器窗口」（刷抖音、逛 B 站、YouTube、X、Instagram 等）在 **macOS、Windows 和 Linux 桌面版**均有提供（直接操控你真实桌面屏幕的功能目前仅限 macOS）。

### 第三步（Linux 桌面版）：运行 AppImage

1. 打开终端，给下载好的文件加上执行权限并运行（arm64 机器用 `linux-arm64`，x86_64 机器换成 `linux-x86_64`）：

   ```bash
   chmod +x OpenFish-…-linux-arm64.AppImage
   ./OpenFish-…-linux-arm64.AppImage
   ```

2. 如果提示缺少 FUSE，按你的系统版本安装对应依赖：

   ```bash
   # Ubuntu 24.04+
   sudo apt install libfuse2t64

   # Ubuntu 22.04 / Debian 12
   sudo apt install libfuse2
   ```

   或者不装 FUSE 直接解压运行：`./OpenFish-…-linux-arm64.AppImage --appimage-extract-and-run`。

### Linux / VPS 云服务器部署（24 小时在线）

想让你的鱼 24 小时住在云服务器或家用 Linux 主机上，随时用**网页浏览器、Android 客户端、Telegram、QQ 或微信**找她聊天？现在提供两种一键方式，服务端和网页界面同时支持 `linux/amd64`（x86_64）与 `linux/arm64`（64 位树莓派 4/5、Oracle Cloud Ampere 等 ARM 云主机都能直接跑）：

**方式一：直接使用官方预构建 Docker 镜像（推荐，无需本地编译）**

已自动发布多架构镜像 `ghcr.io/eas00000n/openfish:latest`（自动适配 x86_64 与 arm64）：

```bash
# 方式 1A：Docker Compose（克隆仓库后直接拉取镜像运行）
git clone https://github.com/Eas00000n/OpenFish.git
cd OpenFish
docker compose up -d

# 后续更新只需两步（无需重新构建）：
docker compose pull && docker compose up -d
```

或者不用克隆仓库，直接一条 `docker run` 启动：

```bash
docker run -d --name openfish --restart unless-stopped \
  -p 5210:5210 \
  -v ./data:/data \
  -v ./workspace:/workspace \
  ghcr.io/eas00000n/openfish:latest
```

服务默认监听 `5210` 端口，官方镜像已默认开启 `OPENFISH_LAN=1`（允许远程浏览器访问），数据保存在 `./data`，文件工作区在 `./workspace`。

**无头服务器首次配对（获取 6 位配对码）：** 出于安全保护，远程浏览器首次打开 `http://<服务器地址>:5210` 需要输入配对码，且 `/api/pair` 只响应本机回环地址。请在容器宿主机上执行以下命令获取 6 位配对码：

```bash
docker exec openfish node -e "fetch('http://127.0.0.1:5210/api/pair').then(r=>r.json()).then(console.log)"
```

> 云服务器记得在安全组 / 防火墙放行 TCP `5210` 端口（例如 Oracle Cloud 的 VCN Security List；Oracle Linux 可运行 `sudo firewall-cmd --permanent --add-port=5210/tcp && sudo firewall-cmd --reload`）。

**方式二：Node.js 22 + systemd**

在装有 Node.js 22.18+（或 23.6+ / 24+；注意 **23.0–23.5 不受支持**）的 Ubuntu / Debian / Oracle Linux 等 64 位 Linux 主机上运行（还没装 Node.js 22 的话，Ubuntu / Debian 含 64 位树莓派系统用 `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs git`；Oracle Linux / RHEL 用 `curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo -E bash - && sudo dnf install -y nodejs git`）：

```bash
git clone https://github.com/Eas00000n/OpenFish.git && cd OpenFish
bash scripts/install-linux.sh
```

脚本会自动安装依赖、构建网页前端，并生成默认开启 `OPENFISH_LAN=1` 的 `systemd` 服务配置，方便开机自启和后台常驻（`systemctl enable --now openfish`）。

**无头服务器首次配对（获取 6 位配对码）：** 远程浏览器打开 `http://<服务器地址>:5210` 前，在服务器本机执行以下命令读取 6 位配对码（`/api/pair` 仅响应本机回环）：

```bash
curl -s http://127.0.0.1:5210/api/pair
```

> 提示：公网部署时请只放行需要的端口，并建议在 Nginx / Caddy 等反向代理后面开启 HTTPS。

### 第四步：第一次打开，给她接上脑子

OpenFish 本身是免费的，但她要用一个 AI 模型来思考和说话，模型是按用量收费的。最省事的是用 DeepSeek（默认就是它）：

1. **先挑语言和颜色。** 第一次打开先选界面语言和颜色，下面的小对话会马上变成你选的样子，点「下一步」。
2. **去 DeepSeek 拿一个 key。** 页面上有「打开 DeepSeek 拿 key」的链接，或者自己打开 <https://platform.deepseek.com/api_keys>：
   - 用手机号注册、登录；
   - 先充一点钱（按用量扣费，充值页面上能看到价格；可以先少充一点试试）；
   - 在「API keys」里点「创建 API key」，随便起个名字，把出来的那串 `sk-` 开头的字**马上复制下来**，这个窗口关掉以后就看不到完整的了。
3. **把 key 贴回 OpenFish。** 贴到「把 key 贴到这里」，模型和「回复前想多久」用默认的就行，点「试一下能不能用」，写着能用就继续。key 只存在你自己的电脑上，只会发给 DeepSeek。千万不要把 key 发在聊天里或者网上。
4. **回答那几个小问题**，挑头像，点「让她孵出来」。蛋晃一晃裂开，她就出来了，点「去跟她说话」。
5. **跟着新手教程逛一圈。** 首次使用会自动出现详细、可跳过的交互式引导教程，带你熟悉各项功能；以后随时可以在设置或帮助里重新打开。

想知道花了多少：左边的「统计」能看到每天用了多少 token；具体花了多少钱，去 DeepSeek 网站上看账单。

### 用 Magpie 管理模型（可选）

也可以让本机的模型网关和路由器 [Magpie](https://github.com/yetone/magpie) 来管理 OpenFish 的模型配置。在 Magpie 里装上社区插件 [`agent-openfish`](https://github.com/magpie-community/plugins/tree/main/packages/agent-openfish)（位于 [`magpie-community/plugins`](https://github.com/magpie-community/plugins) 仓库），Magpie 就能直接识别并配置 OpenFish。

插件会识别 `~/.openfish/config.json`，把 OpenFish 的服务商设为「自定义（OpenAI 兼容接口）」，地址填 `http://127.0.0.1:3425/v1`，API key 填 `magpie-openfish`，并把主模型和后台模型设成你在 Magpie 里选的模型或路由组。保持 Magpie 在本机运行，换完模型后重启 OpenFish，她就会通过 Magpie 来思考和说话。

### 记忆向量检索（可选）

默认在本机按关键词查找长期记忆。要让「单车」也能找到「骑自行车上班」，可以在电脑端启用混合检索。手机连接电脑时使用同一套检索，手机独立模式沿用本机搜索。

1. 打开「设置 → 模型与能力 → 模型 → 多服务商配置（高级）」，添加或选择一个兼容 OpenAI 的服务商配置。比如本机接口是 `http://127.0.0.1:8080/v1/embeddings` 时，接口地址可填 `http://127.0.0.1:8080/v1`。
2. 在「记忆向量检索」里选中该配置，在「向量模型」填服务端提供的 Embedding 模型 ID。默认向量和 BM25 各占 50%。调高向量权重偏向同义表达，调低则偏向原词。
3. 点击「保存检索设置」。首次启用和切换模型会后台分批建立索引。启用后，**所有鱼的有效长期记忆、情景摘要和检索文本（包括触发召回的聊天消息）会发给所选服务商**，可能产生费用。每条鱼的索引分开保存在本地。关闭后停止发送，服务不可用时仍可用关键词检索。

如果模型要求特定的输入格式，在「Query 前缀」和「Passage 前缀」中分别填写查询和记忆片段的前缀。可直接按 Enter 换行，末尾的空格也会保留。两个输入框起初均为空，留空就不加前缀。只改 Query 不会重建索引。修改或清空 Passage 后会自动重新编码所有有效记忆片段。

「记忆」页显示每条记忆最相关的片段，可以展开查看原文。自动召回和 `recall_memory` 都使用 `[记忆编号#片段序号]` 标记出处。`GET /api/memory?q=…` 保留可编辑的完整 `text`，命中信息放在 `chunk` 中（`memoryId`、从 1 开始的 `index`、`text`、`score`）。「翻聊天记录」仍查原始聊天。

单次对话摘要、日回顾和周回顾也参与向量检索。召回时，摘要旁会附上情景编号和原文依据，例如 `[e12] [seq 42 id=msg-42]`。可用 `recall_history` 的 `around_seq` 回看原话。每条摘要最多展示三条依据，来源 ID 在本地关联，生成摘要向量时只发送摘要文本。旧摘要按原有消息范围回填来源，无法核实来源的摘要不送去编码。

### 平时用

- **关掉窗口她还在。** 她会在后台醒着，到点会来找你。Mac 点屏幕右上角菜单栏里的小鲸鱼，Windows 点右下角托盘里的小鲸鱼（可能藏在 `^` 里面），就能再打开。小鲸鱼菜单（Windows 上要用右键点它）里还能「暂停她主动找你」、设「开机时自动打开」、「退出 OpenFish」。
- **刷抖音、逛 B 站**：点输入框旁边的「让她去…」。
- **在手机上聊**：直接安装 Android 客户端（支持独立模式和局域网同步），或在电脑上打开「设置 → 手机配对」用手机浏览器扫码连接。
- **在 Telegram / QQ / 微信里聊**：设置 → 聊天软件，每张卡片上都写着怎么连。官方 QQ 机器人支持私聊，也支持在 QQ 群里 `@机器人` 对话。国内用 Telegram 一般要开代理。

### 更新到新版本

去 [下载页](https://github.com/Eas00000n/OpenFish/releases/latest) 下新的安装包，先在小鲸鱼菜单里「退出 OpenFish」，再像第一次那样装一遍：

- Mac：把新的 OpenFish 拖进「应用程序」，问你要不要替换，点「替换」。
- Windows：直接运行新的安装程序。
- Linux（AppImage）：下载新版本 `.AppImage`，给它加上执行权限（`chmod +x`），替换原来的文件并重新运行即可。

她的聊天、记忆和设置不在程序里，更新不会丢。

### 她的东西存在哪

默认情况下，都在你电脑上一个叫 `.openfish` 的文件夹里：

- Mac：你的用户文件夹里的 `.openfish`（这是隐藏文件夹，在访达里按 Command + Shift + 句号 才看得到）
- Windows：`C:\Users\你的用户名\.openfish`
- Linux（AppImage）：`~/.openfish`（工作区默认在 `~/OpenFish-files`）

如果设置了环境变量 `OPENFISH_HOME`，她的数据和桌面壳数据会一起移到那个目录（也可以用 `OPENFISH_USER_DATA` 单独指定桌面壳数据目录）。

最简单的找法：菜单栏的「帮助」→「打开数据文件夹」（Mac 的菜单栏在屏幕最上面；Windows 上先在窗口里按一下 Alt 键，菜单栏才会出现），它会直接打开实际使用的目录。换电脑的时候，把这个文件夹整个拷到新电脑的同一个位置就行。

### 卸载

- Mac：退出 OpenFish，在「应用程序」里把 OpenFish 拖到废纸篓。
- Windows：开始菜单 → 设置 → 应用 → 找到 OpenFish → 卸载。
- Linux（AppImage）：退出 OpenFish，直接删除 `.AppImage` 文件即可；如曾开启开机自启，可一并删除 `~/.config/autostart/openfish.desktop`。

卸载只删程序，她的聊天和记忆还留在 `.openfish` 文件夹里，以后重新安装她还在。想彻底删掉她，卸载完以后把这个文件夹也删掉（删了就找不回来了）。

### 打不开 / 连不上 / 她不回话

**打不开**
- Mac 说「无法验证开发者」或者「已损坏」：去「系统设置 → 隐私与安全性」，在下面点「仍要打开」；或者在「应用程序」里右键 OpenFish 选「打开」，再点「打开」。只要第一次这样。
- Windows 被拦：蓝框点「更多信息」→「仍要运行」；杀毒软件里选「允许」。
- Linux AppImage 启动报错或提示缺少 FUSE：确认已执行 `chmod +x`，Ubuntu 24.04+ 安装 `sudo apt install libfuse2t64`（Ubuntu 22.04 / Debian 12 安装 `sudo apt install libfuse2`），或直接加参数 `--appimage-extract-and-run` 运行。
- 窗口不见了：她其实还开着，点菜单栏（Mac 右上角）或托盘（Windows 右下角）里的小鲸鱼。
- 说「她还在另一个版本的 OpenFish 里」：以前用终端打开过的话，先关掉那个终端窗口（或者在里面按 Ctrl+C），再点「重试」，记忆和聊天都不会丢。

**她不回话**
- 先看页面上有没有弹出提示，它会直接说是什么问题：
  - 「API key 不对」：回 DeepSeek 网站重新复制一个 key，贴到「设置 → 模型」，看看是不是漏了字。
  - 「余额不足」：去 DeepSeek 网站充值，充好了不用改设置，再发一句就行。
  - 「被限速了」或者服务器出问题：过一会儿再试。
- 晚上可能是她睡着了，回得慢，等一会儿或者再叫一声。
- 去「设置 → 模型」点「试一下能不能用」。

**连不上**
- 连不上模型服务器：看看网络通不通。
- 手机连不上：手机和电脑要连同一个 Wi-Fi；电脑上「设置 → 手机配对」里要允许手机连接；电脑别睡眠；电脑弹出防火墙询问时点允许。公司和学校的 Wi-Fi 有时不让设备互相连，可以试试手机热点。
- Telegram 连不上：一般是要代理。开着代理软件，或者在 Telegram 卡片的「高级」里填代理地址。

**还是不行**：退出 OpenFish 再打开。也可以直接问她「打不开怎么办」，她会翻自己的说明书告诉你。再不行就去下面的问题反馈说一声，菜单栏「帮助」里的「打开日志文件夹」能找到日志。

---

## 问题反馈、联系作者

- 问题反馈、想要新功能：<https://github.com/Eas00000n/OpenFish/issues>（要有 GitHub 账号）。反馈时先在 OpenFish 左下角「联系作者」里点「复制版本信息」贴进去，再写你做了什么、看到了什么，有截图更好。别把 API key 和聊天内容贴到网上。
- 作者的 X：<https://x.com/Remake___>
- 作者的 GitHub：<https://github.com/Eas00000n>

这些在 OpenFish 里也有：电脑上左边导航最下面的「联系作者」，手机上在「设置」最下面。

---

## 给开发者

需要 Node.js 22.18+（或 23.6+ / 24+；`23.0–23.5` 不受支持）。

```bash
npm install
npm start          # 构建网页，再启动服务：打开 http://localhost:5210
npm test           # 全部测试
npm run typecheck
```

- 数据目录默认在 `~/.openfish`。设置环境变量 `OPENFISH_HOME` 会同时迁移数据目录和桌面壳数据目录；如需单独指定桌面壳（Electron `userData`）目录，可额外设置 `OPENFISH_USER_DATA`。开发时用自己的文件夹，别和正在用的桌面版共用一份数据：同一份数据同时只能开一个 OpenFish。
- 工作区目录用 `OPENFISH_WORKSPACE` 指定；自定义 `OPENFISH_HOME` 时，工作区会默认放在它旁边，避免写进用户主目录。
- 桌面版启动参数：`--hidden` 启动后直接藏在菜单栏 / 托盘（开机自启会用到）；`--quit` 礼貌请求正在运行的实例正常退出（方便 Windows 脚本与测试，替代 SIGTERM）。
- 设置相关 API：支持 `PATCH /api/settings` 更新配置（含多服务商、自定义请求头、阶跃星辰、MCP 服务器等），`POST /api/settings/test-key` 测试 API key 与服务商连通性。
- 不想花钱测试：`npm run mock` 起一个模拟模型（`MOCK_PORT` 换端口），再在另一个终端里
  `OPENFISH_BASE_URL=http://127.0.0.1:5299 OPENFISH_API_KEY=mock OPENFISH_HOME=/tmp/openfish-mock npm start`。
- 只改网页：`npm run dev -w web`，默认接的是 `web/mock/` 里的假数据；`OPENFISH_API=http://localhost:5210 npm run dev -w web` 接真的服务。
- 桌面版（Electron）：`npm run app` 直接跑起来。Mac 安装包在 `desktop/` 里 `npm install && npm run dist`，得到 `desktop/release/OpenFish-<版本>-mac-arm64.dmg`。Windows 安装包：在 Windows 上 `npm run dist:win`，或者 `gh workflow run desktop-windows.yml` 在 GitHub Actions 上打包并用模拟模型跑一遍安装、聊天、卸载再装的检查，结果在那次运行的 Artifacts 里。Linux AppImage：在 Linux 机器（或 WSL）的 `desktop/` 里运行 `npm run dist:linux`，得到 `desktop/release/OpenFish-<版本>-linux-x86_64.AppImage`；arm64 版用 `npm run dist:linux:arm64`（或在仓库根目录 `npm ci && npm ci --prefix desktop && npm run dist:linux:arm64 --prefix desktop`），得到 `desktop/release/OpenFish-<版本>-linux-arm64.AppImage`。Windows 本机不能直接打 AppImage；也可以 `gh workflow run desktop-linux-arm64.yml` 在 GitHub Actions 的 arm64 运行器上同时检查服务端 / Docker 并打包 AppImage，结果在那次运行的 Artifacts 里（每次发版也会自动把 `arm64` AppImage 发布到 GitHub Releases）。
- 页面检查和截图脚本在 `web/scripts/`（需要 `npm --prefix desktop install` 装上 playwright-core）。重新生成功能截图：`node web/scripts/showcase.mjs`，用模拟模型和临时数据文件夹，不联网。
- 换图标：`node desktop/scripts/make-icons.mjs <名字>`，备选的几套在 `design/logo/`。

### 记忆索引的实现

通过 `PATCH /api/settings` 选择向量服务时，需同时提交已确认的配置 ID 和完整的 `baseUrl`。例如已保存配置的 ID 是 `local`，接口地址是 `http://127.0.0.1:18751/v1`，服务端模型名为 `my-embedding`，可提交以下内容。

```json
{
  "provider": {
    "embeddingProfile": "local",
    "embeddingBaseUrl": "http://127.0.0.1:18751/v1",
    "embeddingModel": "my-embedding",
    "embeddingQueryPrefix": "Instruct: Find relevant memories\nQuery: ",
    "embeddingPassagePrefix": "passage: ",
    "vectorWeight": 0.5
  }
}
```

- `embeddingBaseUrl` 只用于核对本次请求。若地址已被更改，请刷新设置并重新选择服务商。仅修改权重或前缀时可以省略 `embeddingProfile`。
- 两个前缀字段各自可选，最多 2000 个 UTF-16 码元。PATCH 中省略字段会保留原设置，传 `""` 清空对应前缀。前缀直接拼在每个片段前，不额外插入分隔符，也不改变原文或关键词索引。
- 将 `embeddingProfile` 设为 `""` 可关闭服务。向量权重 `w` 的范围为 0 到 1，设为 0 时不请求向量服务。切换服务商配置、接口地址、模型、凭据或网关请求头后会重建向量索引。调整请求头顺序或名称大小写不会触发重建。
- `mem_item` 保留原文，`mem_chunk` 保存片段、父记忆编号、段落分组和 Float32 向量。默认每片最多 2400 个字符（按 UTF-16 码元计算），优先在换行处切分，完整段落之间不重复。单段过长时，切点前后各保留约 80 个字符，相邻片段共用约 160 个字符，重叠部分计入上限。升级时自动调整旧分片，分片未变的记忆沿用原向量。
- 模型上下文按 2048 个 token 计算。通过 `createMemory(app, { embedder })` 提供 `countTokens(text)` 时，为特殊符号预留 2 个 token，必要时缩短片段和重叠区。HTTP 服务使用字符上限，若加上前缀后服务端明确报超长，会拆分重试并对向量取均值。字符数不能保证实际 token 数，具体取决于文本和模型分词器。
- 同一段全部片段编码完成后才对向量取均值，再与查询向量计算余弦相似度。长查询也分块取均值。自动召回时，单个片段超过聊天预算会优先保留匹配词附近的原文和出处，搜索页仍可查看完整片段。
- 单个片段编码失败时，会拆分批次继续处理其他片段。聊天查询最多等 4 秒。后台索引按批次内最长片段计算超时，每 1024 个字符给 30 秒，不足 1024 个按 1024 个算，最长 90 秒。服务限流或不可用时会暂停建索引。30 秒后，下次搜索或编辑会触发重试。未完成编码的段落仍按关键词匹配，向量权重为 100% 时也一样。
- 已被替代的版本只放入本地历史全文索引。手动搜索和 `recall_memory` 可以独立匹配旧说法，即使新版本已经换了用词。自动召回只选有效条目，仍可在当前事实后附带简短的变更说明。
- BM25 和向量检索分别取前 80 个候选，纯向量候选的默认余弦门槛是 0.6。混合分为 `(1-w) × BM25 / 本次最高 BM25 + w × max(0, 余弦相似度)`，缺少关键词匹配时第一项为 0。每条记忆取分数最高的片段，同分优先取自身向量更贴近查询的片段。同步的 `memory.list(q)`、遗忘操作和原始聊天记录搜索沿用文字匹配。

#### 本地复测 Etsu Memory

使用 [Etsu Memory 模型卡](https://huggingface.co/Rebine/Etsu-Embedding-0.8B-Memory-GGUF) 中的 Q8_0 文件，在模型所在目录启动 llama.cpp。服务商地址填 `http://127.0.0.1:18751/v1`，向量模型填下方的完整别名。要复现脚本的输入格式，请将「Passage 前缀」留空，在「Query 前缀」里输入以下两行，并在第二行冒号后加一个空格。模型名称不会自动添加前缀。

```text
Instruct: Given a query, retrieve relevant passages that answer the query
Query:
```

```sh
llama-server -m Etsu-Embedding-0.8B-Memory-Q8_0.gguf --alias Etsu-Embedding-0.8B-Memory-Q8_0.gguf --host 127.0.0.1 --port 18751 --embedding --pooling last -c 2048 -np 1 -b 2048 -ub 2048 -t 4
```

另开终端，在仓库根目录执行 `node scripts/eval-memory.mjs`。脚本只使用虚构样本、内存数据库和上述本机服务。首轮生成 1024 维向量，后续复用这些向量，对比相似度门槛和混合权重。

Etsu Memory 的纯向量候选门槛为 0.55。自动召回时，有完整向量且只匹配部分关键词的候选也须达到此值。手动搜索保留关键词命中。两组共 34 条有答案的问题、36 条无答案的问题和 4 条历史查询，默认权重各半。使用 2400 字符分片时，与仅对纯向量候选设 0.6 门槛相比，前四条中包含正确答案的次数从 19 增至 20，无答案却自动召回的次数从 23 降至 7。四条长记忆问题命中两条，四条历史查询都在手动检索的前八条中命中。脚本另用超过 2400 字符的记忆验证段内重叠和换行边界。样本量有限，其他模型的分数分布可能不同。

---

## 许可证

本项目采用 [MIT + NO CLAUDE License (`MITNC-1.0`)](LICENSE)（详见 [the-shop/mitnc](https://github.com/the-shop/mitnc)）。对除 Anthropic, PBC（及其关联方与 Claude 系列系统）以外的所有人适用与 MIT 相同的宽松条款。
