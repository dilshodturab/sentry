import { prepareHost, agent, ask } from './ssh.js'
import { openRepo } from './repo.js'
import { validName } from './config.js'
import { startJob, follow, jobs, record, checkStop } from './jobs.js'

const full = p => typeof p === 'string' && /^\/[^\n\r\0]+$/.test(p) && !/\/\.\.?(\/|$)/.test(p)

/** Step 1: copy the files to a temporary folder on the target and show what would change. */
export function prepareRestore({ server, to, run, target, only, onlyTo, install = true }, onLine) {
  if (!validName(target)) throw new Error('Choose the server to restore to')
  if (only && !full(only)) throw new Error('Choose a file or folder with its full path')
  if (only && onlyTo && !full(onlyTo)) throw new Error('The new place must be a full path')
  return startJob({ type: 'restore', server, to, target, only, onLine }, async job => {
    const repo = await openRepo(server, to)
    const r = (await repo.runs()).find(x => x.id === run)
    if (!r?.complete) throw new Error('This backup was not found, or it is not complete')
    const part = n => r.parts.find(p => p.part === n)
    const files = part('files'), mongo = part('mongodb')
    const restoreId = job.id
    job.run = run
    job.onlyTo = only ? onlyTo || only : undefined
    const base = {
      SERVER: server, RESTORE_ID: restoreId, FILES_SNAP: files.snapshot, FILES_BYTES: only ? 0 : files.bytes, PATHS: files.paths.join('\n'),
      ONLY: only, ONLY_TO: job.onlyTo, INFO_SNAP: part('manifest').snapshot, INSTALL: install ? 1 : 0,
      ...(!only && mongo && { MONGO_SNAP: mongo.snapshot, MONGO_PATH: mongo.paths[0], MONGO_BYTES: mongo.bytes }),
      ...(!only && part('pg-roles') && {
        PG_ROLES_SNAP: part('pg-roles').snapshot,
        PG_SNAPS: r.parts.filter(p => p.part === 'pg').map(p => `${p.snapshot}\t${p.paths[0].replace(/^\/pg\/(.*)\.dump$/, '$1')}`).join('\n'),
      }),
    }
    job.vars = port => ({ ...base, ...repo.vars(port) })
    job.say('step', `Connecting to ${target}`)
    await prepareHost(target, { restic: true, root: true })
    checkStop(job)
    const { result, lines } = await follow(job, agent(target, 'prepare', job.vars, { tunnel: await repo.tunnel(), onLine: job.line }))
    job.preview = {
      newFiles: +result.newFiles, changedFiles: +result.changedFiles, sameFiles: +result.sameFiles,
      files: lines.filter(l => l.kind === 'preview').map(l => { const [how, path] = l.text.split('\t'); return { how, path } }),
      versions: lines.filter(l => l.kind === 'version').map(l => l.text),
      mongodb: base.MONGO_SNAP ? { path: base.MONGO_PATH, bytes: base.MONGO_BYTES } : null,
      postgres: only ? [] : r.has.postgres, time: r.time,
    }
    return { status: 'waiting', step: 'Waiting for you to confirm' }
  })
}

const waiting = id => {
  const j = jobs.get(id)
  if (j?.type !== 'restore' || j.status !== 'waiting') throw new Error('This restore is not waiting for a confirmation')
  return j
}

/** Step 2: after the confirmation, replace files and databases. */
export function applyRestore(id, confirm, onLine) {
  const first = waiting(id)
  if (confirm !== first.target) throw new Error(`Type the server name "${first.target}" to confirm`)
  first.status = 'confirmed'
  const { server, to, target, only, run, preview } = first
  return startJob({ type: 'restore', server, to, target, only, run, preview, onLine }, async job => {
    await prepareHost(target, { root: true })
    const repo = await openRepo(server, to)
    const { lines } = await follow(job, agent(target, 'apply', first.vars, { tunnel: await repo.tunnel(), onLine: job.line }))
    return { sites: lines.filter(l => l.kind === 'site').map(l => { const [code, name] = l.text.split(' '); return { name, code: +code, ok: +code > 0 && +code < 500 } }) }
  })
}

export async function discardRestore(id) {
  const j = waiting(id)
  j.status = 'cancelled'; record(j)
  await ask(j.target, 'discard', { RESTORE_ID: j.id }, { root: true })
}

/** What is in one folder of a backup. For the path of a file it is that file. */
export async function browse(server, to, run, path) {
  if (path !== '/' && !full(path)) throw new Error('Path not valid')
  const repo = await openRepo(server, to)
  const files = (await repo.runs()).find(r => r.id === run)?.parts.find(p => p.part === 'files')
  if (!files) throw new Error('Backup not found')
  return (await repo.restic('ls', '--json', '--no-lock', files.snapshot, path)).split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(n => (n.struct_type === 'node' || n.message_type === 'node') && (n.path === path ? n.type !== 'dir' : n.path.slice(0, n.path.lastIndexOf('/')) === (path === '/' ? '' : path)))
    .map(n => ({ name: n.name, path: n.path, type: n.type, size: n.size }))
}
