import { getServer, getSecrets, parseDuration } from './config.js'
import { prepareHost, agent } from './ssh.js'
import { openRepo, withLock } from './repo.js'
import { jobs, startJob, follow, checkStop, newId } from './jobs.js'

/** Everything the server needs to know to make a backup. */
export function backupVars(s, dest, run) {
  const secrets = getSecrets(), pg = Array.isArray(s.postgres)
  return {
    SERVER: s.name, DEST: dest, RUN: run, FOLDERS: s.folders.join('\n'), SKIP: s.skip.join('\n'),
    MONGO_MODE: s.mongodb, MONGO_MAX_LOCK: parseDuration(s.mongoMaxLock),
    MONGO_URI: secrets.servers[s.name]?.mongoUri || 'mongodb://127.0.0.1:27017/?directConnection=true',
    PG_MODE: pg ? 'list' : s.postgres, PG_LIST: pg ? s.postgres.join('\n') : '',
  }
}

// What the app last saw in each storage, so the screens are fast.
export const known = new Map()
export async function refresh(source, dest) {
  const repo = await openRepo(source, dest)
  const runs = await repo.runs()
  known.set(repo.key, { runs, at: Date.now() })
  return runs
}

// At most 3 backups at the same time.
let active = 0
const waiting = []
async function slot(fn) {
  if (active >= 3) await new Promise(ok => waiting.push(ok)); else active++
  try { return await fn() } finally { const n = waiting.shift(); if (n) n(); else active-- }
}

export function startBackup(name, dest, { auto = false, onLine } = {}) {
  const s = getServer(name)
  if (!s.to.includes(dest)) throw new Error(`${name} does not back up to ${dest}`)
  const run = newId()
  return startJob({ type: 'backup', server: name, to: dest, auto, run, onLine, step: 'Waiting for its turn' }, job => withLock(`${name}>${dest}`, () => slot(async () => {
    checkStop(job)
    job.say('step', 'Connecting')
    await prepareHost(name, { restic: true, root: true })
    const repo = await openRepo(name, dest)
    await repo.create()
    checkStop(job)
    const tunnel = await repo.tunnel()
    const { result } = await follow(job, agent(name, 'backup', port => ({ ...backupVars(s, dest, run), ...repo.vars(port) }), { tunnel, onLine: job.line }))
    job.say('step', 'Checking the result')
    const mine = (await refresh(name, dest)).find(r => r.id === run)
    if (!mine?.complete) throw new Error('The backup finished but is not in the storage')
    return { added: mine.added, bytes: mine.bytes, lockMs: result.lockMs === undefined ? undefined : +result.lockMs }
  })))
}

export const backupServer = (name, opts) => getServer(name).to.map(d => startBackup(name, d, opts))

/** Deletes the chosen backups. Nothing else in the app ever deletes a backup. */
export function startDelete(name, dest, ids) {
  if (!getServer(name).to.includes(dest)) throw new Error('Unknown backup place')
  if (!Array.isArray(ids) || !ids.length) throw new Error('Choose the backups to delete')
  if ([...jobs.values()].some(j => j.status === 'running' && j.type === 'backup' && ids.includes(j.run))) throw new Error('This backup is still running')
  return startJob({ type: 'delete', server: name, to: dest, count: ids.length }, job => withLock(`${name}>${dest}`, async () => {
    job.say('step', 'Reading the backups')
    const repo = await openRepo(name, dest)
    const chosen = (await repo.runs()).filter(r => ids.includes(r.id))
    if (chosen.length !== ids.length) throw new Error('Some of these backups are not there any more. Nothing was deleted.')
    // A timer on the server may be making this one right now.
    if (dest !== 'local' && chosen.some(r => !r.complete && Date.now() - new Date(r.time) < 86400e3)) throw new Error('An unfinished backup from the last 24 hours may still be running. Nothing was deleted.')
    checkStop(job)
    job.say('step', `Deleting ${chosen.length} ${chosen.length === 1 ? 'backup' : 'backups'} and freeing space`)
    try { await repo.remove(chosen.flatMap(r => r.parts.map(p => p.snapshot))) } finally { await refresh(name, dest).catch(() => {}) }
    return { deleted: chosen.map(r => r.time) }
  }))
}

export function startCheck(name, dest) {
  return startJob({ type: 'check', server: name, to: dest }, job => withLock(`${name}>${dest}`, async () => {
    job.say('step', 'Checking the stored data (a random 5%)')
    await (await openRepo(name, dest)).restic('check', '--read-data-subset=5%', '--retry-lock', '10m')
  }))
}
