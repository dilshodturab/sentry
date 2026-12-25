import { createServer } from 'node:http'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, normalize, extname } from 'node:path'
import { getConfig, getServer, validName, getSecrets, editSecrets, serverSecrets, addServer, removeServer, updateSettings, setStorage } from './config.js'
import { jobs, view, stopJob, readHistory } from './jobs.js'
import { backupServer, startBackup, startCheck, startDelete, known, refresh } from './backup.js'
import { prepareRestore, applyRestore, discardRestore, browse } from './restore.js'
import { openView, closeView, viewPath, runPath, showFolder } from './view.js'
import { startScheduler, syncTimers, forecast, problems } from './schedule.js'
import { ask, askFast, access, needRoot, givePassword, skipPassword, forgetPassword, isRemembered, NeedPassword, sshHosts } from './ssh.js'
import { sendAlert, findTelegramChat } from './alerts.js'
import { themeColors } from './theme.js'

const DIST = join(import.meta.dirname, '../web/dist')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
// The page is read from disk each time, but this program is not. After an update they do not fit together.
const codeTime = () => Math.max(...readdirSync(import.meta.dirname).map(f => statSync(join(import.meta.dirname, f)).mtimeMs))
const startCode = codeTime()
/** Reads the backup lists the app has not seen yet, for example of a new server. */
const readNew = () => { for (const s of getConfig().servers) for (const d of s.to) if (!known.has(`${s.name}>${d}`)) refresh(s.name, d).catch(() => {}) }
const later = () => { syncTimers().catch(e => problems.set('timers', e.message)) }
const hostName = h => { if (!validName(h)) throw new Error('Choose a server'); return h }
/** Before a job starts: ask for missing sudo passwords. A server that does not answer is reported by its job. */
async function passwordsFor(hosts) {
  const all = await Promise.all(hosts.map(h => needRoot(h).catch(e => e)))
  const e = all.find(x => x instanceof NeedPassword)
  if (e) throw e
}
const summary = r => ({ id: r.id, time: r.time, bytes: r.bytes, added: r.added, has: r.has, folders: r.parts.find(p => p.part === 'files')?.paths || [] })

function overview() {
  const c = getConfig(), secrets = getSecrets(), history = readHistory()
  const running = new Set([...jobs.values()].filter(j => j.status === 'running').map(j => j.run))
  return {
    servers: c.servers.map(s => ({
      ...s, mongoUri: !!secrets.servers[s.name]?.mongoUri,
      places: s.to.map(d => {
        const k = known.get(`${s.name}>${d}`)
        return {
          to: d, loaded: !!k, open: viewPath(s.name, d), runs: (k?.runs || []).filter(r => r.complete).map(summary),
          unfinished: (k?.runs || []).filter(r => !r.complete && !running.has(r.id)).map(summary),
          last: history.filter(h => h.type === 'backup' && h.server === s.name && h.to === d).at(-1) || null,
        }
      }),
    })),
    defaults: c.defaults, storage: c.storage, space: forecast(), colors: themeColors(),
    telegram: secrets.telegram ? { username: secrets.telegram.username || '' } : null,
    jobs: [...jobs.values()].map(view).reverse(), history: history.slice(-200).reverse(), problems: [...(codeTime() > startCode ? ['The app was updated. Restart it to use the new version.'] : []), ...problems.values()],
  }
}

const routes = {
  'GET /api/state': () => overview(),
  'GET /api/ssh-hosts': () => sshHosts(),
  'POST /api/servers': b => { addServer(b.name); readNew(); return {} },
  'POST /api/servers/remove': b => { removeServer(b.name); later(); return {} },
  'POST /api/settings': b => {
    updateSettings(b.server ?? null, b.changes)
    later(); readNew(); return {}
  },
  'POST /api/mongo-login': b => {
    getServer(b.server)
    if (b.uri && !/^mongodb:\/\/\S+$/.test(b.uri)) throw new Error('The MongoDB address must start with mongodb://')
    serverSecrets(b.server)
    editSecrets(s => { if (b.uri) s.servers[b.server].mongoUri = b.uri; else delete s.servers[b.server].mongoUri })
    later(); return {}
  },
  'POST /api/storage': b => { setStorage(b.path); known.clear(); readNew(); return {} },
  'POST /api/telegram': async b => {
    const found = await findTelegramChat(b.token || getSecrets().telegram?.token, b.username)
    editSecrets(s => { s.telegram = found }); later(); return {}
  },
  'POST /api/telegram/remove': () => { editSecrets(s => { s.telegram = null }); later(); return {} },
  'POST /api/test-alert': () => sendAlert('Test alert', 'Alerts from the backup app work.'),
  'POST /api/passwords': () => getConfig().servers.map(s => ({ name: s.name, password: serverSecrets(s.name).password })),
  'POST /api/look': async b => { // what is on this server, for the settings screen
    getServer(b.server)
    const { result } = await ask(b.server, 'status')
    const { mode, user } = await access(b.server)
    return { mongodb: !!result.mongodb, postgres: !!result.postgres, access: { mode, user, remembered: isRemembered(b.server) } }
  },
  'POST /api/folders': async b => {
    getServer(b.server)
    let lines
    try { ({ lines } = await askFast(b.server, 'ls', { LS_PATH: b.path || '/' })) } catch (e) {
      if (/^No permission/.test(e.message)) await needRoot(b.server) // asks for the password when that can help
      throw e
    }
    return lines.filter(l => l.kind === 'entry').map(l => { const [, type, size, name] = /^(\S) (\d+) (.*)$/.exec(l.text); return { name, type: type === 'd' ? 'dir' : 'file', size: +size } })
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
  },
  'POST /api/backup': async b => {
    await passwordsFor([b.server])
    if (b.to) startBackup(b.server, b.to); else backupServer(b.server)
    return {}
  },
  'POST /api/backup-all': async () => {
    await passwordsFor(getConfig().servers.map(s => s.name))
    getConfig().servers.forEach(s => backupServer(s.name))
    return {}
  },
  'POST /api/delete': b => { startDelete(b.server, b.to, b.runs); closeView(b.server, b.to); return {} },
  'POST /api/sudo': async b => { await givePassword(hostName(b.host), b.password, b.remember); later(); return {} },
  'POST /api/sudo/ask': b => needRoot(hostName(b.host)).then(() => ({})),
  'POST /api/sudo/skip': b => { skipPassword(hostName(b.host)); return {} },
  'POST /api/sudo/forget': b => { forgetPassword(hostName(b.host)); return {} },
  'POST /api/check': b => { startCheck(b.server, b.to); return {} },
  'POST /api/open': async b => {
    if (!getServer(b.server).to.includes(b.to)) throw new Error('Unknown backup place')
    const all = await openView(b.server, b.to), path = runPath(b.server, b.to, b.run) || all
    showFolder(path); return { path }
  },
  'POST /api/close': b => { closeView(b.server, b.to); return {} },
  'POST /api/stop': b => { stopJob(b.id); return {} },
  'POST /api/browse': b => browse(b.server, b.to, b.run, b.path || '/'),
  'POST /api/restore/prepare': async b => { await passwordsFor([hostName(b.target)]); return { id: prepareRestore(b).id } },
  'POST /api/restore/apply': b => ({ id: applyRestore(b.id, b.confirm).id }),
  'POST /api/restore/discard': b => discardRestore(b.id).then(() => ({})),
}

export function serve(port = getConfig().port) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  const server = createServer(async (req, res) => {
    const json = (code, data) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)) }
    // Other websites open in the browser must not be able to use this app.
    if (!hosts.includes(req.headers.host)) return json(403, { error: 'Wrong address' })
    if (req.headers.origin && !hosts.some(h => req.headers.origin === `http://${h}`)) return json(403, { error: 'Not allowed' })
    const path = new URL(req.url, 'http://x').pathname
    if (path.startsWith('/api/')) {
      const route = routes[`${req.method} ${path}`]
      if (!route) return json(404, { error: 'Not found' })
      if (req.method === 'POST' && req.headers['content-type'] !== 'application/json') return json(415, { error: 'JSON only' })
      try {
        let body = ''
        for await (const c of req) { body += c; if (body.length > 1e6) return json(413, { error: 'Too big' }) }
        return json(200, await route(body ? JSON.parse(body) : {}))
      } catch (e) { return json(400, { error: e.message, needPassword: e.needPassword }) }
    }
    let file = join(DIST, normalize(path))
    if (!file.startsWith(DIST) || !extname(file) || !existsSync(file)) file = join(DIST, 'index.html')
    if (!existsSync(file)) { res.writeHead(500); return res.end('Run "npm run build" first') }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'" })
    res.end(readFileSync(file))
  })
  return new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => { startScheduler(); ok(server) })
  })
}
