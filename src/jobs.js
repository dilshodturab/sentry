import { randomBytes } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { HISTORY_FILE, readText } from './paths.js'
import { alertFailure } from './alerts.js'

export const jobs = new Map()
export const newId = () => new Date().toISOString().replace(/[-:]|\.\d+/g, '') + '-' + randomBytes(3).toString('hex')

export const readHistory = () => readText(HISTORY_FILE).split('\n').filter(Boolean)
  .flatMap(l => { try { return [JSON.parse(l)] } catch { return [] } })
export const saveHistory = e => appendFileSync(HISTORY_FILE, JSON.stringify(e) + '\n', { mode: 0o600 })

/** Runs fn(job) and keeps its steps, warnings and result. */
export function startJob(info, fn) {
  const job = { id: newId(), status: 'running', startedAt: new Date().toISOString(), step: 'Starting', log: [], warnings: [], progress: null, ...info }
  Object.defineProperty(job, 'stop', { value: null, writable: true, enumerable: false })
  const add = (kind, text) => { job.log.push({ kind, text, at: Date.now() }); if (job.log.length > 400) job.log.shift(); job.onLine?.(kind, text) }
  job.say = (kind, text) => {
    if (kind === 'step') { job.step = text; job.progress = null; job.current = [] }
    if (kind === 'warn') job.warnings.push(text)
    add(kind, text)
  }
  job.line = e => {
    if (e.kind === 'restic') {
      const d = e.data
      if (d.message_type === 'status') job.progress = { percent: d.percent_done ?? 0, done: d.bytes_done ?? d.bytes_restored ?? 0, total: d.total_bytes ?? 0, left: d.seconds_remaining ?? null }
      if (d.message_type === 'status') job.current = d.current_files ?? []
      if (d.message_type === 'verbose_status' && ['new', 'modified'].includes(d.action)) {
        const f = job.files ||= { new: 0, modified: 0, list: [] }
        f[d.action]++
        f.list.unshift({ n: f.new + f.modified, how: d.action, path: d.item, size: d.data_size })
        if (f.list.length > 100) f.list.pop()
      }
    } else if (['step', 'warn', 'info', 'site'].includes(e.kind)) job.say(e.kind, e.text)
  }
  jobs.set(job.id, job)
  job.promise = (async () => {
    try {
      Object.assign(job, await fn(job))
      job.status = job.status === 'running' ? 'done' : job.status
    } catch (e) {
      job.status = 'failed'; job.error = e.message
      add('error', e.message)
    }
    job.endedAt = new Date().toISOString(); job.progress = null; job.current = []; job.files = null; job.stop = null
    if (job.status !== 'waiting') record(job)
    if (job.status === 'failed' && job.type === 'backup' && job.error !== 'Stopped') await alertFailure(job).catch(() => {})
    for (const j of [...jobs.values()].slice(0, -60)) if (!['running', 'waiting'].includes(j.status)) jobs.delete(j.id)
    return job
  })()
  return job
}

export function record(job) {
  const { id, type, server, to, target, auto, run, status, startedAt, endedAt, error, warnings, added, bytes, lockMs, sites, only, deleted } = job
  saveHistory({ id, type, server, to, target, auto, run, status, startedAt, endedAt, error, warnings, added, bytes, lockMs, sites, only, deleted })
}

export const view = j => { const { promise, say, line, onLine, vars, ...rest } = j; return rest }

/** Runs an agent command as part of a job, so that "Stop" works. */
export async function follow(job, handle) {
  if (job.stopping) handle.stop()
  job.stop = handle.stop
  try { return await handle.done } finally { job.stop = null }
}
export function stopJob(id) {
  const j = jobs.get(id)
  if (!j || j.status !== 'running') throw new Error('This job is not running')
  j.stopping = true; j.say('step', 'Stopping and cleaning up'); j.stop?.()
}
export const checkStop = job => { if (job.stopping) throw new Error('Stopped') }
