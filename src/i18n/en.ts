// Shared words used across areas (buttons, units). Area-specific strings go to areas/<area>.ts.
import type { Dict } from './index.ts'

export default {
  '好': 'OK',
  '取消': 'Cancel',
  '保存': 'Save',
  '删除': 'Delete',
  '关闭': 'Close',
  '重试': 'Retry',
  '设置': 'Settings',
  '大肥鱼': 'Big Fat Fish',
  '加载中…': 'Loading…',
  '出错了：{message}': 'Something went wrong: {message}',
} satisfies Dict
