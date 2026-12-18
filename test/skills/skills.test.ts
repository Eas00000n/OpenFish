import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createSkills, frontMatter, MAX_FILE } from '../../src/skills/index.ts'
import { makeApp } from './helpers.ts'

let t: ReturnType<typeof makeApp>
before(() => (t = makeApp()))
after(() => t.cleanup())

const skillDir = (name: string) => path.join(t.home, 'skills', name)
function put(folder: string, files: Record<string, string | Buffer>) {
  for (const [f, body] of Object.entries(files)) {
    const p = path.join(skillDir(folder), f)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, body)
  }
}

test('front matter: fields, quotes, body; none -> null', () => {
  const fm = frontMatter('---\nname: "a-b"\ndescription: 一句话\n---\n正文')!
  assert.deepEqual(fm.fields, { name: 'a-b', description: '一句话' })
  assert.equal(fm.body, '正文')
  assert.equal(frontMatter('# 没有'), null)
})

test('built-in openfish-help is listed and on, the index is byte-stable', () => {
  const s = createSkills(t.app)
  const help = s.list().find((x) => x.name === 'openfish-help')!
  assert.equal(help.source, 'builtin')
  assert.equal(help.enabled, true)
  const a = s.index()
  assert.match(a, /openfish-help/)
  assert.match(a, /use_skill/)
  assert.equal(createSkills(t.app).index(), a)
  s.setEnabled('openfish-help', false)
  assert.ok(!s.index().includes('openfish-help'))
  s.setEnabled('openfish-help', true)
  assert.equal(s.index(), a)
})

test('reading: the table of contents, a file, a guessed file from a question', () => {
  const s = createSkills(t.app)
  const toc = s.read('openfish-help')
  assert.match(toc, /context\.md/)
  assert.ok(!toc.startsWith('---'), 'front matter is stripped')
  const ctx = s.read('openfish-help', 'context.md')
  assert.match(ctx, /「设置 → 脑容量」/)
  assert.ok(!ctx.includes('{{ui:'))
  for (const [q, file] of [['你知道怎么修改你的上下文长度吗', 'context.md'], ['怎么换成深色', 'look.md'], ['手机怎么连上你', 'phone.md'],
    ['你是不是AI', 'about.md'], ['没余额了怎么办', 'trouble.md'], ['怎么让你忘掉一件事', 'memory.md'], ['能拉个群聊吗', 'pets.md'], ['怎么刷抖音', 'computer.md']])
    assert.ok(s.read('openfish-help', q).startsWith(`[openfish-help/${file}]`), `${q} -> ${file}`)
  assert.match(s.read('openfish-help', 'nothing-like-this'), /先看看目录/)
  assert.throws(() => s.read('no-such-skill'), /没有叫「no-such-skill」的技能/)
})

test('the help follows the pet language, with the interface labels of that language', () => {
  const s = createSkills(t.app)
  t.state.lang = 'en'
  try {
    const ctx = s.read('openfish-help', 'context.md')
    assert.match(ctx, /Brain size/)
    assert.ok(s.read('openfish-help', 'how do I change your context length').startsWith('[openfish-help/context.md]'))
    assert.match(s.index(), /The manual about yourself/)
    t.state.lang = 'zh-TW'
    assert.match(s.read('openfish-help', 'context.md'), /腦容量/)
  } finally {
    t.state.lang = 'zh-CN'
  }
})

test('user skills: good ones load, broken ones are listed with a reason, nothing escapes the folder', () => {
  put('notes', { 'SKILL.md': '---\nname: cooking\ndescription: 做饭的笔记\n---\n先放油', 'eggs.md': '---\nkeywords: 鸡蛋\n---\n炒鸡蛋要大火', 'run.sh': 'rm -rf /' })
  put('nomd', { 'readme.txt': 'hi' })
  put('nofm', { 'SKILL.md': '# 没有 front matter' })
  put('nodesc', { 'SKILL.md': '---\nname: nodesc\n---\nx' })
  put('badname', { 'SKILL.md': '---\nname: ../../etc\ndescription: x\n---\n' })
  put('zdup', { 'SKILL.md': '---\nname: cooking\ndescription: 另一个\n---\n' })
  put('bin', { 'SKILL.md': Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0, 1, 2]) })
  put('big', { 'SKILL.md': '---\nname: big\ndescription: x\n---\n' + 'a'.repeat(MAX_FILE) })
  fs.writeFileSync(path.join(t.root, 'secret.md'), '密码是 123')
  fs.symlinkSync(path.join(t.root, 'secret.md'), path.join(skillDir('notes'), 'leak.md'))
  fs.symlinkSync(skillDir('notes'), skillDir('zlink'))

  const s = createSkills(t.app)
  const list = s.list()
  const by = (n: string) => list.find((x) => x.name === n || x.name.startsWith(n))!
  assert.deepEqual({ ...by('cooking'), description: by('cooking').description }, { name: 'cooking', description: '做饭的笔记', source: 'user', enabled: true })
  for (const n of ['nomd', 'nofm', 'nodesc', 'badname', 'bin', 'big', 'zlink']) {
    const x = by(n)
    assert.ok(x && x.error && !x.enabled, `${n} broken with a reason: ${JSON.stringify(x)}`)
  }
  assert.ok(list.some((x) => x.name.startsWith('cooking (') && x.error), 'duplicate name reported')

  assert.match(s.read('cooking'), /先放油[\s\S]*eggs\.md/)
  assert.ok(!s.read('cooking').includes('run.sh'), 'only text files are listed')
  assert.match(s.read('cooking', 'eggs.md'), /大火/)
  assert.match(s.read('cooking', '怎么做鸡蛋'), /大火/)
  for (const evil of ['../nofm/SKILL.md', '/etc/passwd', 'leak.md', '..\\..\\secret.md', 'run.sh'])
    assert.ok(!/密码|rm -rf|front matter/.test(s.read('cooking', evil)), evil)
  assert.throws(() => s.read('nofm'), /没有叫|坏了/)

  assert.ok(s.index().includes('cooking'))
  s.setEnabled('cooking', false)
  assert.equal(s.list().find((x) => x.name === 'cooking')!.enabled, false)
  assert.ok(!s.index().includes('cooking'))
  assert.throws(() => s.read('cooking'), /关掉/)
  s.setEnabled('cooking', true)
  assert.ok(s.index().includes('cooking'))
})

test('use_skill tool: works, errors come back as text', async () => {
  const r = await t.run('use_skill', { name: 'openfish-help', file: 'context.md' })
  assert.match(r.text, /脑容量/)
  assert.equal(r.isError, undefined)
  const bad = await t.run('use_skill', { name: 'x' })
  assert.ok(bad.isError && /没有叫/.test(bad.text))
  assert.match(t.tools.get('use_skill')!.label({ name: 'openfish-help', file: 'context.md' }), /查说明：脑容量/) // the topic's title, not the file name
})
