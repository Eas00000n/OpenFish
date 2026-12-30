// node web/scripts/embedding-prefix-check.mjs — a throwaway Vite mock, no real provider.
import assert from 'node:assert/strict'
import { launch, loadPlaywright, startVite } from './browser.mjs'
import { tFor } from '../../src/i18n/index.ts'

delete process.env.OPENFISH_API
const browser = await launch(loadPlaywright().chromium)
const vite = await startVite()
try {
  for (const lang of ['zh-CN', 'en', 'zh-TW', 'ja']) {
    const page = await browser.newPage({ locale: lang, viewport: { width: lang === 'en' ? 412 : 1280, height: 880 } })
    page.setDefaultTimeout(10000)
    const profile = { id: 'demo', name: 'Local', providerId: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '' }
    const settings = vite.url + 'api/settings'
    const init = await page.request.patch(settings, { data: { ui: { language: lang }, provider: {
      profiles: [profile], embeddingProfile: 'demo', embeddingBaseUrl: profile.baseUrl,
      embeddingModel: 'Etsu-Embedding-0.8B-Memory-Q8_0.gguf',
      // The Vite mock persists PATCHes across locales. Leave the first run unset.
      ...(lang === 'zh-CN' ? {} : { vectorWeight: 0.75 }),
      embeddingQueryPrefix: '', embeddingPassagePrefix: '',
    } } })
    assert.ok(init.ok())
    await page.addInitScript(l => {
      localStorage.setItem('openfish:lang', l)
      localStorage.setItem('openfish:tutorial_done', '1')
    }, lang)
    const box = page.locator('.multi-prov .util-box').last()
    const query = box.getByRole('textbox', { name: tFor(lang, 'Query 前缀'), exact: true })
    const passage = box.getByRole('textbox', { name: tFor(lang, 'Passage 前缀'), exact: true })
    const open = async () => {
      await page.goto(vite.url, { waitUntil: 'domcontentloaded' })
      await page.locator('.app .nav-btn', { hasText: tFor(lang, '设置') }).first().click()
      await page.locator('#set-tab-ai').click()
      if (!await page.locator('.multi-prov').evaluate(el => el.open)) await page.locator('.multi-prov > summary').click()
      await query.waitFor()
    }
    const save = async () => {
      const saved = page.waitForResponse(r => r.url().startsWith(settings) && r.request().method() === 'PATCH')
      await box.getByRole('button', { name: tFor(lang, '保存检索设置') }).click()
      const response = await saved
      assert.ok(response.ok())
      return response.request().postDataJSON().provider
    }
    await open()
    await box.getByText(tFor(lang, '启用后，所有鱼的长期记忆、情景摘要、搜索词和触发自动召回的聊天消息全文都会发给所选服务商。请使用兼容 OpenAI /embeddings 的接口。'), { exact: true }).waitFor()
    assert.equal(await query.inputValue(), '')
    assert.equal(await passage.inputValue(), '')
    assert.equal(await box.getByRole('checkbox').count(), 0)
    await box.getByText(profile.baseUrl, { exact: true }).waitFor()
    const slider = box.getByRole('slider')
    assert.equal(await slider.inputValue(), '0.75')
    await box.getByText(/75% · BM25 25%/).waitFor()
    for (let n = 0; n < 5; n++) await slider.press('ArrowLeft')
    assert.deepEqual(await save(), { vectorWeight: 0.5, embeddingBaseUrl: profile.baseUrl })
    await open()
    assert.equal(await slider.inputValue(), '0.5')
    await query.fill('  find\nquery: ')
    const first = await save()
    assert.equal(first.vectorWeight, undefined)
    assert.equal(first.embeddingQueryPrefix, '  find\nquery: ')
    assert.equal(first.embeddingPassagePrefix, undefined)
    assert.equal(first.embeddingBaseUrl, profile.baseUrl)
    await open()
    assert.equal(await query.inputValue(), '  find\nquery: ')
    await query.fill('')
    await passage.fill('  doc\n\n')
    const second = await save()
    assert.equal(second.embeddingQueryPrefix, '')
    assert.equal(second.embeddingPassagePrefix, '  doc\n\n')
    await open()
    assert.equal(await query.inputValue(), '')
    assert.equal(await passage.inputValue(), '  doc\n\n')
    await passage.fill('')
    assert.equal((await save()).embeddingPassagePrefix, '')
    await open()
    assert.equal(await query.inputValue(), '')
    assert.equal(await passage.inputValue(), '')
    await box.getByRole('combobox').selectOption('')
    assert.deepEqual(await save(), { embeddingProfile: '' })
    await box.getByRole('combobox').selectOption(profile.id)
    assert.deepEqual(await save(), { embeddingProfile: profile.id, embeddingBaseUrl: profile.baseUrl })
    await page.close()
    console.log('PASS', lang, '75/25 weights, saved overrides, multiline prefixes, explicit empty, reload and endpoint confirmation')
  }
} finally {
  await browser.close()
  await vite.close()
}
process.exit(0)
