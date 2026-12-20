// Dual-mode mobile bridge for OpenFish Android (Capacitor 7):
// - Mode 'standalone': 100% local on phone (localStorage + direct LLM calls via CapacitorHttp)
// - Mode 'lan': connects to PC OpenFish server over Wi-Fi using Bearer token & ?token= for SSE / files
import { useSyncExternalStore } from 'react'
import { addArea, type AreaDict } from '../../../src/i18n/index.ts'
import { t } from '../i18n.ts'
import {
  createStandaloneEventSource, findStandalonePetSlotForBackup, importStandaloneBackup,
  resolveStandaloneFileUrl, standaloneFetch,
} from './standalone.ts'

export type MobileMode = 'unset' | 'standalone' | 'lan'

export interface LanConfig {
  serverUrl: string
  token: string
  pairedAt?: number
  serverVersion?: string
}

export interface PingResult {
  ok: boolean
  serverUrl: string
  extractedPin?: string
  version?: string
  lanEnabled?: boolean
  error?: string
  hint?: string
}

const MOBILE_MODE_KEY = 'openfish:mobile_mode'
const LAN_CONFIG_KEY = 'openfish:lan_config'
const MOBILE_FORCE_KEY = 'openfish:mobile_force'

// Capture browser/Capacitor native fetch and EventSource BEFORE installing our /api/* router
const rawFetch: typeof fetch = globalThis.fetch.bind(globalThis)
const RawEventSource: typeof EventSource | undefined = typeof globalThis.EventSource !== 'undefined' ? globalThis.EventSource : undefined

// ---------- Mobile i18n Area (en / zh-TW / ja for all mobile-specific zh-CN keys) ----------
const MOBILE_I18N: AreaDict = {
  en: {
    '阶跃星辰（按量付费）': 'StepFun (Pay-as-you-go)',
    '阶跃开放平台按量 API Key': 'StepFun pay-as-you-go API key',
    '阶跃星辰（Step Plan 套餐）': 'StepFun (Step Plan)',
    'Step Plan 专属套餐 Key': 'Step Plan subscription API key',
    '还没有孵出来': 'Not hatched yet',
    '没有这条记忆': 'Memory not found',
    '没有这样东西': 'Item not found',
    '一晚要睡 3 到 16 个小时': 'Sleep duration must be between 3 and 16 hours',
    '手机独立模式不支持电脑窗口操作；切换到「连接电脑版」即可远程看她刷抖音、逛 B 站':
      'Standalone phone mode does not run a desktop browser window. Switch to "Connect to PC" to watch her browse Douyin or Bilibili.',
    '手机独立模式不支持电脑浏览器窗口；连上电脑版后就能让她去刷视频啦':
      'Desktop browser windows run on PC. Pair with your PC OpenFish to let her browse videos!',
    '当前是手机独立模式；想和电脑同步，请点「切换连接模式」连接电脑版 OpenFish':
      'Currently running standalone on this phone. Tap "Switch connection mode" to sync with OpenFish on your PC.',
    '还没有连接电脑上的 OpenFish，请先配对或切换到手机独立模式':
      'Not connected to PC OpenFish yet. Pair first or switch to standalone mode.',
    '地址格式不对，比如 192.168.1.5:5210': 'Invalid address format, e.g. 192.168.1.5:5210',
    '电脑上的 OpenFish 关着「允许手机连接」': '"Allow phone connection" is turned off on your PC OpenFish',
    '在电脑上打开 OpenFish → 设置 → 手机配对 → 打开「允许手机连接」':
      'On your PC, open OpenFish → Settings → Phone pairing → turn on "Allow phone connection".',
    '连不上这台电脑（{url}）': 'Cannot reach PC at {url}',
    '请确认：① 手机和电脑连着同一个 Wi-Fi（关掉访客网络隔离） ② 电脑上的 OpenFish 正在运行且开了「允许手机连接」 ③ 防火墙或 VPN（TUN 模式）没有拦住 5210 端口':
      'Check: 1) Phone and PC are on the same Wi-Fi (not isolated guest Wi-Fi)  2) OpenFish is running on PC with "Allow phone connection" enabled  3) Firewall or VPN (TUN mode) is not blocking port 5210',
    '请输入 6 位配对码': 'Enter the 6-digit pairing code',
    '在手机上养一条有自己小日子的鱼': 'Raise a pet fish with her own cozy daily life, right in your pocket',
    '选一种方式开始，以后随时可以在「设置」里切换': 'Choose how to start — you can switch anytime in Settings',
    '手机直接养鱼': 'Raise on Phone (Standalone)',
    '推荐 · 无需电脑': 'Recommended · No PC needed',
    '100% 在手机本地运行，填上 DeepSeek、阶跃星辰、Claude、OpenAI 等 API Key 就能孵鱼、聊天、喂零食、看天气换穿搭。':
      'Runs 100% locally on your phone. Add a DeepSeek, StepFun, Claude, or OpenAI API key to hatch, chat, feed snacks, and see weather outfits.',
    '无需电脑': 'No PC needed',
    '本地记忆': 'On-device memory',
    '房间互动 & 群聊': 'Room care & groups',
    '直接开始养鱼': 'Start on this phone',
    '继续手机独立养鱼': 'Continue standalone mode',
    '连接电脑版（局域网）': 'Connect to PC (Wi-Fi Sync)',
    'Wi-Fi 同步': 'Wi-Fi Sync',
    '连上同一个 Wi-Fi 下电脑正在运行的 OpenFish，和电脑、微信 / QQ / Telegram 共享同一条鱼和全部记忆。':
      'Sync over Wi-Fi with OpenFish running on your computer — share the exact same pets and memories across PC, WeChat, QQ, and Telegram.',
    '电脑地址（或直接粘贴扫码链接）': 'PC address (or paste QR pairing URL)',
    '比如 192.168.1.5:5210 或粘贴 #pair= 链接': 'e.g. 192.168.1.5:5210 or paste #pair= link',
    '测试连接': 'Test',
    '检测中…': 'Checking…',
    '已连上电脑 OpenFish': 'Reached PC OpenFish',
    '6 位配对码': '6-digit pairing code',
    '在电脑 OpenFish 打开「设置 → 手机配对」查看': 'Find it on your PC in OpenFish → Settings → Phone pairing',
    '配对并连接电脑': 'Pair & connect to PC',
    '正在配对…': 'Pairing…',
    '恢复上次的电脑连接（{url}）': 'Reconnect to paired PC ({url})',
    '返回': 'Back',
    '切换连接模式': 'Switch connection mode',
    '连接模式': 'Connection mode',
    '当前：手机独立养鱼（数据保存在本机）': 'Current: Standalone on phone (stored locally on device)',
    '当前：已连接电脑版（{url}）': 'Current: Synced with PC ({url})',
    '已识别配对码 {pin}，点下面按钮即可配对': 'Detected pairing code {pin} — tap below to pair',
    '人设内容不能是空的': 'Persona text cannot be empty',
    '切回手机单机模式': 'Switch to phone standalone mode',
    '切换连接设置': 'Connection settings',
    '当前角色还没有孵化，暂时无法导出存档': 'This companion has not hatched yet and cannot be exported',
    '存档格式不对，请选择有效的 OpenFish 存档文件': 'Invalid backup format — please select a valid OpenFish save file',
    '电脑版 OpenFish 版本过旧，请升级后再同步存档': 'Your PC OpenFish version is too old — please update it before syncing saves',
    '电脑端返回的存档格式不对，请先升级电脑版 OpenFish': 'Unexpected backup format from PC — please update your PC OpenFish',
  },
  'zh-TW': {
    '阶跃星辰（按量付费）': '階躍星辰（按量付費）',
    '阶跃开放平台按量 API Key': '階躍開放平台按量 API Key',
    '阶跃星辰（Step Plan 套餐）': '階躍星辰（Step Plan 方案）',
    'Step Plan 专属套餐 Key': 'Step Plan 專屬方案 Key',
    '还没有孵出来': '還沒有孵出來',
    '没有这条记忆': '沒有這條記憶',
    '没有这样东西': '沒有這樣東西',
    '一晚要睡 3 到 16 个小时': '一晚要睡 3 到 16 個小時',
    '手机独立模式不支持电脑窗口操作；切换到「连接电脑版」即可远程看她刷抖音、逛 B 站':
      '手機獨立模式不支援電腦視窗操作；切換到「連接電腦版」即可遠端看她滑抖音、逛 B 站',
    '手机独立模式不支持电脑浏览器窗口；连上电脑版后就能让她去刷视频啦':
      '手機獨立模式不支援電腦瀏覽器視窗；連上電腦版後就能讓她去逛影片啦',
    '当前是手机独立模式；想和电脑同步，请点「切换连接模式」连接电脑版 OpenFish':
      '目前是手機獨立模式；想和電腦同步，請點「切換連線模式」連接電腦版 OpenFish',
    '还没有连接电脑上的 OpenFish，请先配对或切换到手机独立模式':
      '還沒有連接電腦上的 OpenFish，請先配對或切換到手機獨立模式',
    '地址格式不对，比如 192.168.1.5:5210': '位址格式不對，例如 192.168.1.5:5210',
    '电脑上的 OpenFish 关着「允许手机连接」': '電腦上的 OpenFish 關著「允許手機連接」',
    '在电脑上打开 OpenFish → 设置 → 手机配对 → 打开「允许手机连接」':
      '在電腦上開啟 OpenFish → 設定 → 手機配對 → 開啟「允許手機連接」',
    '连不上这台电脑（{url}）': '連不上這台電腦（{url}）',
    '请确认：① 手机和电脑连着同一个 Wi-Fi（关掉访客网络隔离） ② 电脑上的 OpenFish 正在运行且开了「允许手机连接」 ③ 防火墙或 VPN（TUN 模式）没有拦住 5210 端口':
      '請確認：① 手機和電腦連著同一個 Wi-Fi（關閉訪客網路隔離） ② 電腦上的 OpenFish 正在執行且開啟了「允許手機連接」 ③ 防火牆或 VPN（TUN 模式）沒有擋住 5210 連接埠',
    '请输入 6 位配对码': '請輸入 6 位數配對碼',
    '在手机上养一条有自己小日子的鱼': '在手機上養一條有自己小日子的魚',
    '选一种方式开始，以后随时可以在「设置」里切换': '選一種方式開始，以後隨時可以在「設定」裡切換',
    '手机直接养鱼': '手機直接養魚',
    '推荐 · 无需电脑': '推薦 · 無需電腦',
    '100% 在手机本地运行，填上 DeepSeek、阶跃星辰、Claude、OpenAI 等 API Key 就能孵鱼、聊天、喂零食、看天气换穿搭。':
      '100% 在手機本機運作，填上 DeepSeek、階躍星辰、Claude、OpenAI 等 API Key 就能孵魚、聊天、餵零食、看天氣換穿搭。',
    '无需电脑': '無需電腦',
    '本地记忆': '本機記憶',
    '房间互动 & 群聊': '房間互動 & 群組',
    '直接开始养鱼': '直接開始養魚',
    '继续手机独立养鱼': '繼續手機獨立養魚',
    '连接电脑版（局域网）': '連接電腦版（區域網路）',
    'Wi-Fi 同步': 'Wi-Fi 同步',
    '连上同一个 Wi-Fi 下电脑正在运行的 OpenFish，和电脑、微信 / QQ / Telegram 共享同一条鱼和全部记忆。':
      '連上同一個 Wi-Fi 下電腦正在執行的 OpenFish，和電腦、微信 / QQ / Telegram 共享同一條魚和全部記憶。',
    '电脑地址（或直接粘贴扫码链接）': '電腦位址（或直接貼上掃碼連結）',
    '比如 192.168.1.5:5210 或粘贴 #pair= 链接': '例如 192.168.1.5:5210 或貼上 #pair= 連結',
    '测试连接': '測試連線',
    '检测中…': '檢測中…',
    '已连上电脑 OpenFish': '已連上電腦 OpenFish',
    '6 位配对码': '6 位數配對碼',
    '在电脑 OpenFish 打开「设置 → 手机配对」查看': '在電腦 OpenFish 開啟「設定 → 手機配對」查看',
    '配对并连接电脑': '配對並連接電腦',
    '正在配对…': '正在配對…',
    '恢复上次的电脑连接（{url}）': '恢復上次的電腦連線（{url}）',
    '返回': '返回',
    '切换连接模式': '切換連線模式',
    '连接模式': '連線模式',
    '当前：手机独立养鱼（数据保存在本机）': '目前：手機獨立養魚（資料儲存在本機）',
    '当前：已連接电脑版（{url}）': '目前：已連接電腦版（{url}）',
    '当前：已连接电脑版（{url}）': '目前：已連接電腦版（{url}）',
    '已识别配对码 {pin}，点下面按钮即可配对': '已識別配對碼 {pin}，點下方按鈕即可配對',
    '人设内容不能是空的': '人設內容不能是空的',
    '切回手机单机模式': '切回手機單機模式',
    '切换连接设置': '切換連線設定',
    '当前角色还没有孵化，暂时无法导出存档': '目前角色還沒有孵化，暫時無法匯出存檔',
    '存档格式不对，请选择有效的 OpenFish 存档文件': '存檔格式不對，請選擇有效的 OpenFish 存檔檔案',
    '电脑版 OpenFish 版本过旧，请升级后再同步存档': '電腦版 OpenFish 版本過舊，請升級後再同步存檔',
    '电脑端返回的存档格式不对，请先升级电脑版 OpenFish': '電腦端回傳的存檔格式不對，請先升級電腦版 OpenFish',
  },
  ja: {
    '阶跃星辰（按量付费）': 'StepFun（従量課金）',
    '阶跃开放平台按量 API Key': 'StepFun 従量課金 API キー',
    '阶跃星辰（Step Plan 套餐）': 'StepFun（Step Plan 定額）',
    'Step Plan 专属套餐 Key': 'Step Plan 専用 API キー',
    '还没有孵出来': 'まだ孵化していません',
    '没有这条记忆': 'この記憶は見つかりません',
    '没有这样东西': 'アイテムが見つかりません',
    '一晚要睡 3 到 16 个小时': '睡眠時間は 3〜16 時間の間で設定してください',
    '手机独立模式不支持电脑窗口操作；切换到「连接电脑版」即可远程看她刷抖音、逛 B 站':
      'スマホ単体モードでは専用ブラウザ操作は利用できません。「パソコン版と接続」に切り替えると遠隔で見守れます。',
    '手机独立模式不支持电脑浏览器窗口；连上电脑版后就能让她去刷视频啦':
      'パソコン用ブラウザ機能はパソコン版と同期すると使えます！',
    '当前是手机独立模式；想和电脑同步，请点「切换连接模式」连接电脑版 OpenFish':
      '現在はスマホ単体モードです。パソコンと同期するには「接続モードを切替」からパソコン版に接続してください。',
    '还没有连接电脑上的 OpenFish，请先配对或切换到手机独立模式':
      'パソコン版 OpenFish に未接続です。ペアリングするか、スマホ単体モードに切り替えてください。',
    '地址格式不对，比如 192.168.1.5:5210': 'アドレスの形式が正しくありません（例：192.168.1.5:5210）',
    '电脑上的 OpenFish 关着「允许手机连接」': 'パソコン側で「スマホ接続を許可」がオフになっています',
    '在电脑上打开 OpenFish → 设置 → 手机配对 → 打开「允许手机连接」':
      'パソコンの OpenFish → 設定 → スマホ連携 →「スマホ接続を許可」をオンにしてください。',
    '连不上这台电脑（{url}）': 'パソコン（{url}）に接続できません',
    '请确认：① 手机和电脑连着同一个 Wi-Fi（关掉访客网络隔离） ② 电脑上的 OpenFish 正在运行且开了「允许手机连接」 ③ 防火墙或 VPN（TUN 模式）没有拦住 5210 端口':
      '確認ポイント：① スマホとPCが同じWi-Fiに接続されているか ② PC版OpenFishが起動中でスマホ接続が許可されているか ③ ファイアウォールやVPN（TUNモード）がポート5210を遮断していないか',
    '请输入 6 位配对码': '6桁のペアリングコードを入力してください',
    '在手机上养一条有自己小日子的鱼': '自分だけの毎日を過ごすお魚を、スマホの中で育てよう',
    '选一种方式开始，以后随时可以在「设置」里切换': 'はじめ方を選んでください（「設定」からいつでも切り替えられます）',
    '手机直接养鱼': 'スマホ単体で育てる',
    '推荐 · 无需电脑': 'おすすめ・PC不要',
    '100% 在手机本地运行，填上 DeepSeek、阶跃星辰、Claude、OpenAI 等 API Key 就能孵鱼、聊天、喂零食、看天气换穿搭。':
      '100% スマホ内で動作。DeepSeek・StepFun・Claude・OpenAI などの API キーを入れるだけで、孵化・おしゃべり・おやつ・天気コーデが楽しめます。',
    '无需电脑': 'PC不要',
    '本地记忆': '端末内に記憶を保存',
    '房间互动 & 群聊': 'お部屋＆グループ対応',
    '直接开始养鱼': 'スマホですぐ始める',
    '继续手机独立养鱼': 'スマホ単体モードを続ける',
    '连接电脑版（局域网）': 'パソコン版と接続（Wi-Fi同期）',
    'Wi-Fi 同步': 'Wi-Fi 同期',
    '连上同一个 Wi-Fi 下电脑正在运行的 OpenFish，和电脑、微信 / QQ / Telegram 共享同一条鱼和全部记忆。':
      '同じ Wi-Fi で起動中のパソコン版 OpenFish と接続し、PC や WeChat / QQ / Telegram と同じお魚・すべての記憶をリアルタイム共有します。',
    '电脑地址（或直接粘贴扫码链接）': 'パソコンのアドレス（またはQRリンクを貼り付け）',
    '比如 192.168.1.5:5210 或粘贴 #pair= 链接': '例：192.168.1.5:5210 または #pair= リンク',
    '测试连接': '接続確認',
    '检测中…': '確認中…',
    '已连上电脑 OpenFish': 'パソコンの OpenFish を確認しました',
    '6 位配对码': '6桁のペアリングコード',
    '在电脑 OpenFish 打开「设置 → 手机配对」查看': 'パソコンの OpenFish「設定 → スマホ連携」に表示されています',
    '配对并连接电脑': 'ペアリングして接続',
    '正在配对…': 'ペアリング中…',
    '恢复上次的电脑连接（{url}）': '前回のパソコン接続に復帰（{url}）',
    '返回': '戻る',
    '切换连接模式': '接続モードを切替',
    '连接模式': '接続モード',
    '当前：手机独立养鱼（数据保存在本机）': '現在：スマホ単体モード（データはこの端末に保存）',
    '当前：已连接电脑版（{url}）': '現在：パソコン版と同期中（{url}）',
    '已识别配对码 {pin}，点下面按钮即可配对': 'コード {pin} を読み取りました。下のボタンでペアリングできます',
    '人设内容不能是空的': 'キャラクター設定を入力してください',
    '切回手机单机模式': 'スマホ単体モードに切替',
    '切换连接设置': '接続設定を切替',
    '当前角色还没有孵化，暂时无法导出存档': 'このパートナーはまだ孵化していないため、セーブデータを書き出せません',
    '存档格式不对，请选择有效的 OpenFish 存档文件': 'セーブデータの形式が正しくありません。有効な OpenFish のバックアップファイルを選んでください',
    '电脑版 OpenFish 版本过旧，请升级后再同步存档': 'パソコン版 OpenFish のバージョンが古いため、アップデートしてから同期してください',
    '电脑端返回的存档格式不对，请先升级电脑版 OpenFish': 'パソコン側から無効なセーブデータが返されました。パソコン版 OpenFish をアップデートしてください',
  },
}
addArea('mobile', MOBILE_I18N)

// ---------- Platform & Mode State ----------
function safeGet(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function safeSet(key: string, val: string | null): void {
  try {
    if (val === null) localStorage.removeItem(key)
    else localStorage.setItem(key, val)
  } catch { /* ignore private mode */ }
}

export function isNativeCapacitor(): boolean {
  if (typeof window === 'undefined') return false
  const cap = (window as any).Capacitor
  if (!cap) return false
  if (typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) return true
  const plat = typeof cap.getPlatform === 'function' ? cap.getPlatform() : cap.platform
  return plat === 'android' || plat === 'ios'
}

export function isMobileApp(): boolean {
  if (typeof window === 'undefined') return false
  if (isNativeCapacitor()) return true
  if (document.documentElement.dataset.shell === 'mobile') return true
  if (/[?&]mobile=1\b/.test(location.search)) return true
  return safeGet(MOBILE_FORCE_KEY) === '1'
}

const modeListeners = new Set<(mode: MobileMode) => void>()
let switcherOpen = false
const switcherListeners = new Set<() => void>()

export function getMobileMode(): MobileMode {
  const raw = safeGet(MOBILE_MODE_KEY)
  return raw === 'standalone' || raw === 'lan' ? raw : 'unset'
}

export function setMobileMode(mode: MobileMode): void {
  safeSet(MOBILE_MODE_KEY, mode === 'unset' ? null : mode)
  switcherOpen = false
  for (const fn of modeListeners) fn(mode)
  for (const fn of switcherListeners) fn()
}

export function onMobileModeChange(fn: (mode: MobileMode) => void): () => void {
  modeListeners.add(fn)
  return () => { modeListeners.delete(fn) }
}

const subscribeMode = (fn: () => void) => onMobileModeChange(() => fn())
export function useMobileMode(): MobileMode {
  return useSyncExternalStore(subscribeMode, getMobileMode)
}

export function openModeSwitcher(): void {
  switcherOpen = true
  for (const fn of switcherListeners) fn()
}
export function closeModeSwitcher(): void {
  if (!switcherOpen) return
  switcherOpen = false
  for (const fn of switcherListeners) fn()
}
export function isModeSwitcherOpen(): boolean { return switcherOpen }
const subscribeSwitcher = (fn: () => void) => { switcherListeners.add(fn); return () => { switcherListeners.delete(fn) } }
export function useModeSwitcherOpen(): boolean {
  return useSyncExternalStore(subscribeSwitcher, isModeSwitcherOpen)
}

export function getLanConfig(): LanConfig | null {
  try {
    const raw = safeGet(LAN_CONFIG_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.serverUrl === 'string' && parsed.serverUrl) {
      return {
        serverUrl: parsed.serverUrl.replace(/\/+$/, ''),
        token: typeof parsed.token === 'string' ? parsed.token : '',
        ...(typeof parsed.pairedAt === 'number' ? { pairedAt: parsed.pairedAt } : {}),
        ...(typeof parsed.serverVersion === 'string' ? { serverVersion: parsed.serverVersion } : {}),
      }
    }
  } catch { /* ignore */ }
  return null
}

export function setLanConfig(cfg: LanConfig | null): void {
  if (!cfg) {
    safeSet(LAN_CONFIG_KEY, null)
  } else {
    safeSet(LAN_CONFIG_KEY, JSON.stringify({ ...cfg, serverUrl: cfg.serverUrl.replace(/\/+$/, '') }))
  }
  for (const fn of modeListeners) fn(getMobileMode())
}

export function apiBase(): string {
  if (!isMobileApp() || getMobileMode() !== 'lan') return ''
  return getLanConfig()?.serverUrl ?? ''
}

// ---------- Native Android Local Notifications (@capacitor/local-notifications) ----------
const NOTIFY_CHANNEL_ID = 'openfish_messages'
let notifyChannelReady = false

function getLocalNotificationsPlugin(): any {
  if (typeof window === 'undefined') return null
  return (window as any).Capacitor?.Plugins?.LocalNotifications ?? null
}

export function isMobileNotifySupported(): boolean {
  return isMobileApp() && !!getLocalNotificationsPlugin()
}

async function ensureNotifyChannel(plugin: any): Promise<void> {
  if (notifyChannelReady) return
  try {
    if (typeof plugin?.createChannel === 'function') {
      await plugin.createChannel({
        id: NOTIFY_CHANNEL_ID,
        name: 'OpenFish Messages',
        importance: 4,
        vibration: true,
        sound: 'default',
      })
    }
    notifyChannelReady = true
  } catch {
    notifyChannelReady = true
  }
}

export async function initMobileNotifications(): Promise<void> {
  if (!isMobileNotifySupported()) return
  const plugin = getLocalNotificationsPlugin()
  if (!plugin) return
  await ensureNotifyChannel(plugin)
  try {
    await plugin.checkPermissions?.()
  } catch { /* ignore */ }
}

export async function requestMobileNotifyPermission(): Promise<boolean> {
  if (!isMobileNotifySupported()) return false
  const plugin = getLocalNotificationsPlugin()
  if (!plugin) return false
  try {
    const cur = await plugin.checkPermissions?.()
    if (cur?.display === 'granted') return true
    const req = await plugin.requestPermissions?.()
    return req?.display === 'granted'
  } catch {
    return false
  }
}

export async function sendMobileNotification(
  title: string,
  body: string,
  opts?: { id?: number; tag?: string },
): Promise<boolean> {
  if (!isMobileNotifySupported()) return false
  const plugin = getLocalNotificationsPlugin()
  if (!plugin?.schedule) return false
  try {
    await ensureNotifyChannel(plugin)
    const granted = await requestMobileNotifyPermission()
    if (!granted) return false
    const rawId = typeof opts?.id === 'number' && Number.isFinite(opts.id)
      ? Math.floor(opts.id)
      : Math.floor(Date.now() % 2000000000)
    const id = rawId > 0 ? rawId : 1
    await plugin.schedule({
      notifications: [{
        id,
        title: title || 'OpenFish',
        body: (body || '').slice(0, 220),
        channelId: NOTIFY_CHANNEL_ID,
        schedule: { at: new Date(Date.now() + 250) },
        smallIcon: 'ic_launcher',
        autoCancel: true,
        ...(opts?.tag ? { extra: { tag: opts.tag } } : {}),
      }],
    })
    return true
  } catch {
    return false
  }
}

// ---------- CORS-Free External HTTP Fetcher (CapacitorHttp + AbortController) ----------
export async function externalFetch(url: string, init?: RequestInit, timeoutMs = 45_000): Promise<Response> {
  const ctl = new AbortController()
  const extSig = init?.signal
  if (extSig?.aborted) throw new DOMException('Aborted', 'AbortError')
  const onExtAbort = () => ctl.abort()
  extSig?.addEventListener('abort', onExtAbort, { once: true })
  const timer = setTimeout(() => ctl.abort('timeout'), timeoutMs)

  try {
    try {
      return await rawFetch(url, { ...init, signal: ctl.signal })
    } catch (err) {
      if (ctl.signal.aborted) throw err
      // Fallback directly to CapacitorHttp.request if rawFetch hit WebView CORS
      const capHttp = (globalThis as any).Capacitor?.Plugins?.CapacitorHttp
      if (capHttp?.request && !(init?.body instanceof Blob)) {
        const headersObj: Record<string, string> = {}
        if (init?.headers) new Headers(init.headers).forEach((v, k) => { headersObj[k] = v })
        let data: unknown = undefined
        if (typeof init?.body === 'string' && init.body.length) {
          try { data = JSON.parse(init.body) } catch { data = init.body }
        }
        const r = await capHttp.request({
          url,
          method: (init?.method ?? 'GET').toUpperCase(),
          headers: headersObj,
          ...(data !== undefined ? { data } : {}),
          connectTimeout: Math.min(timeoutMs, 15_000),
          readTimeout: timeoutMs,
          responseType: 'text',
        })
        const bodyText = typeof r.data === 'string' ? r.data : JSON.stringify(r.data ?? null)
        return new Response(bodyText, {
          status: Number(r.status) || 200,
          headers: r.headers && typeof r.headers === 'object' ? r.headers : { 'content-type': 'application/json' },
        })
      }
      throw err
    }
  } finally {
    clearTimeout(timer)
    extSig?.removeEventListener('abort', onExtAbort)
  }
}

// ---------- LAN URL Normalization, Ping & Pairing ----------
export function parseServerInput(raw: string): { serverUrl: string; pin?: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { serverUrl: '' }

  let extractedPin: string | undefined
  const pinMatch = trimmed.match(/[#?&]pair=(\d{4,8})\b/i)
  if (pinMatch) extractedPin = pinMatch[1]

  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  try {
    const u = new URL(withProto)
    if (!u.hostname) return { serverUrl: '', pin: extractedPin }
    if (!u.port && u.protocol === 'http:' && (/^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname) || u.hostname === 'localhost' || u.hostname.endsWith('.local') || !u.hostname.includes('.'))) {
      u.port = '5210'
    }
    const serverUrl = `${u.protocol}//${u.host}`
    return { serverUrl, ...(extractedPin ? { pin: extractedPin } : {}) }
  } catch {
    return { serverUrl: '', ...(extractedPin ? { pin: extractedPin } : {}) }
  }
}

export async function pingLanServer(rawInput: string): Promise<PingResult> {
  const { serverUrl, pin: extractedPin } = parseServerInput(rawInput)
  if (!serverUrl) {
    return { ok: false, serverUrl: '', extractedPin, error: t('地址格式不对，比如 192.168.1.5:5210') }
  }
  try {
    const res = await externalFetch(`${serverUrl}/api/ping`, { method: 'GET', headers: { accept: 'application/json' } }, 5_000)
    const text = await res.text()
    let data: any = null
    try { data = text ? JSON.parse(text) : null } catch { /* ignore */ }

    if (res.ok && data?.ok) {
      if (data.lan === false) {
        return {
          ok: false,
          serverUrl,
          extractedPin,
          lanEnabled: false,
          version: typeof data.version === 'string' ? data.version : undefined,
          error: t('电脑上的 OpenFish 关着「允许手机连接」'),
          hint: t('在电脑上打开 OpenFish → 设置 → 手机配对 → 打开「允许手机连接」'),
        }
      }
      return {
        ok: true,
        serverUrl,
        extractedPin,
        lanEnabled: true,
        version: typeof data.version === 'string' ? data.version : undefined,
      }
    }

    // Older OpenFish server without /api/ping returns 401 { needPair: true } or 404 JSON — confirms HTTP server is reachable!
    if ((res.status === 401 || res.status === 404) && data && typeof data.error === 'string') {
      return { ok: true, serverUrl, extractedPin, lanEnabled: true }
    }
    if (res.status === 403) {
      return {
        ok: false,
        serverUrl,
        extractedPin,
        lanEnabled: false,
        error: data?.error || t('电脑上的 OpenFish 关着「允许手机连接」'),
        hint: t('在电脑上打开 OpenFish → 设置 → 手机配对 → 打开「允许手机连接」'),
      }
    }
    return {
      ok: false,
      serverUrl,
      extractedPin,
      error: data?.error || t('连不上这台电脑（{url}）', { url: serverUrl }),
    }
  } catch {
    return {
      ok: false,
      serverUrl,
      extractedPin,
      error: t('连不上这台电脑（{url}）', { url: serverUrl }),
      hint: t('请确认：① 手机和电脑连着同一个 Wi-Fi（关掉访客网络隔离） ② 电脑上的 OpenFish 正在运行且开了「允许手机连接」 ③ 防火墙或 VPN（TUN 模式）没有拦住 5210 端口'),
    }
  }
}

export async function pairLanServer(rawInput: string, pin: string): Promise<LanConfig> {
  const { serverUrl, pin: urlPin } = parseServerInput(rawInput)
  if (!serverUrl) throw new Error(t('地址格式不对，比如 192.168.1.5:5210'))
  const code = (pin || urlPin || '').trim()
  if (code.length < 4) throw new Error(t('请输入 6 位配对码'))

  const res = await externalFetch(
    `${serverUrl}/api/pair`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ pin: code }),
    },
    10_000,
  )
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { /* ignore */ }
  if (!res.ok) {
    throw new Error(data?.error || t('出错了（{status}）', { status: res.status }))
  }

  let token = typeof data?.token === 'string' ? data.token : ''
  if (!token) {
    const cookie = res.headers.get('set-cookie') || ''
    const m = cookie.match(/of_pair=([^;\s]+)/)
    if (m) token = decodeURIComponent(m[1])
  }

  const cfg: LanConfig = {
    serverUrl,
    token,
    pairedAt: Date.now(),
    ...(typeof data?.version === 'string' ? { serverVersion: data.version } : {}),
  }
  setLanConfig(cfg)
  setMobileMode('lan')
  return cfg
}

// ---------- Asset & Relative URL Resolution ----------
function withTokenQuery(url: string, token: string): string {
  if (!token || /[?&]token=/.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
}

export function resolveAssetUrl(url: string | undefined | null): string {
  if (!url) return ''
  if (/^(data:|blob:|https?:\/\/)/i.test(url)) return url
  // Keep bundled /art/... assets fast from local APK WebViewAssetLoader
  if (url.startsWith('/art/')) return url
  if (!isMobileApp()) return url

  const mode = getMobileMode()
  if (mode === 'standalone') {
    return resolveStandaloneFileUrl(url)
  }
  if (mode === 'lan') {
    const lan = getLanConfig()
    if (!lan?.serverUrl) return url
    if (url.startsWith('/files/') || url.startsWith('/api/activity/frame')) {
      return withTokenQuery(`${lan.serverUrl}${url}`, lan.token)
    }
    if (url.startsWith('/')) return `${lan.serverUrl}${url}`
  }
  return url
}

function rewriteLanJsonAssets(value: unknown, lan: LanConfig): unknown {
  if (typeof value === 'string') {
    if (value.startsWith('/files/') || value.startsWith('/api/activity/frame')) {
      return withTokenQuery(`${lan.serverUrl}${value}`, lan.token)
    }
    return value
  }
  if (Array.isArray(value)) return value.map(item => rewriteLanJsonAssets(item, lan))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = rewriteLanJsonAssets(v, lan)
    return out
  }
  return value
}

// ---------- Dual-Mode Fetch & EventSource ----------
function extractPath(input: RequestInfo | URL): string | null {
  const str = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (str.startsWith('/')) return str
  if (typeof location !== 'undefined' && str.startsWith(location.origin + '/')) {
    return str.slice(location.origin.length)
  }
  return null
}

export async function mobileFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!isMobileApp()) return rawFetch(input, init)

  const relPath = extractPath(input)
  if (!relPath || relPath.startsWith('/art/')) {
    return rawFetch(input, init)
  }
  if (!relPath.startsWith('/api/') && !relPath.startsWith('/files/')) {
    return rawFetch(input, init)
  }

  const reqInit: RequestInit | undefined = input instanceof Request
    ? {
        method: init?.method ?? input.method,
        headers: init?.headers ?? input.headers,
        body: init?.body ?? (input.method !== 'GET' && input.method !== 'HEAD' ? await input.clone().blob() : undefined),
        signal: init?.signal ?? input.signal,
      }
    : init

  const mode = getMobileMode()
  if (mode === 'standalone') {
    return standaloneFetch(relPath, reqInit)
  }

  if (mode === 'lan') {
    const lan = getLanConfig()
    if (!lan?.serverUrl) {
      return new Response(
        JSON.stringify({ error: t('还没有连接电脑上的 OpenFish，请先配对或切换到手机独立模式'), needPair: true }),
        { status: 401, headers: { 'content-type': 'application/json; charset=utf-8' } },
      )
    }
    const headers = new Headers(reqInit?.headers)
    if (lan.token && !headers.has('authorization')) {
      headers.set('Authorization', `Bearer ${lan.token}`)
    }
    const targetUrl = relPath.startsWith('/files/')
      ? withTokenQuery(`${lan.serverUrl}${relPath}`, lan.token)
      : `${lan.serverUrl}${relPath}`

    const res = await externalFetch(targetUrl, { ...reqInit, credentials: 'omit', headers })
    const ct = res.headers.get('content-type') || ''
    if (res.ok && ct.includes('application/json') && relPath.startsWith('/api/')) {
      const txt = await res.text()
      try {
        const parsed = JSON.parse(txt)
        const rewritten = rewriteLanJsonAssets(parsed, lan)
        return new Response(JSON.stringify(rewritten), { status: res.status, headers: res.headers })
      } catch {
        return new Response(txt, { status: res.status, headers: res.headers })
      }
    }
    return res
  }

  // Mode 'unset': App.tsx shows ConnectScreen before booting; return calm 401 if boot() fires early
  return new Response(
    JSON.stringify({ error: t('选一种方式开始，以后随时可以在「设置」里切换'), needMode: true }),
    { status: 401, headers: { 'content-type': 'application/json; charset=utf-8' } },
  )
}

export async function pullLanBackupToStandalone(
  petId?: string,
): Promise<{ name: string; importedMemories: number; importedMessages: number }> {
  const lan = getLanConfig()
  if (getMobileMode() !== 'lan' || !lan?.serverUrl) {
    throw new Error(t('还没有连接电脑上的 OpenFish，请先配对或切换到手机独立模式'))
  }
  const path = petId && petId !== 'main' ? `/api/backup?pet=${encodeURIComponent(petId)}` : '/api/backup'
  const res = await mobileFetch(path, { method: 'GET', headers: { accept: 'application/json' } })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch { /* invalid JSON */ }
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error(t('电脑版 OpenFish 版本过旧，请升级后再同步存档'))
    }
    throw new Error(data?.error || t('出错了（{status}）', { status: res.status }))
  }
  if (
    !data
    || typeof data !== 'object'
    || data.format !== 'openfish-save-v1'
    || typeof data.pet?.profile?.name !== 'string'
    || !data.pet.profile.name.trim()
    || typeof data.pet?.persona !== 'string'
  ) {
    throw new Error(t('电脑端返回的存档格式不对，请先升级电脑版 OpenFish'))
  }
  const slot = findStandalonePetSlotForBackup(data.pet.profile.name)
  const imported = await importStandaloneBackup(data, slot)
  return {
    name: imported.profile.name,
    importedMemories: imported.importedMemories,
    importedMessages: imported.importedMessages,
  }
}

export function createMobileEventSource(path = '/api/events'): EventSource {
  if (!isMobileApp()) {
    if (!RawEventSource) throw new Error('EventSource unavailable')
    return new RawEventSource(path, { withCredentials: true })
  }

  const mode = getMobileMode()
  if (mode === 'standalone') {
    return createStandaloneEventSource()
  }

  if (mode === 'lan') {
    const lan = getLanConfig()
    if (!lan?.serverUrl || !RawEventSource) return createStandaloneEventSource()
    const url = withTokenQuery(`${lan.serverUrl}${path}`, lan.token)
    const es = new RawEventSource(url)
    // Wrap onmessage so /files/... image & frame URLs in live SSE events resolve against the LAN server
    let userOnMessage: ((this: EventSource, ev: MessageEvent) => any) | null = null
    es.addEventListener('message', (ev: MessageEvent) => {
      if (!userOnMessage) return
      let payloadData = ev.data
      if (typeof payloadData === 'string' && (payloadData.includes('"/files/') || payloadData.includes('"/api/activity/frame'))) {
        try {
          payloadData = JSON.stringify(rewriteLanJsonAssets(JSON.parse(payloadData), lan))
        } catch { /* keep raw */ }
      }
      userOnMessage.call(es, new MessageEvent('message', { data: payloadData }))
    })
    Object.defineProperty(es, 'onmessage', {
      configurable: true,
      get: () => userOnMessage,
      set: (fn) => { userOnMessage = typeof fn === 'function' ? fn : null },
    })
    return es
  }

  return createStandaloneEventSource()
}

// ---------- Global Bridge Installer (covers api-r4.ts, api-channels.ts, Settings.tsx, Stats.tsx, store.ts) ----------
let installed = false

export function installMobileBridge(): void {
  if (installed || typeof window === 'undefined') return
  installed = true

  if (isMobileApp()) {
    document.documentElement.dataset.shell = 'mobile'
  }

  // Intercept relative /api/* and /files/* calls made directly via window.fetch in modules outside api.ts
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!isMobileApp()) return rawFetch(input, init)
    const rel = extractPath(input)
    if (rel && (rel.startsWith('/api/') || rel.startsWith('/files/'))) {
      return mobileFetch(input, init)
    }
    return rawFetch(input, init)
  }) as typeof fetch

  // Intercept new EventSource('/api/events') so store.ts works out-of-the-box even before explicit wiring
  if (RawEventSource) {
    const MobileEventSourceProxy = function (this: unknown, url: string | URL, eventSourceInitDict?: EventSourceInit): EventSource {
      const str = String(url)
      if (isMobileApp() && (str.startsWith('/api/events') || (typeof location !== 'undefined' && str.startsWith(location.origin + '/api/events')))) {
        const rel = str.startsWith('/') ? str : str.slice(location.origin.length)
        return createMobileEventSource(rel)
      }
      return new RawEventSource(url, eventSourceInitDict)
    } as unknown as typeof EventSource
    Object.assign(MobileEventSourceProxy, { CONNECTING: 0, OPEN: 1, CLOSED: 2 })
    globalThis.EventSource = MobileEventSourceProxy
  }

  // Native Android polish: hardware back gesture & theme-aware status bar
  if (isNativeCapacitor()) {
    const plugins = (window as any).Capacitor?.Plugins
    plugins?.App?.addListener?.('backButton', ({ canGoBack }: { canGoBack?: boolean }) => {
      if (switcherOpen) {
        closeModeSwitcher()
        return
      }
      const dialog = document.querySelector('.tut-veil, .dialog-veil, .viewer, .hatch-layer, .room-sheet')
      if (dialog) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        return
      }
      if (canGoBack || window.history.length > 1) {
        window.history.back()
      } else {
        plugins?.App?.minimizeApp?.()
      }
    })

    const syncStatusBar = () => {
      const theme = document.documentElement.getAttribute('data-theme') || 'light'
      const bg = theme === 'navy' ? '#071330' : theme === 'dark' ? '#171717' : '#ffffff'
      const style = theme === 'light' ? 'LIGHT' : 'DARK' // Capacitor StatusBar Style.Light = dark icons on light bg
      plugins?.StatusBar?.setBackgroundColor?.({ color: bg }).catch?.(() => {})
      plugins?.StatusBar?.setStyle?.({ style }).catch?.(() => {})
    }
    syncStatusBar()
    new MutationObserver(syncStatusBar).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })

    void initMobileNotifications()
  }
}

installMobileBridge()
