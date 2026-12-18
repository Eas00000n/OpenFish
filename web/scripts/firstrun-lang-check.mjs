// First run on an English computer with the language left on 跟随系统: the owner picks 简体中文 on the first screen,
// and the hatch questions come in Chinese; back to the first screen, English, and they come in English again,
// with what was already typed still there. (They used to be loaded once when the setup screen opened.)
// Runs a real OpenFish server (throwaway data folder, the mock model) and the web UI from source through Vite.
// Usage: node web/scripts/firstrun-lang-check.mjs
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch, loadPlaywright, root, startVite } from './browser.mjs'

const pw = loadPlaywright()
const { tFor } = await import(join(root, 'src/i18n/index.ts'))
const { startMock } = await import(join(root, 'test/mock-llm.ts'))
const { startOpenFish } = await import(join(root, 'src/main.ts'))
const base = mkdtempSync(join(tmpdir(), 'openfish-firstlang-'))
const home = join(base, 'home')
mkdirSync(home, { recursive: true })
const mock = await startMock({ port: 0, quiet: true })
writeFileSync(join(home, 'config.json'), JSON.stringify({
  server: { lan: false }, provider: { id: 'deepseek', baseUrl: mock.url, apiKey: 'sk-mock-0123456789' },
  tools: { workspace: join(base, 'files') }, ui: { language: 'system' }, human: { proactive: 'off' },
}))
const srv = await startOpenFish({ home, port: 0, quiet: true })
process.env.OPENFISH_API = srv.url
const vite = await startVite()
const browser = await launch(pw.chromium)
let fails = 0
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fails++; return ok }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-US' })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(vite.url)
  await page.waitForSelector('.onb .setup-card', { timeout: 20000 })
  check(/Get|nest|ready/i.test(await page.locator('.setup-top h1').textContent()), 'an English computer: the first screen is in English')
  const toQuestions = async (lang) => {
    await page.locator('.setup-actions button.primary').click() // 下一步
    await page.waitForSelector('.prov-grid', { timeout: 10000 })
    await page.locator('.setup-card button.primary', { hasText: tFor(lang, '下一步') }).last().click()
    await page.waitForSelector('form.question #q-title', { timeout: 15000 })
    await sleep(300)
  }
  // 1. 简体中文 on the first screen
  await page.locator('[role=radiogroup][aria-labelledby="onb-lang-h"] button[lang=zh-CN]').click()
  await sleep(400)
  await toQuestions('zh-CN')
  const t1 = await page.locator('#q-title').textContent()
  check(t1 === tFor('zh-CN', '她该怎么叫你？'), `picked 简体中文: the first question is Chinese (「${t1}」)`)
  await page.locator('form.question input[type=text], form.question input:not([type])').first().fill('阿明')
  // 2. back to the first screen, English
  for (let i = 0; i < 4 && !(await page.locator('[aria-labelledby="onb-lang-h"]').count()); i++) {
    const back = page.locator('button', { hasText: /^(上一步|Back)$/ }).last()
    if (await back.count()) await back.click(); else await page.goBack()
    await sleep(500)
  }
  check(await page.locator('[aria-labelledby="onb-lang-h"]').count() > 0, 'back on the first screen')
  await page.locator('[role=radiogroup][aria-labelledby="onb-lang-h"] button[lang=en]').click()
  await sleep(400)
  await toQuestions('en')
  const t2 = await page.locator('#q-title').textContent()
  check(t2 === tFor('en', '她该怎么叫你？'), `then English: the first question is English (「${t2}」)`)
  const kept = await page.locator('form.question input[type=text], form.question input:not([type])').first().inputValue()
  check(kept === '阿明', `what was typed is still there (「${kept}」)`)
  // the food question's options follow too
  const opts = (await (await fetch(srv.url + '/api/onboarding?lang=zh-TW')).json()).find((q) => q.id === 'food').options.map((o) => o.label).join(' ')
  check(/大白飯/.test(opts), `繁體中文 asked for: the food options are in 繁體中文 (${opts.slice(0, 40)}…)`)
  check(!errors.length, 'no page errors ' + errors.join(' | '))
  await ctx.close()
} catch (e) {
  check(false, String(e?.stack ?? e))
} finally {
  await browser.close(); await vite.close(); await srv.stop(); await mock.close()
  rmSync(base, { recursive: true, force: true })
}
console.log(fails ? `\n✗ 第一次打开的语言检查：${fails} 处不对` : '\n✓ 第一次打开的语言检查都对')
process.exit(fails ? 1 : 0)
