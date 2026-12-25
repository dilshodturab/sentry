#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { getConfig, getServer, serverSecrets, addServer } from './config.js'
import { backupServer, refresh } from './backup.js'
import { prepareRestore, applyRestore, discardRestore } from './restore.js'
import { stopJob, jobs } from './jobs.js'
import { closeStorage } from './repo.js'

const HELP = `server-backup serve                     open the app at http://127.0.0.1:7420
server-backup add NAME                  add a server from your SSH config
server-backup backup NAME | --all       back up now
server-backup list NAME [--from PLACE]  show backups
server-backup restore NAME --target SERVER [--run ID] [--from PLACE] [--only PATH [--as PATH]] [--no-install] [--yes]
server-backup install-service           start the app when you log in to this computer
server-backup passwords                 show the backup passwords, to save in a password manager`

const [cmd, ...rest] = process.argv.slice(2)
const flag = n => { const i = rest.indexOf('--' + n); if (i < 0) return undefined; const v = rest[i + 1]; return v === undefined || v.startsWith('--') ? true : v }
const name = rest[0]?.startsWith('--') ? undefined : rest[0]
const mb = n => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : (n / 1e6).toFixed(1) + ' MB')
const print = who => (kind, text) => console.log(`[${who}] ${{ step: '→', warn: '! ', error: '✗', info: ' ', site: 'site' }[kind] || ''} ${text}`)

process.on('SIGINT', () => {
  const running = [...jobs.values()].filter(j => j.status === 'running')
  if (cmd === 'serve' || !running.length) process.exit(130)
  console.log('Stopping. The server is cleaning up…')
  running.forEach(j => stopJob(j.id))
})
process.on('SIGTERM', () => process.exit(143))

async function main() {
  if (cmd === 'serve') {
    const { serve } = await import('./server.js')
    const s = await serve()
    console.log(`Open http://127.0.0.1:${s.address().port}`)
    return true
  }
  if (cmd === 'install-service') {
    const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user'), file = join(dir, 'server-backup.service')
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, `[Unit]\nDescription=Server backup app\n\n[Service]\nExecStart="${process.execPath}" "${import.meta.filename}" serve\nRestart=on-failure\nRestartSec=10\n\n[Install]\nWantedBy=default.target\n`)
    execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' })
    execFileSync('systemctl', ['--user', 'enable', '--now', 'server-backup'], { stdio: 'inherit' })
    console.log(`Started. Open http://127.0.0.1:${getConfig().port}`)
    return
  }
  if (cmd === 'add') { addServer(name); console.log(`Added ${name}`); return }
  if (cmd === 'backup') {
    const names = flag('all') ? getConfig().servers.map(s => s.name) : [getServer(name).name]
    const list = names.flatMap(n => backupServer(n, { onLine: print(n) }))
    for (const j of await Promise.all(list.map(j => j.promise))) {
      if (j.status === 'done') console.log(`✓ ${j.server} → ${j.to}: ${mb(j.bytes)}, new data ${mb(j.added)}${j.lockMs === undefined ? '' : `, MongoDB writes waited ${(j.lockMs / 1000).toFixed(1)}s`}`)
      else { console.log(`✗ ${j.server} → ${j.to}: ${j.error}`); process.exitCode = 1 }
    }
    return
  }
  if (cmd === 'list') {
    for (const r of await refresh(getServer(name).name, flag('from') || 'local'))
      console.log(`${r.id}  ${new Date(r.time).toLocaleString()}  ${mb(r.bytes).padStart(9)}  +${mb(r.added)}  ${r.complete ? [r.has.files && 'files', r.has.mongodb && 'mongodb', ...r.has.postgres.map(d => 'pg:' + d)].filter(Boolean).join(' ') : 'NOT COMPLETE'}`)
    return
  }
  if (cmd === 'restore') {
    const to = flag('from') || 'local', target = flag('target')
    if (typeof target !== 'string') throw new Error('Add --target SERVER')
    const run = flag('run') || (await refresh(getServer(name).name, to)).find(r => r.complete)?.id
    if (!run) throw new Error('There is no complete backup')
    const first = await prepareRestore({ server: name, to, run, target, only: flag('only'), onlyTo: flag('as'), install: !flag('no-install') }, print(target)).promise
    if (first.status !== 'waiting') { process.exitCode = 1; return }
    const p = first.preview
    console.log(`\nBackup ${run} → ${target}\n  ${p.newFiles} new files, ${p.changedFiles} files will be replaced, ${p.sameFiles} are the same`)
    p.files.filter(f => f.how === 'changed').slice(0, 30).forEach(f => console.log(`  replace ${f.path}`))
    if (p.mongodb) console.log(`  MongoDB: ${p.mongodb.path} will be replaced (${mb(p.mongodb.bytes)})`)
    if (p.postgres.length) console.log(`  PostgreSQL: these databases will be replaced: ${p.postgres.join(', ')}`)
    let answer = target
    if (!flag('yes')) {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      answer = await rl.question(`\nType ${target} to continue: `); rl.close()
    }
    if (answer !== target) { await discardRestore(first.id); console.log('Nothing was changed'); return }
    const job = await applyRestore(first.id, target, print(target)).promise
    console.log(job.status === 'done' ? `✓ Restored. ${job.warnings.length} warnings.` : `✗ ${job.error}`)
    if (job.status !== 'done') process.exitCode = 1
    return
  }
  if (cmd === 'passwords') { for (const s of getConfig().servers) console.log(`${s.name}\t${serverSecrets(s.name).password}`); return }
  console.log(HELP)
}

main().then(stay => { if (!stay) { closeStorage(); process.exit() } }, e => { console.error(`✗ ${e.message}`); closeStorage(); process.exit(1) })
