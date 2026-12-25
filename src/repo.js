import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR, KEYS_DIR, readText, writeSafe } from './paths.js'
import { getConfig, getSecrets, editSecrets, serverSecrets } from './config.js'
import { localRestic, localRestServer } from './tools.js'
import { ask, sshTarget } from './ssh.js'
import { groupRuns } from './runs.js'

const run = promisify(execFile)

// ---------- one job at a time for each storage ----------
const queues = new Map()
export function withLock(key, fn) {
  const next = (queues.get(key) || Promise.resolve()).then(fn, fn)
  queues.set(key, next.catch(() => {}))
  return next
}

// ---------- storage on this computer ----------
let rest = null

const freePort = () => new Promise((ok, fail) => {
  const s = createServer().once('error', fail)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) })
})

/** restic's own server, append-only: a server can add backups but not delete them. */
async function restServer(user, password) {
  const { storage } = getConfig()
  const file = join(DATA_DIR, 'htpasswd')
  const text = Object.entries(getSecrets().servers).filter(([, s]) => s.upload)
    .map(([n, s]) => `${n}:{SHA}${createHash('sha1').update(s.upload).digest('base64')}\n`).join('')
  const changed = readText(file) !== text
  if (changed) writeSafe(file, text)
  if (rest && rest.storage !== storage) { rest.proc.kill(); rest = null }
  if (!rest) {
    mkdirSync(storage, { recursive: true, mode: 0o700 })
    const port = await freePort()
    const proc = spawn(await localRestServer(), ['--path', storage, '--listen', `127.0.0.1:${port}`, '--append-only', '--private-repos', '--htpasswd-file', file], { stdio: 'ignore' })
    const me = rest = { proc, port, storage }
    proc.on('exit', () => { if (rest === me) rest = null })
    proc.on('error', () => { if (rest === me) rest = null })
  } else if (changed) rest.proc.kill('SIGHUP')
  const { port } = rest
  for (let i = 0; i < 200; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/${user}/config`, { method: 'HEAD', headers: { authorization: 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64') } })
      if (r.status !== 401) return port
    } catch { /* not ready yet */ }
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('The local backup storage did not start')
}
export const closeStorage = () => { rest?.proc.kill(); rest = null }
process.on('exit', closeStorage)

// ---------- storage on another server ----------
async function sshKey(source) {
  const file = join(KEYS_DIR, source)
  if (!existsSync(file)) await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `server-backup ${source}`, '-f', file])
  return { file, private: readFileSync(file, 'utf8').trimEnd(), public: readFileSync(file + '.pub', 'utf8').trim() }
}

async function remotePlace(source, dest) {
  const id = `${source}>${dest}`
  const saved = getSecrets().places?.[id]
  if (saved) return saved
  const key = await sshKey(source)
  const { remoteStorage, servers } = getConfig()
  const target = await sshTarget(dest)
  const address = servers.find(s => s.name === dest)?.address || target.host
  const user = 'bk-' + source.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) + '-' + createHash('sha1').update(source).digest('hex').slice(0, 6)
  const { result, lines } = await ask(dest, 'storage', { DEST: dest, SOURCE: source, STORAGE_USER: user, STORAGE_ROOT: remoteStorage, PUBKEY: key.public }, { root: true })
  const hostKeys = lines.filter(l => l.kind === 'hostkey').map(l => l.text)
  if (!hostKeys.length) throw new Error(`Could not read the SSH host keys of ${dest}`)
  const place = { user: result.user, repo: result.repo, address, port: target.port, hostKeys }
  editSecrets(s => { s.places = { ...s.places, [id]: place } })
  return place
}
const knownHosts = p => p.hostKeys.map(k => `${p.port === 22 ? p.address : `[${p.address}]:${p.port}`} ${k}`).join('\n')

// ---------- one repository: the backups of one server in one place ----------
export async function openRepo(source, dest) {
  const secret = serverSecrets(source)
  const repo = { source, dest, key: `${source}>${dest}` }
  if (dest === 'local') {
    const path = join(getConfig().storage, source)
    Object.assign(repo, { args: ['-r', path], url: port => `rest:http://127.0.0.1:${port}/${source}/` })
    repo.tunnel = () => restServer(source, secret.upload)
    repo.vars = port => ({ REPO: repo.url(port), RESTIC_PASSWORD: secret.password, RESTIC_REST_USERNAME: source, RESTIC_REST_PASSWORD: secret.upload })
  } else {
    const p = await remotePlace(source, dest), key = await sshKey(source)
    const kh = join(KEYS_DIR, `${source}.${dest}.known_hosts`)
    writeSafe(kh, knownHosts(p) + '\n')
    const cmd = `ssh -F none -i '${key.file}' -o 'UserKnownHostsFile=${kh}' -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -p ${p.port} ${p.user}@${p.address} -s sftp`
    repo.args = ['-r', `sftp:storage:${p.repo}`, '-o', `sftp.command=${cmd}`]
    repo.tunnel = async () => undefined
    repo.vars = () => ({ REPO: `sftp:storage:${p.repo}`, RESTIC_PASSWORD: secret.password, STORAGE_KEY: key.private, STORAGE_KNOWN_HOSTS: knownHosts(p), STORAGE_LOGIN: p.user, STORAGE_ADDR: p.address, STORAGE_PORT: p.port })
  }
  const env = { ...process.env, RESTIC_PASSWORD: secret.password, RESTIC_CACHE_DIR: join(DATA_DIR, 'cache') }
  repo.spawn = async (args, more) => spawn(await localRestic(), [...repo.args, ...args], { env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'pipe'] })
  repo.restic = async (...args) => {
    try {
      const { stdout } = await run(await localRestic(), [...repo.args, ...args], {
        env, maxBuffer: 1 << 29,
      })
      return stdout
    } catch (e) {
      const err = new Error((e.stderr || e.message).trim().split('\n').slice(-3).join(' '))
      err.code = e.code
      throw err
    }
  }
  repo.exists = async () => { try { await repo.restic('cat', 'config', '--no-lock'); return true } catch (e) { if (e.code === 10) return false; throw e } }
  repo.create = async () => { if (!await repo.exists()) await repo.restic('init') }
  repo.snapshots = async () => (await repo.exists() ? JSON.parse(await repo.restic('snapshots', '--json', '--no-lock')) || [] : [])
  repo.runs = async () => groupRuns(await repo.snapshots())
  repo.remove = async ids => {
    await repo.restic('unlock') // removes only locks of programs that are gone
    for (let i = 0; i < ids.length; i += 200) await repo.restic('forget', '--retry-lock', '10m', ...ids.slice(i, i + 200))
    await repo.restic('prune', '--retry-lock', '10m')
  }
  return repo
}

export function diskSpace() {
  const { storage } = getConfig()
  mkdirSync(storage, { recursive: true, mode: 0o700 })
  const f = statfsSync(storage)
  return { path: storage, free: f.bavail * f.bsize, total: f.blocks * f.bsize }
}
