import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readFileSync, readdirSync, statSync, createReadStream } from 'node:fs'
import { validName, getSecrets, editSecrets } from './config.js'
import { resticFor } from './tools.js'

const run = promisify(execFile)
const AGENT = join(import.meta.dirname, '../agent/agent.sh')
const sshConfig = () => (process.env.SERVER_BACKUP_SSH_CONFIG ? ['-F', process.env.SERVER_BACKUP_SSH_CONFIG] : [])

// ControlMaster is off because a shared connection reports forwarded ports differently.
const OPTS = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
  '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'LogLevel=INFO', '-o', 'ExitOnForwardFailure=yes']
const args = (host, extra, cmd) => {
  if (!validName(host)) throw new Error(`Server name not valid: ${host}`)
  return [...sshConfig(), ...OPTS, ...extra, host, cmd]
}
const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`

export function sshError(text, host) {
  const t = text.replace(/\[sudo[^\]]*\][^:\n]*: ?/g, '').split(/\r?\n/).filter(l => l && !/^(Allocated port|Warning: Permanently|\*\*)/.test(l)).slice(-3).join(' ')
  if (/Host key verification failed/i.test(t)) return `Your computer does not know ${host} yet. Run "ssh ${host}" once in a terminal and accept its key.`
  if (/Permission denied/i.test(t)) return `${host} refused the SSH login. Check that "ssh ${host}" works without typing a password (a key with a passphrase must be in ssh-agent).`
  return t || `The SSH connection to ${host} ended`
}

// ---------- working as root ----------
// Most cloud servers let you log in only as a normal user. Then everything runs through sudo.
/** The person must type a password. The web page sees `needPassword` and asks for it. */
export class NeedPassword extends Error {
  constructor(host, user, wrong) {
    super(wrong ? `${host} did not accept the sudo password of ${user}` : `${host} needs the sudo password of ${user}. Type it in the settings of this server; tick "Remember" for backups by schedule.`)
    this.needPassword = { host, user, wrong: !!wrong }
  }
}
const typed = new Map(), accessOf = new Map()
const savedPassword = host => typed.get(host) ?? getSecrets().sudo?.[host]

/**
 * How we work on this server: "root" (logs in as root), "sudo" (with `password`, or without one),
 * "locked" (sudo wants a password that we do not have) or "limited" (only what the user may do).
 */
export async function access(host) {
  const have = accessOf.get(host)
  if (have && Date.now() - have.at < 600e3) return have
  // -k: do not count a sudo login that is still valid from another command.
  const out = await simple(host, null, `sh -c 'if [ "$(id -u)" = 0 ]; then m=root; elif ! command -v sudo >/dev/null 2>&1; then m=none; elif sudo -k -n bash -c true >/dev/null 2>&1; then m=free; else m=asks; fi; echo "@@access $m $(id -un)"'`)
  const [, found, user] = /^@@access (\S+) (.*)$/m.exec(out) || []
  if (!found) throw new Error(`${host} gave an answer that the app does not understand`)
  const password = found === 'asks' ? savedPassword(host) : undefined
  const mode = found === 'root' ? 'root' : found === 'free' || password !== undefined ? 'sudo' : found === 'none' || getSecrets().limited?.[host] ? 'limited' : 'locked'
  const a = { mode, user, password, at: Date.now(), sent: have?.mode === mode && have.sent }
  accessOf.set(host, a)
  return a
}
export async function needRoot(host) {
  const a = await access(host)
  if (a.mode === 'locked') throw new NeedPassword(host, a.user)
  return a
}

export async function givePassword(host, password, remember) {
  if (typeof password !== 'string' || !password || /[\r\n\0]/.test(password)) throw new Error('Type the password')
  accessOf.delete(host)
  const { user } = await access(host)
  await new Promise((ok, fail) => {
    const p = spawn('ssh', args(host, [], 'env LC_ALL=C sudo -k -S bash -c true'), { stdio: ['pipe', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', d => { err += d }); p.stdin.on('error', () => {}); p.on('error', fail)
    p.on('close', c => {
      if (c === 0) ok()
      else if (/not in the sudoers|not allowed|may not run/i.test(err)) fail(new Error(`${user} may not use sudo on ${host}. Log in as root, or give ${user} sudo rights.`))
      else fail(DENIED.test(err) ? new Error('This password is not correct') : new Error(sshError(err, host)))
    })
    p.stdin.end(password + '\n')
  })
  forgetPassword(host)
  if (remember) editSecrets(s => { s.sudo = { ...s.sudo, [host]: password } }); else typed.set(host, password)
}
export function forgetPassword(host) {
  typed.delete(host); accessOf.delete(host)
  editSecrets(s => { if (s.sudo) delete s.sudo[host]; if (s.limited) delete s.limited[host] })
}
/** The person chose to go on without root rights. */
export function skipPassword(host) {
  forgetPassword(host)
  editSecrets(s => { s.limited = { ...s.limited, [host]: true } })
}
export const isRemembered = host => getSecrets().sudo?.[host] !== undefined

const DENIED = /try again|incorrect (password|authentication)|password is required|no password was provided|authentication failed|not in the sudoers|not allowed|may not run/i

/**
 * Starts ssh. With sudo, the password is the first line of stdin, so it is never in a process list.
 * We send nothing else until the root shell says "ready", so after a wrong password sudo can never read
 * our data as the next try. The shell drops everything before __BEGIN__, in case sudo did not read the password.
 */
function open(host, a, extra, cmd) {
  const sudo = a?.mode === 'sudo'
  const inner = `unset LC_ALL; HOME=~root; export HOME; cd; echo "@@ready 1"; while IFS= read -r l; do [ "$l" = __BEGIN__ ] && break; done; ${cmd}`
  const p = spawn('ssh', args(host, extra, sudo ? `env LC_ALL=C sudo -k ${a.password === undefined ? '-n' : '-S'} bash -c ${quote(inner)}` : cmd), { stdio: ['pipe', 'pipe', 'pipe'] })
  p.stdin.on('error', () => {})
  p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8')
  let err = '', out = '', isReady = !sudo
  p.ready = new Promise(ok => {
    if (!sudo) return ok()
    p.stdout.on('data', d => { if (!isReady) { out += d; if (/^@@ready 1$/m.test(out)) { isReady = true; p.stdin.write('__BEGIN__\n'); ok() } } })
  })
  p.stderr.on('data', d => {
    err = (err + d).slice(-8000)
    if (!isReady && DENIED.test(err)) { p.denied = true; p.stdin.end() }
  })
  p.failure = () => {
    if (!p.denied) return new Error(sshError(err, host))
    if (a.password !== undefined) forgetPassword(host); else accessOf.delete(host)
    return new NeedPassword(host, a.user, a.password !== undefined)
  }
  if (sudo && a.password !== undefined) p.stdin.write(a.password + '\n')
  return p
}

const simple = (host, a, cmd, input) => new Promise((ok, fail) => {
  const p = open(host, a, [], cmd)
  let out = ''
  p.stdout.on('data', d => { out += d })
  p.on('error', fail)
  p.on('close', c => (c === 0 ? ok(out) : fail(p.failure())))
  p.ready.then(() => { if (input?.pipe) input.pipe(p.stdin); else p.stdin.end(input ?? '') })
})

const sha = f => new Promise((ok, fail) => { const h = createHash('sha256'); createReadStream(f).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', fail) })

/** Puts the script (and restic, when asked) on the server. With `root`, a missing sudo password is an error. */
export async function prepareHost(host, { restic = false, root = false } = {}) {
  const a = await (root ? needRoot(host) : access(host))
  const script = readFileSync(AGENT)
  const out = await simple(host, a, 'umask 077; mkdir -p ~/.server-backup && cd ~/.server-backup && cat > agent.new.$$ && mv agent.new.$$ agent.sh && uname -m && (sha256sum restic 2>/dev/null || echo none)', script)
  a.sent = true
  if (!restic) return
  const [arch, sum] = out.trim().split('\n').slice(-2)
  const file = await resticFor(arch)
  if (sum.split(' ')[0] !== await sha(file))
    await simple(host, a, 'umask 077; cd ~/.server-backup && cat > restic.new.$$ && chmod 700 restic.new.$$ && mv restic.new.$$ restic', createReadStream(file))
}

/**
 * Runs one agent command. The job settings go through stdin, so passwords never show
 * in the process list. `tunnel` is a local port that the server gets to use.
 * Returns { done, stop }. `vars` may be a function of the tunnel port.
 */
export function agent(host, command, vars, { tunnel, onLine = () => {} } = {}) {
  const p = open(host, accessOf.get(host), tunnel ? ['-R', `127.0.0.1:0:127.0.0.1:${tunnel}`] : [], `exec bash ~/.server-backup/agent.sh ${command}`)
  let err = '', buf = '', beat, sent = false, stopped = false, problem = ''
  const result = {}, lines = []
  const send = async port => {
    if (sent) return
    sent = true
    await p.ready
    if (stopped) return
    p.stdin.write(jobText(typeof vars === 'function' ? vars(port) : vars) + '__END__\n')
    beat = setInterval(() => p.stdin.write('\n'), 10_000)
  }
  p.stderr.on('data', d => {
    err = (err + d).slice(-8000)
    const m = tunnel && /Allocated port (\d+) for remote forward/.exec(err)
    if (m) send(+m[1])
  })
  if (!tunnel) send()
  p.stdout.on('data', d => {
    buf += d
    const all = buf.split('\n'); buf = all.pop()
    for (const l of all) {
      let e
      if (l.startsWith('@@')) { const i = l.indexOf(' '); e = { kind: l.slice(2, i), text: l.slice(i + 1) } }
      else if (l.startsWith('{')) { try { e = { kind: 'restic', data: JSON.parse(l) } } catch { continue } } else continue
      if (e.kind === 'result') { const i = e.text.indexOf(' '); result[e.text.slice(0, i)] = e.text.slice(i + 1) }
      else if (e.kind === 'error') problem = e.text
      if (e.kind !== 'restic') lines.push(e)
      onLine(e)
    }
  })
  const done = new Promise((ok, fail) => {
    p.on('error', fail)
    p.on('close', code => {
      clearInterval(beat)
      if (code === 0) ok({ result, lines })
      else if (stopped && !/MONGODB/.test(problem)) fail(new Error('Stopped'))
      else fail(problem ? Object.assign(new Error(problem), { fromServer: true }) : p.failure())
    })
  })
  done.catch(() => {})
  // Closing stdin tells the server to clean up (and unlock MongoDB). Give it time to do so.
  const stop = () => { stopped = true; clearInterval(beat); p.stdin.end(); setTimeout(() => p.kill(), 120_000).unref() }
  return { done, stop }
}

export const jobText = vars => Object.entries(vars).filter(([, v]) => v !== undefined && v !== null)
  .map(([k, v]) => `export ${k}=${quote(v)}\n`).join('')

/** Quick command without a tunnel. */
export async function ask(host, command, vars = {}, opts) {
  await prepareHost(host, opts)
  return agent(host, command, vars).done
}

/** Like ask, but sends the script only the first time, so opening folders is faster. */
export async function askFast(host, command, vars = {}) {
  if ((await access(host)).sent) {
    try { return await agent(host, command, vars).done } catch (e) { if (e.fromServer || e.needPassword) throw e /* else maybe the script is gone: do it the full way */ }
  }
  return ask(host, command, vars)
}

export async function sshTarget(host) {
  const { stdout } = await run('ssh', [...sshConfig(), '-G', host])
  const get = k => new RegExp(`^${k} (.*)$`, 'm').exec(stdout)?.[1]
  return { host: get('hostname'), port: +get('port') || 22 }
}

/** Host names in ~/.ssh/config, for the "add server" list. */
export function sshHosts(file = process.env.SERVER_BACKUP_SSH_CONFIG || join(homedir(), '.ssh/config'), depth = 0) {
  let text
  try { text = readFileSync(file, 'utf8') } catch { return [] }
  const found = []
  for (const line of text.split('\n')) {
    const m = /^\s*(Host|Include)[\s=]+(.+?)\s*$/i.exec(line)
    if (!m) continue
    for (const w of m[2].split(/\s+/)) {
      if (m[1].toLowerCase() === 'host') { if (validName(w)) found.push(w) } else if (depth < 4) {
        const path = w.startsWith('~') ? homedir() + w.slice(1) : w.startsWith('/') ? w : join(homedir(), '.ssh', w)
        for (const f of expand(path)) found.push(...sshHosts(f, depth + 1))
      }
    }
  }
  return [...new Set(found)]
}
function expand(path) {
  if (!path.includes('*')) return [path]
  const dir = dirname(path), re = new RegExp('^' + path.slice(dir.length + 1).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
  try { return readdirSync(dir).filter(f => re.test(f)).map(f => join(dir, f)).filter(f => statSync(f).isFile()) } catch { return [] }
}
