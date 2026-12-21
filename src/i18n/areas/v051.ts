// i18n area 'v051': en, zh-TW, and ja for v0.5.1 strings (save export/import, phone standalone copy & LAN sync warnings)
import type { AreaDict } from '../index.ts'

export default {
  en: {
    // Save export & import
    '当前角色还没有孵化，暂时无法导出存档': "This character hasn't hatched yet, so the save can't be exported",
    '这不是有效的 OpenFish 存档文件': 'This is not a valid OpenFish save file',
    '存档导出与导入': 'Export & Import Save',
    '把当前角色的人设、记忆和聊天记录打包成文件，方便在电脑和手机之间转移存档，也可以随时备份。存档不含 API Key。': "Bundle the current character's persona, memories, and chat history into a file to move saves between your computer and phone, or back them up anytime. API keys are not included.",
    '导出中…': 'Exporting…',
    '导出「{name}」的存档': "Export {name}'s save",
    '存档已导出（{m} 条记忆、{c} 条聊天记录）': 'Save exported ({m} memories, {c} chat messages)',
    '导入中…': 'Importing…',
    '导入存档文件': 'Import save file',
    '分享刚导出的存档': 'Share exported save',
    '已导入「{name}」的存档（{m} 条记忆、{c} 条聊天记录）': "Imported {name}'s save ({m} memories, {c} chat messages)",
    '作为新角色导入（保留当前角色不被覆盖）': 'Import as a new character (keep the current character without overwriting)',

    // Phone standalone sync & connection controls
    '把电脑上「{name}」的人设、记忆和记录直接复制到手机本地，电脑关机后也能在手机单机继续聊。': "Copy {name}'s persona, memories, and history directly from your computer to your phone so you can keep chatting standalone even when your computer is off.",
    '正在复制存档…': 'Copying save…',
    '一键保存到手机单机模式': 'Save to phone standalone mode',
    '已复制到手机单机模式（{m} 条记忆、{c} 条聊天记录）': 'Copied to phone standalone mode ({m} memories, {c} chat messages)',
    '立即切到手机单机': 'Switch to standalone now',
    '提示：局域网同步使用明文 HTTP，请仅在自己信任的家庭或个人 Wi-Fi 下开启，不要在公共网络使用。': 'Note: LAN sync uses plain HTTP. Only enable it on a trusted home or personal Wi-Fi network — do not use it on public networks.',
    '切回手机单机模式': 'Switch back to phone standalone',
    '切换连接设置': 'Switch connection settings',

    // Save validation & version compatibility errors
    '存档格式不对，请选择有效的 OpenFish 存档文件': 'Invalid save format. Please choose a valid OpenFish save file',
    '存档中的同步标识格式无效': 'Invalid sync ID format in save file',
    '存档中的记忆数据格式无效': 'Invalid memories format in save file',
    '存档中的聊天记录格式无效': 'Invalid messages format in save file',
    '存档中的记忆数量超过上限（最多 {max} 条）': 'Too many memories in save file (maximum {max})',
    '存档中的聊天记录数量超过上限（最多 {max} 条）': 'Too many chat messages in save file (maximum {max})',
    '存档文件过大，无法导入': 'Save file is too large to import',
    '电脑版 OpenFish 版本过旧，请升级后再同步存档': 'Your desktop OpenFish is too old. Please update it before syncing saves',
    '电脑端返回的存档格式不对，请先升级电脑版 OpenFish': 'The save format returned by your computer is invalid. Please update desktop OpenFish first',

    // Room style & migrated companion room
    '房间已开启': 'Room enabled',
    '想给 TA 配一个房间？': 'Want to give them a room?',
    '大肥鱼房间': 'Whale Room',
    '哈基米房间': 'Hakimi Room',
    '不显示房间': 'No Room',
    '房间形象': 'Room Style',
    '给搬过来的她配一个房间形象，之后随时都能换': 'Pick a room style for your imported companion — you can change it anytime',
    '可以随时为她开启或切换房间形象，不影响原有人设和记忆。': 'Enable or switch room styles anytime without affecting her persona or memories.',
  },
  'zh-TW': {
    // Save export & import
    '当前角色还没有孵化，暂时无法导出存档': '目前角色還沒有孵化，暫時無法匯出存檔',
    '这不是有效的 OpenFish 存档文件': '這不是有效的 OpenFish 存檔檔案',
    '存档导出与导入': '存檔匯出與匯入',
    '把当前角色的人设、记忆和聊天记录打包成文件，方便在电脑和手机之间转移存档，也可以随时备份。存档不含 API Key。': '把目前角色的人設、記憶和聊天紀錄打包成檔案，方便在電腦和手機之間轉移存檔，也可以隨時備份。存檔不含 API Key。',
    '导出中…': '匯出中…',
    '导出「{name}」的存档': '匯出「{name}」的存檔',
    '存档已导出（{m} 条记忆、{c} 条聊天记录）': '存檔已匯出（{m} 條記憶、{c} 條聊天紀錄）',
    '导入中…': '匯入中…',
    '导入存档文件': '匯入存檔檔案',
    '分享刚导出的存档': '分享剛匯出的存檔',
    '已导入「{name}」的存档（{m} 条记忆、{c} 条聊天记录）': '已匯入「{name}」的存檔（{m} 條記憶、{c} 條聊天紀錄）',
    '作为新角色导入（保留当前角色不被覆盖）': '作為新角色匯入（保留目前角色不被覆蓋）',

    // Phone standalone sync & connection controls
    '把电脑上「{name}」的人设、记忆和记录直接复制到手机本地，电脑关机后也能在手机单机继续聊。': '把電腦上「{name}」的人設、記憶和紀錄直接複製到手機本機，電腦關機後也能在手機單機繼續聊。',
    '正在复制存档…': '正在複製存檔…',
    '一键保存到手机单机模式': '一鍵儲存到手機單機模式',
    '已复制到手机单机模式（{m} 条记忆、{c} 条聊天记录）': '已複製到手機單機模式（{m} 條記憶、{c} 條聊天紀錄）',
    '立即切到手机单机': '立即切到手機單機',
    '提示：局域网同步使用明文 HTTP，请仅在自己信任的家庭或个人 Wi-Fi 下开启，不要在公共网络使用。': '提示：區域網路同步使用明文 HTTP，請僅在自己信任的家庭或個人 Wi-Fi 下開啟，不要在公共網路使用。',
    '切回手机单机模式': '切回手機單機模式',
    '切换连接设置': '切換連線設定',

    // Save validation & version compatibility errors
    '存档格式不对，请选择有效的 OpenFish 存档文件': '存檔格式不對，請選擇有效的 OpenFish 存檔檔案',
    '存档中的同步标识格式无效': '存檔中的同步識別碼格式無效',
    '存档中的记忆数据格式无效': '存檔中的記憶資料格式無效',
    '存档中的聊天记录格式无效': '存檔中的聊天紀錄格式無效',
    '存档中的记忆数量超过上限（最多 {max} 条）': '存檔中的記憶數量超過上限（最多 {max} 條）',
    '存档中的聊天记录数量超过上限（最多 {max} 条）': '存檔中的聊天紀錄數量超過上限（最多 {max} 條）',
    '存档文件过大，无法导入': '存檔檔案過大，無法匯入',
    '电脑版 OpenFish 版本过旧，请升级后再同步存档': '電腦版 OpenFish 版本過舊，請升級後再同步存檔',
    '电脑端返回的存档格式不对，请先升级电脑版 OpenFish': '電腦端回傳的存檔格式不對，請先升級電腦版 OpenFish',

    // Room style & migrated companion room
    '房间已开启': '房間已開啟',
    '想给 TA 配一个房间？': '想給 TA 配一個房間？',
    '大肥鱼房间': '大肥魚房間',
    '哈基米房间': '哈基米房間',
    '不显示房间': '不顯示房間',
    '房间形象': '房間形象',
    '给搬过来的她配一个房间形象，之后随时都能换': '給搬過來的她配一個房間形象，之後隨時都能換',
    '可以随时为她开启或切换房间形象，不影响原有人设和记忆。': '可以隨時為她開啟或切換房間形象，不影響原有人設和記憶。',
  },
  ja: {
    // Save export & import
    '当前角色还没有孵化，暂时无法导出存档': '現在のキャラクターはまだ孵化していないため、セーブデータをエクスポートできません',
    '这不是有效的 OpenFish 存档文件': '有効な OpenFish セーブデータファイルではありません',
    '存档导出与导入': 'セーブデータのエクスポートとインポート',
    '把当前角色的人设、记忆和聊天记录打包成文件，方便在电脑和手机之间转移存档，也可以随时备份。存档不含 API Key。': '現在のキャラクターの設定・記憶・チャット履歴をファイルにまとめます。PC とスマホ間での引き継ぎや、バックアップに便利です。API Key は含まれません。',
    '导出中…': 'エクスポート中…',
    '导出「{name}」的存档': '「{name}」のセーブデータをエクスポート',
    '存档已导出（{m} 条记忆、{c} 条聊天记录）': 'セーブデータをエクスポートしました（記憶 {m} 件・チャット履歴 {c} 件）',
    '导入中…': 'インポート中…',
    '导入存档文件': 'セーブデータファイルをインポート',
    '分享刚导出的存档': 'エクスポートしたセーブデータを共有',
    '已导入「{name}」的存档（{m} 条记忆、{c} 条聊天记录）': '「{name}」のセーブデータをインポートしました（記憶 {m} 件・チャット履歴 {c} 件）',
    '作为新角色导入（保留当前角色不被覆盖）': '新しいキャラクターとしてインポート（現在のキャラクターを上書きしない）',

    // Phone standalone sync & connection controls
    '把电脑上「{name}」的人设、记忆和记录直接复制到手机本地，电脑关机后也能在手机单机继续聊。': 'PC 上の「{name}」の設定・記憶・履歴をスマホ本体に直接コピーします。PC の電源を切った後でもスマホ単体で続きを話せます。',
    '正在复制存档…': 'セーブデータをコピー中…',
    '一键保存到手机单机模式': 'スマホ単体モードへ保存',
    '已复制到手机单机模式（{m} 条记忆、{c} 条聊天记录）': 'スマホ単体モードにコピーしました（記憶 {m} 件・チャット履歴 {c} 件）',
    '立即切到手机单机': '今すぐスマホ単体に切り替え',
    '提示：局域网同步使用明文 HTTP，请仅在自己信任的家庭或个人 Wi-Fi 下开启，不要在公共网络使用。': '注意：LAN 同期は平文の HTTP を使用します。信頼できる自宅や個人の Wi-Fi 環境でのみ有効にし、公共ネットワークでは使用しないでください。',
    '切回手机单机模式': 'スマホ単体モードに戻す',
    '切换连接设置': '接続設定を切り替え',

    // Save validation & version compatibility errors
    '存档格式不对，请选择有效的 OpenFish 存档文件': 'セーブデータの形式が正しくありません。有効な OpenFish セーブデータファイルを選択してください',
    '存档中的同步标识格式无效': 'セーブデータ内の同期 ID の形式が正しくありません',
    '存档中的记忆数据格式无效': 'セーブデータ内の記憶データの形式が正しくありません',
    '存档中的聊天记录格式无效': 'セーブデータ内のチャット履歴の形式が正しくありません',
    '存档中的记忆数量超过上限（最多 {max} 条）': 'セーブデータ内の記憶件数が上限（最大 {max} 件）を超えています',
    '存档中的聊天记录数量超过上限（最多 {max} 条）': 'セーブデータ内のチャット履歴件数が上限（最大 {max} 件）を超えています',
    '存档文件过大，无法导入': 'セーブデータファイルが大きすぎるためインポートできません',
    '电脑版 OpenFish 版本过旧，请升级后再同步存档': 'PC 版 OpenFish のバージョンが古すぎます。アップデートしてからセーブデータを同期してください',
    '电脑端返回的存档格式不对，请先升级电脑版 OpenFish': 'PC から返されたセーブデータの形式が正しくありません。先に PC 版 OpenFish をアップデートしてください',

    // Room style & migrated companion room
    '房间已开启': 'ルームを有効にしました',
    '想给 TA 配一个房间？': 'ルームを用意しますか？',
    '大肥鱼房间': 'クジラルーム',
    '哈基米房间': 'ハキミルーム',
    '不显示房间': 'ルームなし',
    '房间形象': 'ルームスタイル',
    '给搬过来的她配一个房间形象，之后随时都能换': 'お引っ越しした子のルームスタイルを選べます（いつでも変更可能）',
    '可以随时为她开启或切换房间形象，不影响原有人设和记忆。': '設定や記憶を保ったまま、いつでもルームのオン・オフやスタイルを切り替えられます。',
  },
} satisfies AreaDict
