import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { check, fileOK, home, inside, forkTitle } from './common.mjs'
import { statKey, unpack } from './history.mjs'
import { portableFolder } from './equivalents.mjs'

// Standalone conversations are normalized for Codex. Incomplete historical sessions and
// dependent workers also get a byte-exact, recovery-only record, never an auto-resume.
export function preserve(ctx, entry, reason) {
  const { vault, state, report, cfg } = ctx
  if (!cfg.unified || !entry.src || entry.active) return false
  const stat = fileOK(entry.src)
  if (!entry.compressed && Date.now() - stat.mtimeMs < 10 * 60 * 1000) return false
  const stamp = statKey(entry.src)
  const cache = (state.preserved ??= {})
  const all = (vault.data.preserved ??= {})
  const keyId = reason === 'history-revision' ? 'revision:' + entry.fileId : entry.id
  const prev = cache[keyId]
  if (prev?.stamp === stamp && all[prev.key]) {
    report.preserved++
    return true
  }
  const fd = fs.openSync(entry.src, 'r')
  const blocks = [],
    digest = createHash('sha256')
  try {
    let total = 0
    while (total < stat.size) {
      const b = Buffer.allocUnsafe(Math.min(4 * 1024 * 1024, stat.size - total))
      const n = fs.readSync(fd, b, 0, b.length, total)
      check(n > 0, 'short-read')
      digest.update(b.subarray(0, n))
      blocks.push(vault.put(b.subarray(0, n)))
      total += n
    }
  } finally {
    fs.closeSync(fd)
  }
  check(stamp === statKey(entry.src), 'source-changed')
  const key = digest.digest('hex')
  if (!all[key]) {
    all[key] = {
      id: entry.id,
      fileId: entry.fileId,
      parent: entry.base?.thread_id,
      name: path.basename(entry.src),
      size: stat.size,
      reason,
      blocks,
    }
    report.stored++
  }
  cache[keyId] = { key, stamp }
  report.preserved++
  return true
}
export function verifyPreserved(vault, key, target) {
  const rec = vault.data.preserved?.[key]
  check(/^[a-f0-9]{64}$/.test(key) && rec, 'unknown-record')
  const h = createHash('sha256')
  let total = 0
  const fd = target ? fs.openSync(target, 'wx', 0o600) : null
  try {
    for (const id of rec.blocks) {
      const data = vault.get(id)
      h.update(data)
      if (fd !== null) fs.writeFileSync(fd, data)
      total += data.length
    }
    check(h.digest('hex') === key && total === rec.size, 'bad-preserved-digest')
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
  return total
}
export function libraryMatch(r, query = '') {
  const needle = query.trim().normalize('NFC').toLowerCase()
  const pathNeedle = portableFolder(needle.replace(/^\/volumes\//, '/Volumes/'))
  return (
    !needle ||
    (pathNeedle &&
      [r.cwd, r.sourcePath].some((p) => p && portableFolder(p).includes(pathNeedle))) ||
    [r.id, r.title, r.cwd, r.label, r.project, r.source, r.filename, r.link, r.sourcePath].some(
      (v) => typeof v === 'string' && v.normalize('NFC').toLowerCase().includes(needle),
    )
  )
}
export function setLabel(vault, id, label) {
  const text = label?.trim()
  check(
    typeof text === 'string' &&
      text.length > 0 &&
      text.length <= 120 &&
      !/[\x00-\x1f\x7f]/.test(text),
    'invalid-label',
  )
  check(
    Object.values(vault.data.families).some((f) => f.heads.some((h) => h.branch === id)),
    'unknown-branch',
  )
  const labels = (vault.data.labels ??= {})
  if (labels[id] !== text) {
    labels[id] = text
    vault.save()
  }
  return { id, label: text }
}
export function listLibrary(vault, query = '') {
  const out = []
  for (const f of Object.values(vault.data.families)) {
    f.heads
      .filter((h) => !h.alias)
      .forEach((h, i) => {
        out.push({
          id: h.branch,
          label: vault.data.labels?.[h.branch],
          title: forkTitle(vault.data.display?.[h.branch]?.name || f.title, i),
          project: vault.data.display?.[h.branch]?.project?.name,
          cwd: h.cwd,
          created: h.created,
          sourcePath: h.cwd,
          turns: h.turns.length,
          archived: h.archived,
        })
      })
  }
  for (const [key, p] of Object.entries(vault.data.preserved || {}))
    out.push({
      id: key,
      source: p.id,
      fileId: p.fileId,
      parent: p.parent,
      recovery: p.reason,
      filename: p.name,
    })
  return out.filter((r) => libraryMatch(r, query))
}
export function extract(vault, id, output) {
  check(path.isAbsolute(output), 'absolute-output-required')
  const dest = path.join(fs.realpathSync.native(path.dirname(output)), path.basename(output))
  check(
    !fs.existsSync(dest) &&
      !inside(fs.realpathSync.native(home), dest) &&
      !inside(fs.realpathSync.native(vault.root), dest),
    'unsafe-output',
  )
  const tmp = path.join(path.dirname(dest), '.' + randomUUID() + '.part')
  try {
    if (id.length === 64) verifyPreserved(vault, id, tmp)
    else {
      const head = Object.values(vault.data.families)
        .flatMap((f) => f.heads)
        .find((h) => h.branch === id)
      check(head, 'unknown-record')
      unpack(vault, head, tmp)
    }
    fs.linkSync(tmp, dest)
    return { saved: dest, bytes: fileOK(dest).size }
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
