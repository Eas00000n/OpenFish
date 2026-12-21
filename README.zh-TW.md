<p align="center"><a href="README.md">简体中文</a> · <b>繁體中文</b> · <a href="README.en.md">English</a> · <a href="README.ja.md">日本語</a></p>

<p align="center">
  <img src="docs/logo.png" width="112" alt="OpenFish 圖示：淺藍底上一隻白色胖鯨魚">
</p>

<h1 align="center">OpenFish</h1>

<p align="center">在自己的電腦上養一條像人一樣過日子的大肥魚：她會吃飯、睡覺、換衣服、滑抖音，也會先來找你說話。</p>

<p align="center">
  <a href="https://github.com/Eas00000n/OpenFish/releases/latest"><b>下載最新版</b></a>
  ·
  <a href="#下載和安裝">怎麼安裝</a>
  ·
  <a href="docs/showcase/README.md">45 張截圖看全部功能</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
</p>

<p align="center">
  <img src="docs/showcase/overview-1.png" width="820" alt="孵一條自己的魚，和她聊天">
</p>

<p align="center"><sub>截圖是簡體中文介面；OpenFish 本身在 macOS、Windows、Linux 與 Android 上皆完整支援繁體中文介面。</sub></p>

---

## v0.7.1 更新亮點

- **內建第二角色「哈基米（Hakimi）」貓娘：** 64 張房間動態立繪、30 張貼圖、11 張頭像、6 套衣服與軟萌人設，孵蛋或新增角色時可直接選用。
- **海外瀏覽平台與背景瀏覽：** 「讓她去…」新增 **YouTube、X（Twitter）、Instagram**，支援讀取 X 推文與影片分鏡；支援背景瀏覽不彈窗打擾你的前景視窗。
- **群組 → 私訊記憶橋接：** 角色在私訊中會記得群組裡的共同經歷與話題，同時嚴格保持**私訊 → 群組隱私牆**（悄悄話不會帶進群組裡）。
- **Android、Linux 與部署體驗升級：** 最佳化 Android 頁面過渡流暢度與輸入框體驗；新增 Linux ARM64 Release CI 自動發布 AppImage；官方 Docker 映像與 VPS 部署預設開啟 `OPENFISH_LAN=1` 並支援無頭環境配對。
- **延續自 v0.6.0 / v0.5.1：** 動態牆（Moments）與多角色互動、每日秘密日記（Daily Diary）、無感新版本更新提示、Linux arm64 桌面版與 Docker 支援、記憶衝突保護與 FTS5 去重、[`MITNC-1.0`](LICENSE) 授權條款。

---

## 和在 DeepSeek Harness 裡養魚有什麼不一樣

如果你在 DeepSeek Harness 裡養過大肥魚，大概很熟悉那種玩法：自己寫好人設，然後和她聊天。她在聊天框裡，你說一句，她回一句。

OpenFish 想做的是下一步：讓她更像一個人。她有自己的一天，有身體，有房間，會睏會餓，會照你那邊的天氣穿衣服；你不在的時候她也在過日子，想你了會先來找你。人設也不用你寫，回答幾個小問題她就孵出來了。

下面一樣一樣說。

### 她是一個人，不只是一個聊天視窗

<p align="center">
  <img src="docs/showcase/overview-2.png" width="720" alt="她的房間：點她、餵她、送她東西、換上睡衣睡著、被戳醒有點生氣">
</p>

- **她有自己的一天。** 聊天旁邊是她的房間，一直在動：現在在做什麼、心情怎麼樣、今天做過什麼。
- **她會睡覺。** 時間到了就換上睡衣睡覺，頭上飄著 Z。幾點睡、幾點起可以在設定裡隨便定到哪一分鐘，夜貓子、白天睡覺都行；也可以直接在聊天裡跟她說「今晚 1 點睡」「以後 11 點半睡，7 點起」，她自己就改好了。
- **吵醒她會有起床氣。** 她睡著的時候傳訊息給她，她會迷迷糊糊地回，帶著一點不高興；有急事她還是會馬上回。
- **她會餓、會累。** 房間裡有精力、飽食、親近三條，她自己也真的感覺得到：餓了會唸著想吃東西，累了回得懶一點，吃撐了你再給她也會推掉。
- **可以餵她、送她東西。** 在房間下面點一樣吃的，它會飛到她嘴邊。最愛吃的她特別開心，香菜、苦瓜這種她會丟回來；睏了遞一罐魔爪，精力馬上漲上去。送她花、貓咪玩偶、遊戲卡帶，她會收下，還記得是哪天送的；送鬧鐘她不要。
- **點她一下，她會有反應。** 戳頭、戳腳、戳尾巴表情都不一樣，頭上還會冒出一句話。戳太多會生氣；睡著的時候戳太多會被戳醒。
- **她照你那邊的天氣穿衣服。** 在設定裡告訴她你在哪個城市，冷了她穿鯨魚帽斗篷，熱了換白裙子，晚上換睡衣。聊天時她也知道今天冷不冷、有沒有下雨。
- **她有衣櫃。** 點房間裡寫著衣服名字的小標籤打開衣櫃，可以讓她每天跟著天氣挑，也可以點一件讓她一直穿；在聊天裡說「今天變冷了，穿暖一點」，她也會自己去換。
- **她會先來找你。** 你不說話的時候，她會自己冒出來聊兩句；你請她設的提醒，時間到了她也會來叫你。多久找你一次可以調，從「從不」到「黏人」。
- **說話像人。** 一句話拆成幾個小泡泡，一句一句地跳出來，有打字的停頓，還會回你貼圖。

<p align="center">
  <img src="docs/showcase/23-outfits.png" width="720" alt="同一個房間，七套衣服：斗篷、圍巾、白裙子、睡衣">
</p>

### 不用寫人設：回答幾個小問題，她就孵出來了

第一次打開，螢幕上是一顆蛋。回答幾個小問題，每答一題蛋就多裂一點：

1. 她該怎麼叫你？（例如：小明、老闆、主人）
2. 你想養什麼？（大肥魚，或者「自己寫」：企鵝、小恐龍、蘑菇精都行）
3. 幫她取個名字
4. 你們是什麼關係？（好朋友、住在一起的室友、青梅竹馬、主人和小寵物、情侶）
5. 她的個性：嘴硬、黏人、懶、話多，四條滑桿拉一拉
6. 她懂多少東西？（傻子（小孩）、正常人（大學學歷）、AI 助理（不設上限））
7. 她最喜歡吃什麼？（從格子裡挑一個，也能自己寫，例如螺螄粉）
8. 她平常喜歡做什麼？（可以多選）
9. 她的作息（早睡早起、正常作息、夜貓子、睡不飽）
10. 還有什麼想加的？（例如：怕黑、喜歡下雨天、講話帶點台語腔）

每一題都可以不填，跳過的地方由她自己隨機長。最後挑一張頭像，點「讓她孵出來」，一整套人設就產生好了：個性、習慣、喜歡和討厭的東西、小怪癖、經歷、作息都有。就算兩個人的回答一模一樣，孵出來的也是兩條不一樣的魚。

以後想改，「設定 → 人設」裡還能直接改文字，但不改也完全能用。

<p align="center">
  <img src="docs/showcase/04-first-personality.png" width="720" alt="孵蛋時的個性題：四條滑桿">
</p>

### 內建貼圖

不用自己找圖。點輸入框旁邊的笑臉，有 30 張大肥魚貼圖：早安、晚安、抱抱、比心、笑死、委屈、摸魚、想你……她自己說話的時候也會夾著貼圖回你。

<p align="center">
  <img src="docs/showcase/11-chat-stickers.png" width="720" alt="貼圖面板">
</p>

### 讓她滑抖音、逛 B 站，邊看邊跟你說她在想什麼

點輸入框旁邊的「讓她去…」，選「滑抖音」「逛 B 站」「看貼吧」「YouTube」「X（Twitter）」「Instagram」（也可以輸入一個網址）；也可以直接跟她說「去滑一下抖音」。

- 她用的是她**自己的瀏覽器視窗**，和你的瀏覽器分開，不碰你的帳號。
- 她邊看邊在聊天裡說感想：好笑的、離譜的、看不懂的都會吐槽兩句，覺得值得還會把畫面傳給你。她看的時候想到什麼就說什麼，一則一則即時冒出來，上面標著「看抖音時說的」這樣的小字。
- 右邊看得到她現在看到的畫面、看到第幾支、用了多少 token，隨時可以點「停下」。
- **按讚、留言、追蹤這些別人看得到的事，每次都會先跳出一張卡片問你，你點了允許她才做。** 你也可以開啟「本輪自動允許」避免頻繁點擊確認；她不輸入密碼、不付錢、不幫人過驗證碼；遇到要登入或者驗證碼，她會停下來叫你。
- **聲音開關與長影片連看。** 支援隨時開關瀏覽器聲音，也能開啟連續觀看長影片模式，看完整支影片再繼續滑。
- 預設每次最多看 30 分鐘，時間到了自己停下來，跟你說說看了什麼。

這個只有桌面版有（網頁版沒有她自己的瀏覽器視窗）。

<p align="center">
  <img src="docs/showcase/32-activity.png" width="720" alt="她在滑抖音，聊天裡一則則說她的想法，右邊是她正在看的畫面">
</p>

<sub>截圖裡的對話是用模擬模型照劇本產生的，影片頁面是做出來的替身頁面。</sub>

### 還有這些

- **看她回話前想了什麼。** 每段回覆上面有「她在想什麼」，預設是收起來的，點開就是她的小心思。不想看可以在設定裡關掉。
- **她記得你。** 生日、喜好、說好的事會記成長期記憶，可以釘選、修改、讓她忘掉；「翻聊天紀錄」能搜尋到以前聊過的每一句。聊得再久，舊的聊天也會被整理好，重要的事不會不見。
- **好幾條魚，還能開群組、串門互聊。** 可以同時養好幾條，各有各的人設、記憶和作息。除了開群組讓她們互相接話、吐槽（你在私訊裡說的悄悄話不會被帶到群組裡），現在還支援**跨魚傳話**與**圍觀互聊**模式，看她們自己互相打招呼、閒聊。
- **四種語言、三種顏色。** 介面有簡體中文、繁體中文、English、日本語；顏色有淺色、深色、深海藍。每條魚講哪種語言也可以分開選。
- **新手引導教學。** 首次使用內建詳細、可略過的互動式教學，帶你一步步熟悉房間、聊天、記憶與常用設定；隨時可以在設定或說明裡重新開啟。
- **在手機上找她（Android 用戶端 & 網頁配對）。** 除了在手機瀏覽器裡掃描 QR code 配對（同 Wi-Fi），現在還提供 **Android 用戶端**（`OpenFish-0.7.1-android.apk`）：既支援**手機本機獨立執行**（不用開電腦），也支援**區域網路同步模式**（連線電腦，同步所有魚、群組與記憶），同樣內建 4 種語言與互動式教學。
- **在 Telegram、QQ、微信裡找她。** 不開 OpenFish 也能在聊天軟體裡和她聊，還是同一個她，記得的事都一樣；她想你了也會在那邊先找你。只有配對過的那個帳號能跟她說話。**官方 QQ 機器人現已支援在 QQ 群組裡 `@機器人` 對話**。微信是試驗功能，用的是微信給 AI 助理開的官方介面（微信ClawBot），不是每個帳號都有，以後也可能不能用。
- **看用了多少 token。** 「統計」頁按天、按每條魚列出用了多少，命中快取多少。
- **多服務商、階躍星辰、OpenCode Go、自訂請求標頭。** 預設 DeepSeek，也能用 OpenAI、Claude、Gemini、Kimi、通義千問、智譜、豆包、**階躍星辰**（內建按量線路與 Step Plan 套餐線路）、**OpenCode Go** 預設、矽基流動、OpenRouter 等，或者在自己電腦上跑的 Ollama、LM Studio，任何相容 OpenAI 的 API 都能填。支援**儲存多個服務商設定**，讓主模型、背景模型和每條魚分開選擇；也支援**自訂 HTTP 請求標頭**。
- **接入 MCP 工具。** 支援接入 stdio 或 HTTP 方式的 MCP 伺服器，為她擴充更多外部工具與能力。
- **她懂這個軟體。** 問她「腦容量怎麼改」「手機怎麼連」，她會去翻自己的說明書，用她自己的話告訴你要點哪裡。一些簡單的設定（文字大小、顏色、腦容量、打字速度等）她還能幫你改，會先跳出卡片問你，點了允許才改。
- **資料都在你自己的電腦上。** 聊天、記憶、設定和 key 都存在本機。OpenFish 不收集資料，不會傳給作者。

<p align="center">
  <img src="docs/showcase/30-group.png" width="720" alt="群組：幾條魚互相接話">
</p>

---

## 下載和安裝

不用會寫程式，跟著下面一步一步來就行。

### 第一步：看看你的裝置是哪一種

| 你的裝置 | 下載這個檔案 |
| --- | --- |
| Mac，M1 / M2 / M3 / M4 這類 Apple 晶片 | `OpenFish-版本號-mac-arm64.dmg` |
| Mac，Intel 晶片 | 暫時還不支援，抱歉 |
| Windows 10 或 Windows 11（64 位元） | `OpenFish-版本號-win-x64.exe` |
| Linux 桌面版，Intel / AMD 處理器（x86_64） | `OpenFish-版本號-linux-x86_64.AppImage`（Release 附帶時可直接下載，也可本機 `npm run dist:linux --prefix desktop` 建置） |
| Linux 桌面版，arm64 處理器（aarch64，例如 64 位元系統的樹莓派 4/5） | `OpenFish-版本號-linux-arm64.AppImage`（每次發版自動發布至 Releases 與 Actions Artifacts） |
| Android 手機 / 平板 | `OpenFish-0.7.1-android.apk` |

**Mac 怎麼看是哪一種晶片：** 點螢幕最左上角的蘋果圖示 →「關於這台 Mac」。「晶片」那一行寫著 Apple M1、M2 之類的，就是 Apple 晶片；寫著「處理器 … Intel」的就是 Intel。另外需要 macOS 12 或更新的系統。

**Windows 一般都是 64 位元**，不放心的話：「開始」→「設定」→「系統」→「關於」，「系統類型」那一行寫著「64 位元作業系統」就對了。

**Linux 怎麼看是哪一種架構：** 在終端機裡執行 `uname -m`：顯示 `x86_64` 就用 `x86_64` 版，顯示 `aarch64` 就用 `arm64` 版；32 位元的樹莓派系統（`armv7l`）暫時不支援。目前 `arm64` AppImage 每次發版都會自動發布到 GitHub Releases（同時可在 Actions Artifacts 取得）；`x86_64` AppImage 在 Release 附帶時可直接下載，也可在 Linux 機器上用 `npm run dist:linux --prefix desktop` 本機打包。沒有螢幕、只想在樹莓派或 Oracle ARM 雲端主機上 24 小時掛著的，直接看下面的 Linux / VPS 部署即可，不需要桌面版。

### 第二步：下載

1. 打開下載頁：<https://github.com/Eas00000n/OpenFish/releases/latest>
2. 往下捲，找到「Assets」那一區（如果是收起來的，點一下展開）。
3. 點上面表格裡對應你電腦的那個檔名，瀏覽器就開始下載了。不要點「Source code」，那是給程式設計師的原始碼。
4. 瀏覽器可能會說這個檔案「不常下載」或者「可能有害」，這是因為 OpenFish 是個人做的免費軟體，沒有花錢買憑證，不是真的有毒：
   - Edge：把滑鼠移到那筆下載紀錄上，點「…」→「保留」；如果又跳出一個框，點「顯示更多」→「仍要保留」。
   - Chrome：點「保留」或「保留危險檔案」。
   - Safari 如果問要不要允許從這個網站下載，點「允許」。

### 第三步（Mac）：安裝

1. 打開「下載項目」資料夾，按兩下剛下載好的 `OpenFish-…-mac-arm64.dmg`。
2. 會跳出一個小視窗：左邊是 OpenFish 的鯨魚圖示，右邊是「Applications」（應用程式）資料夾。**用滑鼠把鯨魚拖到右邊的資料夾上**，放開，等它拷貝完。視窗裡還有一個 `打不开看这里.txt`，內容就是下面這幾步。
3. 打開「應用程式」資料夾（Finder 視窗的側邊欄裡就有），按兩下 OpenFish。
4. 第一次會被擋，跳出「無法驗證開發者」或者「Apple 無法驗證其是否包含惡意軟體」。**點「完成」，不要點「丟到垃圾桶」。**
5. 打開「系統設定」→「隱私權與安全性」，往下捲到「安全性」那裡，會看到一句 OpenFish 被阻擋的說明，旁邊有「強制打開」。點它，輸入你登入 Mac 的密碼。
6. 再按兩下 OpenFish，在跳出的框裡點「打開」（有的系統寫的是「強制打開」）。以後就能直接按兩下打開了，這幾步只要做一次。
7. Finder 側邊欄裡多出來的那個叫 OpenFish 的「磁碟」可以退出了（按右鍵 →「退出」），下載的 dmg 也可以刪掉。

為什麼會被擋：OpenFish 沒有花錢買 Apple 的開發者憑證，所以 macOS 第一次會先擋一下。

### 第三步（Windows）：安裝

1. 打開「下載」資料夾，按兩下 `OpenFish-…-win-x64.exe`。
2. 如果跳出藍色的「Windows 已保護您的電腦」：**點「其他資訊」，再點下面出現的「仍要執行」。** 這也是因為沒有買微軟的憑證，不是病毒。
3. 防毒軟體（例如 360、火絨）擋下來的話，選「允許」或者「信任」。
4. 安裝程式會一頁一頁問你。其中一頁是要裝在哪個資料夾：用預設的就好；想裝到別的磁碟（例如 D 槽），點「浏览…」選一個資料夾。其他頁面直接點「下一步」，最後點「安装」。
5. 裝好以後 OpenFish 會自己打開，桌面和「開始」功能表裡也會有它。

### 第三步（Android）：安裝

1. 在手機瀏覽器裡打開下載頁，下載 `OpenFish-0.7.1-android.apk`。
2. 點擊下載好的 APK 檔案安裝。如果系統提示「不允許安裝未知來源的應用程式」，照提示開啟瀏覽器或檔案管理器的安裝權限即可。
3. 打開後可依需求選擇模式：
   - **獨立模式（手機本機執行）**：不用開電腦，在手機上填好模型 key 就能直接孵蛋、聊天、互動。
   - **區域網路同步模式（連線電腦）**：手機和電腦連同一個 Wi-Fi，掃描 QR code 或輸入配對碼連上電腦版 OpenFish，所有的魚、群組與記憶都在。
4. Android 版同樣支援簡體中文、繁體中文、English、日本語，並內建可略過的互動式新手教學。

桌面版獨有的「她自己的瀏覽器視窗」（滑抖音、逛 B 站、YouTube、X、Instagram 等）在 **macOS、Windows 與 Linux 桌面版**皆有提供（直接操控你真實桌面螢幕的功能目前僅限 macOS）。

### 第三步（Linux 桌面版）：執行 AppImage

1. 打開終端機，替下載好的檔案加上執行權限並執行（arm64 機器用 `linux-arm64`，x86_64 機器換成 `linux-x86_64`）：

   ```bash
   chmod +x OpenFish-…-linux-arm64.AppImage
   ./OpenFish-…-linux-arm64.AppImage
   ```

2. 如果提示缺少 FUSE，請依系統版本安裝對應套件：

   ```bash
   # Ubuntu 24.04+
   sudo apt install libfuse2t64

   # Ubuntu 22.04 / Debian 12
   sudo apt install libfuse2
   ```

   或者不安裝 FUSE 直接解壓執行：`./OpenFish-…-linux-arm64.AppImage --appimage-extract-and-run`。

### Linux / VPS 雲端伺服器部署（24 小時在線）

想讓你的魚 24 小時住在雲端伺服器或家用 Linux 主機上，隨時透過**網頁瀏覽器、Android 用戶端、Telegram、QQ 或微信**找她聊天？現在提供兩種一鍵方式，服務端和網頁介面同時支援 `linux/amd64`（x86_64）與 `linux/arm64`（64 位元樹莓派 4/5、Oracle Cloud Ampere 等 ARM 雲端主機都能直接跑）：

**方式一：直接使用官方預建置 Docker 映像（推薦，免本機編譯）**

已自動發布多架構映像 `ghcr.io/eas00000n/openfish:latest`（自動適配 x86_64 與 arm64）：

```bash
# 方式 1A：Docker Compose（下載倉庫後直接拉取映像啟動）
git clone https://github.com/Eas00000n/OpenFish.git
cd OpenFish
docker compose up -d

# 後續升級只需一行（免重新建置）：
docker compose pull && docker compose up -d
```

或免 clone 倉庫，直接一條 `docker run` 啟動：

```bash
docker run -d --name openfish --restart unless-stopped \
  -p 5210:5210 \
  -v ./data:/data \
  -v ./workspace:/workspace \
  ghcr.io/eas00000n/openfish:latest
```

服務預設監聽 `5210` 連接埠，官方映像已預設開啟 `OPENFISH_LAN=1`（允許遠端瀏覽器存取），資料保存在 `./data`，檔案工作區在 `./workspace`。

**無頭伺服器首次配對（取得 6 位數配對碼）：** 出於安全保護，遠端瀏覽器首次開啟 `http://<伺服器位址>:5210` 需要輸入配對碼，且 `/api/pair` 僅回應本機迴環位址。請在容器宿主機上執行以下指令取得 6 位數配對碼：

```bash
docker exec openfish node -e "fetch('http://127.0.0.1:5210/api/pair').then(r=>r.json()).then(console.log)"
```

> 雲端伺服器記得在安全群組 / 防火牆放行 TCP `5210` 連接埠（例如 Oracle Cloud 的 VCN Security List；Oracle Linux 可執行 `sudo firewall-cmd --permanent --add-port=5210/tcp && sudo firewall-cmd --reload`）。

**方式二：Node.js 22 + systemd**

在裝有 Node.js 22.18+（或 23.6+ / 24+；注意 **23.0–23.5 不支援**）的 Ubuntu / Debian / Oracle Linux 等 64 位元 Linux 主機上執行（還沒裝 Node.js 22 的話，Ubuntu / Debian 含 64 位元樹莓派系統用 `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs git`；Oracle Linux / RHEL 用 `curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo -E bash - && sudo dnf install -y nodejs git`）：

```bash
git clone https://github.com/Eas00000n/OpenFish.git && cd OpenFish
bash scripts/install-linux.sh
```

腳本會自動安裝依賴、建置網頁前端，並產生預設開啟 `OPENFISH_LAN=1` 的 `systemd` 服務設定，方便開機自動啟動與背景常駐（`systemctl enable --now openfish`）。

**無頭伺服器首次配對（取得 6 位數配對碼）：** 遠端瀏覽器開啟 `http://<伺服器位址>:5210` 前，在伺服器本機執行以下指令讀取 6 位數配對碼（`/api/pair` 僅回應本機迴環）：

```bash
curl -s http://127.0.0.1:5210/api/pair
```

> 提示：公網部署時請只開放需要的連接埠，並建議在 Nginx / Caddy 等反向代理後面啟用 HTTPS。

### 第四步：第一次打開，幫她接上腦袋

OpenFish 本身是免費的，但她要用一個 AI 模型來思考和說話，模型是按用量收費的。最省事的是用 DeepSeek（預設就是它）：

1. **先挑語言和顏色。** 第一次打開先選介面語言和顏色，下面的小對話會馬上變成你選的樣子，點「下一步」。
2. **去 DeepSeek 拿一個 key。** 頁面上有「到 DeepSeek 取得 key」的按鈕，或者自己打開 <https://platform.deepseek.com/api_keys>：
   - 用手機號碼註冊、登入；
   - 先儲值一點錢（按用量扣費，儲值頁面上看得到價格；可以先少儲一點試試）；
   - 在「API keys」裡點「创建 API key」，隨便取個名字，把產生的那串 `sk-` 開頭的字**馬上複製下來**，這個視窗關掉以後就看不到完整的了。
3. **把 key 貼回 OpenFish。** 貼到「把 key 貼到這裡」，模型和「回覆前想多久」用預設的就好，點「試試看能不能用」，顯示能用就繼續。key 只存在你自己的電腦上，只會傳給 DeepSeek。千萬不要把 key 貼在聊天裡或者網路上。
4. **回答那幾個小問題**，挑頭像，點「讓她孵出來」。蛋晃一晃裂開，她就出來了，點「去跟她說話」。
5. **跟著新手教學逛一圈。** 首次使用會自動出現詳細、可略過的互動式引導教學，帶你熟悉各項功能；以後隨時可以在設定或說明裡重新開啟。

想知道花了多少：左邊的「統計」看得到每天用了多少 token；實際花了多少錢，去 DeepSeek 網站上看帳單。

### 用 Magpie 管理模型（選用）

也可以讓本機的模型閘道和路由器 [Magpie](https://github.com/yetone/magpie) 來管理 OpenFish 的模型設定。在 Magpie 裡安裝社群外掛 [`agent-openfish`](https://github.com/magpie-community/plugins/tree/main/packages/agent-openfish)（位於 [`magpie-community/plugins`](https://github.com/magpie-community/plugins) 倉庫），Magpie 就能直接偵測並設定 OpenFish。

外掛會偵測 `~/.openfish/config.json`，把 OpenFish 的服務商設為「自訂（OpenAI 相容 API）」，位址填 `http://127.0.0.1:3425/v1`，API key 填 `magpie-openfish`，並把主模型和背景模型設成你在 Magpie 裡選的模型或路由群組。保持 Magpie 在本機執行，換完模型後重新啟動 OpenFish，她就會透過 Magpie 來思考和說話。

### 平常使用

- **關掉視窗她還在。** 她會在背景醒著，時間到了會來找你。Mac 點螢幕右上角選單列裡的小鯨魚，Windows 點右下角系統匣裡的小鯨魚（可能藏在 `^` 裡面），就能再打開。小鯨魚選單（Windows 上要用右鍵點它）裡還能「暫停她主動找你」、設「開機時自動打開」、「結束 OpenFish」。
- **滑抖音、逛 B 站**：點輸入框旁邊的「讓她去…」。
- **在手機上聊**：直接安裝 Android 用戶端（支援獨立模式與區域網路同步），或在電腦上打開「設定 → 手機配對」用手機瀏覽器掃描 QR code 連線。
- **在 Telegram / QQ / 微信裡聊**：設定 → 聊天軟體，每張卡片上都寫著怎麼連。官方 QQ 機器人支援私訊，也支援在 QQ 群組裡 `@機器人` 對話。在中國大陸用 Telegram 一般要開代理。

### 更新到新版本

去 [下載頁](https://github.com/Eas00000n/OpenFish/releases/latest) 下載新的安裝檔，先在小鯨魚選單裡「結束 OpenFish」，再像第一次那樣裝一遍：

- Mac：把新的 OpenFish 拖進「應用程式」，問你要不要取代，點「取代」。
- Windows：直接執行新的安裝程式。
- Linux（AppImage）：下載新版 `.AppImage`，替它加上執行權限（`chmod +x`），取代原本的檔案並重新執行即可。

她的聊天、記憶和設定不在程式裡，更新不會不見。

### 她的東西存在哪

預設情況下，都在你電腦上一個叫 `.openfish` 的資料夾裡：

- Mac：你的使用者資料夾裡的 `.openfish`（這是隱藏資料夾，在 Finder 裡按 Command + Shift + 句號 才看得到）
- Windows：`C:\Users\你的使用者名稱\.openfish`
- Linux（AppImage）：`~/.openfish`（工作區預設在 `~/OpenFish-files`）

如果設定了環境變數 `OPENFISH_HOME`，她的資料與桌面殼資料會一起移到那個目錄（也可以用 `OPENFISH_USER_DATA` 單獨指定桌面殼資料目錄）。

最簡單的找法：選單列的「說明」→「打開存資料的資料夾」（Mac 的選單列在螢幕最上面；Windows 上先在視窗裡按一下 Alt 鍵，選單列才會出現），它會直接打開實際使用的目錄。換電腦的時候，把這個資料夾整個拷貝到新電腦的同一個位置就行。

### 解除安裝

- Mac：結束 OpenFish，在「應用程式」裡把 OpenFish 拖到垃圾桶。
- Windows：「開始」→「設定」→「應用程式」→ 找到 OpenFish →「解除安裝」。
- Linux（AppImage）：結束 OpenFish，直接刪除 `.AppImage` 檔案即可；若曾開啟開機自動啟動，可一併刪除 `~/.config/autostart/openfish.desktop`。

解除安裝只刪程式，她的聊天和記憶還留在 `.openfish` 資料夾裡，以後重新安裝她還在。想徹底刪掉她，解除安裝以後把這個資料夾也刪掉（刪了就找不回來了）。

### 打不開 / 連不上 / 她不回話

**打不開**
- Mac 說「無法驗證開發者」或者「已損毀」：去「系統設定 → 隱私權與安全性」，在下面點「強制打開」；或者在「應用程式」裡對 OpenFish 按右鍵選「打開」，再點「打開」。只有第一次要這樣。
- Windows 被擋：藍框點「其他資訊」→「仍要執行」；防毒軟體裡選「允許」。
- Linux AppImage 啟動錯誤或提示缺少 FUSE：確認已執行 `chmod +x`，Ubuntu 24.04+ 安裝 `sudo apt install libfuse2t64`（Ubuntu 22.04 / Debian 12 安裝 `sudo apt install libfuse2`），或直接加上參數 `--appimage-extract-and-run` 執行。
- 視窗不見了：她其實還開著，點選單列（Mac 右上角）或系統匣（Windows 右下角）裡的小鯨魚。
- 說「她還在另一個版本的 OpenFish 裡」：以前用終端機打開過的話，先關掉那個終端機視窗（或者在裡面按 Ctrl+C），再點「重試」，記憶和聊天都不會不見。

**她不回話**
- 先看頁面上有沒有跳出提示，它會直接說是什麼問題：
  - 「API key 不對」：回 DeepSeek 網站重新複製一個 key，貼到「設定 → 模型」，看看是不是漏了字。
  - 「餘額不足」：去 DeepSeek 網站儲值，儲值好了不用改設定，再傳一句就行。
  - 「被限速了」或者伺服器出問題：等一下再試。
- 晚上可能是她睡著了，回得慢，等一下或者再叫她一聲。
- 去「設定 → 模型」點「試試看能不能用」。

**連不上**
- 連不上模型伺服器：看看網路通不通。
- 手機連不上：手機和電腦要連同一個 Wi-Fi；電腦上「設定 → 手機配對」裡要允許手機連線；電腦不要進入睡眠；電腦跳出防火牆詢問時點允許。公司和學校的 Wi-Fi 有時不讓裝置互相連線，可以試試手機熱點。
- Telegram 連不上：一般是要代理。開著代理軟體，或者在 Telegram 卡片的「進階」裡填代理位址。

**還是不行**：結束 OpenFish 再打開。也可以直接問她「打不開怎麼辦」，她會翻自己的說明書告訴你。再不行就到下面的問題回報說一聲，選單列「說明」裡的「打開記錄檔資料夾」能找到記錄檔。

---

## 問題回報、聯絡作者

- 問題回報、想要新功能：<https://github.com/Eas00000n/OpenFish/issues>（要有 GitHub 帳號）。回報時先在 OpenFish 左下角「聯絡作者」裡點「複製版本資訊」貼進去，再寫你做了什麼、看到了什麼，有螢幕截圖更好。不要把 API key 和聊天內容貼到網路上。
- 作者的 X：<https://x.com/Remake___>
- 作者的 GitHub：<https://github.com/Eas00000n>

這些在 OpenFish 裡也有：電腦上在左邊導覽列最下面的「聯絡作者」，手機上在「設定」最下面。

---

## 給開發者

需要 Node.js 22.18+（或 23.6+ / 24+；`23.0–23.5` 不支援）。

```bash
npm install
npm start          # 建置網頁，再啟動服務：打開 http://localhost:5210
npm test           # 全部測試
npm run typecheck
```

- 資料目錄預設在 `~/.openfish`。設定環境變數 `OPENFISH_HOME` 會同時遷移資料目錄與桌面殼資料目錄；如需單獨指定桌面殼（Electron `userData`）目錄，可額外設定 `OPENFISH_USER_DATA`。開發時用自己的資料夾，不要和正在用的桌面版共用一份資料：同一份資料同時只能開一個 OpenFish。
- 工作區目錄用 `OPENFISH_WORKSPACE` 指定；自訂 `OPENFISH_HOME` 時，工作區會預設放在它旁邊，避免寫進使用者主目錄。
- 桌面版啟動參數：`--hidden` 啟動後直接藏在選單列／系統匣（開機自動啟動會用到）；`--quit` 禮貌請求正在執行的實例正常結束（方便 Windows 腳本與測試，取代 SIGTERM）。
- 設定相關 API：支援 `PATCH /api/settings` 更新設定（含多服務商、自訂請求標頭、階躍星辰、MCP 伺服器等），`POST /api/settings/test-key` 測試 API key 與服務商連線。
- 不想花錢測試：`npm run mock` 啟動一個模擬模型（`MOCK_PORT` 換連接埠），再在另一個終端機裡
  `OPENFISH_BASE_URL=http://127.0.0.1:5299 OPENFISH_API_KEY=mock OPENFISH_HOME=/tmp/openfish-mock npm start`。
- 只改網頁：`npm run dev -w web`，預設接的是 `web/mock/` 裡的假資料；`OPENFISH_API=http://localhost:5210 npm run dev -w web` 接真的服務。
- 桌面版（Electron）：`npm run app` 直接跑起來。Mac 安裝檔在 `desktop/` 裡 `npm install && npm run dist`，得到 `desktop/release/OpenFish-<版本>-mac-arm64.dmg`。Windows 安裝檔：在 Windows 上 `npm run dist:win`，或者 `gh workflow run desktop-windows.yml` 在 GitHub Actions 上打包，並用模擬模型跑一遍安裝、聊天、解除安裝再裝的檢查，結果在那次執行的 Artifacts 裡。Linux AppImage：在 Linux 機器（或 WSL）的 `desktop/` 裡執行 `npm run dist:linux`，得到 `desktop/release/OpenFish-<版本號>-linux-x86_64.AppImage`；arm64 版用 `npm run dist:linux:arm64`（或在倉庫根目錄 `npm ci && npm ci --prefix desktop && npm run dist:linux:arm64 --prefix desktop`），得到 `desktop/release/OpenFish-<版本號>-linux-arm64.AppImage`。Windows 本機不能直接打 AppImage；也可以 `gh workflow run desktop-linux-arm64.yml` 在 GitHub Actions 的 arm64 執行器上同時檢查服務端 / Docker 並打包 AppImage，結果在那次執行的 Artifacts 裡（每次發版也會自動將 `arm64` AppImage 發布至 GitHub Releases）。
- 頁面檢查和截圖腳本在 `web/scripts/`（需要 `npm --prefix desktop install` 裝上 playwright-core）。重新產生功能截圖：`node web/scripts/showcase.mjs`，用模擬模型和暫存資料夾，不連網。
- 換圖示：`node desktop/scripts/make-icons.mjs <名字>`，備選的幾套在 `design/logo/`。

---

## 授權條款

本專案採用 [MIT + NO CLAUDE License (`MITNC-1.0`)](LICENSE)（詳見 [the-shop/mitnc](https://github.com/the-shop/mitnc)）。對除 Anthropic, PBC（及其關聯企業與 Claude 系列系統）以外的所有人適用與 MIT 相同的寬鬆條款。
