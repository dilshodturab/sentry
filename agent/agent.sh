#!/usr/bin/env bash
# Runs on a server. The app uploads it; nothing here needs the internet except "apply" (installing programs).
# Usage: agent.sh COMMAND            job settings come on stdin, then a heartbeat
#        agent.sh COMMAND JOB_FILE   job settings come from a file (used by the systemd timer)
# Output lines that start with "@@" are read by the app. JSON lines come from restic.
set -uo pipefail
umask 077
trap '' PIPE
cd /

DIR=$HOME/.server-backup
RESTIC=$DIR/restic
export RESTIC_CACHE_DIR=$DIR/cache RESTIC_PROGRESS_FPS=1
MONGOD_CONF=${MONGOD_CONF:-/etc/mongod.conf}
UNIT_DIR=${UNIT_DIR:-/etc/systemd/system}

say() { printf '@@%s\n' "$*" 2>/dev/null; }
step() { say "step $*"; }
warn() { WARNINGS=$((WARNINGS + 1)); say "warn $*"; }
die() { ERROR="$*"; say "error $*"; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
is_root() { [ "$(id -u)" = 0 ]; }

WARNINGS=0 ERROR='' CHILD='' MONITOR='' W='' MONGO_HELD='' MONGO_STOPPED='' HOLDER=''
CMD=${1:-}; JOB_FILE=${2:-}

# Node.js installed with nvm is not on the PATH of a non-interactive login.
use_nvm() {
  local b
  command -v node >/dev/null 2>&1 && return
  b=$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -n 1)
  [ -n "$b" ] && PATH=$PATH:$b
}
use_nvm

# ---------- job settings ----------
if [ -n "$JOB_FILE" ]; then
  # shellcheck disable=SC1090
  . "$JOB_FILE" || exit 1
else
  job=''
  while IFS= read -r line; do
    [ "$line" = __END__ ] && break
    job+=$line$'\n'
  done
  [ "${line:-}" = __END__ ] || { say 'error The job settings did not arrive completely'; exit 1; }
  eval "$job"
  unset job
fi

mkdir -p "$DIR" && chmod 700 "$DIR"
W=$(mktemp -d "$DIR/work.XXXXXX") || exit 1

# ---------- always clean up, however we stop ----------
cleanup() {
  local rc=$?
  trap - EXIT; trap '' HUP INT TERM
  [ -n "$CHILD" ] && kill "$CHILD" 2>/dev/null
  mongo_release || rc=1
  if [ -n "$CHILD" ]; then # do not leave a hanging restic behind
    for _ in $(seq 50); do kill -0 "$CHILD" 2>/dev/null || break; sleep 0.1; done
    kill -KILL "$CHILD" 2>/dev/null
  fi
  [ -n "$MONITOR" ] && kill "$MONITOR" 2>/dev/null
  [ "$CMD" = backup ] && finish_status "$rc"
  rm -rf "$W"
  exit "$rc"
}
trap cleanup EXIT
trap 'ERROR=${ERROR:-Stopped}; exit 143' HUP INT TERM

# While the app is attached it sends a line every 10 seconds. If that stops, the
# connection is gone: stop the job, so MongoDB is never left locked.
if [ -z "$JOB_FILE" ]; then
  exec 3<&0 </dev/null
  ( trap - TERM EXIT HUP INT
    while IFS= read -r -t 60 -u 3 _; do :; done
    kill -TERM $$ 2>/dev/null ) &
  MONITOR=$!
  exec 3<&-
fi

# ---------- restic ----------
OPTS=()
if [ -n "${STORAGE_KEY:-}" ]; then # another server keeps the backups; its key lives only in the work folder
  printf '%s\n' "$STORAGE_KEY" >"$W/key"; printf '%s\n' "$STORAGE_KNOWN_HOSTS" >"$W/known_hosts"
  unset STORAGE_KEY
  OPTS+=(-o "sftp.command=ssh -F none -i '$W/key' -o 'UserKnownHostsFile=$W/known_hosts' -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o BatchMode=yes -o ServerAliveInterval=30 -p $STORAGE_PORT $STORAGE_LOGIN@$STORAGE_ADDR -s sftp")
fi

# Runs restic in the background so that a stop signal is handled at once.
restic_run() {
  local rc
  : >"$W/out"; : >"$W/err"
  # Its temporary files go to the work folder, because /tmp can be small.
  TMPDIR=$W "$RESTIC" -r "$REPO" --json --retry-lock 5m "${OPTS[@]}" "$@" > >(
    # With --verbose=2 restic names every file. Only new and changed files are sent to the app, not
    # folders or unchanged files, and none of them are kept in "out".
    grep --line-buffered -v -e '^{"message_type":"verbose_status","action":"unchanged"' -e '^{"message_type":"verbose_status".*/","duration":' |
      tee >(grep --line-buffered -v '^{"message_type":"verbose_status"' >"$W/out")
  ) 2>"$W/err" 9>&- &
  CHILD=$!
  wait "$CHILD"; rc=$?
  CHILD=''
  if [ $rc = 0 ] || [ $rc = 3 ]; then
    for _ in $(seq 50); do grep -q '"message_type":"summary"' "$W/out" && break; sleep 0.1; done
  fi
  return $rc
}
restic_error() {
  grep -hvE '^$|"message_type":"(status|summary|verbose_status)"' "$W/err" "$W/out" |
    sed 's/.*"message":"\(\([^"\\]\|\\.\)*\)".*/\1/' | awk '!seen[$0]++' | tail -n 3 | tr '\n' ' ' | cut -c1-600
}
# Without root, owners cannot be set. That was already said as a warning, so it is not a failure.
restic_restore() {
  restic_run restore "$@" && return 0
  ! is_root && grep -q lchown "$W/err" && ! grep '"message_type":"error"' "$W/err" | grep -vq lchown
}

# backup_part NAME args...   Every part gets the same run tag. A run counts only when
# its "manifest" part exists, and that part is saved last.
backup_part() {
  local part=$1; shift
  restic_run backup --host "$SERVER" --tag "run=$RUN" --tag "part=$part" "$@"
}

# ---------- MongoDB ----------
conf_value() { # conf_value KEY: a simple "key: value" line of mongod.conf
  [ -f "$MONGOD_CONF" ] || return 0
  sed -n "s/^[[:space:]]*$1:[[:space:]]*//p" "$MONGOD_CONF" | head -n 1 | sed "s/[[:space:]]*#.*$//; s/[[:space:]]*$//; s/^[\"']//; s/[\"']$//"
}
mongo_dbpath() { local p; p=$(conf_value dbPath); echo "${p:-/var/lib/mongodb}"; }

write_mongo_scripts() {
  # Holds the lock on one open connection. It lives in its own session, so it unlocks
  # by itself if the backup script dies, or if the lock lasts too long.
  cat >"$W/hold.js" <<'JS'
const fs = require('fs'), E = process.env;
const put = s => { fs.writeFileSync(E.LOCK_STATUS + '.tmp', s + '\n'); fs.renameSync(E.LOCK_STATUS + '.tmp', E.LOCK_STATUS); };
const alive = () => { try { process.kill(Number(E.OWNER), 0); return true; } catch (e) { return false; } };
let conn = null, locked = false;
try {
  conn = connect(E.MONGO_URI);
  const r = conn.getSiblingDB('admin').runCommand({ fsync: 1, lock: true });
  if (r.ok !== 1) throw new Error(r.errmsg || 'lock refused');
  locked = true;
} catch (e) { put('error ' + String(e.message).replace(/\s+/g, ' ').replace(/mongodb(\+srv)?:\/\/\S+/g, 'mongodb://…')); }
if (locked) {
  const t0 = Date.now(), max = Number(E.MAX_LOCK) * 1000;
  let why = 'unlocked';
  put('locked');
  while (!fs.existsSync(E.LOCK_RELEASE)) {
    if (!alive()) { why = 'orphan'; break; }
    if (Date.now() - t0 > max) { why = 'timeout'; break; }
    sleep(100);
  }
  let done = false;
  for (let i = 0; i < 60 && !done; i++) {
    try {
      const u = conn.getSiblingDB('admin').runCommand({ fsyncUnlock: 1 });
      done = u.ok === 1 || /not (called|locked)/i.test(u.errmsg || '');
    } catch (e) {
      if (/not (called|locked)/i.test(e.message)) done = true;
      else { sleep(1000); try { conn = connect(E.MONGO_URI); } catch (e2) {} }
    }
  }
  put((done ? why : 'stuck') + ' ' + (Date.now() - t0));
}
JS
  cat >"$W/unlock.js" <<'JS'
try { connect(process.env.MONGO_URI).getSiblingDB('admin').runCommand({ fsyncUnlock: 1 }); print('ok'); }
catch (e) { print(/not (called|locked)/i.test(e.message) ? 'ok' : 'failed ' + e.message); }
JS
}

mongo_lock() {
  have mongosh || die 'mongosh is not installed on this server. Install it, or set MongoDB to "stop".'
  write_mongo_scripts
  LOCK_STATUS=$W/lock.status; LOCK_RELEASE=$W/lock.release
  # Its files live in the work folder; HOME is moved there so mongosh leaves nothing behind.
  LOCK_STATUS=$LOCK_STATUS LOCK_RELEASE=$LOCK_RELEASE OWNER=$$ MAX_LOCK=${MONGO_MAX_LOCK:-900} MONGO_URI=$MONGO_URI HOME=$W \
    setsid mongosh --nodb --quiet --norc --file "$W/hold.js" >"$W/hold.log" 2>&1 </dev/null 9>&- &
  HOLDER=$!
  MONGO_HELD=1
  while [ ! -f "$LOCK_STATUS" ]; do
    kill -0 "$HOLDER" 2>/dev/null || { sleep 0.3; [ -f "$LOCK_STATUS" ] || die "Could not lock MongoDB: $(tail -n 2 "$W/hold.log" | tr '\n' ' ')"; }
    sleep 0.1
  done
  if ! grep -q '^locked' "$LOCK_STATUS"; then
    local s; s=$(cat "$LOCK_STATUS")
    [ "${s%% *}" = error ] && MONGO_HELD=''
    die "Could not lock MongoDB: ${s#error }"
  fi
}

# Returns 0 only when MongoDB accepts writes again.
mongo_release() {
  if [ -n "$MONGO_HELD" ]; then
    MONGO_HELD=''
    touch "$LOCK_RELEASE"
    for _ in $(seq 900); do kill -0 "$HOLDER" 2>/dev/null || break; sleep 0.1; done
    LOCK_RESULT=$(cat "$LOCK_STATUS" 2>/dev/null)
    case $LOCK_RESULT in
      unlocked*|timeout*|orphan*) say "result lockMs ${LOCK_RESULT##* }" ;;
      error*) ;;
      *) # The lock holder died. Unlock on a new connection.
        local r=''
        for _ in $(seq 10); do
          r=$(HOME=$W MONGO_URI=$MONGO_URI timeout 30 mongosh --nodb --quiet --norc --file "$W/unlock.js" 2>&1 | tail -n 1)
          [ "$r" = ok ] && break; sleep 2
        done
        LOCK_RESULT=died
        [ "$r" = ok ] || { ERROR="MONGODB MAY STILL BE LOCKED. On the server run db.fsyncUnlock() in mongosh. ($r)"; say "error $ERROR"; return 1; } ;;
    esac
  fi
  if [ -n "$MONGO_STOPPED" ]; then
    MONGO_STOPPED=''
    if systemctl start mongod; then say 'info MongoDB is running again'
    else ERROR='MONGODB DID NOT START AGAIN. Check: journalctl -u mongod'; say "error $ERROR"; return 1; fi
  fi
  return 0
}

backup_mongo() {
  local db rc t0
  db=$(mongo_dbpath)
  [ -d "$db" ] || die "MongoDB data folder not found: $db"
  # diagnostic.data is only MongoDB's own statistics, and it changes even while locked.
  local args=("$db" --exclude "$db/diagnostic.data")
  step 'MongoDB: first copy, writes still work'
  backup_part mongodb-warmup "${args[@]}"; rc=$?
  # Exit code 3 means some files changed or went away during the copy. That is normal here.
  [ $rc = 0 ] || [ $rc = 3 ] || die "MongoDB first copy failed: $(restic_error)"
  if [ "$MONGO_MODE" = stop ]; then
    step 'MongoDB: stopped, copying changes'
    ( trap - TERM EXIT HUP INT
      setsid bash -c 'while kill -0 "$1" 2>/dev/null; do sleep 1; done; [ -e "$2" ] && systemctl start mongod' _ $$ "$W" >/dev/null 2>&1 </dev/null & )
    MONGO_STOPPED=1; t0=$(date +%s%3N)
    systemctl stop mongod || die 'Could not stop MongoDB'
  else
    step 'MongoDB: waiting for the write lock'
    mongo_lock
    step 'MongoDB: writes are waiting, copying changes'
  fi
  backup_part mongodb "${args[@]}"; rc=$?
  local err; err=$(restic_error)
  mongo_release || exit 1
  [ "$MONGO_MODE" = stop ] && say "result lockMs $(($(date +%s%3N) - t0))"
  [ $rc = 0 ] || die "MongoDB copy failed: $err"
  if [ "$MONGO_MODE" != stop ]; then
    case $LOCK_RESULT in
      unlocked*) ;;
      timeout*) die "The MongoDB copy took longer than the allowed ${MONGO_MAX_LOCK}s, so writes were unlocked and this copy is not used. Raise mongoMaxLock, or use \"stop\" at night." ;;
      *) die 'The MongoDB lock was lost during the copy, so this copy is not used' ;;
    esac
  fi
}

# ---------- PostgreSQL ----------
as_pg() {
  if is_root; then env -u RESTIC_PASSWORD -u RESTIC_REST_PASSWORD -u MONGO_URI runuser -u postgres -- "$@"; else "$@"; fi
}
PG_RUN=()
is_root && PG_RUN=(env -u RESTIC_PASSWORD -u RESTIC_REST_PASSWORD -u MONGO_URI runuser -u postgres --)

backup_postgres() {
  local dbs db
  have pg_dump || die 'pg_dump is not installed on this server'
  if [ "$PG_MODE" = all ]; then
    dbs=$(as_pg psql -X -d postgres -Atc 'select datname from pg_database where datallowconn and not datistemplate order by 1' 2>"$W/err") ||
      die "Could not list PostgreSQL databases: $(head -n 2 "$W/err" | tr '\n' ' ')"
  else dbs=$PG_LIST; fi
  step 'PostgreSQL: users'
  backup_part pg-roles --stdin-from-command --stdin-filename /pg-roles.sql -- "${PG_RUN[@]}" pg_dumpall --roles-only ||
    die "PostgreSQL users: $(restic_error)"
  while IFS= read -r db; do
    [ -n "$db" ] || continue
    case $db in */*) die "Database names with / are not supported: $db" ;; esac
    step "PostgreSQL: $db"
    # -Z0: restic compresses. Compressed dumps would be stored again in full each day.
    backup_part pg --stdin-from-command --stdin-filename "/pg/$db.dump" -- "${PG_RUN[@]}" pg_dump -Fc -Z0 -d "$db" ||
      die "PostgreSQL $db: $(restic_error)"
  done <<<"$dbs"
}

# ---------- facts about this server ----------
collect_info() {
  local I=$DIR/info n
  rm -rf "$I"; mkdir -p "$I"
  {
    ( . /etc/os-release 2>/dev/null; echo "os=${ID:-} ${VERSION_ID:-} ${VERSION_CODENAME:-}" )
    have node && { echo "node=$(node -v 2>/dev/null)"; echo "nodePath=$(command -v node)"; }
    have nginx && echo "nginx=$(nginx -v 2>&1 | sed 's/.*nginx\///; s/ .*//')"
    have mongod && echo "mongod=$(mongod --version 2>/dev/null | sed -n 's/^db version v//p')"
    if [ "$PG_MODE" != off ]; then
      n=$(as_pg psql -X -d postgres -Atc 'show server_version_num' 2>/dev/null) && [ -n "$n" ] && echo "postgres=$((n / 10000))"
    fi
    have pm2 && echo "pm2=$(pm2 --version 2>/dev/null | tail -n 1)"
  } >"$I/versions.txt"
  if have dpkg-query; then dpkg-query -W -f '${Package} ${Version}\n'; elif have rpm; then rpm -qa; elif have pacman; then pacman -Q; fi >"$I/packages.txt" 2>/dev/null
  have crontab && crontab -l >"$I/crontab.txt" 2>/dev/null
  if have systemctl; then
    systemctl list-units --type=service,timer --state=active --no-legend --plain 2>/dev/null | awk '{print $1}' | while read -r n; do
      [ -f "$UNIT_DIR/$n" ] && [ ! -L "$UNIT_DIR/$n" ] && case $n in server-backup-*) ;; *) echo "$n" ;; esac
    done >"$I/units.txt"
  fi
  if have pm2 && [ -n "$(pm2 pid 2>/dev/null | tr -d '0\n ')" ]; then
    pm2 jlist >"$I/pm2.json" 2>/dev/null
    [ -f "$HOME/.pm2/dump.pm2" ] || warn 'PM2 has running apps but no saved list. Run "pm2 save" on the server, so a restore can start them.'
  fi
  return 0
}

backup_files() {
  local paths=() args=() p rc
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if [ -e "$p" ] || [ -L "$p" ]; then paths+=("$p"); else warn "Not found, skipped: $p"; fi
  done <<<"$FOLDERS"
  for p in "$UNIT_DIR" "$MONGOD_CONF" "$(conf_value keyFile)"; do [ -n "$p" ] && [ -e "$p" ] && paths+=("$p"); done
  [ ${#paths[@]} -gt 0 ] || die 'None of the chosen folders exist'
  while IFS= read -r p; do [ -n "$p" ] && args+=(--exclude "$p"); done <<<"$SKIP"
  # Live database folders are never copied as plain files, and neither are our own passwords.
  args+=(--exclude "$DIR" --exclude .server-backup --exclude "$(mongo_dbpath)" --exclude /var/lib/postgresql)
  step 'Copying files'
  backup_part files --verbose=2 "${args[@]}" -- "${paths[@]}"; rc=$?
  case $rc in
    0) ;;
    3) warn "Some files could not be read: $(restic_error)" ;;
    *) die "Files: $(restic_error)" ;;
  esac
}

finish_status() {
  mkdir -p "$DIR/status"
  local text=ok; [ "$1" = 0 ] || text="failed ${ERROR:-Stopped with code $1}"
  printf '%s\t%s\t%s\n' "$(date +%s)" "$RUN" "$text" >"$DIR/status/$DEST"
  # Only for backups that run without the computer: send the alert from here.
  if [ "$1" != 0 ] && [ -n "$JOB_FILE" ] && [ -n "${TELEGRAM_TOKEN:-}" ] && have curl; then
    printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_TOKEN" |
      curl -fsS -m 30 -o /dev/null -K - --data-urlencode "chat_id=$TELEGRAM_CHAT" --data-urlencode "text=❌ Backup of $SERVER to $DEST failed: ${ERROR:-unknown error}" || true
  fi
}

cmd_backup() {
  [ "$RUN" = auto ] && RUN=$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
  exec 9>"$DIR/lock"
  if ! flock -n 9; then
    step 'Waiting: another backup is running on this server'
    until flock -n 9; do sleep 2 & wait $!; done
  fi
  find "$DIR" -maxdepth 1 -name 'work.*' ! -path "$W" -mmin +2880 -exec rm -rf {} + 2>/dev/null
  collect_info
  backup_files
  [ "$PG_MODE" = off ] || backup_postgres
  [ "$MONGO_MODE" = off ] || backup_mongo
  step 'Saving the list of this backup'
  backup_part manifest "$DIR/info" || die "Could not save the backup list: $(restic_error)"
  say "result run $RUN"
}

# ---------- restore ----------
STAGE=$DIR/restore-${RESTORE_ID:-none}

free_bytes() { # free space at a path that may not exist yet
  local p=$1; while [ ! -d "$p" ]; do p=$(dirname "$p"); done
  df -PB1 "$p" | awk 'NR==2{print $4}'
}
need_space() { # need_space PATH BYTES WHAT
  local f; f=$(free_bytes "$1")
  [ "$f" -ge "$2" ] || die "Not enough disk space for $3: needs $(($2 / 1048576)) MB, free $((f / 1048576)) MB"
}

# Reads the staged copy and sorts it into new files and files that differ here.
compare_stage() {
  local f new=0 changed=0 same=0
  : >"$STAGE.changed"; : >"$STAGE.preview"
  while IFS= read -r -d '' f; do
    if [ ! -e "/$f" ] && [ ! -L "/$f" ]; then
      new=$((new + 1)); [ $new -le 200 ] && printf 'new\t/%s\n' "$f" >>"$STAGE.preview"
    elif [ -L "$STAGE/$f" ] && [ "$(readlink "$STAGE/$f")" = "$(readlink "/$f" 2>/dev/null)" ]; then same=$((same + 1))
    elif [ ! -L "$STAGE/$f" ] && [ ! -L "/$f" ] && cmp -s "$STAGE/$f" "/$f"; then same=$((same + 1))
    else
      changed=$((changed + 1)); printf '%s\0' "$f" >>"$STAGE.changed"
      [ $changed -le 300 ] && printf 'changed\t/%s\n' "$f" >>"$STAGE.preview"
    fi
  done < <(cd "$STAGE" && find . \( -type f -o -type l \) -printf '%P\0')
  say "result newFiles $new"; say "result changedFiles $changed"; say "result sameFiles $same"
  while IFS= read -r f; do say "preview $f"; done <"$STAGE.preview"
}

glob_escape() { sed 's/[][*?\\]/\\&/g' <<<"$1"; }

cmd_prepare() {
  step 'Checking disk space'
  # Twice: once in the temporary folder, once in place.
  need_space "$DIR" $((FILES_BYTES * 2)) files
  [ -n "${MONGO_SNAP:-}" ] && need_space "$MONGO_PATH" "$MONGO_BYTES" MongoDB
  is_root || warn 'Not logged in as root: file owners, programs and services cannot be restored'
  step 'Restoring files to a temporary folder'
  rm -rf "$STAGE"; mkdir -p "$STAGE"
  local args=()
  [ -n "${ONLY:-}" ] && args+=(--include "$(glob_escape "$ONLY")")
  restic_restore "$FILES_SNAP" --target "$STAGE" "${args[@]}" || die "Files: $(restic_error)"
  if [ -n "${ONLY:-}" ]; then
    [ -e "$STAGE$ONLY" ] || [ -L "$STAGE$ONLY" ] || die "Not found in this backup: $ONLY"
  else
    restic_restore "$INFO_SNAP" --target "$STAGE.info" || die "Backup details: $(restic_error)"
  fi
  step 'Comparing with this server'
  compare_stage
  [ -n "${ONLY:-}" ] || while IFS= read -r l; do say "version $l"; done < <(find "$STAGE.info" -name versions.txt -exec cat {} +)
}

cmd_discard() { rm -rf "$STAGE" "$STAGE.info" "$STAGE.changed" "$STAGE.preview"; }

# Copies one backed-up path into place. Only the path itself is touched, never "/" or "/etc".
place() { # place SOURCE DESTINATION
  mkdir -p "$(dirname "$2")"
  cp -aT --remove-destination "$1" "$2"
}

info_file() { find "$STAGE.info" -name "$1" -type f 2>/dev/null | head -n 1; }
version_of() { sed -n "s/^$1=//p" "$(info_file versions.txt)" 2>/dev/null; }

apt_get() { DEBIAN_FRONTEND=noninteractive apt-get -y -q -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confold "$@" >"$W/apt.log" 2>&1; }
apt_error() { grep -E '^(E:|W:|Err)' "$W/apt.log" | tail -n 2 | tr '\n' ' '; }

install_programs() {
  local v major cur code id
  is_root || { warn 'Programs were not installed: this needs root'; return; }
  have apt-get || { warn 'Programs were not installed: only Ubuntu and Debian are supported. Install them by hand.'; return; }
  . /etc/os-release; code=${VERSION_CODENAME:-}; id=${ID:-}
  apt_get update || warn "apt update: $(apt_error)"
  apt_get install curl ca-certificates gnupg || die "Could not install basic tools: $(apt_error)"

  v=$(version_of nginx)
  if [ -n "$v" ] && ! have nginx; then
    step 'Installing Nginx'; apt_get install nginx || die "Nginx: $(apt_error)"
  fi

  v=$(version_of node); major=${v#v}; major=${major%%.*}
  case $(version_of nodePath) in "$HOME"/*) v='' ;; esac   # nvm: it comes back with the files
  if [ -n "$v" ]; then
    cur=$(node -v 2>/dev/null || true); cur=${cur#v}
    if [ "${cur%%.*}" != "$major" ]; then
      step "Installing Node.js $major"
      { curl -fsSL -m 60 "https://deb.nodesource.com/setup_$major.x" -o "$W/node.sh" && bash "$W/node.sh" >"$W/apt.log" 2>&1 && apt_get install nodejs; } || die "Node.js $major: $(apt_error)"
    fi
  fi
  v=$(version_of pm2)
  if [ -n "$v" ] && ! have pm2 && have npm; then step 'Installing PM2'; npm i -g "pm2@$v" >"$W/npm.log" 2>&1 || warn 'PM2 could not be installed'; fi

  v=$(version_of mongod)
  if [ -n "${MONGO_SNAP:-}" ] && [ -n "$v" ]; then
    major=$(cut -d. -f1,2 <<<"$v")
    cur=$(mongod --version 2>/dev/null | sed -n 's/^db version v//p')
    if [ -z "$cur" ]; then
      step "Installing MongoDB $v"
      curl -fsSL -m 60 "https://pgp.mongodb.com/server-$major.asc" | gpg --batch --yes --dearmor -o "/usr/share/keyrings/mongodb-$major.gpg" || die 'Could not get the MongoDB signing key'
      local comp=multiverse; [ "$id" = debian ] && comp=main
      echo "deb [signed-by=/usr/share/keyrings/mongodb-$major.gpg] https://repo.mongodb.org/apt/$id $code/mongodb-org/$major $comp" >"/etc/apt/sources.list.d/mongodb-org-$major.list"
      chmod 644 "/usr/share/keyrings/mongodb-$major.gpg" "/etc/apt/sources.list.d/mongodb-org-$major.list"
      apt_get update || true
      apt_get install "mongodb-org=$v" "mongodb-org-server=$v" "mongodb-org-database=$v" "mongodb-org-mongos=$v" "mongodb-org-tools=$v" mongodb-mongosh ||
        die "MongoDB $v is not available for $id $code: $(apt_error)"
    elif [ "$(cut -d. -f1,2 <<<"$cur")" != "$major" ]; then
      die "This server has MongoDB $cur but the backup needs $major"
    fi
  fi

  v=$(version_of postgres)
  if [ -n "${PG_SNAPS:-}" ] && [ -n "$v" ] && [ ! -x "/usr/lib/postgresql/$v/bin/postgres" ]; then
    cur=$(psql --version 2>/dev/null | sed 's/[^0-9]*\([0-9]*\).*/\1/')
    if [ -z "$cur" ] || [ "$cur" -lt "$v" ]; then
      step "Installing PostgreSQL $v"
      { apt_get install postgresql-common && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y >"$W/apt.log" 2>&1 && apt_get install "postgresql-$v"; } || die "PostgreSQL $v: $(apt_error)"
    fi
  fi
}

place_files() {
  step 'Putting files in place'
  if [ -s "$STAGE.changed" ]; then
    # Keep what we are about to replace, so nothing on this server is lost.
    local keep=$DIR/replaced-$RESTORE_ID.tar
    tar -C / --null -T "$STAGE.changed" -cf "$keep" 2>"$W/err" || die "Could not save the old files first: $(tail -n 1 "$W/err")"
    say "info The files that were replaced are saved in $keep"
  fi
  # Never replace this server's own SSH access.
  local h p
  for h in "$HOME" "$([ -n "${SUDO_USER:-}" ] && getent passwd "$SUDO_USER" | cut -d: -f6)"; do
    [ -n "$h" ] && [ -d "$STAGE$h/.ssh" ] || continue
    rm -rf "$h/.ssh-from-backup"
    mv "$STAGE$h/.ssh" "$h/.ssh-from-backup"
    say "info The old server's SSH folder is in $h/.ssh-from-backup"
  done
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    [ -e "$STAGE$p" ] || [ -L "$STAGE$p" ] || continue
    place "$STAGE$p" "$p" 2>"$W/err" || die "Could not restore $p: $(tail -n 2 "$W/err" | tr '\n' ' ')"
  done <<<"$PATHS"
}

restore_mongo() {
  local new=$MONGO_PATH.restore-$RESTORE_ID old=$MONGO_PATH.before-$RESTORE_ID key owner=mongodb
  step 'MongoDB: downloading the data folder'
  rm -rf "$new"; mkdir -p "$new"
  restic_restore "$MONGO_SNAP:$MONGO_PATH" --target "$new" || { local e; e=$(restic_error); rm -rf "$new"; die "MongoDB: $e"; }
  step 'MongoDB: replacing the data folder'
  systemctl stop mongod || die 'Could not stop MongoDB'
  [ -e "$MONGO_PATH" ] && { mv "$MONGO_PATH" "$old" || die 'Could not move the old MongoDB folder away'; say "info The old MongoDB folder is in $old"; }
  mv "$new" "$MONGO_PATH" || die 'Could not move the MongoDB folder into place'
  if is_root; then
    id mongodb >/dev/null 2>&1 || owner=mongod
    chown -R "$owner:$owner" "$MONGO_PATH" && chmod 755 "$MONGO_PATH"
    key=$(conf_value keyFile)
    [ -n "$key" ] && [ -f "$key" ] && { chown "$owner:$owner" "$key"; chmod 400 "$key"; }
  fi
  systemctl enable mongod >/dev/null 2>&1
  systemctl start mongod || die 'MongoDB did not start. Check: journalctl -u mongod'
  local port; port=$(conf_value port); port=${port:-27017}
  for _ in $(seq 300); do (exec 4<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && { say 'info MongoDB is running'; return; }; sleep 1; done
  die 'MongoDB started but does not answer. Check: /var/log/mongodb/mongod.log'
}

restore_postgres() {
  local snap db rc
  systemctl start postgresql >/dev/null 2>&1
  for _ in $(seq 30); do as_pg psql -X -d template1 -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  step 'PostgreSQL: users'
  "$RESTIC" -r "$REPO" "${OPTS[@]}" dump "$PG_ROLES_SNAP" /pg-roles.sql >"$W/roles.sql" 2>"$W/err" || die "PostgreSQL users: $(restic_error)"
  as_pg psql -X -q -d template1 <"$W/roles.sql" >/dev/null 2>"$W/err"
  grep ERROR "$W/err" | grep -v 'already exists' >"$W/err2" && die "PostgreSQL users: $(head -n 2 "$W/err2" | tr '\n' ' ')"
  while IFS=$'\t' read -r snap db; do
    [ -n "$snap" ] || continue
    step "PostgreSQL: $db"
    # --create with --clean replaces the whole database.
    "$RESTIC" -r "$REPO" "${OPTS[@]}" dump "$snap" "/pg/$db.dump" 2>"$W/err2" |
      as_pg pg_restore --clean --if-exists --create --exit-on-error -d template1 >/dev/null 2>"$W/err" 3<&-
    rc=("${PIPESTATUS[@]}")
    [ "${rc[0]}" = 0 ] && [ "${rc[1]}" = 0 ] || die "PostgreSQL $db: $(cat "$W/err" "$W/err2" | tail -n 3 | tr '\n' ' ')"
  done <<<"$PG_SNAPS"
}

start_apps() {
  local p f u
  use_nvm
  step 'Installing project packages (npm ci)'
  while IFS= read -r p; do
    [ -d "$p" ] || continue
    while IFS= read -r -d '' f; do
      f=$(dirname "$f"); [ -d "$f/node_modules" ] && continue
      say "info npm ci in $f"
      ( cd "$f" && npm ci --no-audit --no-fund ) >"$W/npm.log" 2>&1 || warn "npm ci failed in $f: $(grep -i err "$W/npm.log" | head -n 2 | tr '\n' ' ')"
    done < <(find "$p" -name node_modules -prune -o -path '*/.*' -prune -o -name package-lock.json -print0 2>/dev/null)
    find "$p" -name node_modules -prune -o -path '*/.*' -prune -o \( -name pnpm-lock.yaml -o -name yarn.lock \) -print 2>/dev/null |
      while IFS= read -r f; do warn "Install packages by hand (pnpm or yarn): $(dirname "$f")"; done
  done <<<"$PATHS"

  f=$(info_file crontab.txt)
  if [ -n "$f" ] && [ -s "$f" ]; then
    crontab -l >"$DIR/crontab-before-$RESTORE_ID.txt" 2>/dev/null
    crontab "$f" || warn 'The crontab could not be restored'
  fi
  if have nginx; then
    step 'Checking and starting Nginx'
    if nginx -t >"$W/nginx.log" 2>&1; then
      systemctl enable nginx >/dev/null 2>&1; systemctl reload-or-restart nginx || warn 'Nginx did not start'
    else warn "The Nginx config has a problem: $(grep emerg "$W/nginx.log" | head -n 1)"; fi
  fi
  step 'Starting services'
  systemctl daemon-reload
  f=$(info_file units.txt)
  if [ -n "$f" ]; then
    while IFS= read -r u; do [ -n "$u" ] && { systemctl restart "$u" || warn "Did not start: $u"; }; done <"$f"
  fi
  if have pm2 && [ -f "$HOME/.pm2/dump.pm2" ]; then pm2 resurrect >/dev/null 2>&1 || warn 'PM2 apps did not start'; fi
}

check_sites() {
  local n code
  have nginx && have curl || return 0
  step 'Opening each site'
  while IFS= read -r n; do
    for _ in 1 2 3 4 5; do
      code=$(curl -ksS -m 10 -o /dev/null -w '%{http_code}' --resolve "$n:443:127.0.0.1" "https://$n/" 2>/dev/null)
      [ "$code" = 000 ] && code=$(curl -sS -m 10 -o /dev/null -w '%{http_code}' --resolve "$n:80:127.0.0.1" "http://$n/" 2>/dev/null)
      [ "$code" != 000 ] && [ "$code" -lt 500 ] && break
      sleep 3
    done
    say "site $code $n"
  done < <(nginx -T 2>/dev/null | sed -n 's/^[[:space:]]*server_name[[:space:]]\+\(.*\);.*/\1/p' | tr -s ' \t' '\n' | grep -E '^[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$' | sort -u)
}

cmd_apply() {
  umask 022   # new folders and npm packages must be readable by the services; $DIR itself is private
  [ -d "$STAGE" ] || die 'The temporary folder is gone. Start the restore again.'
  if [ -n "${ONLY:-}" ]; then
    step 'Putting it in place'
    if [ "$ONLY_TO" = "$ONLY" ]; then PATHS=$ONLY; place_files
    else place "$STAGE$ONLY" "$ONLY_TO" 2>"$W/err" || die "Could not restore: $(tail -n 1 "$W/err")"; fi
  else
    [ "${INSTALL:-1}" = 1 ] && install_programs
    place_files
    [ -n "${MONGO_SNAP:-}" ] && restore_mongo
    [ -n "${PG_ROLES_SNAP:-}" ] && restore_postgres
    start_apps
    check_sites
  fi
  cmd_discard
  say 'result restored 1'
}

# ---------- small commands ----------
cmd_ls() { # one folder level, for the folder picker
  [ -d "$LS_PATH" ] || die "Not a folder: $LS_PATH"
  [ -r "$LS_PATH" ] && [ -x "$LS_PATH" ] || die "No permission to read $LS_PATH"
  find "$LS_PATH" -mindepth 1 -maxdepth 1 -printf '@@entry %y %s %f\n' 2>/dev/null
}

cmd_status() {
  say "result arch $(uname -m)"
  have mongod && say "result mongodb 1"
  have psql && say "result postgres 1"
  local f
  for f in "$DIR"/status/*; do [ -f "$f" ] && say "last $(basename "$f")	$(cat "$f")"; done
  for f in "$DIR"/job-*.env; do [ -f "$f" ] && say "job $(basename "$f" .env)"; done
  return 0
}

# Makes a place for another server's backups. As root it creates one user for each source
# server that can only use SFTP, so a hacked server cannot log in here or read other backups.
cmd_storage() {
  local home repo user keys f
  if is_root; then
    user=$STORAGE_USER; home=$STORAGE_ROOT/$SOURCE; repo=$home/repo
    ( umask 022; mkdir -p "$home" "$repo" "$home/.ssh" ) && chmod 755 "$STORAGE_ROOT" "$home" "$home/.ssh"
    id "$user" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$home" --shell /usr/sbin/nologin "$user" || die "Could not create the user $user"
    usermod -p '*' "$user"
    chown "$user" "$repo"; chmod 700 "$repo"
    # Owned by root: the backup user can write only inside "repo".
    printf 'restrict,command="internal-sftp" %s\n' "$PUBKEY" >"$home/.ssh/authorized_keys"
    chmod 644 "$home/.ssh/authorized_keys"
  else
    warn "$DEST is not used as root, so $SOURCE gets SFTP access to the whole account $(id -un)"
    user=$(id -un); repo=$HOME/server-backups/$SOURCE/repo; keys=${AUTHORIZED_KEYS:-$HOME/.ssh/authorized_keys}
    mkdir -p "$repo" "$(dirname "$keys")"
    grep -qF "$PUBKEY" "$keys" 2>/dev/null || printf '\nrestrict,command="internal-sftp" %s\n' "$PUBKEY" >>"$keys"
  fi
  say "result user $user"; say "result repo $repo"
  for f in ${SSH_HOST_KEYS:-/etc/ssh/ssh_host_*_key.pub}; do [ -r "$f" ] && say "hostkey $(cut -d' ' -f1,2 "$f")"; done
  say "result free $(free_bytes "$repo")"
  return 0
}

# Puts a job file and a systemd timer on this server, so it runs with the computer off.
cmd_schedule() {
  local n=server-backup-$DEST f=$DIR/job-$DEST.env
  is_root || [ "$UNIT_DIR" != /etc/systemd/system ] || die 'A schedule on the server needs root'
  if [ -z "${CALENDAR:-}" ]; then
    [ -f "$f" ] || [ -f "$UNIT_DIR/$n.timer" ] || return 0
    systemctl disable --now "$n.timer" >/dev/null 2>&1
    rm -f "$f" "$UNIT_DIR/$n.service" "$UNIT_DIR/$n.timer"; systemctl daemon-reload
    say 'info Schedule removed'; return 0
  fi
  systemd-analyze calendar "$CALENDAR" >/dev/null 2>&1 || CALENDAR=$CALENDAR_PLAIN
  printf '%s' "$JOB_TEXT" >"$f.new" && mv "$f.new" "$f"
  printf '[Unit]\nDescription=Backup to %s\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=oneshot\nEnvironment=HOME=%s\nExecStart=/bin/bash %s/agent.sh backup %s\nNice=10\nIOSchedulingClass=idle\nTimeoutStopSec=180\n' "$DEST" "$HOME" "$DIR" "$f" >"$UNIT_DIR/$n.service"
  printf '[Unit]\nDescription=Backup to %s\n\n[Timer]\nOnCalendar=%s\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' "$DEST" "$CALENDAR" >"$UNIT_DIR/$n.timer"
  chmod 644 "$UNIT_DIR/$n.service" "$UNIT_DIR/$n.timer"
  systemctl daemon-reload && systemctl enable --now "$n.timer" >/dev/null 2>&1 || die 'Could not start the timer'
  say "info Runs on this server: $CALENDAR"
}

case $CMD in
  backup|prepare|apply|discard|ls|status|storage|schedule) "cmd_$CMD" ;;
  *) die "Unknown command: $CMD" ;;
esac
