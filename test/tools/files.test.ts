import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { after, before, test } from 'node:test'
import { makeApp } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
let t: ReturnType<typeof makeApp>
before(() => (t = makeApp()))
after(() => t.cleanup())

test('write, read with pages, edit, list, search inside the workspace', async () => {
  assert.equal(t.ask('write_file', { path: 'notes/a.txt', content: 'x' }), null) // new file inside: no question
  let r = await t.run('write_file', { path: 'notes/a.txt', content: Array.from({ length: 1000 }, (_, i) => `第${i + 1}行 海苔`).join('\n') })
  assert.ok(!r.isError, r.text)
  assert.ok(t.ask('write_file', { path: 'notes/a.txt', content: 'y' }), 'overwriting asks')
  r = await t.run('read_file', { path: 'notes/a.txt' })
  assert.match(r.text, /第 1-400 行，共 1000 行.*offset=401/)
  r = await t.run('read_file', { path: 'notes/a.txt', offset: 999 })
  assert.match(r.text, /第999行 海苔\n第1000行 海苔$/)
  r = await t.run('edit_file', { path: 'notes/a.txt', old: '海苔', new: '鱼干' })
  assert.ok(r.isError && /1000 次/.test(r.text))
  r = await t.run('edit_file', { path: 'notes/a.txt', old: '第7行 海苔', new: '第7行 鱼干' })
  assert.ok(!r.isError, r.text)
  r = await t.run('edit_file', { path: 'notes/a.txt', old: '不存在的', new: 'x' })
  assert.ok(r.isError)
  r = await t.run('list_dir', {})
  assert.match(r.text, /notes\//)
  r = await t.run('list_dir', { depth: 2 })
  assert.match(r.text, /  a\.txt/)
  r = await t.run('search_files', { content: '鱼干' })
  assert.match(r.text, /notes\/a\.txt:7: 第7行 鱼干/)
  r = await t.run('search_files', { name: '*.txt' })
  assert.match(r.text, /notes\/a\.txt/)
  r = await t.run('write_file', { path: 'notes/a.txt', content: '尾巴', append: true })
  assert.ok(fs.readFileSync(path.join(t.ws, 'notes/a.txt'), 'utf8').endsWith('尾巴'))
})

test('GBK text, binary, images and docx', async () => {
  fs.writeFileSync(path.join(t.ws, 'gbk.txt'), Buffer.from([0xc4, 0xe3, 0xba, 0xc3])) // 你好 in GBK
  assert.match((await t.run('read_file', { path: 'gbk.txt' })).text, /你好/)
  fs.writeFileSync(path.join(t.ws, 'b.bin'), Buffer.from([1, 0, 2, 3]))
  assert.ok((await t.run('read_file', { path: 'b.bin' })).isError)
  fs.writeFileSync(path.join(t.ws, 'p.png'), PNG)
  const img = await t.run('read_file', { path: 'p.png' })
  assert.equal(img.images?.length, 1)
  const seen = await t.run('view_image', { id: img.images![0] })
  assert.deepEqual(seen.images, img.images)
  assert.ok((await t.run('view_image', { id: 'img_nope' })).isError)
  fs.writeFileSync(path.join(t.ws, 'd.docx'), zip('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>鱼 &amp; 海苔</w:t></w:r></w:p></w:body></w:document>'))
  assert.match((await t.run('read_file', { path: 'd.docx' })).text, /第一段\n鱼 & 海苔/)
})

test('outside the workspace: read asks once per folder, write always asks', async () => {
  const outside = path.join(t.root, 'outside')
  fs.mkdirSync(path.join(outside, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(outside, 'o.txt'), 'hi')
  fs.writeFileSync(path.join(outside, 'sub', 'p.txt'), 'hey')
  const a = t.ask('read_file', { path: path.join(outside, 'o.txt') })
  assert.equal(a?.risk, 'outside')
  assert.ok((await t.run('read_file', { path: path.join(outside, 'o.txt') })).text.includes('hi')) // core ran it after "allow"
  assert.equal(t.ask('read_file', { path: path.join(outside, 'sub', 'p.txt') }), null, 'same folder (and below) no longer asks')
  assert.ok(t.ask('write_file', { path: path.join(outside, 'new.txt'), content: 'x' }), 'writing outside always asks')
  assert.ok(t.ask('edit_file', { path: path.join(outside, 'o.txt'), old: 'h', new: 'j' }))
  // symlink inside the workspace that points outside counts as outside
  fs.symlinkSync(path.join(t.root, 'other'), path.join(t.ws, 'link'))
  fs.mkdirSync(path.join(t.root, 'other'))
  fs.writeFileSync(path.join(t.root, 'other', 'x.txt'), 'x')
  assert.ok(t.ask('read_file', { path: 'link/x.txt' }))
  assert.ok(t.ask('read_file', { path: '../other/x.txt' }))
})

test('secret places are refused, also through symlinks', async () => {
  for (const p of [path.join(t.home, 'config.json'), '~/.ssh/id_rsa', '~/.aws/credentials', path.join(t.ws, '.env'), '~/Library/Keychains/login.keychain-db']) {
    const r = await t.run('read_file', { path: p })
    assert.ok(r.isError && /不能碰/.test(r.text), `${p}: ${r.text}`)
  }
  fs.symlinkSync(t.home, path.join(t.ws, 'sneaky'))
  const r = await t.run('read_file', { path: 'sneaky/config.json' })
  assert.ok(r.isError && /不能碰/.test(r.text))
  assert.ok((await t.run('write_file', { path: 'sneaky/evil.txt', content: 'x' })).isError)
  assert.doesNotMatch((await t.run('search_files', { path: t.root, content: 'apiKey' })).text, /config\.json/)
})

test('delete moves to the Trash and asks first', async () => {
  const oldHome = process.env.HOME
  process.env.HOME = path.join(t.root, 'fakehome')
  try {
    fs.writeFileSync(path.join(t.ws, 'bye.txt'), 'bye')
    assert.equal(t.ask('delete_file', { path: 'bye.txt' })?.risk, 'write')
    const r = await t.run('delete_file', { path: 'bye.txt' })
    assert.ok(!r.isError, r.text)
    assert.ok(!fs.existsSync(path.join(t.ws, 'bye.txt')))
    const trash = process.platform === 'darwin' ? path.join(t.root, 'fakehome/.Trash') : process.platform === 'linux' ? path.join(t.root, 'fakehome/.local/share/Trash/files') : path.join(t.ws, '.回收站')
    assert.ok(fs.existsSync(path.join(trash, 'bye.txt')))
    assert.ok((await t.run('delete_file', { path: '.' })).isError)
  } finally {
    process.env.HOME = oldHome
  }
})

test('approval=auto skips questions', async () => {
  const u = makeApp({ approval: 'auto' })
  try {
    fs.mkdirSync(u.ws, { recursive: true })
    fs.writeFileSync(path.join(u.ws, 'a.txt'), 'x')
    assert.equal(u.ask('write_file', { path: 'a.txt', content: 'y' }), null)
    assert.equal(u.ask('read_file', { path: '/etc/hosts' }), null)
    assert.equal(u.ask('run_command', { command: 'ls' }), null)
  } finally {
    u.cleanup()
  }
})

function zip(name: string, text: string): Buffer {
  const data = zlib.deflateRawSync(Buffer.from(text))
  const n = Buffer.from(name)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(0, 42)
  const cdOffset = 30 + n.length + data.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(cdOffset, 16)
  return Buffer.concat([local, n, data, central, n, end])
}
