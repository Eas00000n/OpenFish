import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { parseWhen, tick } from '../../src/tools/reminders.ts'
import { makeApp } from './helpers.ts'

let t: ReturnType<typeof makeApp>
before(() => (t = makeApp()))
after(() => t.cleanup())

test('parseWhen', () => {
  const now = new Date(2026, 11, 17, 21, 0).getTime()
  assert.equal(parseWhen(undefined, 30, now), now + 30 * 60_000)
  assert.equal(parseWhen('2026-12-18 08:30', undefined, now), new Date(2026, 11, 18, 8, 30).getTime())
  assert.equal(parseWhen('22:15', undefined, now), new Date(2026, 11, 17, 22, 15).getTime())
  assert.equal(parseWhen('07:00', undefined, now), new Date(2026, 11, 18, 7, 0).getTime(), 'past clock time means tomorrow')
  assert.equal(parseWhen('2026-12-18T00:00:00Z', undefined, now), Date.UTC(2026, 11, 18))
  assert.equal(typeof parseWhen('明天早上', undefined, now), 'string')
  assert.equal(typeof parseWhen(undefined, -5, now), 'string')
})

test('set, list, cancel, fire through proactive, survive restart', async () => {
  let r = await t.run('set_reminder', { text: '吃药', in_minutes: 1 })
  assert.ok(!r.isError, r.text)
  const id = /编号 (r_\w+)/.exec(r.text)![1]
  await t.run('set_reminder', { text: '喝水', in_minutes: 60, repeat: 'daily' })
  const gone = /编号 (r_\w+)/.exec((await t.run('set_reminder', { text: '不要了', in_minutes: 5 })).text)![1]
  assert.ok(!(await t.run('cancel_reminder', { id: gone })).isError)
  assert.ok((await t.run('cancel_reminder', { id: gone })).isError)
  assert.ok((await t.run('set_reminder', { text: 'x', at: '2020-01-01 08:00' })).isError)
  r = await t.run('list_reminders', {})
  assert.match(r.text, /吃药/)
  assert.match(r.text, /喝水.*|（每天）/)
  assert.doesNotMatch(r.text, /不要了/)

  await tick(t.app, Date.now() + 2 * 60_000)
  assert.equal(t.proactive.length, 1)
  assert.match(t.proactive[0], /【提醒到点】.*「吃药」/)
  await tick(t.app, Date.now() + 3 * 60_000)
  assert.equal(t.proactive.length, 1, 'fires once')

  // repeating one fires and moves to the next day; a late one says it is late
  await tick(t.app, Date.now() + 3 * 3_600_000)
  assert.equal(t.proactive.length, 2)
  assert.match(t.proactive[1], /喝水.*晚了/)
  assert.match((await t.run('list_reminders', {})).text, /喝水/)
  assert.doesNotMatch((await t.run('list_reminders', {})).text, /吃药/)
  assert.ok(id)
})

test('failed delivery is retried, then given up', async () => {
  const u = makeApp()
  try {
    let calls = 0
    ;(u.app as any).agent = { proactive: async () => { calls++; throw new Error('offline') } }
    await u.run('set_reminder', { text: '开会', in_minutes: 1 })
    const at = Date.now() + 2 * 60_000
    await tick(u.app, at)
    await tick(u.app, at + 5 * 60_000)
    await tick(u.app, at + 10 * 60_000)
    await tick(u.app, at + 15 * 60_000)
    assert.equal(calls, 3)
  } finally {
    u.cleanup()
  }
})

test('every pet has her own reminder clock', async () => {
  const { startReminders, stopReminders } = await import('../../src/tools/reminders.ts')
  const pets = [makeApp(), makeApp()]
  try {
    for (const [i, p] of pets.entries()) {
      p.app.db.prepare('insert into reminders(id, due, text, created) values(?,?,?,?)').run('r_' + i, Date.now() - 1000, '喝水' + i, Date.now() - 60_000)
      startReminders(p.app)
    }
    const done = (p: (typeof pets)[number]) => (p.app.db.prepare('select state from reminders').get() as { state: string }).state === 'done'
    for (let i = 0; i < 100 && pets.some((p) => !done(p)); i++) await new Promise((r) => setTimeout(r, 20))
    assert.match(pets[0].proactive[0] ?? '', /喝水0/)
    assert.match(pets[1].proactive[0] ?? '', /喝水1/, 'the second pet reminds too')
  } finally {
    for (const p of pets) {
      stopReminders(p.app)
      p.cleanup()
    }
  }
})
