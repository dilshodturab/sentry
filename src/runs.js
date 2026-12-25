// A backup is a "run": several restic snapshots with the same run tag. A run is complete
// only when its manifest snapshot exists. Deleting always removes a whole run.

const tag = (snap, key) => (snap.tags || []).find(t => t.startsWith(key + '='))?.slice(key.length + 1)

export function groupRuns(snapshots) {
  const runs = new Map()
  for (const s of snapshots) {
    const id = tag(s, 'run'); const part = tag(s, 'part')
    if (!id || !part) continue
    if (!runs.has(id)) runs.set(id, { id, parts: [] })
    runs.get(id).parts.push({
      part, snapshot: s.id, time: s.time, paths: s.paths,
      bytes: s.summary?.total_bytes_processed ?? 0, added: s.summary?.data_added_packed ?? 0,
    })
  }
  for (const r of runs.values()) {
    const m = r.parts.find(p => p.part === 'manifest')
    r.complete = !!m
    r.time = (m || r.parts.reduce((a, b) => (new Date(a.time) > new Date(b.time) ? a : b))).time
    r.added = r.parts.reduce((n, p) => n + p.added, 0)
    r.bytes = r.parts.filter(p => p.part !== 'mongodb-warmup').reduce((n, p) => n + p.bytes, 0)
    r.has = {
      files: r.parts.some(p => p.part === 'files'),
      mongodb: r.parts.some(p => p.part === 'mongodb'),
      postgres: r.parts.filter(p => p.part === 'pg').map(p => p.paths[0].replace(/^\/pg\/(.*)\.dump$/, '$1')),
    }
  }
  return [...runs.values()].sort((a, b) => new Date(b.time) - new Date(a.time))
}
