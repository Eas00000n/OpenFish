// Area "tutorial": interactive beginner tutorial (web/src/ui/Tutorial.tsx).
// Keys are the exact zh-CN strings passed to t()/tk().
import type { AreaDict } from '../index.ts'

export default {
  en: {
    '欢迎': 'Welcome',
    '会饿会困': 'Gets hungry & sleepy',
    '有小脾气': 'Has her own moods',
    '记得你说过的话': 'Remembers what you say',
    '欢迎来到 OpenFish': 'Welcome to OpenFish',
    '这里养的不是冷冰冰的问答框，而是一条有自己生活、房间和记忆的鱼。':
      'This is not a cold chatbox — it is a pet fish with her own daily life, room, and memory.',
    '她有自己的小日子': 'She has her own daily life',
    '她会饿、会困、有心情起伏，也会看天气换穿搭，平时就在自己的房间里发呆、玩耍或睡觉。':
      'She gets hungry, sleepy, and moody, dresses for the weather, and hangs out, plays, or naps in her room.',
    '越聊越懂你的记忆': 'A memory that grows with you',
    '聊过的喜好、日常和约定都会记下来；不找她的时候，她也会想起你、主动给你发消息。':
      'She remembers your tastes, routines, and plans — and even texts you first when you are away.',
    '1 分钟上手，随时可跳过': '1-minute tour — skip anytime',
    '后面 6 页都是大白话说明；不想看随时点「跳过教程」，以后想再看随时能打开。':
      'The next 6 pages explain the basics in plain words. Click "Skip tutorial" anytime — you can reopen it later.',
    '第 1 步': 'Step 1',
    '第 1 步：接上 AI 大脑（API Key）': 'Step 1: Connect her AI brain (API key)',
    '先给鱼接上 AI 服务商的 Key，她就能思考和说话；配好一次就能一直用。':
      'Give her an AI provider key so she can think and talk. Set it up once and you are good to go.',
    '选一家服务商，填上 API Key': 'Pick a provider and paste your API key',
    '新手推荐先选 DeepSeek 或阶跃星辰，也支持 OpenAI、Claude、Gemini、Kimi 等多家服务商。':
      'Beginners can start with DeepSeek or StepFun. OpenAI, Claude, Gemini, Kimi, and many others are supported too.',
    '阶跃星辰注意区分线路': 'StepFun: pick the right billing route',
    '阶跃星辰分「按量付费」和「Step Plan 套餐」两条线路，选错会连不上——买的是哪种就选哪条。':
      'StepFun has separate routes for Pay-as-you-go and Step Plan subscriptions. Picking the wrong one will fail — match the plan you bought.',
    '点「试一下能不能用」确认连上': 'Click "Test it" to verify',
    '测试通过就搞定了！你还可以同时保存多家服务商的 Key，以后随时切换，不用重新填。':
      'Once the test passes, you are set! You can save keys for multiple providers and switch anytime without retyping.',
    '跳去设置看看': 'Open Settings',
    '第 2 步': 'Step 2',
    '第 2 步：孵出你的大肥鱼 & 日常聊天': 'Step 2: Hatch your fish & start chatting',
    '答几道轻松小题就能孵出专属的她，然后像发微信一样想聊什么就聊什么。':
      'Answer a few fun questions to hatch your own pet, then chat naturally like texting a friend.',
    '10 道好玩小题，全部可以跳过': '10 fun questions — all skippable',
    '孵化时会通过 10 个小问题定下她的性格，懒得答直接点跳过也行，以后在设置里都能随时改。':
      'Hatching asks 10 light questions to shape her personality. Skip any you want — everything can be edited in Settings later.',
    '文字、图片、表情包，还能看她在想什么': 'Text, photos, stickers & her thoughts',
    '聊天框支持发图和挑表情包；点她回复上面的「她在想什么」，就能展开看她的思考过程。':
      'Send photos and stickers right from the chat box. Tap "What she was thinking" above a reply to peek at her reasoning.',
    '她还在打字？随时可以喊停': 'Still typing? Stop her anytime',
    '想打断或换个话题，直接点输入框旁的「停止」按钮就能立刻停下来，不用干等。':
      'Want to interrupt or change topics? Hit the Stop button next to the input box anytime — no need to wait.',
    '去聊天看看': 'Go to Chat',
    '第 3 步': 'Step 3',
    '第 3 步：去她的房间陪她玩': 'Step 3: Hang out in her room',
    '打开右侧房间画面（手机端点「直播」），能实时看她在干嘛并直接互动。':
      'Watch her live in the right panel (or tap "Live" on mobile) to see what she is up to and play with her.',
    '戳一戳她，但别戳太狠': 'Tap to poke her (just not too much!)',
    '点一点房间里的她会有可爱反应，不过一直猛戳她可是会嫌烦、闹小脾气的哦。':
      'Give her a gentle tap in her room for cute reactions — but keep poking and she will get grumpy!',
    '喂零食饮料、送小礼物': 'Feed snacks, drinks & give gifts',
    '可以在房间里投喂零食饮料或送礼物；聊天输入框旁边也能顺手直接投喂，边聊边喂。':
      'Treat her to snacks, drinks, or gifts in her room — or feed her right from the chat input while you talk.',
    '天气穿搭、衣柜 & 随时调作息': 'Weather outfits, wardrobe & bedtime',
    '在设置里填上所在城市，她会按当地天气换衣服逛衣柜；几点睡觉起床，在设置或聊天里都能改。':
      'Set your city in Settings so she dresses for local weather and tries on outfits. Adjust her sleep schedule in Settings or chat anytime.',
    '去设置天气和作息': 'Set weather & bedtime',
    '第 4 步': 'Step 4',
    '第 4 步：养多条鱼 & 拉群聊': 'Step 4: Hatch more pets & group chats',
    '一条不够热闹？再孵几条性格各异的鱼，把她们拉进群里一起唠嗑斗嘴。':
      'Want more company? Hatch a whole crew with different personalities and put them in a group chat.',
    '点「+」随时再孵新鱼': 'Click "+" to hatch another pet',
    '在侧边栏或列表点「+」即可孵出更多宠物，每条鱼都有独立的记忆、房间和性格。':
      'Tap "+" in the sidebar or list to hatch more pets. Each one has her own memory, room, and personality.',
    '每条鱼都能单独配模型和语言': 'Custom model & language per pet',
    '可以让一条用 DeepSeek 说中文，另一条用 Claude 说英文或日语，在各自的设置里分开选就行。':
      'One pet can speak Chinese on DeepSeek while another speaks English or Japanese on Claude — configure each in her Settings.',
    '建个群聊看她们互相接梗': 'Start a group chat and watch them banter',
    '点「+」新建群聊把几条鱼拉进来，你可以随时插话或 @ 某一条，她们之间也会自己斗嘴聊天。':
      'Tap "+" to create a group chat with multiple pets. Jump in or @mention someone anytime — they will banter with each other too.',
    '第 5 步': 'Step 5',
    '第 5 步：手机端 & 微信 / QQ / Telegram': 'Step 5: Android app & WeChat / QQ / Telegram',
    '离开电脑也能随时找她：用安卓手机 App，或者直接接入你平时用的聊天软件。':
      'Stay in touch away from your computer using the Android app or your favorite chat apps.',
    '安卓手机端：独立养鱼 / Wi-Fi 同步任选': 'Android app: standalone or Wi-Fi sync',
    '安卓 App 既能在手机上直接填 Key 独立运行，也能连同一个 Wi-Fi 和电脑同步家里的鱼。':
      'Run the Android app standalone on your phone with an API key, or pair over Wi-Fi to sync with the pets on your computer.',
    '接入微信、QQ（支持 QQ 群）和 Telegram': 'Connect WeChat, QQ (groups too!) & Telegram',
    '在「设置 → 聊天软件」按步骤配好后，就能直接在微信、QQ（私聊和 QQ 群都支持）或 Telegram 找她。':
      'Follow the wizard in Settings → Chat apps to talk to her right inside WeChat, QQ (DMs and QQ groups!), or Telegram.',
    '换个地方聊，还是同一个她': 'Different app, same pet',
    '无论在电脑、手机还是聊天软件里说话，记忆都是打通的，她都记得你们刚才聊到哪。':
      'Whether on desktop, phone, or a chat app, her memory stays in sync — she picks up right where you left off.',
    '去设置聊天软件': 'Open Chat apps settings',
    '第 6 步': 'Step 6',
    '第 6 步：帮手能力 & 安全放心': 'Step 6: Helper powers & staying safe',
    '她不只会陪聊，还能上网查资料、逛视频站、处理文件——所有敏感操作都会先问你。':
      'Beyond chatting, she can search the web, browse videos, and handle files — and always asks before doing anything sensitive.',
    '上网搜资料、读文件、逛 B 站 / 抖音': 'Web search, files & Bilibili / Douyin',
    '在设置里按需开启后，她能帮你上网搜索、读写工作目录文件，还能用自己的浏览器刷 B 站和抖音。':
      'Enable what you want in Settings: web search, reading/writing files in her workspace, or browsing Bilibili and Douyin in her own browser.',
    '技能（Skills）& MCP 工具扩展': 'Skills & MCP tool extensions',
    '技能是写好的实用说明书，MCP 可连接更多外部工具；想用哪个就开哪个，用不到随时关。':
      'Skills are ready-made playbooks, and MCP plugs in extra tools. Toggle on only what you need.',
    '「先问我」审批卡，本教程随时可重开': '"Ask me first" safety cards & reopen anytime',
    '涉及删文件、发评论等敏感操作，都会先弹「先问我」卡片等你点允许。以后在设置或「?」按钮里随时能重看本教程！':
      'Anything sensitive (like deleting files or posting comments) pops up an "Ask me first" card waiting for you to click Allow. Reopen this guide anytime from Settings or the "?" button!',
    '去设置帮手能力': 'Open helper settings',
    '{cur} / {total}': '{cur} / {total}',
    '跳过教程': 'Skip tutorial',
    '关闭教程': 'Close tutorial',
    '关闭': 'Close',
    '教程步骤': 'Tutorial steps',
    '第 {n} 页：{title}': 'Page {n}: {title}',
    '← / → 翻页 · Esc 关闭': '← / → navigate · Esc close',
    '上一步': 'Back',
    '开始养鱼': 'Get started',
    '下一步': 'Next',
    '查看新手教程': 'Open beginner tutorial',
    '教程': 'Guide',
    '使用教程': 'Tutorial',
    '7 页上手指南，配 Key、喂鱼、拉群、连手机一看就会': '7-page quick guide covering API keys, room care, groups & mobile',
  },
  'zh-TW': {
    '欢迎': '歡迎',
    '会饿会困': '會餓會睏',
    '有小脾气': '有小脾氣',
    '记得你说过的话': '記得你說過的話',
    '欢迎来到 OpenFish': '歡迎來到 OpenFish',
    '这里养的不是冷冰冰的问答框，而是一条有自己生活、房间和记忆的鱼。':
      '這裡養的不是冷冰冰的問答框，而是一條有自己生活、房間和記憶的魚。',
    '她有自己的小日子': '她有自己的小日子',
    '她会饿、会困、有心情起伏，也会看天气换穿搭，平时就在自己的房间里发呆、玩耍或睡觉。':
      '她會餓、會睏、有心情起伏，也會看天氣換穿搭，平時就在自己的房間裡發呆、玩耍或睡覺。',
    '越聊越懂你的记忆': '越聊越懂你的記憶',
    '聊过的喜好、日常和约定都会记下来；不找她的时候，她也会想起你、主动给你发消息。':
      '聊過的喜好、日常和約定都會記下來；不找她的時候，她也會想起你、主動傳訊息給你。',
    '1 分钟上手，随时可跳过': '1 分鐘上手，隨時可跳過',
    '后面 6 页都是大白话说明；不想看随时点「跳过教程」，以后想再看随时能打开。':
      '後面 6 頁都是大白話說明；不想看隨時點「跳過教學」，以後想再看隨時能打開。',
    '第 1 步': '第 1 步',
    '第 1 步：接上 AI 大脑（API Key）': '第 1 步：接上 AI 大腦（API Key）',
    '先给鱼接上 AI 服务商的 Key，她就能思考和说话；配好一次就能一直用。':
      '先幫魚接上 AI 服務商的 Key，她就能思考和說話；設定好一次就能一直用。',
    '选一家服务商，填上 API Key': '選一家服務商，填上 API Key',
    '新手推荐先选 DeepSeek 或阶跃星辰，也支持 OpenAI、Claude、Gemini、Kimi 等多家服务商。':
      '新手推薦先選 DeepSeek 或階躍星辰，也支援 OpenAI、Claude、Gemini、Kimi 等多家服務商。',
    '阶跃星辰注意区分线路': '階躍星辰注意區分線路',
    '阶跃星辰分「按量付费」和「Step Plan 套餐」两条线路，选错会连不上——买的是哪种就选哪条。':
      '階躍星辰分「按量付費」和「Step Plan 方案」兩條線路，選錯會連不上——買的是哪種就選哪條。',
    '点「试一下能不能用」确认连上': '點「試試看能不能用」確認連上',
    '测试通过就搞定了！你还可以同时保存多家服务商的 Key，以后随时切换，不用重新填。':
      '測試通過就搞定了！你還可以同時儲存多家服務商的 Key，以後隨時切換，不用重填。',
    '跳去设置看看': '跳去設定看看',
    '第 2 步': '第 2 步',
    '第 2 步：孵出你的大肥鱼 & 日常聊天': '第 2 步：孵出你的大肥魚 & 日常聊天',
    '答几道轻松小题就能孵出专属的她，然后像发微信一样想聊什么就聊什么。':
      '答幾道輕鬆小題就能孵出專屬的她，然後像傳訊息一樣想聊什麼就聊什麼。',
    '10 道好玩小题，全部可以跳过': '10 道好玩小題，全部可以跳過',
    '孵化时会通过 10 个小问题定下她的性格，懒得答直接点跳过也行，以后在设置里都能随时改。':
      '孵化時會透過 10 個小問題定下她的性格，懶得答直接點跳過也行，以後在設定裡都能隨時改。',
    '文字、图片、表情包，还能看她在想什么': '文字、圖片、貼圖，還能看她在想什麼',
    '聊天框支持发图和挑表情包；点她回复上面的「她在想什么」，就能展开看她的思考过程。':
      '聊天框支援傳圖和挑貼圖；點她回覆上面的「她在想什麼」，就能展開看她的思考過程。',
    '她还在打字？随时可以喊停': '她還在打字？隨時可以喊停',
    '想打断或换个话题，直接点输入框旁的「停止」按钮就能立刻停下来，不用干等。':
      '想打斷或換個話題，直接點輸入框旁的「停止」按鈕就能立刻停下來，不用乾等。',
    '去聊天看看': '去聊天看看',
    '第 3 步': '第 3 步',
    '第 3 步：去她的房间陪她玩': '第 3 步：去她的房間陪她玩',
    '打开右侧房间画面（手机端点「直播」），能实时看她在干嘛并直接互动。':
      '打開右側房間畫面（手機版點「直播」），能即時看她在做什麼並直接互動。',
    '戳一戳她，但别戳太狠': '戳一戳她，但別戳太狠',
    '点一点房间里的她会有可爱反应，不过一直猛戳她可是会嫌烦、闹小脾气的哦。':
      '點一點房間裡的她會有可愛反應，不過一直猛戳她可是會嫌煩、鬧小脾氣的喔。',
    '喂零食饮料、送小礼物': '餵零食飲料、送小禮物',
    '可以在房间里投喂零食饮料或送礼物；聊天输入框旁边也能顺手直接投喂，边聊边喂。':
      '可以在房間裡餵零食飲料或送禮物；聊天輸入框旁邊也能順手直接餵食，邊聊邊餵。',
    '天气穿搭、衣柜 & 随时调作息': '天氣穿搭、衣櫃 & 隨時調作息',
    '在设置里填上所在城市，她会按当地天气换衣服逛衣柜；几点睡觉起床，在设置或聊天里都能改。':
      '在設定裡填上所在城市，她會按當地天氣換衣服逛衣櫃；幾點睡覺起床，在設定或聊天裡都能改。',
    '去设置天气和作息': '去設定天氣和作息',
    '第 4 步': '第 4 步',
    '第 4 步：养多条鱼 & 拉群聊': '第 4 步：養多條魚 & 拉群組',
    '一条不够热闹？再孵几条性格各异的鱼，把她们拉进群里一起唠嗑斗嘴。':
      '一條不夠熱鬧？再孵幾條性格各異的魚，把她們拉進群組裡一起聊天鬥嘴。',
    '点「+」随时再孵新鱼': '點「+」隨時再孵新魚',
    '在侧边栏或列表点「+」即可孵出更多宠物，每条鱼都有独立的记忆、房间和性格。':
      '在側邊欄或列表點「+」即可孵出更多寵物，每條魚都有獨立的記憶、房間和性格。',
    '每条鱼都能单独配模型和语言': '每條魚都能單獨設模型和語言',
    '可以让一条用 DeepSeek 说中文，另一条用 Claude 说英文或日语，在各自的设置里分开选就行。':
      '可以讓一條用 DeepSeek 說中文，另一條用 Claude 說英文或日語，在各自的設定裡分開選就行。',
    '建个群聊看她们互相接梗': '建個群組看她們互相接梗',
    '点「+」新建群聊把几条鱼拉进来，你可以随时插话或 @ 某一条，她们之间也会自己斗嘴聊天。':
      '點「+」新建群組把幾條魚拉進來，你可以隨時插話或 @ 某一條，她們之間也會自己鬥嘴聊天。',
    '第 5 步': '第 5 步',
    '第 5 步：手机端 & 微信 / QQ / Telegram': '第 5 步：手機版 & 微信 / QQ / Telegram',
    '离开电脑也能随时找她：用安卓手机 App，或者直接接入你平时用的聊天软件。':
      '離開電腦也能隨時找她：用 Android 手機 App，或者直接接入你平常用的聊天軟體。',
    '安卓手机端：独立养鱼 / Wi-Fi 同步任选': 'Android 手機版：獨立養魚 / Wi-Fi 同步任選',
    '安卓 App 既能在手机上直接填 Key 独立运行，也能连同一个 Wi-Fi 和电脑同步家里的鱼。':
      'Android App 既能在手機上直接填 Key 獨立運作，也能連同一個 Wi-Fi 和電腦同步家裡的魚。',
    '接入微信、QQ（支持 QQ 群）和 Telegram': '接入微信、QQ（支援 QQ 群）和 Telegram',
    '在「设置 → 聊天软件」按步骤配好后，就能直接在微信、QQ（私聊和 QQ 群都支持）或 Telegram 找她。':
      '在「設定 → 聊天軟體」按步驟設好後，就能直接在微信、QQ（私訊和 QQ 群都支援）或 Telegram 找她。',
    '换个地方聊，还是同一个她': '換個地方聊，還是同一個她',
    '无论在电脑、手机还是聊天软件里说话，记忆都是打通的，她都记得你们刚才聊到哪。':
      '無論在電腦、手機還是聊天軟體裡說話，記憶都是相通的，她都記得你們剛才聊到哪。',
    '去设置聊天软件': '去設定聊天軟體',
    '第 6 步': '第 6 步',
    '第 6 步：帮手能力 & 安全放心': '第 6 步：幫手能力 & 安全放心',
    '她不只会陪聊，还能上网查资料、逛视频站、处理文件——所有敏感操作都会先问你。':
      '她不只會陪聊，還能上網查資料、逛影音網站、處理檔案——所有敏感操作都會先問你。',
    '上网搜资料、读文件、逛 B 站 / 抖音': '上網搜資料、讀檔案、逛 B 站 / 抖音',
    '在设置里按需开启后，她能帮你上网搜索、读写工作目录文件，还能用自己的浏览器刷 B 站和抖音。':
      '在設定裡按需開啟後，她能幫你上網搜尋、讀寫工作資料夾檔案，還能用自己的瀏覽器逛 B 站和滑抖音。',
    '技能（Skills）& MCP 工具扩展': '技能（Skills）& MCP 工具擴充',
    '技能是写好的实用说明书，MCP 可连接更多外部工具；想用哪个就开哪个，用不到随时关。':
      '技能是寫好的實用說明書，MCP 可連接更多外部工具；想用哪個就開哪個，用不到隨時關。',
    '「先问我」审批卡，本教程随时可重开': '「先問我」確認卡，本教學隨時可重開',
    '涉及删文件、发评论等敏感操作，都会先弹「先问我」卡片等你点允许。以后在设置或「?」按钮里随时能重看本教程！':
      '涉及刪檔案、發留言等敏感操作，都會先跳出「先問我」卡片等你點允許。以後在設定或「?」按鈕裡隨時能重看本教學！',
    '去设置帮手能力': '去設定幫手能力',
    '{cur} / {total}': '{cur} / {total}',
    '跳过教程': '跳過教學',
    '关闭教程': '關閉教學',
    '关闭': '關閉',
    '教程步骤': '教學步驟',
    '第 {n} 页：{title}': '第 {n} 頁：{title}',
    '← / → 翻页 · Esc 关闭': '← / → 翻頁 · Esc 關閉',
    '上一步': '上一步',
    '开始养鱼': '開始養魚',
    '下一步': '下一步',
    '查看新手教程': '檢視新手教學',
    '教程': '教學',
    '使用教程': '使用教學',
    '7 页上手指南，配 Key、喂鱼、拉群、连手机一看就会': '7 頁上手指南，設 Key、餵魚、建群組、連手機一看就會',
  },
  ja: {
    '欢迎': 'ようこそ',
    '会饿会困': 'お腹が空いて眠くなる',
    '有小脾气': '気分の波もある',
    '记得你说过的话': '話したことを覚えている',
    '欢迎来到 OpenFish': 'OpenFish へようこそ',
    '这里养的不是冷冰冰的问答框，而是一条有自己生活、房间和记忆的鱼。':
      'ここは味気ないチャット欄ではありません。自分の生活、お部屋、そして記憶を持つお魚を育てる場所です。',
    '她有自己的小日子': '自分なりの毎日を過ごしています',
    '她会饿、会困、有心情起伏，也会看天气换穿搭，平时就在自己的房间里发呆、玩耍或睡觉。':
      'お腹が空いたり眠くなったり、気分が変わったり。天気に合わせて着替えたり、お部屋でのんびり遊んだり昼寝したりします。',
    '越聊越懂你的记忆': '話すほどあなたを覚える記憶',
    '聊过的喜好、日常和约定都会记下来；不找她的时候，她也会想起你、主动给你发消息。':
      '好みや日常、約束をちゃんと覚えていてくれます。話しかけないときも、ふと思い出して向こうから連絡してきます。',
    '1 分钟上手，随时可跳过': '1分でわかるガイド・いつでもスキップOK',
    '后面 6 页都是大白话说明；不想看随时点「跳过教程」，以后想再看随时能打开。':
      '次の6ページで基本をわかりやすく紹介します。読み飛ばしたいときは「チュートリアルをスキップ」を押せばOK。あとからいつでも見返せます。',
    '第 1 步': 'ステップ 1',
    '第 1 步：接上 AI 大脑（API Key）': 'ステップ 1：AI の頭脳（API キー）をつなぐ',
    '先给鱼接上 AI 服务商的 Key，她就能思考和说话；配好一次就能一直用。':
      'AI プロバイダーの API キーを設定すると、考えて話せるようになります。一度設定すればずっと使えます。',
    '选一家服务商，填上 API Key': 'プロバイダーを選んで API キーを入力',
    '新手推荐先选 DeepSeek 或阶跃星辰，也支持 OpenAI、Claude、Gemini、Kimi 等多家服务商。':
      '初めてなら DeepSeek や StepFun（階躍星辰）がおすすめ。OpenAI・Claude・Gemini・Kimi など幅広く対応しています。',
    '阶跃星辰注意区分线路': 'StepFun は料金プランのルートに注意',
    '阶跃星辰分「按量付费」和「Step Plan 套餐」两条线路，选错会连不上——买的是哪种就选哪条。':
      'StepFun は「従量課金」と「Step Plan 定額」で接続先が異なります。契約したプランと同じ方を選んでください。',
    '点「试一下能不能用」确认连上': '「接続テスト」で動作確認',
    '测试通过就搞定了！你还可以同时保存多家服务商的 Key，以后随时切换，不用重新填。':
      'テストが通れば完了！複数プロバイダーのキーを保存できるので、あとから入力し直さずに切り替えられます。',
    '跳去设置看看': '設定を開く',
    '第 2 步': 'ステップ 2',
    '第 2 步：孵出你的大肥鱼 & 日常聊天': 'ステップ 2：お魚を孵化させておしゃべり',
    '答几道轻松小题就能孵出专属的她，然后像发微信一样想聊什么就聊什么。':
      'ちょっとした質問に答えてあなただけのお魚を孵化させたら、普段のメッセージ感覚で気軽に話しかけましょう。',
    '10 道好玩小题，全部可以跳过': '10問のミニ質問（全部スキップ可能）',
    '孵化时会通过 10 个小问题定下她的性格，懒得答直接点跳过也行，以后在设置里都能随时改。':
      '孵化時の10個の質問で性格が決まります。面倒な質問はスキップしてOK、あとから設定でいつでも変えられます。',
    '文字、图片、表情包，还能看她在想什么': 'テキスト・画像・スタンプ＆思考をのぞく',
    '聊天框支持发图和挑表情包；点她回复上面的「她在想什么」，就能展开看她的思考过程。':
      '写真やスタンプも送れます。返信の上にある「考えていたこと」をタップすると、頭の中をのぞけます。',
    '她还在打字？随时可以喊停': '入力中でもいつでも止められる',
    '想打断或换个话题，直接点输入框旁的「停止」按钮就能立刻停下来，不用干等。':
      '話をさえぎったり話題を変えたいときは、入力欄の横の停止ボタンですぐに止められます。',
    '去聊天看看': 'チャットを見る',
    '第 3 步': 'ステップ 3',
    '第 3 步：去她的房间陪她玩': 'ステップ 3：お部屋で一緒に遊ぶ',
    '打开右侧房间画面（手机端点「直播」），能实时看她在干嘛并直接互动。':
      '右側のお部屋画面（スマホでは「ライブ」タブ）で、今の様子をリアルタイムに見てふれあえます。',
    '戳一戳她，但别戳太狠': 'つついて遊ぼう（やりすぎ注意！）',
    '点一点房间里的她会有可爱反应，不过一直猛戳她可是会嫌烦、闹小脾气的哦。':
      'お部屋の彼女をタップすると可愛い反応をしてくれます。でも連打しすぎるとちょっと拗ねちゃうので気をつけて！',
    '喂零食饮料、送小礼物': 'おやつ・飲み物・プレゼントをあげる',
    '可以在房间里投喂零食饮料或送礼物；聊天输入框旁边也能顺手直接投喂，边聊边喂。':
      'お部屋でおやつや飲み物、プレゼントをあげられます。チャット入力欄の横からもそのまま差し入れできます。',
    '天气穿搭、衣柜 & 随时调作息': '天気コーデ・クローゼット＆就寝時間',
    '在设置里填上所在城市，她会按当地天气换衣服逛衣柜；几点睡觉起床，在设置或聊天里都能改。':
      '設定で住んでいる街を登録すると、天気に合わせて着替えます。寝る時間・起きる時間は設定でもチャットでも変更できます。',
    '去设置天气和作息': '天気と生活リズムを設定',
    '第 4 步': 'ステップ 4',
    '第 4 步：养多条鱼 & 拉群聊': 'ステップ 4：何匹も育てる＆グループチャット',
    '一条不够热闹？再孵几条性格各异的鱼，把她们拉进群里一起唠嗑斗嘴。':
      '1匹じゃ物足りない？性格のちがうお魚を増やして、グループでワイワイ掛け合いを楽しめます。',
    '点「+」随时再孵新鱼': '「+」ボタンでいつでも新しいお魚を孵化',
    '在侧边栏或列表点「+」即可孵出更多宠物，每条鱼都有独立的记忆、房间和性格。':
      'サイドバーや一覧の「+」から新しい子を増やせます。それぞれ独立した記憶・お部屋・性格を持ちます。',
    '每条鱼都能单独配模型和语言': '1匹ごとにモデルと言語を個別に設定',
    '可以让一条用 DeepSeek 说中文，另一条用 Claude 说英文或日语，在各自的设置里分开选就行。':
      'この子は DeepSeek で日本語、あの子は Claude で英語……というように、それぞれの設定で自由に選べます。',
    '建个群聊看她们互相接梗': 'グループチャットで掛け合いを見る',
    '点「+」新建群聊把几条鱼拉进来，你可以随时插话或 @ 某一条，她们之间也会自己斗嘴聊天。':
      '「+」からグループを作ってみんなを招待。いつでも会話に入ったり @メンション でき、お魚同士でも勝手に盛り上がります。',
    '第 5 步': 'ステップ 5',
    '第 5 步：手机端 & 微信 / QQ / Telegram': 'ステップ 5：スマホアプリ & WeChat / QQ / Telegram',
    '离开电脑也能随时找她：用安卓手机 App，或者直接接入你平时用的聊天软件。':
      'パソコンの前にいなくても大丈夫。Android アプリや普段使いのチャットアプリからいつでも話せます。',
    '安卓手机端：独立养鱼 / Wi-Fi 同步任选': 'Android アプリ：単体利用も Wi-Fi 同期もOK',
    '安卓 App 既能在手机上直接填 Key 独立运行，也能连同一个 Wi-Fi 和电脑同步家里的鱼。':
      'スマホ単体で API キーを入れて育てることも、同じ Wi-Fi でパソコンのお魚と同期することもできます。',
    '接入微信、QQ（支持 QQ 群）和 Telegram': 'WeChat・QQ（QQグループ対応）・Telegram と連携',
    '在「设置 → 聊天软件」按步骤配好后，就能直接在微信、QQ（私聊和 QQ 群都支持）或 Telegram 找她。':
      '「設定 → チャットアプリ」の案内に沿ってつなげば、WeChat・QQ（個別チャットも QQ グループも対応）・Telegram からそのまま話せます。',
    '换个地方聊，还是同一个她': 'どこで話しても同じ彼女',
    '无论在电脑、手机还是聊天软件里说话，记忆都是打通的，她都记得你们刚才聊到哪。':
      'パソコン・スマホ・チャットアプリのどこで話しても記憶はひとつながり。さっきの続きをちゃんと覚えています。',
    '去设置聊天软件': 'チャットアプリ設定を開く',
    '第 6 步': 'ステップ 6',
    '第 6 步：帮手能力 & 安全放心': 'ステップ 6：お手伝い機能＆あんしん設計',
    '她不只会陪聊，还能上网查资料、逛视频站、处理文件——所有敏感操作都会先问你。':
      'おしゃべりだけでなく、調べものや動画チェック、ファイル操作もお任せ。大切な操作は必ず事前に確認します。',
    '上网搜资料、读文件、逛 B 站 / 抖音': 'Web 検索・ファイル操作・Bilibili / Douyin 閲覧',
    '在设置里按需开启后，她能帮你上网搜索、读写工作目录文件，还能用自己的浏览器刷 B 站和抖音。':
      '設定でオンにした機能だけ使えます。Web 検索や作業フォルダの読み書き、専用ブラウザでの Bilibili・Douyin 閲覧まで対応。',
    '技能（Skills）& MCP 工具扩展': 'スキル（Skills）＆ MCP ツール拡張',
    '技能是写好的实用说明书，MCP 可连接更多外部工具；想用哪个就开哪个，用不到随时关。':
      'スキルは手順書のような拡張、MCP は外部ツール連携です。使いたいものだけオンにして、不要なものはオフにできます。',
    '「先问我」审批卡，本教程随时可重开': '「毎回確認する」カード＆いつでも見直せるガイド',
    '涉及删文件、发评论等敏感操作，都会先弹「先问我」卡片等你点允许。以后在设置或「?」按钮里随时能重看本教程！':
      'ファイル削除やコメント投稿などの重要な操作は、必ず確認カードが出て「許可する」を押すまで実行されません。このガイドは設定や「?」ボタンからいつでも開けます！',
    '去设置帮手能力': 'お手伝い設定を開く',
    '{cur} / {total}': '{cur} / {total}',
    '跳过教程': 'チュートリアルをスキップ',
    '关闭教程': 'チュートリアルを閉じる',
    '关闭': '閉じる',
    '教程步骤': 'チュートリアルのステップ',
    '第 {n} 页：{title}': '{n} ページ目：{title}',
    '← / → 翻页 · Esc 关闭': '← / → ページ移動 · Esc 閉じる',
    '上一步': '戻る',
    '开始养鱼': 'はじめる',
    '下一步': '次へ',
    '查看新手教程': '初心者ガイドを開く',
    '教程': 'ガイド',
    '使用教程': '使い方ガイド',
    '7 页上手指南，配 Key、喂鱼、拉群、连手机一看就会': 'API キー設定・お部屋ケア・グループ・スマホ連携がわかる7ページガイド',
  },
} satisfies AreaDict
