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
      profiles: [profile], embeddingProfile: 'demo', embeddingModel: 'Etsu-Embedding-0.8B-Memory-Q8_0.gguf',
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
    assert.equal(await query.inputValue(), '')
    assert.equal(await passage.inputValue(), '')
    assert.equal(await box.getByRole('checkbox').count(), 0)
    await query.fill('  find\nquery: ')
    const first = await save()
    assert.equal(first.embeddingQueryPrefix, '  find\nquery: ')
    assert.equal(first.embeddingPassagePrefix, '')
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
    await page.close()
    console.log('PASS', lang, 'multiline prefixes, explicit empty and reload')
  }
} finally {
  await browser.close()
  await vite.close()
}
process.exit(0)
