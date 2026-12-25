import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'

// SERVER_BACKUP_HOME puts everything in one folder (used by the tests).
const one = process.env.SERVER_BACKUP_HOME
export const CONFIG_DIR = one ? join(one, 'config') : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'server-backup')
export const DATA_DIR = one ? join(one, 'data') : join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'server-backup')
export const BIN_DIR = join(DATA_DIR, 'bin')
export const KEYS_DIR = join(CONFIG_DIR, 'keys')
export const SETTINGS_FILE = join(CONFIG_DIR, 'settings.yml')
export const SECRETS_FILE = join(CONFIG_DIR, 'secrets.json')
export const HISTORY_FILE = join(DATA_DIR, 'history.jsonl')

for (const d of [CONFIG_DIR, DATA_DIR, BIN_DIR, KEYS_DIR]) mkdirSync(d, { recursive: true, mode: 0o700 })

export const readText = (f, fallback = '') => {
  try { return readFileSync(f, 'utf8') } catch (e) { if (e.code === 'ENOENT') return fallback; throw e }
}
// Write to a new file first, so a crash never leaves half a file.
export const writeSafe = (f, text, mode = 0o600) => {
  writeFileSync(f + '.new', text, { mode })
  renameSync(f + '.new', f)
}
