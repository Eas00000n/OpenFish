// i18n area 'channels-wechat' (package K): en and zh-TW for the zh-CN keys used in src/channels/wechat/
export default {
  en: {
    '微信': 'WeChat',
    '代理': 'Proxy',
    // setup form
    '用你自己的微信和她聊天，她也能在微信里先找你。试验功能：这走的是微信给 AI 助手开的官方接口（ClawBot），本来是给 OpenClaw 用的，微信没写明别的软件能不能用，可能随时被停掉。':
      'Chat with her from your own WeChat, and she can text you there first. Experimental: this uses WeChat\'s official interface for AI assistants (ClawBot), made for OpenClaw. WeChat hasn\'t said whether other apps may use it, so it could stop working at any time.',
    '把手机微信更新到最新版（8.0.70 以上），在「我 → 设置 → 插件」里找到「微信ClawBot」。微信是一批批开放的，找不到就是你的账号还没轮到。':
      'Update WeChat on your phone to the latest version (8.0.70 or later) and look for "WeChat ClawBot" under Me → Settings → Plugins. WeChat is opening it up in batches: if it isn\'t there, your account\'s turn hasn\'t come yet.',
    '点下面的「扫码登录」，用手机微信扫屏幕上的二维码，在手机上点「确认」。':
      'Click "Log in with QR code" below, scan the QR code on the screen with WeChat on your phone, then tap "Confirm" on the phone.',
    '连上以后，在微信里打开和 ClawBot 的单聊。点这里的「配对」，把那串数字发过去，她就认得你了。':
      'Once connected, open the one-to-one chat with ClawBot in WeChat. Click "Pair" here and send it the digits: then she knows it\'s you.',
    '微信的规矩：她只能在你上次发消息后的一天内回你，每次最多 {n} 条；不能进群。超过了，她想说的话会先留在 OpenFish 里。':
      'WeChat\'s rules: she can only write within a day after your last message, at most {n} messages each time, and no group chats. Beyond that, whatever she wants to say stays in OpenFish.',
    '一般不用填。微信连不上时才填，例如 http://127.0.0.1:7890': 'Usually leave this empty. Only fill it in if WeChat can\'t connect, e.g. http://127.0.0.1:7890',
    '在微信里打开和 ClawBot 的单聊，把这串数字发过去': 'Open the one-to-one chat with ClawBot in WeChat and send it these digits',
    '代理地址不对，要像 http://127.0.0.1:7890 这样': 'That proxy address doesn\'t look right. It should look like http://127.0.0.1:7890',
    // status
    '还没登录：点「扫码登录」，用手机微信扫一下。': 'Not logged in yet: click "Log in with QR code" and scan it with WeChat on your phone.',
    '用手机微信扫这个二维码，然后在手机上点「确认」。': 'Scan this QR code with WeChat on your phone, then tap "Confirm" on the phone.',
    '扫好了，请在手机上点「确认」。': 'Scanned. Now tap "Confirm" on your phone.',
    '二维码过期了，点「重新获取二维码」再来一次。': 'The QR code expired. Click "Get a new QR code" to try again.',
    '手机微信要你在电脑上输入它显示的几位数字，OpenFish 还不能输入。过几分钟再点「重新获取二维码」重扫一次试试。':
      'WeChat on your phone wants the digits it shows typed in on the computer, and OpenFish can\'t take them yet. Wait a few minutes, then click "Get a new QR code" and try again.',
    '手机微信上出现了几位数字，把它填进来。': 'WeChat on your phone is showing some digits: type them in here.',
    '数字不对，再看一眼手机上的数字，填一次。': 'Those digits didn\'t match. Check the phone again and type them once more.',
    '这个微信已经连在别处了。先在手机微信里把之前连的断开，再扫一次。': 'This WeChat is already connected somewhere else. Disconnect that first in WeChat on your phone, then scan again.',
    '拿不到微信的二维码。看看网络，或者在「高级」里填代理，再点一次「扫码登录」。':
      'Couldn\'t get a QR code from WeChat. Check your network, or fill in a proxy under "Advanced", then click "Log in with QR code" again.',
    '正在连微信……': 'Connecting to WeChat…',
    '已连上微信。先在微信里给她发一句话，微信才让她回你。': 'Connected to WeChat. Send her something in WeChat first: only then does WeChat let her answer.',
    '已连上微信。微信只让她在你上次发消息后的一天内回你，每次最多 {n} 条。': 'Connected to WeChat. WeChat only lets her write within a day after your last message, at most {n} messages each time.',
    '已连上微信。她这回已经发了 {n} 条，微信要等你再说一句才让她接着发。': 'Connected to WeChat. She has sent {n} messages this time; WeChat wants you to say something before she can send more.',
    '已连上微信。你超过一天没在微信里找她了，微信不让她先开口，她想说的话先留在 OpenFish 里；你在微信里发一句就好。':
      'Connected to WeChat. You haven\'t written to her there for over a day, and WeChat doesn\'t let her speak first, so what she wants to say stays in OpenFish. Just send her a line in WeChat.',
    '微信那边的登录过期了，点「扫码登录」重新扫一次。': 'The WeChat login has expired. Click "Log in with QR code" and scan again.',
    '连不上微信的服务器，会自己再试。可能是网断了，或者要用代理（在「高级」里填）。':
      'Can\'t reach WeChat\'s servers. It will keep trying. Maybe you\'re offline, or you need a proxy (under "Advanced").',
    '微信的服务器暂时出错了，会自己再试。': 'WeChat\'s servers are having trouble. It will keep trying.',
    // sending
    '微信还没登录，先扫码。': 'WeChat isn\'t logged in yet. Scan the QR code first.',
    '微信只让她在你发消息后的一天内回你，现在发不出去。': 'WeChat only lets her write within a day after your last message, so this can\'t go out now.',
    '这回她已经发了 {n} 条，微信要等你再说一句。': 'She has sent {n} messages this time; WeChat wants you to say something first.',
    '微信没让这条发出去：她这回说得太多了，或者离你上次发消息太久了。': 'WeChat didn\'t let this one through: she has said too much this time, or it\'s been too long since your last message.',
    '微信的服务器暂时出错了，这条没发出去。': 'WeChat\'s servers had trouble, so this one didn\'t go out.',
    '连不上微信的服务器，这条没发出去。': 'Couldn\'t reach WeChat\'s servers, so this one didn\'t go out.',
    '微信不让传这张图片。': 'WeChat wouldn\'t take this picture.',
    '图片没传上去，这条没发出去。': 'The picture didn\'t upload, so this one didn\'t go out.',
    // the owner's name in settings and on her bubbles
    '你的微信': 'your WeChat',
    // what she is told could not be passed on (her language)
    '一张图片': 'a picture',
    '一张太大的图片': 'a picture that was too big',
    '一段语音': 'a voice message',
    '一个文件': 'a file',
    '一段视频': 'a video',
  },
  'zh-TW': {
    '微信': '微信',
    '代理': '代理',
    '用你自己的微信和她聊天，她也能在微信里先找你。试验功能：这走的是微信给 AI 助手开的官方接口（ClawBot），本来是给 OpenClaw 用的，微信没写明别的软件能不能用，可能随时被停掉。':
      '用你自己的微信和她聊天，她也能在微信裡先找你。實驗功能：這走的是微信給 AI 助理開的官方介面（ClawBot），原本是給 OpenClaw 用的，微信沒寫明別的軟體能不能用，可能隨時被停掉。',
    '把手机微信更新到最新版（8.0.70 以上），在「我 → 设置 → 插件」里找到「微信ClawBot」。微信是一批批开放的，找不到就是你的账号还没轮到。':
      '把手機微信更新到最新版（8.0.70 以上），在「我 → 設定 → 外掛」裡找到「微信ClawBot」。微信是一批批開放的，找不到就是你的帳號還沒輪到。',
    '点下面的「扫码登录」，用手机微信扫屏幕上的二维码，在手机上点「确认」。':
      '點下面的「掃碼登入」，用手機微信掃螢幕上的 QR 碼，在手機上點「確認」。',
    '连上以后，在微信里打开和 ClawBot 的单聊。点这里的「配对」，把那串数字发过去，她就认得你了。':
      '連上以後，在微信裡打開和 ClawBot 的單聊。點這裡的「配對」，把那串數字傳過去，她就認得你了。',
    '微信的规矩：她只能在你上次发消息后的一天内回你，每次最多 {n} 条；不能进群。超过了，她想说的话会先留在 OpenFish 里。':
      '微信的規矩：她只能在你上次傳訊息後的一天內回你，每次最多 {n} 則；不能進群組。超過了，她想說的話會先留在 OpenFish 裡。',
    '一般不用填。微信连不上时才填，例如 http://127.0.0.1:7890': '一般不用填。微信連不上時才填，例如 http://127.0.0.1:7890',
    '在微信里打开和 ClawBot 的单聊，把这串数字发过去': '在微信裡打開和 ClawBot 的單聊，把這串數字傳過去',
    '代理地址不对，要像 http://127.0.0.1:7890 这样': '代理位址不對，要像 http://127.0.0.1:7890 這樣',
    '还没登录：点「扫码登录」，用手机微信扫一下。': '還沒登入：點「掃碼登入」，用手機微信掃一下。',
    '用手机微信扫这个二维码，然后在手机上点「确认」。': '用手機微信掃這個 QR 碼，然後在手機上點「確認」。',
    '扫好了，请在手机上点「确认」。': '掃好了，請在手機上點「確認」。',
    '二维码过期了，点「重新获取二维码」再来一次。': 'QR 碼過期了，點「重新取得 QR 碼」再來一次。',
    '手机微信要你在电脑上输入它显示的几位数字，OpenFish 还不能输入。过几分钟再点「重新获取二维码」重扫一次试试。':
      '手機微信要你在電腦上輸入它顯示的幾位數字，OpenFish 還不能輸入。過幾分鐘再點「重新取得 QR 碼」重掃一次試試。',
    '手机微信上出现了几位数字，把它填进来。': '手機微信上出現了幾位數字，把它填進來。',
    '数字不对，再看一眼手机上的数字，填一次。': '數字不對，再看一眼手機上的數字，填一次。',
    '这个微信已经连在别处了。先在手机微信里把之前连的断开，再扫一次。': '這個微信已經連在別處了。先在手機微信裡把之前連的斷開，再掃一次。',
    '拿不到微信的二维码。看看网络，或者在「高级」里填代理，再点一次「扫码登录」。':
      '拿不到微信的 QR 碼。看看網路，或者在「進階」裡填代理，再點一次「掃碼登入」。',
    '正在连微信……': '正在連微信……',
    '已连上微信。先在微信里给她发一句话，微信才让她回你。': '已連上微信。先在微信裡給她傳一句話，微信才讓她回你。',
    '已连上微信。微信只让她在你上次发消息后的一天内回你，每次最多 {n} 条。': '已連上微信。微信只讓她在你上次傳訊息後的一天內回你，每次最多 {n} 則。',
    '已连上微信。她这回已经发了 {n} 条，微信要等你再说一句才让她接着发。': '已連上微信。她這回已經傳了 {n} 則，微信要等你再說一句才讓她接著傳。',
    '已连上微信。你超过一天没在微信里找她了，微信不让她先开口，她想说的话先留在 OpenFish 里；你在微信里发一句就好。':
      '已連上微信。你超過一天沒在微信裡找她了，微信不讓她先開口，她想說的話先留在 OpenFish 裡；你在微信裡傳一句就好。',
    '微信那边的登录过期了，点「扫码登录」重新扫一次。': '微信那邊的登入過期了，點「掃碼登入」重新掃一次。',
    '连不上微信的服务器，会自己再试。可能是网断了，或者要用代理（在「高级」里填）。':
      '連不上微信的伺服器，會自己再試。可能是網路斷了，或者要用代理（在「進階」裡填）。',
    '微信的服务器暂时出错了，会自己再试。': '微信的伺服器暫時出錯了，會自己再試。',
    '微信还没登录，先扫码。': '微信還沒登入，先掃 QR 碼。',
    '微信只让她在你发消息后的一天内回你，现在发不出去。': '微信只讓她在你傳訊息後的一天內回你，現在傳不出去。',
    '这回她已经发了 {n} 条，微信要等你再说一句。': '這回她已經傳了 {n} 則，微信要等你再說一句。',
    '微信没让这条发出去：她这回说得太多了，或者离你上次发消息太久了。': '微信沒讓這則傳出去：她這回說得太多了，或者離你上次傳訊息太久了。',
    '微信的服务器暂时出错了，这条没发出去。': '微信的伺服器暫時出錯了，這則沒傳出去。',
    '连不上微信的服务器，这条没发出去。': '連不上微信的伺服器，這則沒傳出去。',
    '微信不让传这张图片。': '微信不讓傳這張圖片。',
    '图片没传上去，这条没发出去。': '圖片沒傳上去，這則沒傳出去。',
    '你的微信': '你的微信',
    '一张图片': '一張圖片',
    '一张太大的图片': '一張太大的圖片',
    '一段语音': '一段語音',
    '一个文件': '一個檔案',
    '一段视频': '一段影片',
  },
  ja: {
    '微信': 'WeChat',
    '代理': 'プロキシ',
    '用你自己的微信和她聊天，她也能在微信里先找你。试验功能：这走的是微信给 AI 助手开的官方接口（ClawBot），本来是给 OpenClaw 用的，微信没写明别的软件能不能用，可能随时被停掉。':
      '普段使っている WeChat からおしゃべりでき、あの子から先に話しかけることもできます。実験的機能：WeChat が AI アシスタント向けに公開している公式インターフェース（ClawBot）を利用しています。本来は OpenClaw 向けで、他のソフトでの利用可否が明記されていないため、予告なく停止される場合があります。',
    '把手机微信更新到最新版（8.0.70 以上），在「我 → 设置 → 插件」里找到「微信ClawBot」。微信是一批批开放的，找不到就是你的账号还没轮到。':
      'スマホの WeChat を最新版（8.0.70 以上）に更新し、「自分 → 設定 → プラグイン」から「微信ClawBot」を探してください。段階的に公開されているため、見つからない場合はまだ対象外です。',
    '点下面的「扫码登录」，用手机微信扫屏幕上的二维码，在手机上点「确认」。':
      '下の「QR コードでログイン」をクリックし、画面の QR コードをスマホの WeChat でスキャンして、スマホで「確認」をタップしてください。',
    '连上以后，在微信里打开和 ClawBot 的单聊。点这里的「配对」，把那串数字发过去，她就认得你了。':
      '接続後、WeChat で ClawBot との個人トークを開きます。こちらの「ペアリング」を押して表示された数字を送ると、あなたを認識できるようになります。',
    '微信的规矩：她只能在你上次发消息后的一天内回你，每次最多 {n} 条；不能进群。超过了，她想说的话会先留在 OpenFish 里。':
      'WeChat の仕様：最後のメッセージから 1 日以内のみ返信でき、1 回あたり最大 {n} 件までです。グループチャットには参加できません。上限を超えた分は OpenFish 内に残ります。',
    '一般不用填。微信连不上时才填，例如 http://127.0.0.1:7890': '通常は空欄で大丈夫です。WeChat に接続できない場合のみ入力してください（例：http://127.0.0.1:7890）',
    '在微信里打开和 ClawBot 的单聊，把这串数字发过去': 'WeChat で ClawBot との個人トークを開き、この数字を送信してください',
    '代理地址不对，要像 http://127.0.0.1:7890 这样': 'プロキシアドレスの形式が正しくありません（例：http://127.0.0.1:7890）',
    '还没登录：点「扫码登录」，用手机微信扫一下。': '未ログインです。「QR コードでログイン」を押し、スマホの WeChat でスキャンしてください。',
    '用手机微信扫这个二维码，然后在手机上点「确认」。': 'スマホの WeChat でこの QR コードをスキャンし、スマホで「確認」をタップしてください。',
    '扫好了，请在手机上点「确认」。': 'スキャン完了です。スマホで「確認」をタップしてください。',
    '二维码过期了，点「重新获取二维码」再来一次。': 'QR コードの有効期限が切れました。「QR コードを再取得」を押してやり直してください。',
    '手机微信要你在电脑上输入它显示的几位数字，OpenFish 还不能输入。过几分钟再点「重新获取二维码」重扫一次试试。':
      'スマホの WeChat が画面に表示された数字の入力を求めていますが、OpenFish ではまだ対応していません。数分待ってから「QR コードを再取得」で再度スキャンしてみてください。',
    '手机微信上出现了几位数字，把它填进来。': 'スマホの WeChat に表示された数字を入力してください。',
    '数字不对，再看一眼手机上的数字，填一次。': '数字が一致しませんでした。スマホの画面をもう一度確認して入力してください。',
    '这个微信已经连在别处了。先在手机微信里把之前连的断开，再扫一次。': 'この WeChat アカウントはすでに別の場所に接続されています。先にスマホの WeChat 側で接続を解除してから、もう一度スキャンしてください。',
    '拿不到微信的二维码。看看网络，或者在「高级」里填代理，再点一次「扫码登录」。':
      'WeChat の QR コードを取得できませんでした。ネットワークを確認するか、「詳細設定」でプロキシを入力してから、もう一度「QR コードでログイン」を押してください。',
    '正在连微信……': 'WeChat に接続中…',
    '已连上微信。先在微信里给她发一句话，微信才让她回你。': 'WeChat に接続しました。先に WeChat からひとこと送ると、返信できるようになります。',
    '已连上微信。微信只让她在你上次发消息后的一天内回你，每次最多 {n} 条。': 'WeChat に接続しました。最後のメッセージから 1 日以内のみ返信でき、1 回あたり最大 {n} 件までです。',
    '已连上微信。她这回已经发了 {n} 条，微信要等你再说一句才让她接着发。': 'WeChat に接続しました。今回はすでに {n} 件送信したため、続けて送るにはあなたからのメッセージが必要です。',
    '已连上微信。你超过一天没在微信里找她了，微信不让她先开口，她想说的话先留在 OpenFish 里；你在微信里发一句就好。':
      'WeChat に接続しました。1 日以上メッセージがないため WeChat の仕様で先に話しかけられません。言いたいことは OpenFish 内に残してあります。WeChat でひとこと送ればまた話せます。',
    '微信那边的登录过期了，点「扫码登录」重新扫一次。': 'WeChat のログイン期限が切れました。「QR コードでログイン」で再度スキャンしてください。',
    '连不上微信的服务器，会自己再试。可能是网断了，或者要用代理（在「高级」里填）。':
      'WeChat のサーバーに接続できません。自動的に再試行します。回線が切れているか、プロキシ（「詳細設定」）が必要な可能性があります。',
    '微信的服务器暂时出错了，会自己再试。': 'WeChat のサーバーで一時的なエラーが発生しています。自動的に再試行します。',
    '微信还没登录，先扫码。': 'WeChat にまだログインしていません。先に QR コードをスキャンしてください。',
    '微信只让她在你发消息后的一天内回你，现在发不出去。': 'WeChat の仕様により、最後のメッセージから 1 日以内のみ返信できるため今は送信できません。',
    '这回她已经发了 {n} 条，微信要等你再说一句。': '今回はすでに {n} 件送信したため、続けて送るには先にメッセージを送ってください。',
    '微信没让这条发出去：她这回说得太多了，或者离你上次发消息太久了。': 'WeChat に送信を拒否されました。送信上限に達したか、最後のメッセージから時間が経ちすぎています。',
    '微信的服务器暂时出错了，这条没发出去。': 'WeChat のサーバーで一時的なエラーが発生したため、送信できませんでした。',
    '连不上微信的服务器，这条没发出去。': 'WeChat のサーバーに接続できなかったため、送信できませんでした。',
    '微信不让传这张图片。': 'この画像は WeChat にアップロードできませんでした。',
    '图片没传上去，这条没发出去。': '画像をアップロードできなかったため、送信できませんでした。',
    '你的微信': 'あなたの WeChat',
    '一张图片': '画像',
    '一张太大的图片': '大きすぎる画像',
    '一段语音': 'ボイスメッセージ',
    '一个文件': 'ファイル',
    '一段视频': '動画',
  },
}
