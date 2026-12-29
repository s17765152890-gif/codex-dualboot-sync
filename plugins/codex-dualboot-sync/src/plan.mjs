import { prefix, same } from './history.mjs'
import { check, idPattern, forkTitle, uuid7 } from './common.mjs'

// A branch has a shared ID and a device-local thread ID.
export function freeSlot(bindings, root) {
  const taken = new Set(
    Object.values(bindings)
      .filter((x) => x.root === root)
      .map((x) => x.slot),
  )
  let n = 0
  while (taken.has(n)) n++
  return n
}
export function matchBranch(heads, turns, preferred) {
  const ordered = [...heads].sort(
    (a, b) => Number(b.branch === preferred) - Number(a.branch === preferred),
  )
  const related =
    ordered.find((h) => same(h.turns, turns)) ||
    ordered.find(
      (h) => h.branch === preferred && (prefix(h.turns, turns) || prefix(turns, h.turns)),
    ) ||
    ordered.find((h) => prefix(h.turns, turns)) ||
    ordered.find((h) => prefix(turns, h.turns))
  if (!related) return { op: 'branch' }
  if (same(related.turns, turns)) return { op: 'same', head: related }
  return { op: turns.length > related.turns.length ? 'push' : 'pull', head: related }
}
export function reconcile(data, state, row, put) {
  const { bindings } = state
  const old = bindings[row.id]
  let root = old?.root || bindings[row.forked]?.root || row.forked || row.id
  if (!old && !row.forked) {
    const linked = Object.entries(data.families).find(([, f]) =>
      f.heads.some((h) => h.branch === row.id || h.source === row.id),
    )
    if (linked) root = linked[0]
    else if (/^\(fork\d*\)\s+/i.test(row.name) || /^[a-f0-9]{64}$/.test(row.turns[0] || '')) {
      const found = Object.entries(data.families).filter(([, f]) =>
        f.heads.some((h) => h.turns[0] === row.turns[0]),
      )
      if (found.length === 1) root = found[0][0]
    }
  }
  check(idPattern.test(root) && idPattern.test(row.id), 'bad-id')
  const family = data.families[root] || { title: row.name, heads: [] }
  const preferred = old?.branch || row.id
  // A sibling may still end at the common fork point. Keep a known binding
  // on its own continuation even when that sibling is an exact prefix match.
  const bound = old && family.heads.find((h) => h.branch === preferred && !h.alias)
  const continuation = bound && prefix(row.turns, bound.turns)
  let { head, op } = matchBranch(continuation ? [bound] : family.heads, row.turns, preferred)
  if (!old && row.forked && head && head.branch !== row.id && op !== 'same') op = 'branch'
  if (
    !old &&
    head &&
    op !== 'branch' &&
    Object.entries(bindings).some(
      ([id, b]) => id !== row.id && b.root === root && b.branch === head.branch,
    )
  ) {
    const original = bindings[row.forked]
    // A native fork can already be the receiver's accessible copy of an older profile.
    // Recognize that link without creating another copy or replacing the original.
    if (
      op === 'same' &&
      original?.legacy &&
      original.branch === head.branch &&
      row.legacy === false &&
      !row.needsCopy
    ) {
      bindings[row.id] = {
        root,
        branch: head.branch,
        slot: freeSlot(bindings, root),
        turns: row.turns,
        stamp: row.stamp,
        preferred: true,
      }
    }
    if (op === 'same' && !bindings[row.id]) {
      const first = Object.values(bindings).find((b) => b.root === root && b.branch === head.branch)
      bindings[row.id] = {
        root,
        branch: head.branch,
        slot: first?.slot ?? 0,
        turns: row.turns,
        stamp: row.stamp,
        alias: true,
        legacy: !!row.legacy,
        readOnly: !!(row.foreign || row.needsCopy),
      }
    }
    if (op === 'same' || op === 'pull') return 'duplicate'
    op = 'branch'
  }
  if (op === 'branch' || op === 'push') {
    const fresh = op === 'branch'
    const branch = fresh
      ? family.heads.some((h) => h.branch === row.id)
        ? uuid7()
        : row.id
      : head.branch
    const next = { ...put(), branch, source: row.id, turns: row.turns }
    if (fresh) family.heads.push(next)
    else family.heads[family.heads.indexOf(head)] = next
    data.families[root] = family
    head = next
  }
  const slot = old?.slot ?? freeSlot(bindings, root)
  bindings[row.id] = {
    root,
    branch: head.branch,
    slot,
    turns: row.turns,
    stamp: row.stamp,
    reserveMain: !!old?.reserveMain,
    legacy: !!row.legacy,
    preferred: !!old?.preferred,
    managed: !!old?.managed,
    alias: !!old?.alias && old.branch === head.branch,
    ...(old?.title ? { title: old.title } : {}),
    readOnly: !!(row.foreign || row.needsCopy || old?.readOnly),
  }
  return op === 'branch' ? (family.heads.length === 1 ? 'new' : 'fork') : op
}
export function pulls(data, state, available, occupied, protectedIds = new Set()) {
  const jobs = []
  for (const [root, f] of Object.entries(data.families)) {
    check(idPattern.test(root), 'invalid-root')
    for (const head of f.heads) {
      if (head.alias) continue
      check(idPattern.test(head.branch) && idPattern.test(head.source), 'bad-branch')
      const matching = Object.entries(state.bindings).filter(
        ([, b]) => !b.readOnly && b.root === root && b.branch === head.branch,
      )
      matching.sort((a, b) => Number(!!b[1].preferred) - Number(!!a[1].preferred))
      const existing = matching.find(([, b]) => same(b.turns, head.turns)) || matching[0]
      if (existing) {
        const [id, b] = existing
        if (b.pending) {
          jobs.push({ op: 'recover', id, b, head, title: b.title })
          continue
        }
        if (same(b.turns, head.turns)) continue
        if (!available.has(id) || !prefix(b.turns, head.turns)) {
          jobs.push({ op: 'blocked', id })
          continue
        }
        jobs.push({ op: 'append', id, b, head })
        continue
      }
      const protectedCopy = protectedIds.has(head.branch)
      if (occupied.has(head.branch) && !state.bindings[head.branch] && !protectedCopy) {
        jobs.push({ op: 'blocked', id: head.branch })
        continue
      }
      const slots = Object.values(state.bindings).filter((b) => b.root === root && !b.readOnly)
      const reserveMain =
        (protectedCopy && !state.bindings[head.branch]?.readOnly) ||
        slots.some((b) => b.reserveMain)
      let slot = reserveMain ? 1 : 0
      while (slots.some((b) => b.slot === slot)) slot++
      const id = occupied.has(head.branch) ? uuid7() : head.branch
      const title = forkTitle(data.display?.[head.branch]?.name || f.title, slot)
      const b = {
        root,
        branch: head.branch,
        slot,
        turns: [],
        pending: true,
        managed: true,
        title,
        reserveMain,
      }
      state.bindings[id] = b
      occupied.add(id)
      jobs.push({ op: 'create', id, b, head, title })
    }
  }
  return jobs
}
