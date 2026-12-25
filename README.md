# Server backup

Backs up your servers with one click and restores any of them to a new server.
It uses [restic](https://restic.net) for storage, SSH for everything on the network, and runs only on your computer.

## Start

```bash
npm install && npm run build
npm start                              # http://127.0.0.1:7420
node src/cli.js install-service        # or: start it always when you log in
```

You need Node.js 20 or newer, `ssh`, `bzip2` and `tar`. The app downloads restic and rest-server by itself and checks their checksums.

Before you add a server, `ssh NAME` must work without a password question. Log in as `root`, or as a user with `sudo`.
If `sudo` needs a password, the app asks for it when it is needed. It is sent only through SSH and is never stored on
the server. With **Remember** it is saved in `secrets.json` on this computer, as plain text that only your user can read.
Without it the app forgets the password when it stops, and backups by schedule fail until you type it again.
A key with a passphrase must be in `ssh-agent`, and the background service must be able to reach that agent.

After you add a server, open **Settings → Show passwords** and save its password in a password manager.
**Without it nobody can open the backup.**

## MongoDB user

For the "lock" mode, make a user on each MongoDB server, then paste its address in the server settings:

```js
use admin
db.createUser({ user: "backup", pwd: passwordPrompt(), roles: ["hostManager"] })
// mongodb://backup:PASSWORD@127.0.0.1:27017/admin?directConnection=true
```

Special characters in the password must be URL-encoded (`@` is `%40`). `mongosh` must be installed on the server.

The lock is held by a separate process on the server. It unlocks when the copy ends, when the connection is lost,
when the backup script is killed, and always after `mongoMaxLock` (15 minutes). If the time limit is reached,
the copy is marked as failed. The first backup is long, but writes wait only during the second, short copy.

## Restore

1. Choose a backup in the list, click **Restore** and choose the server. The app copies the files to a temporary folder
   there and shows what will change.
2. Type the server name. Only then are programs installed and files and databases replaced.

What was there before is kept: replaced files in `/root/.server-backup/replaced-….tar`, the old MongoDB folder in
`/var/lib/mongodb.before-…`. Delete them when you no longer need them. PostgreSQL databases with the same name are
replaced and **not** kept. The new server's own `/root/.ssh` is never replaced; the old one goes to `/root/.ssh-from-backup`.

Programs are installed only on Ubuntu and Debian.

## Keys

The page looks and works like a terminal program. On Omarchy it also takes the colors of your current theme.
Buttons show their key, for example **b** Back up now. The mouse works everywhere too.

| Key | What it does |
| --- | --- |
| `1` `2` `3` | Backups, History, App settings |
| `↑` `↓` or `k` `j` | Move in a list |
| `←` `→` | Go to the servers, the backups or the files. In a folder tree: close or open a folder |
| `b` `s` | Back up the server, change its settings |
| `r` `o` or `Enter` `x` | Restore, open or delete the chosen backup |
| `f` | Restore only the file or folder you opened in the list of files |
| `Space` | Tick a backup, to delete several at once |
| `a` `B` | Add a server, back up all servers |
| `Esc` | Leave a text field, then go back |

## Open backups as folders

**Open in file manager** opens the chosen backup as a normal read-only folder with its date, for example
`2026-12-25 03-00`. The other backups are next to it. Copy out what you need, then click **Close folders**. It uses no extra disk
space and needs the package `fuse3`. While it is open, programs of your user can read these files without the password.
Databases are not shown there.

## Schedules

- **To this computer:** the app must be running. If the computer was off at that time, the backup starts when it is on again.
- **To another server:** a systemd timer on the source server does it, so your computer can be off. That server then
  keeps its own backup password and a key that can only use SFTP on the other server.

## Deleting old backups

The app never deletes a backup by itself. Choose a backup, or tick several, and click
**Delete**. Each backup is complete on its own, so deleting one never damages another. The app warns you when the disk
is almost full.

## Files

| What | Where |
| --- | --- |
| Settings | `~/.config/server-backup/settings.yml` |
| Passwords and keys | `~/.config/server-backup/secrets.json`, `keys/` |
| Backups | `~/.local/share/server-backup/repos`, or the `storage` folder in the settings |
| On each server | `/root/.server-backup` |

Backups are normal restic repositories, so they also work without this app:
`restic -r ~/.local/share/server-backup/repos/server-1 snapshots`.
One backup is several snapshots with the same `run=` tag, and it is complete only when it has a `part=manifest` snapshot.

## Command line

Run `node src/cli.js` to see all commands, for example `node src/cli.js backup --all`.

## Tests

`npm test` is quick. `npm run test:e2e` starts private SSH, MongoDB and PostgreSQL servers on this computer;
see the top of `test/e2e.test.js` for what it needs.
# sentry
