import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { makeApp } from './helpers.ts'

let t: ReturnType<typeof makeApp>
before(() => (t = makeApp()))
after(() => t.cleanup())

test('defs are sorted and byte-stable, disabled tools are left out', () => {
  const a = JSON.stringify(t.tools.defs())
  const names = t.tools.defs().map((d) => d.function.name)
  assert.deepEqual(names, [...names].sort())
  for (const n of ['read_file', 'write_file', 'edit_file', 'list_dir', 'search_files', 'delete_file', 'web_search', 'web_fetch', 'run_command', 'view_image', 'current_time', 'set_reminder', 'list_reminders', 'cancel_reminder']) assert.ok(names.includes(n), n)
  assert.equal(JSON.stringify(t.tools.defs()), a)
  for (const d of t.tools.defs()) assert.match(d.function.description, /[一-鿿]/)
  t.app.config.patch({ tools: { disabled: ['run_command'] } })
  assert.ok(!t.tools.defs().some((d) => d.function.name === 'run_command'))
  assert.equal(t.tools.get('run_command'), undefined)
  t.app.config.patch({ tools: { disabled: [] } })
})

test('labels are friendly Chinese and never throw; errors come back as text', async () => {
  assert.equal(t.tools.get('read_file')!.label({ path: '/a/b/日记.txt' }), '读文件：日记.txt')
  assert.equal(t.tools.get('run_command')!.label(undefined), '跑命令：')
  assert.equal(t.tools.get('web_fetch')!.label({ url: 'https://www.zhihu.com/q/1' }), '看网页：zhihu.com')
  const r = await t.run('read_file', null)
  assert.ok(r.isError && /参数/.test(r.text))
  assert.match((await t.run('current_time', {})).text, /^现在是 \d{4}年/)
})
