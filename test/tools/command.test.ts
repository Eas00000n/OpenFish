import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { makeApp } from './helpers.ts'

const unix = process.platform !== 'win32'
let t: ReturnType<typeof makeApp>
before(() => (t = makeApp()))
after(() => t.cleanup())

test('runs in the workspace, always asks, returns exit code', async () => {
  const a = t.ask('run_command', { command: 'ls' })
  assert.equal(a?.risk, 'command')
  assert.match(a!.detail, /ls/)
  // cmd without a console prints in the system's ANSI code page: Chinese comes through on a Chinese Windows (GBK),
  // an English Windows (like the CI machine) has no way to show it at all
  const hi = unix || /^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? '你好' : 'hello'
  let r = await t.run('run_command', { command: unix ? `pwd; echo ${hi}` : `cd & echo ${hi}` })
  assert.ok(!r.isError, r.text)
  // Windows: the temp folder may come as a short 8.3 name (RUNNER~1); cmd prints the long one
  const ws = unix ? fs.realpathSync(t.ws) : fs.realpathSync.native(t.ws).toLowerCase()
  assert.ok((unix ? r.text : r.text.toLowerCase()).includes(ws) && r.text.includes(hi), r.text)
  r = await t.run('run_command', { command: 'exit 3' })
  assert.ok(r.isError && /退出码 3/.test(r.text))
})

test('no secrets in the environment', async () => {
  process.env.OPENFISH_API_KEY = 'sk-test-should-not-leak'
  process.env.SOME_TOKEN = 'tok-should-not-leak'
  try {
    const r = await t.run('run_command', { command: unix ? 'env' : 'set' })
    assert.doesNotMatch(r.text, /should-not-leak/)
    assert.match(r.text, /PATH=/i)
  } finally {
    delete process.env.OPENFISH_API_KEY
    delete process.env.SOME_TOKEN
  }
})

test('timeout kills the whole process group; output is capped', { skip: !unix }, async () => {
  const marker = path.join(t.ws, 'marker')
  const started = Date.now()
  const r = await t.run('run_command', { command: `(sleep 2; touch ${marker}) & sleep 30`, timeout: 1 })
  assert.ok(Date.now() - started < 5000)
  assert.match(r.text, /超过 1 秒/)
  await new Promise((res) => setTimeout(res, 2500))
  assert.ok(!fs.existsSync(marker), 'background child was killed too')
  const big = await t.run('run_command', { command: 'yes 海苔 | head -n 100000' })
  assert.ok(big.text.length < 25_000)
  assert.match(big.text, /中间省略/)
})

test('stop signal ends the command', { skip: !unix }, async () => {
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 300)
  const r = await t.run('run_command', { command: 'sleep 30' }, ac.signal)
  assert.match(r.text, /叫停/)
})
