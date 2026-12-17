import { t } from '../i18n/index.ts'
import { readFileRef } from '../core/files.ts'
import type { App, Tool } from '../types.ts'
import { fail, fmtTime, str } from './util.ts'

export function miscTools(app: App): Tool[] {
  const viewImage: Tool = {
    name: 'view_image',
    description: '再看一眼之前存下的图片（聊天里发过的、读文件或网页时看到的），给图片 id。',
    parameters: { type: 'object', properties: { id: { type: 'string', description: '图片 id' } }, required: ['id'] },
    label: () => t('再看一眼图片'),
    async run(a) {
      const id = str(a.id).trim()
      const f = id ? readFileRef(app, id) : null
      if (!f) return fail(t('找不到图片 {id}。', { id }))
      if (!f.mime.startsWith('image/')) return fail(t('{id} 不是图片。', { id }))
      return { text: t('图片 {id}（{mime}，{kb}KB）', { id, mime: f.mime, kb: Math.round(f.bytes.length / 1024) }), images: [id], summary: t('看了图片') }
    },
  }

  const currentTime: Tool = {
    name: 'current_time',
    description: '看现在的准确时间、星期和时区。',
    parameters: { type: 'object', properties: {} },
    label: () => t('看了眼时间'),
    async run() {
      const now = new Date()
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
      const off = -now.getTimezoneOffset() / 60
      return { text: t('现在是 {time}:{sec}（{tz}，UTC{off}）', { time: fmtTime(now.getTime()), sec: String(now.getSeconds()).padStart(2, '0'), tz, off: (off >= 0 ? '+' : '') + off }), summary: fmtTime(now.getTime()) }
    },
  }

  return [viewImage, currentTime]
}
