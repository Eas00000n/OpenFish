// Shared Japanese words used across areas (buttons, units). Area-specific strings go to areas/<area>.ts.
import type { Dict } from './index.ts'

export default {
  '好': 'OK',
  '取消': 'キャンセル',
  '保存': '保存',
  '删除': '削除',
  '关闭': '閉じる',
  '重试': '再試行',
  '设置': '設定',
  '大肥鱼': 'ビッグファットフィッシュ',
  '加载中…': '読み込み中…',
  '出错了：{message}': 'エラーが発生しました：{message}',
} satisfies Dict
