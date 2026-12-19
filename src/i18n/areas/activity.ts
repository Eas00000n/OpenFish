// Area "activity", owned by the i18n builder: what the app says when she can't start scrolling or browsing.
// Her own activity texts (notes, approvals, prompts) are server-only, in src/life/lang/activity-*.ts.
import type { AreaDict } from '../index.ts'

export default {
  en: {
    '不支持的 PNG 格式': 'Unsupported PNG format',
    '她想用你的电脑屏幕': 'She wants to use your screen',
    '她会看你的屏幕、动鼠标和键盘，直到这次结束。\n你一动鼠标、按 Esc，或者点「停下」，她马上停手。\n付款、密码、账号设置她不会碰，点赞评论之类还会单独问。':
      'She\'ll see your screen and use the mouse and keyboard until this session ends.\nMove the mouse, press Esc or tap "Stop" and she stops right away.\nShe won\'t touch payments, passwords or account settings, and still asks separately before liking or commenting.',
    '电脑操作没打开：去「设置 → 电脑操作」打开就行': 'Computer use is off. Turn it on in Settings → Computer use',
    '刷抖音得用能看图的模型，现在的「{model}」看不了图。去「设置 → 模型」换一个能看图的，再叫她。':
      'Scrolling Douyin needs a model that can see images, and "{model}" can\'t. Pick one that can in Settings → Model, then ask her again.',
    '看网页得用能看图的模型，现在的「{model}」看不了图。去「设置 → 模型」换一个能看图的，再叫她。':
      'Browsing needs a model that can see images, and "{model}" can\'t. Pick one that can in Settings → Model, then ask her again.',
    '用你电脑屏幕的功能没打开：去「设置 → 电脑操作」打开「允许用整个屏幕」': 'Using your screen is off. Turn on "Allow the whole screen" in Settings → Computer use',
    '她自己的浏览器窗口只有在桌面版 OpenFish 里才有，网页版里用不了': 'Her own browser window only exists in the OpenFish desktop app, not in the web version',
    '这台电脑上还用不了屏幕操作': 'Screen control isn\'t available on this computer yet',
    '屏幕操作现在用不了': 'Screen control isn\'t available right now',
    '没同意用电脑屏幕，那就不弄了': 'No permission for the screen, so she won\'t',
    '她自己的浏览器窗口只在桌面版 OpenFish 里有': 'Her own browser window is only in the OpenFish desktop app',
    '电脑操作没打开（设置 → 电脑操作）': 'Computer use is off (Settings → Computer use)',
    '默认关着：要在设置里打开「允许用整个屏幕」': 'Off by default: turn on "Allow the whole screen" in Settings',
    'Windows 版暂时还不能让她用你真正的屏幕，以后的版本会加上。刷抖音、逛网页用她自己的浏览器窗口就行。': "On Windows she can't use your real screen yet; a later version will add it. For Douyin and websites her own browser window is all you need.",
  },
  'zh-TW': {
    '不支持的 PNG 格式': '不支援的 PNG 格式',
    '她想用你的电脑屏幕': '她想用你的電腦螢幕',
    '她会看你的屏幕、动鼠标和键盘，直到这次结束。\n你一动鼠标、按 Esc，或者点「停下」，她马上停手。\n付款、密码、账号设置她不会碰，点赞评论之类还会单独问。':
      '她會看你的螢幕、動滑鼠和鍵盤，直到這次結束。\n你一動滑鼠、按 Esc，或按「停下」，她馬上停手。\n付款、密碼、帳號設定她不會碰，按讚留言之類還會另外問。',
    '电脑操作没打开：去「设置 → 电脑操作」打开就行': '電腦操作沒開：到「設定 → 電腦操作」打開就好',
    '刷抖音得用能看图的模型，现在的「{model}」看不了图。去「设置 → 模型」换一个能看图的，再叫她。':
      '滑抖音要用能看圖的模型，現在的「{model}」看不了圖。到「設定 → 模型」換一個能看圖的，再叫她。',
    '看网页得用能看图的模型，现在的「{model}」看不了图。去「设置 → 模型」换一个能看图的，再叫她。':
      '看網頁要用能看圖的模型，現在的「{model}」看不了圖。到「設定 → 模型」換一個能看圖的，再叫她。',
    '用你电脑屏幕的功能没打开：去「设置 → 电脑操作」打开「允许用整个屏幕」': '用你電腦螢幕的功能沒開：到「設定 → 電腦操作」打開「允許使用整個螢幕」',
    '她自己的浏览器窗口只有在桌面版 OpenFish 里才有，网页版里用不了': '她自己的瀏覽器視窗只有桌面版 OpenFish 才有，網頁版不能用',
    '这台电脑上还用不了屏幕操作': '這台電腦還不能用螢幕操作',
    '屏幕操作现在用不了': '螢幕操作現在不能用',
    '没同意用电脑屏幕，那就不弄了': '沒同意用電腦螢幕，那就不弄了',
    '她自己的浏览器窗口只在桌面版 OpenFish 里有': '她自己的瀏覽器視窗只有桌面版 OpenFish 才有',
    '电脑操作没打开（设置 → 电脑操作）': '電腦操作沒開（設定 → 電腦操作）',
    '默认关着：要在设置里打开「允许用整个屏幕」': '預設關閉：要在設定裡打開「允許使用整個螢幕」',
    'Windows 版暂时还不能让她用你真正的屏幕，以后的版本会加上。刷抖音、逛网页用她自己的浏览器窗口就行。': 'Windows 版暫時還不能讓她用你真正的螢幕，之後的版本會加上。滑抖音、逛網頁用她自己的瀏覽器視窗就好。',
  },
  ja: {
    '不支持的 PNG 格式': '非対応の PNG 形式です',
    '她想用你的电脑屏幕': 'あの子が画面を使いたがっています',
    '她会看你的屏幕、动鼠标和键盘，直到这次结束。\n你一动鼠标、按 Esc，或者点「停下」，她马上停手。\n付款、密码、账号设置她不会碰，点赞评论之类还会单独问。':
      'このセッションが終わるまで、画面を見てマウスやキーボードを操作します。\nマウスを動かす、Esc キーを押す、または「停止」をクリックするとすぐに止まります。\n支払い・パスワード・アカウント設定には触れず、いいねやコメントなどは別途確認します。',
    '电脑操作没打开：去「设置 → 电脑操作」打开就行': 'コンピュータ操作がオフです。「設定 → コンピュータ操作」からオンにしてください',
    '刷抖音得用能看图的模型，现在的「{model}」看不了图。去「设置 → 模型」换一个能看图的，再叫她。':
      'Douyin を見るには画像認識対応のモデルが必要ですが、現在の「{model}」は非対応です。「設定 → モデル」で対応モデルに切り替えてから、もう一度声をかけてください。',
    '看网页得用能看图的模型，现在的「{model}」看不了图。去「设置 → 模型」换一个能看图的，再叫她。':
      'ウェブ閲覧には画像認識対応のモデルが必要ですが、現在の「{model}」は非対応です。「設定 → モデル」で対応モデルに切り替えてから、もう一度声をかけてください。',
    '用你电脑屏幕的功能没打开：去「设置 → 电脑操作」打开「允许用整个屏幕」': '画面操作がオフです。「設定 → コンピュータ操作」で「画面全体の操作を許可」をオンにしてください',
    '她自己的浏览器窗口只有在桌面版 OpenFish 里才有，网页版里用不了': 'あの子のブラウザウィンドウはデスクトップ版 OpenFish 専用で、ウェブ版では使えません',
    '这台电脑上还用不了屏幕操作': 'このコンピュータでは画面操作はまだ利用できません',
    '屏幕操作现在用不了': '現在、画面操作は利用できません',
    '没同意用电脑屏幕，那就不弄了': '画面の使用が許可されなかったため、中止しました',
    '她自己的浏览器窗口只在桌面版 OpenFish 里有': 'あの子のブラウザウィンドウはデスクトップ版 OpenFish でのみ使えます',
    '电脑操作没打开（设置 → 电脑操作）': 'コンピュータ操作がオフです（設定 → コンピュータ操作）',
    '默认关着：要在设置里打开「允许用整个屏幕」': '初期設定ではオフです：設定で「画面全体の操作を許可」をオンにしてください',
    'Windows 版暂时还不能让她用你真正的屏幕，以后的版本会加上。刷抖音、逛网页用她自己的浏览器窗口就行。': 'Windows 版ではまだ実際の画面の操作に対応していません（今後のバージョンで追加予定です）。Douyin やウェブ閲覧はあの子のブラウザウィンドウをご利用ください。',
  },
} satisfies AreaDict
