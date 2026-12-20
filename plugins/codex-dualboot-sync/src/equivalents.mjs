import { hash, normalize, translate, check } from './common.mjs'

// Aliases are an index over preserved heads. An independent edit invalidates an alias.
const initialDigest = (head, n = head.turns.length) => hash(JSON.stringify(head.turns.slice(0, n)))
export const allHeads = (data) => Object.values(data.families).flatMap((f) => f.heads)
export const visibleHeads = (data) => allHeads(data).filter((h) => !h.alias)
export function portableFolder(cwd) {
  if (!cwd) return ''
  let p = normalize(cwd)
  try {
    if (p.startsWith('/Volumes/')) p = normalize(translate(p, 'windows') || p)
  } catch {
    return ''
  }
  return p.toLowerCase()
}
export function reconcileAliases(data) {
  const heads = allHeads(data)
  const index = new Map(heads.map((h) => [h.branch, h]))
  const groups = new Map()
  let changed = 0
  for (const h of heads) {
    if (!h.alias) continue
    const peer = index.get(h.alias.branch)
    if (
      !peer ||
      peer.alias ||
      peer.branch === h.branch ||
      h.alias.contentKey !== h.contentKey ||
      peer.turns.length < h.alias.length ||
      initialDigest(peer, h.alias.length) !== h.alias.primaryPrefix
    ) {
      delete h.alias
      changed++
    }
  }
  for (const [root, family] of Object.entries(data.families)) {
    for (const h of family.heads) {
      const cwd = portableFolder(h.cwd)
      if (h.alias || !cwd || !h.contentKey || !h.turns.length) continue
      const key = JSON.stringify([cwd, h.contentKey, h.turns.length])
      const group = groups.get(key) || []
      // Even identical one-line replies can be unrelated. Require independently verified
      // ancestry or the same original creation timestamp in the same workspace.
      const candidate = group.find(
        (g) =>
          (h.created && g.h.created === h.created) ||
          (g.root === root && h.turns[0] === g.h.turns[0]),
      )
      if (!candidate) {
        group.push({ root, h })
        groups.set(key, group)
        continue
      }
      const primary = candidate.h
      check(primary !== h, 'bad-alias')
      h.alias = {
        branch: primary.branch,
        contentKey: h.contentKey,
        length: primary.turns.length,
        primaryPrefix: initialDigest(primary),
      }
      changed++
    }
  }
  return changed
}
export function aliasTargets(data) {
  const heads = allHeads(data)
  return new Map(heads.filter((h) => h.alias).map((h) => [h.branch, h.alias.branch]))
}
