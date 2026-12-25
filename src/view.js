// "Open backups": shows every backup as a normal folder with its date, read-only.
// restic makes the folders on the fly, so they use no disk space.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { BIN_DIR, DATA_DIR } from './paths.js'
import { openRepo } from './repo.js'

const ROOT = join(DATA_DIR, 'open'), MOUNTS = join(DATA_DIR, 'mounts')
const views = new Map()
export const viewPath = (source, dest) => views.get(`${source}>${dest}`)?.path || null
/** The folder of one backup in an open view. */
export const runPath = (source, dest, run) => { const v = views.get(`${source}>${dest}`), name = v?.names.get(run); return name ? join(v.path, name) : null }

const pad = n => String(n).padStart(2, '0')
/** 2026-12-25 03-00, in the time of this computer. restic itself would use the server's time zone. */
export function folderName(time) {
  const d = new Date(time)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`
}

const ls = dir => { try { return readdirSync(dir) } catch { return [] } }
const mounted = dir => readFileSync('/proc/self/mountinfo', 'utf8').split('\n').some(l => l.split(' ')[4]?.replace(/\\040/g, ' ') === dir)
// Lazy: it also works while a file manager still shows the folder.
const unmount = dir => { if (mounted(dir)) spawnSync('fusermount3', ['-u', '-z', dir], { stdio: 'ignore' }) }
// Removes only our own links, never anything behind them.
function clearLinks(dir) {
  for (const f of ls(dir)) if (lstatSync(join(dir, f)).isSymbolicLink()) unlinkSync(join(dir, f))
  try { rmdirSync(dir) } catch { /* not there, or the user put something in it */ }
}

/** restic looks for "fusermount", but new systems have only "fusermount3". It is the same tool, so we give it that name. */
export function fusePath(path = process.env.PATH || '/usr/bin') {
  const find = name => path.split(':').filter(Boolean).map(d => join(d, name)).find(f => existsSync(f))
  if (find('fusermount')) return path
  const real = find('fusermount3')
  if (!real) throw new Error('Install the package "fuse3" on this computer to open backups as folders')
  const dir = join(BIN_DIR, 'fuse'), file = join(dir, 'fusermount')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  rmSync(file, { force: true }); symlinkSync(real, file)
  return `${dir}:${path}`
}

function link(path, mount, runs) {
  const names = new Map()
  clearLinks(path)
  mkdirSync(path, { recursive: true, mode: 0o700 })
  for (const r of [...runs].reverse()) {
    const name = folderName(r.time)
    let free = name
    for (let i = 2; ls(path).includes(free); i++) free = `${name} (${i})`
    symlinkSync(join(mount, r.snapshot), join(path, free))
    names.set(r.id, free)
  }
  return names
}

function stop(key) {
  const v = views.get(key)
  if (!v) return
  views.delete(key)
  clearLinks(v.path); unmount(v.mount)
  v.proc.kill('SIGINT')
  setTimeout(() => v.proc.kill('SIGKILL'), 5000).unref()
}
export const closeView = (source, dest) => stop(`${source}>${dest}`)
process.on('exit', () => { for (const k of [...views.keys()]) stop(k) })

const opening = new Map()
export function openView(source, dest) {
  const key = `${source}>${dest}`
  if (!opening.has(key)) opening.set(key, start(key, source, dest).finally(() => opening.delete(key)))
  return opening.get(key)
}

async function start(key, source, dest) {
  const repo = await openRepo(source, dest)
  const runs = (await repo.runs()).filter(r => r.complete)
    .map(r => ({ id: r.id, time: r.time, snapshot: r.parts.find(p => p.part === 'files')?.snapshot })).filter(r => r.snapshot)
  if (!runs.length) throw new Error('There are no backups to open yet')
  const name = dest === 'local' ? source : `${source} on ${dest}`
  const path = join(ROOT, name), mount = join(MOUNTS, name)
  const ready = () => { const have = ls(mount); return runs.every(r => have.includes(r.snapshot)) }
  if (views.has(key)) {
    if (ready()) { views.get(key).names = link(path, mount, runs); return path }
    stop(key) // there is a newer backup
  }
  unmount(mount) // left over from a crash
  mkdirSync(mount, { recursive: true, mode: 0o700 })

  // No lock, so an open folder never blocks deleting an old backup.
  const proc = await repo.spawn(['mount', '--no-lock', '--tag', 'part=files', '--path-template', '%I', mount], { PATH: fusePath() })
  let text = '', ended = false
  proc.stdout.on('data', d => { text = (text + d).slice(-4000) }); proc.stderr.on('data', d => { text = (text + d).slice(-4000) })
  proc.on('error', e => { text = e.message; ended = true })
  proc.on('exit', () => { ended = true; if (views.get(key)?.proc === proc) stop(key) })
  for (let i = 0; i < 300 && !ended; i++) {
    if (/now serving/i.test(text) && ready()) {
      views.set(key, { proc, path, mount, names: link(path, mount, runs) })
      return path
    }
    await new Promise(r => setTimeout(r, 100))
  }
  unmount(mount); proc.kill('SIGKILL')
  throw new Error(`Could not open the backups as folders: ${ended ? text.trim().split('\n').slice(-2).join(' ') : 'restic did not answer in 30 seconds'}`)
}

/** Opens the file manager. The page shows the path too, in case there is no file manager. */
export function showFolder(path) {
  const direct = () => { const p = spawn('xdg-open', [path], { stdio: 'ignore', detached: true }); p.on('error', () => {}); p.unref() }
  // Through systemd it gets the desktop's current settings, and does not stop together with this app.
  const p = spawn('systemd-run', ['--user', '--collect', '--quiet', '-p', 'KillMode=process', 'xdg-open', path], { stdio: 'ignore' })
  p.on('error', direct); p.on('exit', c => { if (c) direct() })
}
