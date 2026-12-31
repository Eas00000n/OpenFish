import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { t, tFor, setLang, getLang, resolveLang, fmtDate, fmtAgo, fmtCompact, fmtDuration, onLangChange, fill } from '../../src/i18n/index.ts'

test('the embedding opt-in discloses automatic sharing of chat messages in every UI language', () => {
  const ui = readFileSync(new URL('../../web/src/ui/ModelSetup.tsx', import.meta.url), 'utf8')
  const notice = ui.match(/t\('([^']*\/embeddings[^']*)'\)/)?.[1]
  assert.ok(notice)
  assert.match(notice, /所有鱼.*情景摘要.*聊天消息.*服务商/)
  assert.match(tFor('zh-TW', notice), /所有魚.*情境摘要.*聊天訊息.*服務商/)
  assert.match(tFor('en', notice), /conversation summaries.*chat messages/i)
  assert.match(tFor('ja', notice), /会話の要約.*チャットメッセージ/)
})

test('t follows setLang, tFor ignores it, missing keys fall back to the source', () => {
  setLang('en'); assert.equal(t('设置'), 'Settings'); assert.equal(getLang(), 'en')
  setLang('zh-TW'); assert.equal(t('设置'), '設定')
  assert.equal(tFor('en', '出错了：{message}', { message: 'x' }), 'Something went wrong: x')
  assert.equal(t('没有这条翻译 {a}', { a: 1 }), '没有这条翻译 1')
  setLang('zh-CN'); assert.equal(t('设置'), '设置')
  assert.equal(fill('{a}{b}', { a: 1 }), '1{b}')
})

test('system language mapping and change listener', () => {
  assert.equal(resolveLang('zh-Hant-TW'), 'zh-TW'); assert.equal(resolveLang('zh-HK'), 'zh-TW')
  assert.equal(resolveLang('zh-Hans-CN'), 'zh-CN'); assert.equal(resolveLang('zh'), 'zh-CN')
  assert.equal(resolveLang('de-DE'), 'en'); assert.equal(resolveLang('en_GB'), 'en')
  let got = ''; const off = onLangChange(l => { got = l })
  setLang('en'); assert.equal(got, 'en'); off(); setLang('zh-CN'); assert.equal(got, 'en')
})

test('plural entries pick by n', async () => {
  const { dict } = await import('../../src/i18n/index.ts')
  dict('en')['{n} 条新消息'] = { one: '{n} new message', other: '{n} new messages' }
  assert.equal(tFor('en', '{n} 条新消息', { n: 1 }), '1 new message')
  assert.equal(tFor('en', '{n} 条新消息', { n: 4 }), '4 new messages')
  delete dict('en')['{n} 条新消息']
})

test('dates and numbers', () => {
  const ts = new Date(2026, 11, 17, 21, 5).getTime()
  assert.match(fmtDate(ts, 'time', 'en'), /9:05\s?PM/)
  assert.equal(fmtDate(ts, 'time', 'zh-CN'), '21:05')
  assert.match(fmtDate(ts, 'date', 'zh-TW'), /12月17日/)
  assert.equal(fmtAgo(ts - 180_000, ts, 'en'), '3 minutes ago')
  assert.equal(fmtAgo(ts - 180_000, ts, 'zh-TW'), '3 分鐘前')
  assert.equal(fmtCompact(12000, 'zh-CN'), '1.2万'); assert.equal(fmtCompact(12000, 'en'), '12K')
  assert.equal(fmtDuration(80 * 60000, 'zh-TW'), '1 小時 20 分鐘')
})
