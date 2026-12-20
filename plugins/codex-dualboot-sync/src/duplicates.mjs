// Only act on duplicate copies that the sync ledger relates to one verified branch.
// A matching title, prefix or number of turns is insufficient.
import fs from 'node:fs'
import path from 'node:path'
import { check, idPattern, hash, platform } from './common.mjs'
import { same, inspect, unpack, statKey } from './history.mjs'
import { allHeads } from './equivalents.mjs'
import { withFiles, catalog } from './library.mjs'

function location(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) return null
  const key = path.normalize(cwd).normalize('NFC')
  return platform === 'windows' ? key.toLowerCase() : key
}
export function duplicates(list, accountIds, state, data) {
  const groups = new Map(),
    out = []
  for (const row of list) {
    const b = state.bindings[row.id]
    if (!b || b.pending || b.refresh || !b.turns.length || row.archived || !location(row.cwd))
      continue
    const k = JSON.stringify([location(row.cwd), b.root, b.branch, b.turns])
    if (!groups.has(k)) groups.set(k, new Map())
    groups.get(k).set(row.id, { ...row, b })
  }
  for (const rows of groups.values()) {
    if (rows.size < 2) continue
    const candidates = [...rows.values()]
    const scoped = candidates.filter((t) => accountIds.has(t.id) && !t.b.readOnly)
    const rank = (t) => (t.b.preferred ? 0 : t.b.legacy ? 2 : 1)
    const keep = scoped.sort((a, b) => rank(a) - rank(b))[0]
    if (!keep || keep.active) continue
    const head = data.families[keep.b.root]?.heads.find((h) => h.branch === keep.b.branch)
    if (!head || !same(keep.b.turns, head.turns)) continue
    for (const copy of candidates) {
      if (
        copy.id === keep.id ||
        copy.active ||
        (copy.section && (!copy.section.id || copy.section.id !== keep.section?.id)) ||
        (copy.projectId && copy.projectId !== keep.projectId)
      )
        continue
      if (!copy.b.readOnly && !keep.b.preferred && !copy.b.managed && !copy.b.alias) continue
      if (
        state.consolidated?.[copy.id]?.status === 'restored' ||
        state.consolidated?.[copy.id]?.status === 'archived'
      )
        continue
      out.push({ keep, copy, head })
    }
  }
  const heads = allHeads(data)
  const retained = new Map()
  for (const row of list) {
    const b = state.bindings[row.id]
    if (
      !b ||
      b.readOnly ||
      b.pending ||
      b.refresh ||
      row.active ||
      row.archived ||
      !accountIds.has(row.id)
    )
      continue
    const h = heads.find((h) => h.branch === b.branch)
    if (!h || !same(h.turns, b.turns)) continue
    if (!retained.has(b.branch) || b.preferred) retained.set(b.branch, { ...row, b })
  }
  for (const secondary of heads) {
    if (!secondary.alias) continue
    const head = heads.find((h) => h.branch === secondary.alias.branch)
    if (!head || !head.contentKey || head.contentKey !== secondary.contentKey) continue
    const keep = retained.get(head.branch),
      copy = retained.get(secondary.branch)
    if (
      !keep ||
      !copy ||
      copy.section ||
      (copy.projectId && keep.projectId !== copy.projectId) ||
      !location(copy.cwd) ||
      location(copy.cwd) !== location(keep.cwd)
    )
      continue
    if (['archived', 'restored'].includes(state.consolidated?.[copy.id]?.status)) continue
    out.push({ keep, copy, head, secondary })
  }
  return out
}
async function read(s, id) {
  const { thread: t } = await s.call('thread/read', { threadId: id, includeTurns: false })
  check(t.id === id && t.status?.type !== 'active', 'active-writer')
  return t
}
function equivalent(x, y) {
  if (!same(x.turns, y.turns) || x.summary.length !== y.summary.length) return false
  const signature = (a) => hash(JSON.stringify(a.summary.map((t) => [t.id, t.items, t.texts])))
  return signature(x) === signature(y)
}
export async function consolidate(ctx, s, job) {
  const { keep, copy, head, secondary } = job
  const { rows, owner, state, save, vault, privateDir } = ctx
  const retained = rows.get(keep.id),
    removed = rows.get(copy.id)
  check(retained && removed && !retained.archived && !removed.archived, 'missing-duplicate')
  check(keep.id !== copy.id && location(keep.cwd) === location(copy.cwd), 'different-folders')
  const temp = fs.mkdtempSync(path.join(privateDir, 'duplicate-'))
  const history = (state.consolidated ??= {})
  try {
    const snapshot = unpack(vault, head, path.join(temp, 'branch'))
    const twin = secondary ? unpack(vault, secondary, path.join(temp, 'secondary')) : snapshot
    check(twin.contentKey === snapshot.contentKey, 'different-contents')
    const proofs = []
    for (const row of [retained, removed]) {
      const t = await read(s, row.id)
      check(location(t.cwd) === location(keep.cwd), 'different-folders')
      if (row.id === copy.id)
        check(
          (!t.section || t.section.id === keep.section?.id) &&
            (!t.projectId || t.projectId === keep.projectId),
          'organized-original',
        )
      const stamp = statKey(row.src)
      const data = await withFiles(ctx, row, () => inspect(row, owner, rows))
      const checkAgainst = row.id === keep.id ? snapshot : twin
      check(
        equivalent(data, checkAgainst) && data.contentKey === checkAgainst.contentKey,
        'distinct-histories',
      )
      await s.verify(row.id, checkAgainst.summary)
      proofs.push({ file: row.src, stamp })
    }
    check((await s.owner()) === owner, 'account-changed')
    check(
      proofs.every((p) => statKey(p.file) === p.stamp),
      'target-changed',
    )
    const record = {
      keep: keep.id,
      branch: head.branch,
      digest: hash(JSON.stringify(head.turns)),
      at: new Date().toISOString(),
      status: 'pending',
    }
    history[copy.id] = record
    save()
    await s.call('thread/archive', { threadId: copy.id })
    try {
      const current = catalog(ctx.root)
      check(current.get(copy.id)?.archived && !current.get(keep.id)?.archived, 'archive-mismatch')
      await read(s, keep.id)
      await s.verify(keep.id, snapshot.summary)
      record.status = 'archived'
      save()
    } catch (e) {
      if (catalog(ctx.root).get(copy.id)?.archived) {
        await s.call('thread/unarchive', { threadId: copy.id })
        record.status = 'restored'
        save()
      }
      throw e
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}
export async function restoreDuplicate(ctx, s, id) {
  const entry = ctx.state.consolidated?.[id]
  check(
    idPattern.test(id) && entry && ['archived', 'pending'].includes(entry.status),
    'unknown-duplicate',
  )
  check((await s.owner()) === ctx.owner, 'account-changed')
  const file = catalog(ctx.root).get(id)
  check(file?.archived, 'not-archived')
  await s.call('thread/unarchive', { threadId: id })
  check(catalog(ctx.root).get(id)?.archived === false, 'restore-mismatch')
  entry.status = 'restored'
  ctx.save()
  return { restored: id, kept: entry.keep }
}
