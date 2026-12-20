// Expand only the session currently being processed and the chain of parents that it needs.
import fs from 'node:fs'
import path from 'node:path'
import { createZstdDecompress } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { check, idPattern, inside, ownerOf, hash, fileOK } from './common.mjs'
import { lines, statKey } from './history.mjs'

export const unifiedScope = hash('dualboot-sync:personal-library:v1')
export const scopeOf = (cfg, owner) => (cfg.unified ? unifiedScope : owner)
export function catalog(root) {
  const files = new Map()
  for (const folder of ['sessions', 'archived_sessions']) {
    const base = path.join(root, folder)
    if (!fs.existsSync(base)) continue
    check(fs.lstatSync(base).isDirectory(), 'unsafe-sessions')
    const real = fs.realpathSync.native(base)
    for (const f of fs.globSync('**/rollout-*.jsonl*', { cwd: base })) {
      const match = f.match(/-([a-f0-9-]{36})(?:_([a-f0-9-]{36}))?\.jsonl(\.zst)?$/)
      if (!match || !idPattern.test(match[1])) continue
      const src = path.join(base, f)
      if (!fs.lstatSync(src).isFile() || !inside(real, fs.realpathSync.native(src))) continue
      const record = {
        id: match[1],
        fileId: match[2] || match[1],
        src,
        archived: folder === 'archived_sessions',
        compressed: !!match[3],
      }
      const prev = files.get(record.fileId)
      if (!prev) files.set(record.fileId, record)
      else if (prev.src.replace(/\.zst$/, '') === src.replace(/\.zst$/, '')) {
        if (!record.compressed) files.set(record.fileId, record)
      } else prev.ambiguous = true
    }
  }
  return files
}
async function compressedHeader(file) {
  const stream = fs.createReadStream(file, { highWaterMark: 32768 })
  const decode = createZstdDecompress()
  stream.on('error', (err) => decode.destroy(err))
  stream.pipe(decode)
  try {
    let buf = Buffer.alloc(0)
    for await (const b of decode) {
      buf = Buffer.concat([buf, b])
      const i = buf.indexOf(10)
      if (i >= 0) return JSON.parse(buf.subarray(0, i))
      check(buf.length < 8 * 1024 * 1024, 'oversize-meta')
    }
    check(false, 'empty')
  } finally {
    decode.destroy()
    stream.destroy()
  }
}
export async function inventory(root, list, owner, unified, report, skip, receiver = true) {
  const files = catalog(root),
    rows = new Map(),
    protectedIds = new Set(),
    workers = []
  const names = new Map(),
    idx = path.join(root, 'session_index.jsonl')
  if (unified && fs.existsSync(idx) && fileOK(idx).size < 64 * 1024 * 1024) {
    for (const line of fs.readFileSync(idx, 'utf8').split('\n'))
      try {
        const r = JSON.parse(line)
        if (typeof r.thread_name === 'string') names.set(r.id, r.thread_name)
      } catch {}
  }
  const byId = new Map(list.map((t) => [t.id, t]))
  rows.sources = new Map()
  for (const t of list) if (!files.has(t.id)) skip('missing-file')
  const occupied = new Set([...files.keys(), ...byId.keys()])
  for (const entry of files.values()) {
    try {
      const { id, src, compressed, archived } = entry
      const t = byId.get(id)
      if (!unified && (!t || archived)) continue
      check(!entry.ambiguous, 'duplicate-file')
      const info = compressed ? await compressedHeader(src) : JSON.parse(lines(src).next().value)
      const m = info.payload
      check(info.type === 'session_meta' && m.id === id, 'bad-header')
      if (!['vscode', 'cli', 'exec'].includes(m.source) || (m.session_id && m.session_id !== id)) {
        if (unified) workers.push(entry)
        report.attached++
        continue
      }
      const reader = ownerOf(m)
      const legacy = reader !== owner
      if (legacy && !unified) {
        protectedIds.add(id)
        skip('owner-unverified')
        continue
      }
      const foreign = unified && legacy && m.account_scoped === true
      if (foreign) protectedIds.add(id)
      check(
        ['legacy', 'full', 'paginated'].includes(m.history_mode || 'legacy'),
        'unsupported-mode',
      )
      const forked = m.history_base?.thread_id || m.forked_from_id
      check(!forked || idPattern.test(forked), 'bad-parent')
      const meaningful = t?.name && !/^(?:\(fork\d*\)\s*)?Codex [0-9]{4}-\d\d-\d\d$/i.test(t.name)
      const name = (
        meaningful
          ? t.name
          : names.get(id) || t?.name || 'Codex ' + String(m.timestamp).slice(0, 10)
      ).trim()
      const row = {
        ...entry,
        name,
        file: compressed ? null : src,
        cwd: t?.cwd || m.cwd,
        active: t?.active || false,
        created: m.timestamp,
        forked,
        base: m.history_base,
        reader,
        legacy,
        foreign,
        needsCopy:
          unified &&
          (m.history_mode === 'full' || (receiver && !t && (legacy || m.source === 'exec'))),
        sourceStamp: statKey(src),
      }
      rows.sources.set(entry.fileId, row)
      const prev = rows.get(id),
        wanted = path.basename(t?.path || '').replace(/\.zst$/, '')
      row.preferred = !!wanted && wanted === path.basename(src).replace(/\.zst$/, '')
      if (!prev || row.preferred || (!prev.preferred && entry.fileId > prev.fileId))
        rows.set(id, row)
    } catch (e) {
      skip(e.reason || 'unreadable-header')
    }
  }
  report.generations = rows.sources.size - rows.size
  for (const row of rows.values()) {
    if (row.base) {
      const parent = rows.sources.get(row.base.thread_id)
      if (parent) row.forked = parent.id === row.id ? null : parent.id
    }
    if (row.archived) report.archived++
    if (row.compressed) report.compressed++
    if (row.foreign) report.otherProfiles++
    else if (row.legacy) report.legacy++
  }
  const revisions = unified ? recoveryGenerations(rows) : []
  return { rows, protectedIds, occupied, workers, revisions }
}

// Keep old physical generations in recovery storage, never as a pile of live chats.
// A revision may depend on an earlier prefix, including a file which is still current.
export function recoveryGenerations(rows) {
  const keep = new Map()
  for (const r of rows.sources.values()) {
    const main = rows.get(r.id)
    if (!main || main.fileId === r.fileId) continue
    main.multipleGenerations = true
    let current = r
    while (current && !keep.has(current.fileId)) {
      keep.set(current.fileId, current)
      current = current.base ? rows.sources.get(current.base.thread_id) : null
    }
  }
  return [...keep.values()]
}
export async function withFiles(ctx, row, fn) {
  const expanded = [],
    seen = new Set()
  let current = row
  try {
    while (current) {
      check(!seen.has(current.fileId || current.id) && seen.size < 24, 'invalid-parent-chain')
      seen.add(current.fileId || current.id)
      if (current.compressed && !current.file) {
        const source = current.src
        const tmp = fs.mkdtempSync(path.join(ctx.privateDir, 'expand-'))
        expanded.push({ tmp, current })
        current.file = path.join(tmp, 'body')
        let size = 0
        const space = fs.statfsSync(tmp)
        const max = Math.min(8 * 1024 ** 3, space.bavail * space.bsize - 1024 ** 3)
        const limit = new Transform({
          transform(b, _enc, next) {
            size += b.length
            if (size > max)
              return next(Object.assign(new Error('disk-limit'), { reason: 'disk-limit' }))
            next(null, b)
          },
        })
        fileOK(source)
        await pipeline(
          fs.createReadStream(source),
          createZstdDecompress({ chunkSize: 262144 }),
          limit,
          fs.createWriteStream(current.file, { flags: 'wx', mode: 0o600 }),
        )
        check(statKey(source) === current.sourceStamp, 'source-changed')
      }
      if (!current.base) break
      current = (ctx.rows.sources || ctx.rows).get(current.base.thread_id)
      check(current, 'missing-parent')
    }
    return await fn()
  } finally {
    for (const { tmp, current } of expanded) {
      current.file = null
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
}
