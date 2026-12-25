// Full test on this computer: two private SSH servers, a real MongoDB with login, keyfile and
// replica set, and a real PostgreSQL. It never touches your real servers or settings.
//   E2E_MONGO=dir with mongod   E2E_MONGOSH=dir with mongosh   E2E_PG=dir with initdb and postgres
//   E2E_BIN=folder with already downloaded restic tools (optional)
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, chmodSync, symlinkSync, existsSync, statSync, readlinkSync, readdirSync, cpSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { E2E_MONGO, E2E_MONGOSH, E2E_PG, E2E_BIN } = process.env
assert(E2E_MONGO && E2E_MONGOSH && E2E_PG, 'Set E2E_MONGO, E2E_MONGOSH and E2E_PG')
const T = mkdtempSync(join(tmpdir(), 'sb-e2e-')), at = (...p) => join(T, ...p)
const CLI = join(import.meta.dirname, '../src/cli.js')
const env = { ...process.env, SERVER_BACKUP_HOME: at('app'), SERVER_BACKUP_SSH_CONFIG: at('ssh_config') }
const sh = (cmd, o = {}) => execFileSync('bash', ['-c', cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...o })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const PORT = 20000 + (process.pid * 20) % 20000, MP = PORT + 5, PG1 = PORT + 6, PG2 = PORT + 7
const ROOT = at('disk'), DB = join(ROOT, 'mongodb'), CONF = join(ROOT, 'etc/mongod.conf')
const URI = `mongodb://backup:b%40ck@127.0.0.1:${MP}/admin?directConnection=true`
const procs = []
const PASSWORD = `pa ss'"$1\\n@@ready 1`
const SUDO = String.raw`#!/bin/bash
# Stands in for sudo: like the real one it reads the password byte by byte from stdin and allows 3 tries.
[ "$1" = -k ] || { echo "sudo: unexpected $1" >&2; exit 9; }
case $2 in
  -n) echo 'sudo: a password is required' >&2; exit 1 ;;
  -S) for i in 1 2 3; do
        printf '[sudo] password for me: ' >&2
        IFS= read -r p || { echo 'sudo: no password was provided' >&2; exit 1; }
        [ "$p" = "$(cat @T@/sudo-password)" ] && break
        echo "$p" >> @T@/sudo-wrong
        [ $i = 3 ] && { echo 'sudo: 3 incorrect password attempts' >&2; exit 1; }
        echo 'Sorry, try again.' >&2
      done ;;
esac
shift 2
chmod 700 @SECRET@
"${"${"}@//\~root/@T@/root3}"; rc=$?
chmod 000 @SECRET@
exit $rc
`.replaceAll('@T@', T).replaceAll('@SECRET@', at('disk3/secret'))
// E2E_PART=backup or restore runs one half, so both can run at the same time.
const part = n => ({ timeout: 60000, skip: !!process.env.E2E_PART && process.env.E2E_PART !== n })

function cli(args, { onLine } = {}) {
  const p = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  const eat = d => { out += d; if (onLine) String(d).split('\n').forEach(l => onLine(l, p)) }
  p.stdout.on('data', eat); p.stderr.on('data', eat)
  return new Promise(ok => p.on('close', code => ok({ code, out })))
}
const good = async args => { const r = await cli(args); assert.equal(r.code, 0, r.out); return r.out }
const mongo = (js, uri = URI) => execFileSync(join(E2E_MONGOSH, 'mongosh'), [uri, '--quiet', '--norc', '--eval', js], { encoding: 'utf8', env: { ...process.env, HOME: at('mhome') } }).trim()
const locked = () => mongo('db.adminCommand({currentOp:1}).fsyncLock === true') === 'true'
const psql = (port, db, q) => sh(`psql -X -h 127.0.0.1 -p ${port} -d '${db}' -Atc "${q}"`).trim()
const settings = text => writeFileSync(at('app/config/settings.yml'), text)
const yml = (extra = '', to = '[local]') => `storage: ${at('app/data/repos')}
defaults:
  folders: [${join(ROOT, 'root')}, ${join(ROOT, 'www')}, ${join(ROOT, 'missing')}]
  skip: [node_modules]
servers:
  - name: server-1
    to: ${to}
    mongodb: lock
    postgres: all
${extra}  - name: server-2
  - name: server-3
    folders: [${at('disk3')}]
`

test.before(async () => {
  for (const d of ['bin', 'mhome', 'ssh', 'home1', 'home2', 'app/config', 'app/data/bin', 'disk/root/app/node_modules/x', 'disk/www/site', 'disk/etc', 'disk/mongodb']) mkdirSync(at(d), { recursive: true })
  if (E2E_BIN) for (const f of readdirSync(E2E_BIN)) cpSync(join(E2E_BIN, f), at('app/data/bin', f))
  writeFileSync(at('bin/systemctl'), `#!/bin/bash
echo "$*" >> ${at('systemctl.log')}
case "$1 $2" in
  "start mongod") exec mongod --config ${CONF} --fork >/dev/null ;;
  "stop mongod") [ -s ${DB}/mongod.lock ] && p=$(cat ${DB}/mongod.lock) && kill $p && while kill -0 $p 2>/dev/null; do sleep 0.2; done; exit 0 ;;
esac
exit 0
`); chmodSync(at('bin/systemctl'), 0o755)
  sh(`cd ${at('ssh')}; ssh-keygen -q -t ed25519 -N '' -f host; ssh-keygen -q -t ed25519 -N '' -f me; cp me.pub auth
    for n in 1 2 3; do echo "[127.0.0.1]:$((${PORT} + n)) $(cut -d' ' -f1,2 host.pub)" >> known; done`)
  for (const d of ['home3', 'root3', 'bin3', 'disk3/secret']) mkdirSync(at(d), { recursive: true })
  writeFileSync(at('disk3/secret/plan.txt'), 'only root'); chmodSync(at('disk3/secret'), 0)
  writeFileSync(at('sudo-password'), PASSWORD); writeFileSync(at('bin3/sudo'), SUDO, { mode: 0o755 })
  for (const n of [1, 2, 3]) {
    writeFileSync(at(`ssh/sshd${n}`), `Port ${PORT + n}
ListenAddress 127.0.0.1
HostKey ${at('ssh/host')}
AuthorizedKeysFile ${at('ssh/auth')}
StrictModes no
UsePAM no
PidFile none
Subsystem sftp internal-sftp
SetEnv HOME=${at('home' + n)} PATH=${n === 3 ? at('bin3') + ':' : ''}${at('bin')}:${E2E_MONGO}:${E2E_MONGOSH}:/usr/bin MONGOD_CONF=${n === 3 ? '/none' : CONF} UNIT_DIR=${at('units' + n)} AUTHORIZED_KEYS=${at('ssh/auth')} SSH_HOST_KEYS=${at('ssh/host.pub')} PGHOST=127.0.0.1 PGPORT=${n === 1 ? PG1 : PG2}
`)
    mkdirSync(at('units' + n))
    procs.push(spawn('/usr/bin/sshd', ['-D', '-e', '-f', at(`ssh/sshd${n}`)], { stdio: 'ignore' }))
  }
  writeFileSync(at('ssh_config'), [1, 2, 3].map(n => `Host server-${n}\n  HostName 127.0.0.1\n  Port ${PORT + n}\n  IdentityFile ${at('ssh/me')}\n  UserKnownHostsFile ${at('ssh/known')}\n`).join(''))
  // files
  writeFileSync(join(ROOT, 'root/app/index.js'), 'console.log(1)\n'); writeFileSync(join(ROOT, 'root/app/node_modules/x/skip.js'), 'x')
  writeFileSync(join(ROOT, 'root/app/run it [1].sh'), '#!/bin/sh\n'); chmodSync(join(ROOT, 'root/app/run it [1].sh'), 0o750)
  writeFileSync(join(ROOT, 'www/site/index.html'), '<h1>site</h1>'); symlinkSync('site', join(ROOT, 'www/current'))
  // MongoDB with login, keyfile and replica set
  writeFileSync(join(ROOT, 'etc/key'), 'c2VjcmV0c2VjcmV0c2VjcmV0'); chmodSync(join(ROOT, 'etc/key'), 0o400)
  writeFileSync(CONF, `storage:
  dbPath: ${DB}   # data
  wiredTiger:
    engineConfig:
      cacheSizeGB: 0.5
systemLog:
  destination: file
  path: ${at('mongod.log')}
net:
  port: ${MP}
  bindIp: 127.0.0.1
  unixDomainSocket:
    enabled: false
security:
  keyFile: "${join(ROOT, 'etc/key')}"
replication:
  replSetName: rs0
`)
  for (const [n, port] of [[1, PG1], [2, PG2]]) {
    sh(`'${E2E_PG}/initdb' -D ${at('pg' + n)} -A trust -U "$(id -un)" >/dev/null && '${E2E_PG}/pg_ctl' -D ${at('pg' + n)} -w -l ${at(`pg${n}.log`)} -o "-p ${port} -c unix_socket_directories='' -c listen_addresses=127.0.0.1" start >/dev/null 2>&1`)
  }
  sh(`${E2E_MONGO}/mongod --config ${CONF} --fork >/dev/null`)
  mongo(`rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:${MP}'}]}); while(!db.hello().isWritablePrimary) sleep(100);
    db.createUser({user:'root',pwd:'r',roles:['root']}); db.auth('root','r');
    db.createUser({user:'backup',pwd:'b@ck',roles:['hostManager','clusterMonitor','readWriteAnyDatabase']});
    const d=db.getSiblingDB('iot'); for(let i=0;i<200;i++) d['dev'+i].insertMany([{i},{i:i+1}])`, `mongodb://127.0.0.1:${MP}/admin?directConnection=true`)
  sh(`psql -X -h 127.0.0.1 -p ${PG1} -d postgres -c "create role shop login password 'pw'" -c 'create database "my shop" owner shop'`)
  sh(`psql -X -h 127.0.0.1 -p ${PG1} -d 'my shop' -c 'create table t(id int primary key, v text)' -c "insert into t select g, 'v'||g from generate_series(1,50000) g" -c 'alter table t owner to shop'`)
  settings(yml())
  writeFileSync(at('app/config/secrets.json'), JSON.stringify({ servers: { 'server-1': { mongoUri: URI } }, limited: { 'server-1': true, 'server-2': true } }))
})
test.after(() => {
  spawnSync('bash', ['-c', `[ -s ${DB}/mongod.lock ] && kill $(cat ${DB}/mongod.lock); for n in 1 2; do '${E2E_PG}/pg_ctl' -D ${at('pg')}$n -m immediate stop; done; sleep 1`], { stdio: 'ignore' })
  procs.forEach(p => p.kill()); if (existsSync(at('disk3/secret'))) chmodSync(at('disk3/secret'), 0o700)
  if (!process.env.E2E_KEEP) rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

test('backup of files, MongoDB and PostgreSQL while MongoDB gets writes', part('backup'), async () => {
  const writer = spawn(join(E2E_MONGOSH, 'mongosh'), [URI, '--quiet', '--norc', '--eval', "const c=db.getSiblingDB('iot').live; while(true){c.insertOne({t:new Date()}); sleep(5)}"], { stdio: 'ignore', env: { ...process.env, HOME: at('mhome') } })
  const out = await good(['backup', 'server-1']).finally(() => writer.kill())
  assert.match(out, /MongoDB writes waited/); assert.match(out, /Not found, skipped: .*missing/)
  assert.equal(locked(), false)
  assert.match(await good(['list', 'server-1']), /files mongodb pg:my shop pg:postgres/)
  assert(!readdirSync(at('home1/.server-backup')).some(f => f.startsWith('work.')), 'work folder is removed')
  assert.equal(sh(`grep -rlE 'b%40ck' ${at('home1')} || true`), '', 'no password stays on the server')
})

test('the second backup sends only changes', part('backup'), async () => {
  const out = await good(['backup', 'server-1'])
  const mb = +/new data ([\d.]+) MB/.exec(out)[1]
  assert(mb < 15, `sent ${mb} MB`)
})

test('a server cannot delete backups', part('backup'), async () => {
  const { openRepo, closeStorage } = await inApp()
  const repo = await openRepo('server-1', 'local'), port = await repo.tunnel(), v = repo.vars(port)
  const count = async () => (await repo.runs()).length
  const before = await count()
  const r = spawnSync(readdirBin('restic'), ['-r', v.REPO, 'forget', '--tag', 'part=files', '--keep-last', '1', '--group-by', 'host'], { env: { ...process.env, ...v, RESTIC_CACHE_DIR: at('c') }, encoding: 'utf8' })
  assert.match(r.stderr + r.stdout, /403|Forbidden|unable to remove/i)
  assert.equal(await count(), before)
  assert.equal((await fetch(`http://127.0.0.1:${port}/server-1/config`)).status, 401)
  closeStorage()
})

// Freezes restic in the second copy, when MongoDB is locked.
const RESTIC1 = `${at('home1')}/.server-backup/restic `
const freeze = () => {
  for (let i = 0; i < 150; i++) {
    if (spawnSync('pkill', ['-STOP', '-f', `^${RESTIC1}.*part=mongodb `]).status === 0) return true
    spawnSync('sleep', ['0.02'])
  }
  return false
}
const thaw = sig => spawnSync('pkill', [sig, '-f', `^${RESTIC1}`])
async function waitUnlocked(max) { const t = Date.now(); while (Date.now() - t < max) { if (!locked()) return; await sleep(200) } assert.fail('MongoDB is still locked') }

for (const [name, pattern] of [
  ['the connection drops', `^ssh -F ${at('ssh_config')} .*agent.sh backup`],
  ['the script on the server is killed', `^bash ${at('home1')}/.server-backup/agent.sh backup`],
]) {
  test(`MongoDB is unlocked when ${name}`, part('backup'), async () => {
    let frozen = false, wasLocked = false, killed
    const r = await cli(['backup', 'server-1'], { onLine: l => {
      if (!/writes are waiting/.test(l) || frozen) return
      frozen = freeze(); wasLocked = locked(); killed = spawnSync('pkill', ['-KILL', '-f', pattern]).status
      if (/server is killed/.test(name)) setTimeout(() => thaw('-KILL'), 6000)
    } })
    assert(frozen, 'restic was frozen'); assert(wasLocked, 'MongoDB was locked'); assert.equal(killed, 0, 'something was killed'); assert.notEqual(r.code, 0)
    await waitUnlocked(15000); thaw('-KILL')
    assert.equal(mongo("db.getSiblingDB('iot').after.insertOne({a:1}).acknowledged"), 'true')
  })
}

test('a lock that takes too long is released and that copy is not used', part('backup'), async () => {
  settings(yml('    mongoMaxLock: 3s\n'))
  let frozen = false
  const r = await cli(['backup', 'server-1'], { onLine: l => { if (/writes are waiting/.test(l) && !frozen) { frozen = freeze(); setTimeout(() => thaw('-CONT'), 5000) } } })
  settings(yml())
  assert(frozen); assert.notEqual(r.code, 0); assert.match(r.out, /longer than the allowed 3s/)
  assert.equal(locked(), false)
  assert.match((await good(['list', 'server-1'])).split('\n')[0], /NOT COMPLETE/)
})

test('"stop" mode starts MongoDB again', part('backup'), async () => {
  settings(yml().replace('mongodb: lock', 'mongodb: stop'))
  await good(['backup', 'server-1'])
  settings(yml())
  assert.equal(mongo("db.getSiblingDB('iot').dev7.countDocuments()"), '2')
})

test('backups are deleted only by hand, and the others stay whole', part('backup'), async () => {
  const { openRepo, startDelete } = await inApp()
  const runs = await (await openRepo('server-1', 'local')).runs(), done = runs.filter(r => r.complete), bad = runs.filter(r => !r.complete)
  assert.equal(done.length, 3); assert(bad.length >= 3) // nothing was removed by the backups themselves
  const oldest = done.at(-1), newest = done[0], ids = [oldest, ...bad].map(r => r.id)
  const wrong = await startDelete('server-1', 'local', [newest.id, 'nope']).promise
  assert.match(wrong.error, /Nothing was deleted/)
  const job = await startDelete('server-1', 'local', ids).promise
  assert.equal(job.status, 'done', job.error)
  const repo = await openRepo('server-1', 'local')
  assert.deepEqual((await repo.runs()).map(r => r.id), done.slice(0, 2).map(r => r.id))
  await repo.restic('check', '--read-data')
})

test('sudo password: asked for, checked, and used', part('backup'), async () => {
  const p = spawn(process.execPath, [CLI, 'serve'], { env, stdio: 'ignore' }), u = `http://127.0.0.1:${PORT + 9}/api/`
  const post = async (path, body) => { const r = await fetch(u + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { ok: r.ok, ...await r.json().then(d => (Array.isArray(d) ? { list: d } : d)) } }
  const secret = { server: 'server-3', path: at('disk3/secret') }
  settings(yml() + `port: ${PORT + 9}\n`)
  try {
    for (let i = 0; i < 50; i++) { await sleep(100); if (await fetch(u + 'state').then(r => r.ok, () => false)) break }
    assert.deepEqual((await post('folders', { ...secret, path: at('disk3') })).list.map(f => f.name), ['secret'])
    const no = await post('folders', secret)
    assert(!no.ok); assert.equal(no.needPassword.host, 'server-3')
    assert.equal((await post('backup', { server: 'server-3' })).needPassword?.host, 'server-3')
    assert.match((await post('sudo', { host: 'server-3', password: 'wrong' })).error, /not correct/)
    assert((await post('sudo', { host: 'server-3', password: PASSWORD, remember: true })).ok)
    assert.deepEqual((await post('folders', secret)).list.map(f => f.name), ['plan.txt'])
    assert.equal((await post('look', { server: 'server-3' })).access.mode, 'sudo')
  } finally { p.kill() }
  rmSync(at('sudo-wrong'), { force: true })
  await good(['backup', 'server-3'])
  assert(existsSync(at('root3/.server-backup/agent.sh')))
  const { openRepo } = await inApp()
  const repo = await openRepo('server-3', 'local'), files = (await repo.runs())[0].parts.find(x => x.part === 'files')
  assert.equal(await repo.restic('dump', files.snapshot, at('disk3/secret/plan.txt')), 'only root')
  assert.equal(sh(`grep -rlF 'pa ss' ${at('root3')} ${at('home3')} || true`), '', 'the password is not on the server')
  // The copied files are shown while the backup runs: new and changed ones, not the unchanged ones.
  chmodSync(at('disk3/secret'), 0o700); const odd = at('disk3/secret/we"ird ў.txt'); writeFileSync(odd, 'new'); chmodSync(at('disk3/secret'), 0)
  const { startBackup, closeStorage } = await inApp()
  let seen
  const job = startBackup('server-3', 'local', { onLine: (kind, text) => { if (/Saving the list/.test(text)) seen = structuredClone(job.files) } })
  assert.equal((await job.promise).status, 'done', job.error)
  assert.deepEqual([seen.new, seen.modified, seen.list.map(f => [f.how, f.path, f.size])], [1, 0, [['new', odd, 3]]])
  assert.equal(job.files, null)
  closeStorage()
  // The password was changed on the server: say so, and never send other data as a password.
  writeFileSync(at('sudo-password'), 'new one')
  const r = await cli(['backup', 'server-3'])
  assert.equal(r.code, 1); assert.match(r.out, /did not accept the sudo password/)
  assert(readFileSync(at('sudo-wrong'), 'utf8').split('\n').filter(Boolean).every(l => l === PASSWORD))
  assert.match((await cli(['backup', 'server-3'])).out, /needs the sudo password/)
  // "Go on without it"
  const s = JSON.parse(readFileSync(at('app/config/secrets.json'))); s.limited['server-3'] = true
  writeFileSync(at('app/config/secrets.json'), JSON.stringify(s))
  assert.match(await good(['backup', 'server-3']), /could not be read/)
  settings(yml())
})

test('server to server, with the app closed', part('restore'), async () => {
  settings(yml('    schedule: every day 03:00\n', '[local, server-2]'))
  const { syncTimers, closeStorage, problems, collectResults, readHistory } = await inApp()
  await syncTimers(); closeStorage()
  assert.deepEqual([...problems.values()], [])
  assert.match(readFileSync(at('units1/server-backup-server-2.timer'), 'utf8'), /OnCalendar=\*-\*-\* 03:00:00/)
  assert.equal(statSync(at('home1/.server-backup/job-server-2.env')).mode & 0o777, 0o600)
  // What systemd does at 03:00:
  sh(`env -i HOME=${at('home1')} PATH=${at('bin')}:${E2E_MONGO}:${E2E_MONGOSH}:/usr/bin MONGOD_CONF=${CONF} PGHOST=127.0.0.1 PGPORT=${PG1} bash ${at('home1')}/.server-backup/agent.sh backup ${at('home1')}/.server-backup/job-server-2.env`)
  assert.match(await good(['list', 'server-1', '--from', 'server-2']), /files mongodb pg:my shop/)
  await collectResults()
  assert(readHistory().some(h => h.to === 'server-2' && h.auto && h.status === 'done' && h.bytes > 0))
})

test('restore everything after the server died', part('restore'), async () => {
  const COUNT = "const d=db.getSiblingDB('iot'); d.getCollectionNames().map(c=>d[c].countDocuments()).reduce((a,b)=>a+b,0)+' '+d.getCollectionNames().length"
  const TABLE = "select count(*)||' '||md5(string_agg(v,',' order by id)) from t"
  const counts = mongo(COUNT)
  await good(['backup', 'server-1'])
  sh(`${at('bin/systemctl')} stop mongod`)
  renameSync(ROOT, at('dead')); mkdirSync(join(ROOT, 'root/app'), { recursive: true })
  writeFileSync(join(ROOT, 'root/app/index.js'), 'old\n'); writeFileSync(join(ROOT, 'root/keep.txt'), 'new server file')
  const mode = statSync(ROOT).mode
  procs[0].kill() // server-1 is gone
  const out = await good(['restore', 'server-1', '--target', 'server-2', '--from', 'local', '--yes', '--no-install'])
  assert.match(out, /1 files will be replaced/)
  assert.equal(sh(`diff -r --no-dereference -x node_modules ${at('dead/root')} ${join(ROOT, 'root')} || true`).trim(), `Only in ${join(ROOT, 'root')}: keep.txt`)
  assert.equal(sh(`diff -r --no-dereference ${at('dead/www')} ${join(ROOT, 'www')}`), '')
  assert(!existsSync(join(ROOT, 'root/app/node_modules')))
  assert.equal(statSync(join(ROOT, 'root/app/run it [1].sh')).mode & 0o777, 0o750)
  assert.equal(readlinkSync(join(ROOT, 'www/current')), 'site'); assert.equal(statSync(ROOT).mode, mode)
  const kept = readdirSync(at('home2/.server-backup')).find(f => f.startsWith('replaced-'))
  assert.match(sh(`tar -xOf ${at('home2/.server-backup', kept)}`), /^old/)
  assert.equal(mongo(`while(!db.hello().isWritablePrimary) sleep(100); ${COUNT}`), counts)
  assert.equal(mongo("db.getSiblingDB('iot').dev1.insertOne({a:1}).acknowledged"), 'true')
  assert.equal(psql(PG2, 'my shop', TABLE), psql(PG1, 'my shop', TABLE))
  assert.equal(psql(PG2, 'postgres', "select rolpassword is not null from pg_authid where rolname='shop'"), 't')
  assert.equal(psql(PG2, 'my shop', "select tableowner from pg_tables where tablename='t'"), 'shop')
})

test('restore one file, also from the other server', part('restore'), async () => {
  const f = join(ROOT, 'root/app/run it [1].sh'), other = at('one/file.sh')
  rmSync(f)
  await good(['restore', 'server-1', '--target', 'server-2', '--only', f, '--yes'])
  assert.equal(readFileSync(f, 'utf8'), '#!/bin/sh\n')
  await good(['restore', 'server-1', '--target', 'server-2', '--from', 'server-2', '--only', f, '--as', other, '--yes'])
  assert.equal(readFileSync(other, 'utf8'), '#!/bin/sh\n')
  assert.equal(sh(`ls ${at('home2/.server-backup')} | grep -E '^(restore|work)' || true`), '')
})

test('open backups as folders with dates', part('restore'), async () => {
  const { openView, closeView, viewPath, runPath } = await import('../src/view.js')
  const { refresh } = await import('../src/backup.js')
  if (!existsSync('/dev/fuse')) { // e.g. in a sandbox: copy the files instead of a real mount
    const real = readdirBin('restic'); renameSync(real, at('restic-real'))
    writeFileSync(real, `#!/bin/bash
R=${at('restic-real')}; case " $* " in *" mount "*) ;; *) exec $R "$@" ;; esac
to="\${@: -1}"
for i in $($R -r "$2" snapshots --json --tag part=files | grep -o '"id":"[0-9a-f]*"' | cut -d'"' -f4); do $R -q -r "$2" restore $i --target "$to/$i" 2>/dev/null; done
echo "Now serving the repository at $to"; exec sleep 60
`, { mode: 0o755 })
  }
  await inApp()
  const before = join(ROOT, 'root/app/index.js'), text = readFileSync(before, 'utf8')
  const path = await openView('server-1', 'local')
  const dates = readdirSync(path)
  assert(dates.length >= 1); for (const d of dates) assert.match(d, /^\d{4}-\d\d-\d\d \d\d-\d\d( \(\d+\))?$/)
  assert.equal(readFileSync(join(path, dates.at(-1), before), 'utf8'), text)
  assert.equal(viewPath('server-1', 'local'), path)
  assert.equal(await openView('server-1', 'local'), path) // a second click is fine
  const run = (await refresh('server-1', 'local')).find(r => r.complete) // the newest one
  assert.equal(runPath('server-1', 'local', run.id), join(path, dates.at(-1)))
  assert.equal(runPath('server-1', 'local', 'other'), null)
  const { browse } = await import('../src/restore.js')
  const list = p => browse('server-1', 'local', run.id, p).then(l => l.map(i => `${i.type} ${i.path}`))
  assert((await list(join(ROOT, 'root'))).includes(`dir ${join(ROOT, 'root/app')}`))
  assert((await list(join(ROOT, 'root/app'))).includes(`file ${before}`))
  assert.deepEqual(await list(before), [`file ${before}`]) // a single file that was backed up
  closeView('server-1', 'local')
  assert.equal(viewPath('server-1', 'local'), null); assert(!existsSync(path))
})

test('the web app answers only its own page', part('restore'), async () => {
  settings(yml() + `port: ${PORT + 9}\n`)
  const p = spawn(process.execPath, [CLI, 'serve'], { env, stdio: 'ignore' })
  const u = `http://127.0.0.1:${PORT + 9}`
  try {
    let s; for (let i = 0; i < 50 && !s; i++) { await sleep(100); s = await fetch(u + '/api/state').then(r => r.json()).catch(() => null) }
    assert.equal(s.servers[0].name, 'server-1'); assert(!JSON.stringify(s).includes('b%40ck'))
    const post = h => fetch(u + '/api/passwords', { method: 'POST', headers: h, body: '{}' }).then(r => r.status)
    assert.equal(await post({ 'content-type': 'application/json' }), 200)
    assert.equal(await post({ 'content-type': 'application/json', origin: 'https://evil.example' }), 403)
    assert.equal(await post({ 'content-type': 'text/plain' }), 415)
  } finally { p.kill() }
})

const readdirBin = t => at('app/data/bin', readdirSync(at('app/data/bin')).find(f => f.startsWith(t + '-')))
let mods
async function inApp() {
  process.env.SERVER_BACKUP_HOME = env.SERVER_BACKUP_HOME; process.env.SERVER_BACKUP_SSH_CONFIG = env.SERVER_BACKUP_SSH_CONFIG
  mods ||= { ...await import('../src/repo.js'), ...await import('../src/schedule.js'), ...await import('../src/jobs.js'), ...await import('../src/backup.js') }
  return mods
}
