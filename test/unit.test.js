import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = process.env.SERVER_BACKUP_HOME = mkdtempSync(join(tmpdir(), 'sb-unit-'))
const c = await import('../src/config.js')
const { groupRuns } = await import('../src/runs.js')
const { isDue } = await import('../src/schedule.js')
test.after(() => rmSync(home, { recursive: true, force: true }))

test('schedule', () => {
  assert.equal(c.parseSchedule('off'), null)
  assert.throws(() => c.parseSchedule('every day 25:00'))
  assert.throws(() => c.parseSchedule('every someday 03:00'))
  assert.equal(c.toCalendar(c.parseSchedule('every day 03:00')), '*-*-* 03:00:00')
  assert.equal(c.toCalendar(c.parseSchedule('every sunday 4:05')), 'Sun *-*-* 04:05:00')
  const due = c.lastDue(c.parseSchedule('every sunday 03:00'), new Date(2026, 11, 25, 12))
  assert.deepEqual([due.getDate(), due.getDay(), due.getHours()], [20, 0, 3])
})

test('a missed backup runs later, and a failed one is tried again', () => {
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m)
  const base = { schedule: 'every day 03:00', since: at(20, 12) }
  assert.equal(isDue({ ...base, attempts: [], now: at(20, 13) }), false) // just turned on
  assert.equal(isDue({ ...base, attempts: [], now: at(21, 10) }), true)
  assert.equal(isDue({ ...base, attempts: [{ startedAt: at(21, 3), status: 'done' }], now: at(21, 10) }), false)
  assert.equal(isDue({ ...base, attempts: [{ startedAt: at(21, 3), status: 'failed' }], now: at(21, 3, 10) }), false)
  assert.equal(isDue({ ...base, attempts: [{ startedAt: at(21, 3), status: 'failed' }], now: at(21, 4) }), true)
  assert.equal(isDue({ ...base, attempts: Array(3).fill({ startedAt: at(21, 3), status: 'failed' }), now: at(21, 9) }), false)
})

test('settings: defaults, own values, comments stay, bad values are refused', () => {
  c.addServer('server-1'); c.addServer('server-2')
  assert.throws(() => c.addServer('server-1'))
  assert.throws(() => c.addServer('-oProxyCommand=x'))
  c.updateSettings(null, { schedule: 'every day 03:00', mongodb: 'lock' })
  c.updateSettings('server-1', { to: ['local', 'server-2'], postgres: 'all' })
  const [a, b] = c.getConfig().servers
  assert.deepEqual([a.postgres, a.mongodb, a.to.length, b.postgres, b.to.length], ['all', 'lock', 2, 'off', 1])
  assert.throws(() => c.updateSettings('server-1', { folders: ['/'] }))
  assert.throws(() => c.updateSettings('server-1', { folders: ['/root/../etc'] }))
  assert.throws(() => c.updateSettings('server-1', { to: ['server-1'] }))
  assert.throws(() => c.removeServer('server-2')) // still used by server-1
  assert.match(readFileSync(join(home, 'config/settings.yml'), 'utf8'), /# writes are always unlocked/)
  assert.notEqual(c.serverSecrets('server-1').password, c.serverSecrets('server-2').password)
})

test('only a backup with a manifest is complete', () => {
  const part = (id, p, time) => ({ id: `${id}-${p}`, time, paths: ['/x'], tags: [`run=${id}`, `part=${p}`] })
  const runs = groupRuns([part('a', 'files', '2026-01-01T00:00:00Z'), part('a', 'manifest', '2026-01-01T00:01:00Z'), part('b', 'files', '2026-01-02T00:00:00Z')])
  assert.deepEqual(runs.map(r => [r.id, r.complete, r.parts.length]), [['b', false, 1], ['a', true, 2]])
})

test('old "keep" rules are ignored and leave the file on the next change', () => {
  const file = join(home, 'config/settings.yml'), text = readFileSync(file, 'utf8')
  writeFileSync(file, text.replace('defaults:', 'defaults:\n  keep: { daily: 7 }').replace('- name: server-2', '- name: server-2\n    keep: { daily: 1 }'))
  assert.equal(c.getConfig().servers.length, 2)
  c.updateSettings(null, { schedule: 'off' })
  assert.doesNotMatch(readFileSync(file, 'utf8'), /keep:/)
})

test('Telegram: the username is turned into a chat ID', async t => {
  const { findTelegramChat } = await import('../src/alerts.js')
  const chat = { id: 42, type: 'private', username: 'MyName' }
  let updates = [{ message: { chat } }, { message: { chat: { id: -7, type: 'group', username: 'myname' } } }, { my_chat_member: {} }]
  t.mock.method(globalThis, 'fetch', async url => Response.json({ ok: true, result: url.endsWith('/getMe') ? { username: 'my_bot' } : updates }))
  for (const n of ['@myname', 'MYNAME', 'https://t.me/myname']) assert.deepEqual(await findTelegramChat('T', n), { token: 'T', chat: '42', username: 'MyName' })
  await assert.rejects(findTelegramChat('T', 'not a name'), /Type your Telegram username/)
  updates = []
  await assert.rejects(findTelegramChat('T', '@myname'), /Open @my_bot .* press Start/)
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: false }, { status: 401 }))
  await assert.rejects(findTelegramChat('bad', '@myname'), /does not accept/)
})

test('Telegram without a chat gives a clear message', async t => {
  const { sendAlert } = await import('../src/alerts.js')
  t.mock.method(globalThis, 'fetch', async () => assert.fail('nothing may be sent'))
  c.editSecrets(s => { s.telegram = { token: 'T' } })
  await assert.rejects(sendAlert('a', 'b'), /type your username/)
  c.editSecrets(s => { s.telegram = null })
})

test('backup folders are named with the local date and time', async () => {
  const { folderName } = await import('../src/view.js')
  assert.equal(folderName(new Date(2026, 0, 5, 3, 7)), '2026-01-05 03-07')
})

test('restic finds fusermount when the system has only fusermount3', async () => {
  const { fusePath } = await import('../src/view.js')
  const dir = join(home, 'only3'); mkdirSync(dir); writeFileSync(join(dir, 'fusermount3'), '#!/bin/sh\necho three', { mode: 0o755 })
  const path = fusePath(dir)
  assert.equal(execFileSync(join(path.split(':')[0], 'fusermount'), { encoding: 'utf8' }).trim(), 'three')
  assert.equal(fusePath(path), path) // both names are there now
  assert.throws(() => fusePath(join(home, 'nothing')), /fuse3/)
})

test('page colors come from the Omarchy theme and can always be read', async () => {
  const { pageColors, contrast } = await import('../src/theme.js')
  const c = pageColors('mode = "light"\nbackground = "#ffffff"\nforeground = #222222\naccent = "#1144cc" # blue\nyellow = "#ffee88"\nred = "#cc0000"\n')
  assert.deepEqual([c.dark, c.bg, c.ink, c.go], [false, '#ffffff', '#222222', '#1144cc'])
  for (const k of ['soft', 'go', 'good', 'bad', 'warn']) assert.ok(contrast(c[k], c.bg) >= 4.5, k) // green is missing, yellow was too weak
  assert.equal(pageColors('accent = "#1144cc"'), null)
  assert.equal(pageColors(''), null)
})
