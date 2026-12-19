// Area "computer", owned by the i18n builder: the real screen drivers (macOS helper, Windows PowerShell).
import type { AreaDict } from '../index.ts'

export default {
  en: {
    '缺少屏幕助手程序 openfish-screen': 'The screen helper openfish-screen is missing',
    '按了 Esc，她停下了': 'Esc pressed, she stopped',
    '你动了鼠标，她停下了': 'You moved the mouse, she stopped',
    '助手程序退出了': 'the helper quit',
    '助手程序没回应': 'The helper isn\'t responding',
    '操作失败': 'Action failed',
    '还没有截过图': 'No screenshot taken yet',
    '缺少屏幕助手程序（openfish-screen）。桌面版安装包里应该自带；开发时先运行 bash src/computer/build-helper.sh':
      'The screen helper (openfish-screen) is missing. The desktop installer should include it; in development run bash src/computer/build-helper.sh first',
    '屏幕助手程序打不开：{e}': 'Can\'t start the screen helper: {e}',
    '有好几块屏幕时只用主屏幕': 'With several displays she only uses the main one',
    '电脑屏幕': 'Computer screen',
    '不认识的按键 {k}': 'Unknown key {k}',
    '不是 Windows': 'Not Windows',
    'Windows 上的屏幕操作还没在真机上测过': 'Screen control on Windows hasn\'t been tested on a real machine yet',
    'PowerShell 用不了：{e}': 'PowerShell isn\'t working: {e}',
    '要允许 OpenFish 控制鼠标键盘：打开「系统设置 → 隐私与安全性 → 辅助功能」，把 OpenFish 的开关打开（列表里没有就点 + 加进去），然后重新打开 OpenFish。':
      'To let OpenFish control the mouse and keyboard, open System Settings → Privacy & Security → Accessibility, turn on OpenFish (if it isn\'t listed, add it with +), then reopen OpenFish.',
    '要允许 OpenFish 看屏幕：打开「系统设置 → 隐私与安全性 → 录屏与系统录音」（旧版 macOS 叫「屏幕录制」），把 OpenFish 的开关打开，然后重新打开 OpenFish。':
      'To let OpenFish see the screen, open System Settings → Privacy & Security → Screen & System Audio Recording ("Screen Recording" on older macOS), turn on OpenFish, then reopen OpenFish.',
  },
  'zh-TW': {
    '缺少屏幕助手程序 openfish-screen': '缺少螢幕小幫手程式 openfish-screen',
    '按了 Esc，她停下了': '按了 Esc，她停下來了',
    '你动了鼠标，她停下了': '你動了滑鼠，她停下來了',
    '助手程序退出了': '小幫手程式結束了',
    '助手程序没回应': '小幫手程式沒有回應',
    '操作失败': '操作失敗',
    '还没有截过图': '還沒有截過圖',
    '缺少屏幕助手程序（openfish-screen）。桌面版安装包里应该自带；开发时先运行 bash src/computer/build-helper.sh':
      '缺少螢幕小幫手程式（openfish-screen）。桌面版安裝檔裡應該有附；開發時先執行 bash src/computer/build-helper.sh',
    '屏幕助手程序打不开：{e}': '螢幕小幫手程式打不開：{e}',
    '有好几块屏幕时只用主屏幕': '有好幾個螢幕時只用主螢幕',
    '电脑屏幕': '電腦螢幕',
    '不认识的按键 {k}': '不認得的按鍵 {k}',
    '不是 Windows': '不是 Windows',
    'Windows 上的屏幕操作还没在真机上测过': 'Windows 上的螢幕操作還沒在實機上測過',
    'PowerShell 用不了：{e}': 'PowerShell 不能用：{e}',
    '要允许 OpenFish 控制鼠标键盘：打开「系统设置 → 隐私与安全性 → 辅助功能」，把 OpenFish 的开关打开（列表里没有就点 + 加进去），然后重新打开 OpenFish。':
      '要允許 OpenFish 控制滑鼠鍵盤：打開「系統設定 → 隱私權與安全性 → 輔助使用」，把 OpenFish 的開關打開（清單裡沒有就按 + 加進去），然後重新打開 OpenFish。',
    '要允许 OpenFish 看屏幕：打开「系统设置 → 隐私与安全性 → 录屏与系统录音」（旧版 macOS 叫「屏幕录制」），把 OpenFish 的开关打开，然后重新打开 OpenFish。':
      '要允許 OpenFish 看螢幕：打開「系統設定 → 隱私權與安全性 → 螢幕與系統錄音」（舊版 macOS 叫「螢幕錄製」），把 OpenFish 的開關打開，然後重新打開 OpenFish。',
  },
  ja: {
    '缺少屏幕助手程序 openfish-screen': '画面ヘルパー openfish-screen が見つかりません',
    '按了 Esc，她停下了': 'Esc キーが押されたため停止しました',
    '你动了鼠标，她停下了': 'マウスが動かされたため停止しました',
    '助手程序退出了': 'ヘルパーが終了しました',
    '助手程序没回应': 'ヘルパーが応答しません',
    '操作失败': '操作に失敗しました',
    '还没有截过图': 'まだスクリーンショットがありません',
    '缺少屏幕助手程序（openfish-screen）。桌面版安装包里应该自带；开发时先运行 bash src/computer/build-helper.sh':
      '画面ヘルパー（openfish-screen）が見つかりません。デスクトップ版のインストーラーに含まれているはずです。開発時は先に bash src/computer/build-helper.sh を実行してください',
    '屏幕助手程序打不开：{e}': '画面ヘルパーを起動できません：{e}',
    '有好几块屏幕时只用主屏幕': '複数のディスプレイがある場合はメインディスプレイのみ使用します',
    '电脑屏幕': 'コンピュータ画面',
    '不认识的按键 {k}': '不明なキー {k}',
    '不是 Windows': 'Windows ではありません',
    'Windows 上的屏幕操作还没在真机上测过': 'Windows での画面操作は実機ではまだテストされていません',
    'PowerShell 用不了：{e}': 'PowerShell を使用できません：{e}',
    '要允许 OpenFish 控制鼠标键盘：打开「系统设置 → 隐私与安全性 → 辅助功能」，把 OpenFish 的开关打开（列表里没有就点 + 加进去），然后重新打开 OpenFish。':
      'OpenFish にマウスとキーボードの操作を許可するには、「システム設定 → プライバシーとセキュリティ → アクセシビリティ」を開き、OpenFish をオンにしてください（一覧にない場合は + で追加）。その後、OpenFish を開き直してください。',
    '要允许 OpenFish 看屏幕：打开「系统设置 → 隐私与安全性 → 录屏与系统录音」（旧版 macOS 叫「屏幕录制」），把 OpenFish 的开关打开，然后重新打开 OpenFish。':
      'OpenFish に画面の表示を許可するには、「システム設定 → プライバシーとセキュリティ → 画面収録とシステムオーディオ録音」（旧 macOS では「画面収録」）を開き、OpenFish をオンにしてから開き直してください。',
  },
} satisfies AreaDict
