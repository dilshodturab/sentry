import { parseDocument } from 'yaml'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DATA_DIR, SETTINGS_FILE, SECRETS_FILE, readText, writeSafe } from './paths.js'

const TEMPLATE = `# Settings of the server backup app. The app edits this file, and you can too.
storage: ${join(DATA_DIR, 'repos')}    # where backups on this computer are kept

defaults:                    # used by every server
  to: [local]                # local, or the name of another server
  folders: [/root, /etc/nginx, /var/www, /etc/letsencrypt]
  skip: [node_modules, .cache, .npm]
  mongodb: off               # lock, stop or off
  mongoMaxLock: 15m          # writes are always unlocked after this time
  postgres: off              # off, all, or a list of databases
  schedule: off              # every day 03:00, every sunday 03:00, or off

servers: []                  # names from your SSH config
`

export const FALLBACK = {
  to: ['local'], folders: ['/root', '/etc/nginx', '/var/www', '/etc/letsencrypt'], skip: ['node_modules', '.cache', '.npm'],
  mongodb: 'off', mongoMaxLock: '15m', postgres: 'off', schedule: 'off',
}
const FIELDS = [...Object.keys(FALLBACK), 'address']
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,62}$/
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

export const validName = n => typeof n === 'string' && NAME.test(n) && n !== 'local' && !n.includes('..')

export function parseSchedule(text) {
  // YAML reads a bare "off" as a string, but older files may hold false.
  if (text === false || text == null || text === 'off') return null
  const m = /^every (day|[a-z]+day) (\d{1,2}):(\d{2})$/i.exec(String(text).trim())
  const day = m && m[1].toLowerCase()
  if (!m || +m[2] > 23 || +m[3] > 59 || (day !== 'day' && !DAYS.includes(day))) throw new Error(`Schedule not understood: "${text}". Use "every day 03:00", "every sunday 03:00" or "off".`)
  return { weekday: day === 'day' ? null : DAYS.indexOf(day), hour: +m[2], minute: +m[3] }
}

/** The latest time at or before `now` when this schedule should have run. */
export function lastDue(s, now = new Date()) {
  const d = new Date(now)
  d.setHours(s.hour, s.minute, 0, 0)
  while (d > now || (s.weekday !== null && d.getDay() !== s.weekday)) d.setDate(d.getDate() - 1)
  return d
}

export function toCalendar(s) {
  const p = n => String(n).padStart(2, '0')
  const day = s.weekday === null ? '' : DAYS[s.weekday].slice(0, 3).replace(/^./, c => c.toUpperCase()) + ' '
  return `${day}*-*-* ${p(s.hour)}:${p(s.minute)}:00`
}

export function parseDuration(v) {
  const m = /^(\d+)\s*(s|m|h)?$/.exec(String(v).trim())
  if (!m) throw new Error(`Time not understood: "${v}". Use for example 90s, 15m or 2h.`)
  return +m[1] * { s: 1, m: 60, h: 3600 }[m[2] || 's']
}

const off = v => (v === false || v == null ? 'off' : v)

function check(s, names) {
  const at = `Server ${s.name}: `
  const list = (v, what) => { if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || /[\n\r\0]/.test(x))) throw new Error(`${at}"${what}" must be a list of texts`) }
  list(s.to, 'to'); list(s.folders, 'folders'); list(s.skip, 'skip')
  if (!s.to.length) throw new Error(at + 'choose at least one place for the backups')
  for (const t of s.to) {
    if (t === s.name) throw new Error(at + 'a server cannot keep its own backups')
    if (t !== 'local' && !names.includes(t)) throw new Error(`${at}backup place "${t}" is not in the server list`)
  }
  for (const f of s.folders) if (!/^\/./.test(f) || /\/\.\.?(\/|$)/.test(f)) throw new Error(`${at}folder must be a full path, and not the whole disk: "${f}"`)
  if (!['lock', 'stop', 'off'].includes(s.mongodb)) throw new Error(at + 'mongodb must be lock, stop or off')
  if (!['off', 'all'].includes(s.postgres)) list(s.postgres, 'postgres')
  if (s.address !== undefined && !/^[A-Za-z0-9.:_-]+$/.test(s.address)) throw new Error(at + 'address is not valid')
  parseDuration(s.mongoMaxLock); parseSchedule(s.schedule)
}

function resolve(raw) {
  const defaults = { ...FALLBACK, ...(raw.defaults || {}) }
  const rows = raw.servers || []
  const names = rows.map(r => r?.name)
  const servers = rows.map(r => {
    if (!validName(r?.name)) throw new Error(`Server name not valid: "${r?.name}"`)
    if (names.filter(n => n === r.name).length > 1) throw new Error(`Server "${r.name}" is in the list twice`)
    const s = { ...defaults, ...r }
    s.mongodb = off(s.mongodb); s.postgres = off(s.postgres); s.schedule = off(s.schedule)
    s.folders = Array.isArray(s.folders) ? s.folders.map(f => (typeof f === 'string' && f.length > 1 ? f.replace(/\/+$/, '') || '/' : f)) : s.folders
    check(s, names)
    s.own = Object.keys(r).filter(k => k !== 'name')
    return s
  })
  const storage = String(raw.storage || join(DATA_DIR, 'repos')).replace(/^~(?=\/|$)/, homedir())
  if (!storage.startsWith('/')) throw new Error('storage must be a full path')
  return { storage, remoteStorage: raw.remoteStorage || '/var/backups/server-backup', port: raw.port || 7420, defaults, servers }
}

const load = () => {
  let text = readText(SETTINGS_FILE, null)
  if (text === null) { text = TEMPLATE; writeSafe(SETTINGS_FILE, text) }
  const doc = parseDocument(text)
  if (doc.errors.length) throw new Error('settings.yml: ' + doc.errors[0].message)
  return doc
}
export const getConfig = () => resolve(load().toJS() || {})

export function getServer(name) {
  const s = getConfig().servers.find(x => x.name === name)
  if (!s) throw new Error(`Unknown server: ${name}`)
  return s
}

function edit(fn) {
  const doc = load()
  // Older versions had "keep" rules that deleted old backups. They do nothing now, so do not leave them in the file.
  const old = [['defaults', 'keep'], ...(doc.toJS()?.servers || []).map((_, i) => ['servers', i, 'keep'])]
  for (const p of old) if (doc.hasIn(p)) doc.deleteIn(p)
  fn(doc)
  resolve(doc.toJS()) // never save settings that do not work
  writeSafe(SETTINGS_FILE, doc.toString({ lineWidth: 0 }))
}
const indexOf = (doc, name) => (doc.toJS().servers || []).findIndex(s => s.name === name)

export function addServer(name) {
  if (!validName(name)) throw new Error('Use the name from your SSH config: letters, numbers, dot, dash')
  edit(doc => {
    if (indexOf(doc, name) >= 0) throw new Error(`${name} is already in the list`)
    if (!doc.toJS().servers?.length) doc.set('servers', doc.createNode([{ name }]))
    else doc.addIn(['servers'], doc.createNode({ name }))
  })
}
export function removeServer(name) {
  edit(doc => { const i = indexOf(doc, name); if (i < 0) throw new Error('Unknown server'); doc.deleteIn(['servers', i]) })
}
/** Changes one server, or the defaults when name is null. A null value goes back to the default. */
export function updateSettings(name, changes) {
  edit(doc => {
    const base = name === null ? ['defaults'] : ['servers', indexOf(doc, name)]
    if (base[1] === -1) throw new Error('Unknown server')
    for (const [k, v] of Object.entries(changes)) {
      if (!FIELDS.includes(k)) throw new Error(`Unknown setting: ${k}`)
      if (v === null) doc.deleteIn([...base, k])
      else doc.setIn([...base, k], doc.createNode(v, { flow: true }))
    }
  })
}
export function setStorage(path) { edit(doc => doc.set('storage', path)) }

// ---------- secrets ----------
export const getSecrets = () => ({ servers: {}, telegram: null, ...JSON.parse(readText(SECRETS_FILE, '{}')) })
export function editSecrets(fn) {
  const s = getSecrets(); fn(s)
  writeSafe(SECRETS_FILE, JSON.stringify(s, null, 2) + '\n')
  return s
}
/** Every server has its own storage password, so one hacked server cannot open the others. */
export function serverSecrets(name) {
  const have = getSecrets().servers[name]
  if (have?.password) return have
  const pw = () => randomBytes(24).toString('base64url')
  return editSecrets(s => { s.servers[name] = { ...s.servers[name], password: pw(), upload: pw() } }).servers[name]
}
