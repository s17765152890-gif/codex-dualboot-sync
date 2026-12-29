import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { check, ownerOf, idPattern, fileOK, inside, hash, dir } from './common.mjs'

const chunk = 4 * 1024 * 1024
export function statKey(file) {
  const s = fileOK(file)
  return [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':')
}
export function verifyLocation(file, root) {
  const resolved = fs.realpathSync.native(file)
  check(inside(fs.realpathSync.native(path.join(root, 'sessions')), resolved), 'outside-sessions')
  fileOK(file)
  return resolved
}
export function* lines(file, end = fileOK(file).size) {
  const fd = fs.openSync(file, 'r')
  let parts = [],
    pos = 0,
    total = 0
  try {
    while (pos < end) {
      const b = Buffer.allocUnsafe(Math.min(end - pos, 1024 * 1024))
      const count = fs.readSync(fd, b, 0, b.length, pos)
      check(count > 0, 'short-read')
      pos += count
      let start = 0
      while (start < count) {
        const i = b.subarray(0, count).indexOf(10, start)
        const piece = b.subarray(start, i < 0 ? count : i + 1)
        total += piece.length
        check(total <= 128 * 1024 * 1024, 'oversize-line')
        if (i < 0) {
          parts.push(piece)
          break
        }
        if (parts.length) {
          parts.push(piece)
          yield Buffer.concat(parts, total)
          parts = []
        } else yield piece
        total = 0
        start = i + 1
      }
    }
    check(total === 0, 'unfinished-record')
  } finally {
    fs.closeSync(fd)
  }
}
export function metadata(file, owner, tid) {
  for (const b of lines(file)) {
    const row = JSON.parse(b)
    check(
      row.type === 'session_meta' && row.payload?.id === tid && idPattern.test(tid),
      'bad-header',
    )
    const m = row.payload
    check(ownerOf(m) === owner, 'owner-unverified')
    check(!m.session_id || m.session_id === tid, 'attached-session')
    check(['legacy', 'full', 'paginated'].includes(m.history_mode || 'legacy'), 'unsupported-mode')
    check(['vscode', 'cli', 'exec'].includes(m.source), 'unsupported-source')
    return row
  }
  check(false, 'empty')
}
function renumber(line, ordinal) {
  const row = JSON.parse(line)
  if (row.ordinal === ordinal) return line
  check(Number.isSafeInteger(row.ordinal), 'missing-ordinal')
  row.ordinal = ordinal
  return Buffer.from(JSON.stringify(row) + '\n')
}
function* rawMaterial(file, owner, tid, parents, seen = new Set(), end, row = parents?.get(tid)) {
  const key = row?.fileId || tid
  check(seen.size < 24 && !seen.has(key), 'invalid-parent-chain')
  seen.add(key)
  const meta = metadata(file, row && Object.hasOwn(row, 'reader') ? row.reader : owner, tid)
  const base = meta.payload.history_base
  if (base) {
    const parent = (parents?.sources || parents)?.get(base.thread_id)
    check(
      parent && Number.isSafeInteger(base.end_byte_offset) && base.end_byte_offset > 0,
      'missing-parent',
    )
    check(base.end_byte_offset <= fileOK(parent.file).size, 'short-parent')
    const payload = { ...meta.payload }
    delete payload.history_base
    delete payload.forked_from_id
    yield Buffer.from(JSON.stringify({ ...meta, payload }) + '\n')
    let first = true
    for (const line of rawMaterial(
      parent.file,
      owner,
      parent.id || base.thread_id,
      parents,
      seen,
      base.end_byte_offset,
      parent,
    )) {
      if (first) {
        first = false
        continue
      }
      yield remap(line, parent.id || base.thread_id, tid)
    }
  }
  let first = true
  for (const line of lines(file, end)) {
    if (!base || !first) yield line
    first = false
  }
}
// Windows also treats "/folder/file" as absolute on the current drive.
// Distinguish POSIX roots from UNC paths without touching the sender's disk.
export function foreignImagePath(value, platform = process.platform) {
  if (typeof value !== 'string' || value.includes('\0')) return false
  const posix = path.posix.isAbsolute(value) && !value.startsWith('//')
  return platform === 'win32' ? posix : !posix && path.win32.isAbsolute(value)
}

// Local paths must be native for Codex, while turn hashes and outgoing
// records must retain the sender's original path (including old vaults).
function restoreImage(row) {
  const source = row.dualbootImageSource
  if (source === undefined) return false
  const item = row.payload?.item
  check(
    typeof source === 'string' &&
      row.type === 'event_msg' &&
      row.payload?.type === 'item_completed' &&
      item?.kind === 'image_gen.generation' &&
      item.status === 'completed' &&
      typeof item.result === 'string' &&
      typeof item.savedPath === 'string' &&
      path.win32.basename(item.savedPath) === hash(item.result) + '.png',
    'invalid-image-mapping',
  )
  item.savedPath = source
  delete row.dualbootImageSource
  return true
}

function nativeImage(line, root) {
  const row = JSON.parse(line)
  const restored = restoreImage(row)
  const item = row.payload?.item
  if (
    row.type !== 'event_msg' ||
    row.payload?.type !== 'item_completed' ||
    item?.kind !== 'image_gen.generation' ||
    item.status !== 'completed' ||
    !foreignImagePath(item.savedPath) ||
    typeof item.result !== 'string'
  )
    return restored ? Buffer.from(JSON.stringify(row) + '\n') : line

  const png = Buffer.from(item.result, 'base64')
  check(
    png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      png.subarray(-8).toString('hex') === '49454e44ae426082',
    'invalid-embedded-png',
  )
  // Never resolve, open or write a path supplied by an incoming session.
  const folder = dir(path.join(fs.realpathSync.native(root), 'portable-images'))
  const dest = path.join(folder, hash(item.result) + '.png')
  try {
    fs.writeFileSync(dest, png, { flag: 'wx', mode: 0o600 })
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
    check(fileOK(dest).size === png.length && fs.readFileSync(dest).equals(png), 'image-conflict')
  }
  row.dualbootImageSource = item.savedPath
  item.savedPath = dest
  return Buffer.from(JSON.stringify(row) + '\n')
}

export function* material(...args) {
  let pos = 0,
    flatten = false
  for (const line of rawMaterial(...args)) {
    if (!pos) flatten = JSON.parse(line).ordinal > 0
    let next = flatten ? renumber(line, pos) : line
    if (next.includes('"dualbootImageSource"')) {
      const row = JSON.parse(next)
      if (restoreImage(row)) next = Buffer.from(JSON.stringify(row) + '\n')
    }
    yield next
    pos++
  }
}
function remap(buf, from, to) {
  if (from === to || !buf.includes(from)) return buf
  const o = JSON.parse(buf)
  let changed = false
  for (const k of ['thread_id', 'session_id']) {
    if (o.payload?.[k] === from) {
      o.payload[k] = to
      changed = true
    }
  }
  return changed ? Buffer.from(JSON.stringify(o) + '\n') : buf
}
// Stable identifiers are useful for ancestry. Some migration tools regenerate all of
// them, so a separate content fingerprint covers messages, attachments and tool data.
function canonical(x) {
  if (Array.isArray(x)) return x.map(canonical)
  if (!x || typeof x !== 'object') return x
  return Object.fromEntries(
    Object.keys(x)
      .sort()
      .map((k) => [k, canonical(x[k])]),
  )
}
function fingerprintEvent(digest, row) {
  const e = row.payload
  let value
  if (row.type === 'response_item' && e.type !== 'reasoning') {
    const { id, ...copy } = e
    if (copy.internal_chat_message_metadata_passthrough) {
      const { turn_id, ...other } = copy.internal_chat_message_metadata_passthrough
      copy.internal_chat_message_metadata_passthrough = other
    }
    value = copy
  } else if (row.type === 'event_msg') {
    if (e.type === 'item_completed') {
      const { id, client_id, ...item } = e.item
      value = item
    } else if (['task_started', 'task_complete', 'turn_aborted'].includes(e.type)) value = e.type
    else if (['user_message', 'agent_message'].includes(e.type)) {
      value = [e.type, e.message]
      for (const key of ['images', 'local_images', 'attachments', 'text_elements', 'input_images'])
        if (e[key]?.length) value.push([key, e[key]])
    }
  } else if (row.type === 'compacted') value = e
  if (value !== undefined) digest.update(JSON.stringify([row.type, canonical(value)]) + '\n')
}
export function analyze(records) {
  const fingerprint = createHash('sha256')
  let meta,
    turn,
    offset = 0,
    recordsSeen = 0
  const summary = []
  function finish(type, end) {
    if (!turn.items.length) turn.texts = turn.legacy
    turn.h.update(JSON.stringify([type, turn.texts]))
    const { h, legacy, ...info } = turn
    summary.push({ ...info, end, digest: h.digest('hex') })
    turn = null
  }
  for (const line of records) {
    const start = offset
    offset += line.length
    const row = JSON.parse(line)
    const e = row.payload
    if ((meta ?? e).history_mode === 'paginated')
      check(row.ordinal === recordsSeen, 'broken-ordinal')
    recordsSeen++
    if (!meta) {
      check(row.type === 'session_meta', 'bad-header')
      meta = e
      continue
    }
    check(row.type !== 'session_meta', 'repeat-header')
    restoreImage(row)
    fingerprintEvent(fingerprint, row)
    if (row.type === 'event_msg' && e.type === 'task_started') {
      // Codex classifies an unclosed turn followed by another task as interrupted.
      if (turn) {
        check(turn.id !== e.turn_id, 'overlapping-turns')
        finish('interrupted', start)
      }
      turn = { start, id: e.turn_id, items: [], texts: [], legacy: [], h: createHash('sha256') }
      turn.h.update(JSON.stringify(['start', e.turn_id]))
    }
    if (!turn) {
      if (row.type === 'event_msg' && e.type === 'item_completed') {
        const earlier = summary.find((t) => t.id === e.turn_id)
        if (earlier) {
          const x = e.item
          if (!earlier.items.includes(x.id)) {
            earlier.items.push(x.id)
            earlier.late = true
            if (x.type === 'SubAgentActivity') (earlier.optional ??= []).push(x.id)
            if (x.type === 'UserMessage')
              earlier.texts.push(['u', x.content.map((c) => c.text ?? '')])
            if (x.type === 'AgentMessage')
              earlier.texts.push(['a', x.content.map((c) => c.text || '').join('')])
          }
        }
      }
      continue
    }
    if (row.type === 'response_item') {
      if (
        e.type === 'message' ||
        e.type === 'function_call' ||
        e.type === 'function_call_output' ||
        e.type === 'custom_tool_call' ||
        e.type === 'custom_tool_call_output'
      ) {
        turn.h.update(JSON.stringify(e))
      }
    }
    if (row.type !== 'event_msg') continue
    if (e.type === 'item_completed') {
      const x = e.item
      turn.h.update(JSON.stringify(x))
      const target =
        !e.turn_id || e.turn_id === turn.id ? turn : summary.find((t) => t.id === e.turn_id)
      check(target, 'item-outside-turn')
      if (x.type === 'SubAgentActivity') (target.optional ??= []).push(x.id)
      if (!target.items.includes(x.id)) target.items.push(x.id)
      if (target !== turn) {
        check(!['UserMessage', 'AgentMessage'].includes(x.type), 'late-message')
        target.late = true
        continue
      }
      if (x.type === 'UserMessage') turn.texts.push(['u', x.content.map((c) => c.text ?? '')])
      if (x.type === 'AgentMessage')
        turn.texts.push(['a', x.content.map((c) => c.text || '').join('')])
    }
    if (e.type === 'user_message') turn.legacy.push(['u', [e.message]])
    if (e.type === 'agent_message') turn.legacy.push(['a', e.message])
    if (e.type === 'task_complete' || e.type === 'turn_aborted') {
      check(!e.turn_id || e.turn_id === turn.id, 'end-mismatch')
      finish(e.type, offset)
    }
  }
  check(!turn, 'unfinished-turn')
  check(summary.length && summary.some((t) => t.texts.length), 'no-readable-turns')
  const first = summary[0]
  // Preserve fork identity across migrations which rewrite item IDs. This marker
  // only groups branches for display. It cannot authorize an append or an archive.
  const ancestry =
    idPattern.test(first.id) && first.texts.length
      ? hash(JSON.stringify([first.id, first.texts]))
      : undefined
  return {
    meta,
    summary,
    turns: summary.map((t) => t.digest),
    size: offset,
    recordsSeen,
    contentKey: fingerprint.digest('hex'),
    ancestry,
  }
}
export function inspect(row, owner, parents) {
  const stamp = statKey(row.file)
  const data = analyze(material(row.file, owner, row.id, parents))
  check(stamp === statKey(row.file), 'source-changed')
  return { ...data, stamp }
}
export function publishBlocks(vault, row, owner, parents, expected) {
  check(statKey(row.file) === expected, 'source-changed')
  const blocks = []
  let buf = Buffer.allocUnsafe(chunk),
    used = 0
  for (const b of material(row.file, owner, row.id, parents)) {
    let i = 0
    while (i < b.length) {
      const n = Math.min(chunk - used, b.length - i)
      b.copy(buf, used, i, i + n)
      i += n
      used += n
      if (used === chunk) {
        blocks.push(vault.put(buf))
        used = 0
      }
    }
  }
  if (used) blocks.push(vault.put(buf.subarray(0, used)))
  check(statKey(row.file) === expected, 'source-changed')
  return blocks
}
export function unpack(vault, head, file) {
  const fd = fs.openSync(file, 'wx', 0o600)
  try {
    for (const key of head.blocks) fs.writeFileSync(fd, vault.get(key))
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  metadata(
    file,
    vault.owner === hash('dualboot-sync:personal-library:v1') ? head.reader : vault.owner,
    head.source,
  )
  const a = analyze(lines(file))
  check(same(a.turns, head.turns) && a.size === head.size, 'vault-history-mismatch')
  return a
}
export function adapt(
  source,
  target,
  id,
  cwd,
  provider,
  skip = 0,
  ordinal = 0,
  identity = null,
  imageRoot = null,
) {
  let i = 0,
    pos = 0
  const fd = fs.openSync(target, 'wx', 0o600)
  try {
    for (const b of lines(source)) {
      const start = pos
      pos += b.length
      if (!i) {
        const h = JSON.parse(b)
        const m = h.payload
        i = m.id
        Object.assign(m, {
          id,
          session_id: id,
          cwd,
          runtime_workspace_roots: [cwd],
          model_provider: provider,
        })
        if (m.history_mode === 'full') {
          m.history_mode = 'paginated'
          if (typeof m.context_window === 'number') delete m.context_window
        }
        if (identity) {
          Object.assign(m, identity, { account_scoped: true })
          if (m.source === 'exec') {
            m.source = 'vscode'
            m.thread_source = 'user'
          }
        }
        delete m.history_base
        delete m.forked_from_id
        delete m.parent_thread_id
        if (!skip) fs.writeFileSync(fd, JSON.stringify(h) + '\n')
        continue
      }
      if (start < skip) continue
      let next = remap(skip && ordinal ? renumber(b, ordinal++) : b, i, id)
      if (imageRoot && next.includes('"savedPath"')) next = nativeImage(next, imageRoot)
      if (b.includes('"thread_settings_applied"')) {
        const applied = JSON.parse(next)
        const settings = applied.payload.thread_settings
        if (
          applied.type === 'event_msg' &&
          applied.payload.type === 'thread_settings_applied' &&
          settings
        ) {
          if (Object.hasOwn(settings, 'model_provider_id')) settings.model_provider_id = provider
          if (Object.hasOwn(settings, 'cwd')) settings.cwd = cwd
          if (Object.hasOwn(settings, 'runtime_workspace_roots'))
            settings.runtime_workspace_roots = [cwd]
          next = Buffer.from(JSON.stringify(applied) + '\n')
        }
      }
      fs.writeFileSync(fd, next)
    }
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}
export const prefix = (a, b) => a.length <= b.length && a.every((x, i) => x === b[i])
export const same = (a, b) => a.length === b.length && prefix(a, b)
