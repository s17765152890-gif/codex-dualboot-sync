// Synchronize the sidebar through supported app-server methods. Never write a Codex database.
import path from 'node:path'
import os from 'node:os'
import {
  configuredPath,
  home,
  local,
  normalize,
  inside,
  hash,
  platform,
  forkTitle,
  check,
  readJSON,
} from './common.mjs'
import { allHeads } from './equivalents.mjs'

const stripped = (v) =>
  String(v || '')
    .replace(/^(?:\(fork\d*\)\s*)+/i, '')
    .trim()
export const placeholder = (v) =>
  !stripped(v) || /^Codex [0-9]{4}-[0-9]{2}-[0-9]{2}$/i.test(stripped(v))
const safeTitle = (v) =>
  typeof v === 'string' && !/[\u0000-\u001f\u007f]/.test(v) && v.length <= 512 ? v.trim() : ''
const key = (p) => (platform === 'windows' ? normalize(p).toLowerCase() : normalize(p))
const under = (p, root) => key(p) === key(root) || key(p).startsWith(key(root) + '/')
export function matchingProjects(projects, cwd) {
  const exact = projects.filter((p) => p.roots.some((r) => key(r.path) === key(cwd)))
  if (exact.length < 2) return exact
  const single = exact.filter((p) => p.roots.length === 1 && key(p.roots[0].path) === key(cwd))
  return single.length === 1 ? single : exact
}
function projectAt(projects, cwd, id) {
  const saved = id && projects.find((p) => p.id === id)
  const exact = matchingProjects(projects, cwd)
  const p = saved || (exact.length === 1 ? exact[0] : null)
  if (!p) return null
  const r = p.roots
    .filter((r) => under(cwd, r.path))
    .sort((a, b) => b.path.length - a.path.length)[0]
  if (!r) return null
  return { name: safeTitle(p.name) || path.basename(r.path), root: r.path, system: platform }
}
export function folderCandidate(cwd, cfg, explicit = false) {
  if (!cwd || !path.isAbsolute(cwd) || cwd === path.parse(cwd).root) return false
  const p = path.resolve(cwd)
  if ([os.homedir(), home, local, cfg.shared].some((base) => base && key(p) === key(base)))
    return false
  if (inside(home, p) || inside(cfg.shared, p)) return false
  if (
    !explicit &&
    (/\/(?:AppData|Library\/Caches|node_modules|\.[^/]+)(?:\/|$)/i.test(normalize(p)) ||
      /\/codex\/\d{4}-\d\d-\d\d(?:\/|$)/i.test(normalize(p)))
  )
    return false
  const localPath = configuredPath(p, cfg)
  return !!localPath && key(p) === key(localPath)
}
function fallbackTitle(t) {
  const project = path.basename(t.cwd || '') || 'Codex'
  const short = t.id.slice(-6)
  return project + ' · ' + short
}
export function collectDisplay(ctx, threads, projects, osName = platform) {
  const { state, vault } = ctx
  const { bindings } = state
  const observed = (state.display ??= {})
  const display = (vault.data.display ??= {})
  const heads = new Map(allHeads(vault.data).map((h) => [h.branch, h]))
  const seeds =
    ctx.provisional || readJSON(path.join(ctx.privateDir, 'provisional-titles.json'), {})
  let changed = 0
  // Prefer the source's actual name over an importer's initial default. A user edit
  // observed after pairing supersedes either initial name.
  for (const t of threads) {
    const b = bindings[t.id]
    if (!b || b.pending || b.refresh || t.active) continue
    const h = heads.get(b.branch)
    if (!h || h.alias || !t.cwd) continue
    const prev = observed[t.id]
    const own = display[b.branch] || {}
    const fromIndex = safeTitle(ctx.rows?.get(t.id)?.name)
    const supplied =
      placeholder(t.name) && !placeholder(fromIndex) ? fromIndex : safeTitle(t.name) || fromIndex
    const name = stripped(supplied)
    const provisional = seeds[t.id]?.temporary === supplied
    const generated =
      placeholder(supplied) ||
      provisional ||
      (prev?.generated && prev?.name === supplied) ||
      (b.managed && supplied === b.title && (own.score ?? 0) <= 1)
    const oldName = prev?.name
    const edited = oldName !== undefined && oldName !== supplied && !generated && !b.readOnly
    const managed = b.managed || b.preferred || (t.id !== b.branch && t.id !== b.root && !!b.title)
    const origin = t.id === h.source && !managed
    const native = origin || (!managed && !prev?.applied && !b.alias)
    let score = edited
      ? 10
      : generated
        ? placeholder(supplied)
          ? 0
          : 1
        : native
          ? osName === 'macos'
            ? 5
            : 4
          : 2
    if (prev && oldName === supplied) score = prev.score ?? score
    const current = placeholder(name) ? '' : name
    const next = { ...own }
    const oldPrefix = String(prev?.initialName || supplied).match(/^\(fork(\d*)\)\s+/i)
    if (oldPrefix && origin && !next.originalSlot) next.originalSlot = Number(oldPrefix[1]) || 1
    if (current && (edited || !own.name || score > (own.score ?? 0))) {
      if (current !== own.name && own.name && own.score >= 3) next.previous = own.name
      Object.assign(next, { name: current, score, system: osName })
    }
    if (!next.name && !placeholder(vault.data.families[b.root]?.title)) {
      next.name = stripped(vault.data.families[b.root].title)
      next.score = 1
    }
    const project = projectAt(projects, t.cwd, t.projectId)
    const moved =
      !!prev && t.projectId !== prev.projectId && !!(prev.projectId || t.projectId) && !b.readOnly
    if (project && (!next.project || moved || (!prev && origin && osName === 'macos'))) {
      next.project = { ...project, system: osName }
    }
    if (JSON.stringify(own) !== JSON.stringify(next)) {
      display[b.branch] = next
      changed++
    }
    observed[t.id] = {
      ...prev,
      name: supplied,
      generated: !!generated,
      score,
      projectId: t.projectId || null,
      cwd: t.cwd,
      archived: !!t.archived,
      detached: moved ? !t.projectId : !!prev?.detached,
    }
  }
  return changed
}
export function branchSlots(data, state) {
  // Keep the locally established main branch first. Count distinct histories, not copies.
  const groups = new Map(),
    result = new Map()
  const localSlots = new Map()
  const prefixed = new Set()
  for (const [id, b] of Object.entries(state.bindings)) {
    if (b.readOnly || state.consolidated?.[id]?.status === 'archived') continue
    const visible = state.display?.[id]
    if (/^\(fork\d*\)\s+/i.test(visible?.initialName || visible?.name || '')) prefixed.add(b.branch)
    localSlots.set(b.branch, Math.min(localSlots.get(b.branch) ?? Infinity, b.slot ?? Infinity))
  }
  for (const [root, f] of Object.entries(data.families)) {
    const first = f.heads.find((h) => !h.alias)?.turns[0]
    const shared =
      /^[0-9a-f]{64}$/.test(first || '') && f.heads.every((h) => h.alias || h.turns[0] === first)
    const marker = f.heads.find((h) => !h.alias)?.ancestry
    const hasMarker =
      /^[0-9a-f]{64}$/.test(marker || '') && f.heads.every((h) => h.alias || h.ancestry === marker)
    const group = hasMarker ? marker : shared ? first : root
    const members = groups.get(group) || []
    members.push(...f.heads.filter((h) => !h.alias))
    groups.set(group, members)
  }
  for (const group of groups.values()) {
    const rank = (h) => data.display?.[h.branch]?.originalSlot ?? (prefixed.has(h.branch) ? 1 : 0)
    group.sort(
      (a, b) =>
        (localSlots.get(a.branch) ?? Infinity) - (localSlots.get(b.branch) ?? Infinity) ||
        rank(a) - rank(b),
    )
    group.forEach((h, slot) => result.set(h.branch, { slot, total: group.length }))
  }
  return result
}
export function displayTitle(data, b, slots, t) {
  const entry = data.display?.[b.branch]
  const family = data.families[b.root]
  const base =
    entry?.name ||
    (!placeholder(t.name) && stripped(t.name)) ||
    (!placeholder(family?.title) && stripped(family.title)) ||
    fallbackTitle(t)
  const slot = slots.get(b.branch)?.slot ?? b.slot ?? 0
  return forkTitle(stripped(base), slot)
}
async function assign(ctx, s, t, project, projects, preview) {
  const { cfg, report } = ctx
  let desired = project?.root ? configuredPath(project.root, cfg) : null
  const explicit = !!desired && under(t.cwd, desired)
  if (!explicit) desired = t.cwd
  if (!folderCandidate(desired, cfg, explicit)) return
  const match = matchingProjects(projects, desired)
  if (match.length > 1) {
    report.ambiguousProjects++
    return
  }
  let p = match[0]
  if (!p) {
    const name =
      project?.name && configuredPath(project.root, cfg) === desired
        ? safeTitle(project.name)
        : path.basename(desired)
    if (!name) return
    const params = {
      name,
      roots: [{ path: desired }],
      idempotencyKey: 'dualboot-' + hash(key(desired)),
    }
    if (preview) p = { ...params, id: 'planned-' + hash(key(desired)) }
    else p = (await s.call('project/create', params)).project
    check(p?.id && p.roots.some((r) => key(r.path) === key(desired)), 'project-mismatch')
    projects.push(p)
    report.projectsCreated++
  }
  if (!preview) {
    const result = await s.call('thread/metadata/update', { threadId: t.id, projectId: p.id })
    check(result.thread?.projectId === p.id, 'project-assign-failed')
  }
  report.projectsLinked++
  return p.id
}
export async function applyDisplay(ctx, s, threads, projects, preview = false) {
  const { state, vault, report } = ctx
  const data = vault.data,
    display = data.display || {}
  const slots = branchSlots(data, state)
  const log = (state.display ??= {})
  const current = await s.owner()
  check(current === ctx.owner, 'account-changed')
  for (const t of threads) {
    const b = state.bindings[t.id]
    if (
      !b ||
      b.pending ||
      b.readOnly ||
      b.refresh ||
      t.active ||
      t.archived ||
      !t.cwd ||
      !slots.has(b.branch)
    )
      continue
    if (state.consolidated?.[t.id]?.status === 'archived') continue
    const info = slots.get(b.branch)
    const meta = display[b.branch]
    const managed = b.managed || b.preferred || (t.id !== b.branch && t.id !== b.root)
    const seen = (log[t.id] ??= { name: t.name || '', projectId: t.projectId || null, cwd: t.cwd })
    const title = displayTitle(data, b, slots, t)
    const needsTitle =
      t.name !== title &&
      (managed ||
        (!placeholder(meta?.name) && placeholder(t.name)) ||
        (info.total > 1 && info.slot > 0) ||
        !!seen.applied ||
        ((meta?.score ?? 0) >= (seen.score ?? 0) && !!meta?.name))
    const needsProject =
      !!projects &&
      !t.projectId &&
      !seen.detached &&
      (managed || (meta?.project && meta.project.system !== platform))
    if (!needsTitle && !needsProject) continue
    try {
      if (!preview) {
        const fresh = (await s.call('thread/read', { threadId: t.id, includeTurns: false })).thread
        check(
          fresh.id === t.id && fresh.status?.type !== 'active' && key(fresh.cwd) === key(t.cwd),
          'desktop-changed',
        )
        check(
          (fresh.name || '') === (t.name || '') && (!needsProject || !fresh.projectId),
          'desktop-changed',
        )
      }
      if (needsTitle) {
        if (!preview) {
          check((await s.owner()) === ctx.owner, 'account-changed')
          await s.call('thread/name/set', { threadId: t.id, name: title })
          const after = (await s.call('thread/read', { threadId: t.id, includeTurns: false }))
            .thread
          check(after.name === title, 'title-readback')
        }
        seen.initialName ??= t.name || ''
        seen.name = title
        seen.generated = !meta?.name || meta.score <= 1
        seen.score = meta?.score || 1
        seen.applied = true
        report.titlesUpdated++
      }
      if (needsProject) {
        if (!preview) check((await s.owner()) === ctx.owner, 'account-changed')
        const id = await assign(ctx, s, t, meta?.project, projects, preview)
        if (id) {
          seen.projectId = id
          seen.projectApplied = true
        }
      }
    } catch (e) {
      if (e.reason === 'account-changed') throw e
      const code = e.reason || 'desktop-metadata'
      report.skipped[code] = (report.skipped[code] || 0) + 1
    }
  }
}
