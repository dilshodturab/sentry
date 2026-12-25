import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync, renameSync, chmodSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { BIN_DIR } from './paths.js'

const run = promisify(execFile)
const RESTIC = '0.20.0', REST = '0.15.0'
// Fixed versions with their official checksums. A changed download is refused.
const FILES = {
  'restic-amd64': [`https://github.com/restic/restic/releases/download/v${RESTIC}/restic_${RESTIC}_linux_amd64.bz2`, '0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7'],
  'restic-arm64': [`https://github.com/restic/restic/releases/download/v${RESTIC}/restic_${RESTIC}_linux_arm64.bz2`, '1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef'],
  'rest-server-amd64': [`https://github.com/restic/rest-server/releases/download/v${REST}/rest-server_${REST}_linux_amd64.tar.gz`, '822e3d7211077305ec358a8c6548ef46307ae53f71bc6a4a6da72ac53e35e007'],
  'rest-server-arm64': [`https://github.com/restic/rest-server/releases/download/v${REST}/rest-server_${REST}_linux_arm64.tar.gz`, '1ed250ee1cc6229ca0d22085616292233d9714d4820bf5e4c37e1b29fc4de8ea'],
}
const ARCH = { x86_64: 'amd64', x64: 'amd64', aarch64: 'arm64', arm64: 'arm64' }
const busy = new Map()

function get(tool, machine) {
  const arch = ARCH[machine]
  if (!arch) throw new Error(`This type of processor is not supported: ${machine}`)
  const key = `${tool}-${arch}`, file = join(BIN_DIR, `${key}-${tool === 'restic' ? RESTIC : REST}`)
  if (existsSync(file)) return Promise.resolve(file)
  if (!busy.has(key)) busy.set(key, download(key, tool, file).finally(() => busy.delete(key)))
  return busy.get(key)
}

async function download(key, tool, file) {
  const [url, sum] = FILES[key]
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not download ${tool}: ${res.status}`)
  const data = Buffer.from(await res.arrayBuffer())
  if (createHash('sha256').update(data).digest('hex') !== sum) throw new Error(`The download of ${tool} has a wrong checksum`)
  const dir = mkdtempSync(join(BIN_DIR, 'get-'))
  try {
    const packed = join(dir, 'packed')
    writeFileSync(packed, data)
    if (tool === 'restic') {
      const { stdout } = await run('bzip2', ['-dc', packed], { encoding: 'buffer', maxBuffer: 1 << 28 })
      writeFileSync(join(dir, tool), stdout)
    } else await run('tar', ['-xzf', packed, '-C', dir, '--strip-components=1'])
    chmodSync(join(dir, tool), 0o700)
    renameSync(join(dir, tool), file)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  return file
}

export const resticFor = machine => get('restic', machine)
export const localRestic = () => get('restic', process.arch)
export const localRestServer = () => get('rest-server', process.arch)
