import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DATA_DIR, readText, writeSafe } from './paths.js'
import { getConfig, getSecrets, parseSchedule, lastDue, toCalendar } from './config.js'
import { startBackup, backupVars, refresh, known } from './backup.js'
import { openRepo, withLock, diskSpace } from './repo.js'
import { ask, agent, prepareHost, jobText } from './ssh.js'
import { jobs, readHistory, saveHistory } from './jobs.js'
import { sendAlert, alertFailure } from './alerts.js'

const FILE = join(DATA_DIR, 'schedule.json')
const state = () => ({ since: {}, installed: {}, warned: {}, ...JSON.parse(readText(FILE, '{}')) })
const update = fn => { const s = state(); fn(s); writeSafe(FILE, JSON.stringify(s, null, 2)) }
const HALF_HOUR = 30 * 60e3
export const problems = new Map()

/** Should this backup to the computer start now? Runs late if the computer was off. */
export function isDue({ schedule, since, attempts, now = new Date() }) {
  const plan = parseSchedule(schedule)
  if (!plan) return false
  const due = lastDue(plan, now)
  if (!since || due < new Date(since)) return false // turned on after that time: wait for the next one
  const tries = attempts.filter(a => new Date(a.startedAt) >= due)
  if (tries.some(a => a.status !== 'failed')) return false
  return tries.length === 0 || (tries.length < 3 && now - new Date(tries.at(-1).startedAt) > HALF_HOUR)
}

function tickLocal() {
  const { servers } = getConfig(), history = readHistory()
  for (const s of servers) {
    if (!s.to.includes('local')) continue
    const st = state().since[s.name]
    if (st?.schedule !== s.schedule) { update(x => { x.since[s.name] = { schedule: s.schedule, at: new Date().toISOString() } }); continue }
    if ([...jobs.values()].some(j => j.type === 'backup' && j.server === s.name && j.to === 'local' && j.status === 'running')) continue
    const attempts = history.filter(h => h.type === 'backup' && h.server === s.name && h.to === 'local')
    if (isDue({ schedule: s.schedule, since: st.at, attempts })) startBackup(s.name, 'local', { auto: true })
  }
}

/** Backups from server to server run from a timer on the server, so the computer can be off. */
let syncing = null, again = false
export function syncTimers() {
  if (syncing) { again = true; return syncing }
  syncing = doSync().finally(() => { syncing = null; if (again) { again = false; syncTimers().catch(() => {}) } })
  return syncing
}
async function doSync() {
  const { servers } = getConfig(), wanted = new Map(), { telegram } = getSecrets()
  for (const s of servers) for (const d of s.to) if (d !== 'local' && s.schedule !== 'off') wanted.set(`${s.name}>${d}`, s)
  for (const key of new Set([...wanted.keys(), ...Object.keys(state().installed)])) {
    const [name, dest] = key.split('>'), s = wanted.get(key)
    try {
      if (!s) {
        await ask(name, 'schedule', { DEST: dest, CALENDAR: '' }, { root: true })
        update(x => { delete x.installed[key] })
      } else {
        const repo = await openRepo(name, dest)
        const calendar = toCalendar(parseSchedule(s.schedule))
        const text = jobText({ ...backupVars(s, dest, 'auto'), ...repo.vars(), ...(telegram?.token && telegram.chat && { TELEGRAM_TOKEN: telegram.token, TELEGRAM_CHAT: telegram.chat }) })
        const hash = createHash('sha256').update(calendar + text).digest('hex')
        if (state().installed[key] !== hash) {
          await prepareHost(name, { restic: true, root: true })
          await withLock(key, () => repo.create())
          await agent(name, 'schedule', { DEST: dest, JOB_TEXT: text, CALENDAR: `${calendar} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`, CALENDAR_PLAIN: calendar }).done
          update(x => { x.installed[key] = hash })
        }
      }
      problems.delete(key)
    } catch (e) { problems.set(key, `The timer on ${name} is not up to date: ${e.message}`) }
  }
}

/** Reads the results of backups that ran without this computer. */
export async function collectResults() {
  const { servers } = getConfig()
  for (const s of servers) {
    const dests = s.to.filter(d => d !== 'local')
    if (!dests.length || s.schedule === 'off') continue
    let lines
    try { ({ lines } = await ask(s.name, 'status', {}, { root: true })) } catch (e) { problems.set(s.name, e.message); continue }
    problems.delete(s.name)
    const seen = new Set(readHistory().map(h => h.run))
    for (const l of lines.filter(x => x.kind === 'last')) {
      const [dest, time, run, text] = l.text.split('\t')
      if (!dests.includes(dest) || seen.has(run) || [...jobs.values()].some(j => j.run === run)) continue
      const ok = text === 'ok', at = new Date(+time * 1000).toISOString()
      const entry = { id: run, type: 'backup', server: s.name, to: dest, auto: true, run, status: ok ? 'done' : 'failed', startedAt: at, endedAt: at, error: ok ? undefined : text.replace(/^failed /, ''), warnings: [] }
      if (ok) {
        try {
          const r = (await refresh(s.name, dest)).find(x => x.id === run)
          Object.assign(entry, { added: r?.added, bytes: r?.bytes })
        } catch (e) { entry.warnings.push(`The size of this backup could not be read: ${e.message}`) }
      }
      saveHistory(entry)
      if (!ok) await alertFailure(entry).catch(() => {})
    }
  }
}

/** How much the backups grow, and how many days of space are left. */
export function forecast() {
  const disk = diskSpace(), month = Date.now() - 30 * 86400e3
  let perDay = 0
  for (const [key, { runs }] of known) {
    if (!key.endsWith('>local')) continue
    const done = runs.filter(r => r.complete)
    const later = done.slice(0, -1).filter(r => new Date(r.time) > month) // without the big first backup
    if (!later.length) continue
    const from = new Date(done[later.length].time)
    perDay += later.reduce((n, r) => n + r.added, 0) / Math.max(1, (new Date(done[0].time) - from) / 86400e3)
  }
  const daysLeft = perDay > 0 ? Math.floor(disk.free / perDay) : null
  return { ...disk, perDay, daysLeft, low: disk.free / disk.total < 0.1 || (daysLeft !== null && daysLeft < 14) }
}

async function daily() {
  const today = new Date().toDateString(), st = state(), f = forecast()
  if (f.low && st.warned.disk !== today) {
    update(x => { x.warned.disk = today })
    await sendAlert('Backup disk is almost full', `${Math.round(f.free / 1e9)} GB free${f.daysLeft === null ? '' : `, about ${f.daysLeft} days`}`).catch(() => {})
  }
  const history = readHistory()
  for (const s of getConfig().servers) {
    const plan = parseSchedule(s.schedule)
    if (!plan) continue
    for (const d of s.to) {
      const last = history.filter(h => h.type === 'backup' && h.server === s.name && h.to === d && h.status === 'done').at(-1)
      const key = `late ${s.name}>${d}`, limit = (plan.weekday === null ? 2 : 9) * 86400e3
      if (last && Date.now() - new Date(last.endedAt) > limit && st.warned[key] !== today) {
        update(x => { x.warned[key] = today })
        await sendAlert(`No new backup of ${s.name}`, `The last good backup to ${d === 'local' ? 'this computer' : d} was ${last.endedAt.slice(0, 10)}`).catch(() => {})
      }
    }
  }
}

export function startScheduler() {
  const safe = fn => async () => { try { await fn(); problems.delete(fn.name) } catch (e) { problems.set(fn.name, e.message) } }
  const loadKnown = async () => {
    for (const s of getConfig().servers) for (const d of s.to) if (!known.has(`${s.name}>${d}`)) await refresh(s.name, d).catch(e => problems.set(`${s.name}>${d}`, e.message))
  }
  const hourly = async () => { await safe(syncTimers)(); await safe(collectResults)(); await safe(daily)() }
  safe(loadKnown)().then(hourly)
  setInterval(safe(tickLocal), 60e3); setTimeout(safe(tickLocal), 5e3)
  setInterval(hourly, 3600e3)
}
