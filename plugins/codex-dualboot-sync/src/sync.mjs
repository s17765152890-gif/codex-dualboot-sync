import fs from 'node:fs'
import path from 'node:path'
import {
  acquire,
  home,
  local,
  platform,
  saveJSON,
  readJSON,
  check,
  idPattern,
  inside,
} from './common.mjs'
import { withCodex, findCodex } from './codex.mjs'
import { Vault, indexName } from './vault.mjs'
import {
  unpack,
  verifyLocation,
  statKey,
  inspect,
  publishBlocks,
  metadata,
  same,
} from './history.mjs'
import { reconcile, pulls } from './plan.mjs'
import { inventory, scopeOf, withFiles } from './library.mjs'
import { preserve, verifyPreserved, listLibrary, setLabel, libraryMatch } from './preserve.mjs'
import { receive } from './transfer.mjs'
import { collectDisplay, applyDisplay, branchSlots, displayTitle } from './display.mjs'
import { duplicates, consolidate, restoreDuplicate } from './duplicates.mjs'
import { reconcileAliases, visibleHeads } from './equivalents.mjs'

export const profile = path.join(local, 'config.json')
export const stateFile = path.join(local, 'state.json')
export const reportFile = path.join(local, 'last.json')
export function settings() {
  const cfg = readJSON(profile, null)
  check(cfg, 'not-configured', 'Use the local setup command to create or pair a vault.')
  check(cfg.schema === 1 && path.isAbsolute(cfg.shared), 'bad-configuration')
  return cfg
}
export function status() {
  if (!fs.existsSync(profile)) return { configured: false }
  const c = settings()
  return {
    configured: true,
    unified: !!c.unified,
    automatic: c.auto,
    online: fs.existsSync(path.join(c.shared, indexName)),
    shared: c.shared,
    mappings: c.maps,
    organize: !!c.organize,
    fallbacks: c.fallbacks || [],
    excluded: c.excluded || [],
    last: readJSON(reportFile, null),
  }
}
function count(report, reason) {
  const r = report.skipped
  r[reason] = (r[reason] || 0) + 1
}
export function safeReason(error) {
  return (
    error.reason ||
    {
      ENOENT: 'missing-file',
      ENOSPC: 'disk-full',
      EPERM: 'permission-denied',
      EACCES: 'permission-denied',
    }[error.code] ||
    (error instanceof SyntaxError ? 'invalid-json' : 'unexpected-error')
  )
}
export function scanRows(list, root, owner, report, protectedIds = new Set()) {
  const rows = new Map()
  for (const t of list) {
    if (!idPattern.test(t.id) || !t.path || !fs.existsSync(t.path)) {
      count(report, 'missing-file')
      continue
    }
    try {
      const file = verifyLocation(t.path, root)
      const meta = metadata(file, owner, t.id).payload
      const forked = meta.forked_from_id || meta.history_base?.thread_id
      check(!forked || idPattern.test(forked), 'bad-parent')
      rows.set(t.id, {
        id: t.id,
        name: (t.name || 'Codex ' + String(meta.timestamp).slice(0, 10)).trim(),
        file,
        cwd: t.cwd || meta.cwd,
        active: t.active,
        forked,
        created: meta.timestamp,
      })
    } catch (e) {
      if (e.reason === 'owner-unverified') protectedIds.add(t.id)
      count(report, safeReason(e))
    }
  }
  return rows
}
export function sendRows(ctx, preview, items = ctx.rows.values()) {
  const { rows, owner, state, vault, report } = ctx
  const available = new Set()
  for (const row of [...items].sort((a, b) => Number(!!a.forked) - Number(!!b.forked))) {
    try {
      const old = state.bindings[row.id]
      if (old?.pending) continue
      check(!row.active, 'active-writer')
      check(!old?.refresh, 'verification-pending')
      const stamp = row.sourceStamp || statKey(row.file)
      const cached = old?.stamp === stamp
      const data = cached ? { turns: old.turns, stamp } : inspect(row, owner, rows)
      const put = () => {
        const current = cached ? inspect(row, owner, rows) : data
        check(same(data.turns, current.turns), 'source-changed')
        const blocks = preview ? [] : publishBlocks(vault, row, owner, rows, current.stamp)
        if (row.src) check(statKey(row.src) === row.sourceStamp, 'source-changed')
        return {
          reader: row.reader === undefined ? owner : row.reader,
          archived: !!row.archived,
          blocks,
          size: current.size,
          contentKey: current.contentKey,
          ancestry: current.ancestry,
          cwd: row.cwd,
          system: platform,
          created: row.created,
          updated: new Date().toISOString(),
        }
      }
      const op = reconcile(vault.data, state, { ...row, stamp, turns: data.turns }, put)
      if (['new', 'fork', 'push'].includes(op)) {
        report.published++
        if (op === 'fork') report.newBranches++
      } else if (op === 'same' || op === 'duplicate') report.unchanged++
      available.add(row.id)
      row.stamp = stamp
    } catch (e) {
      const reason = safeReason(e)
      count(report, reason)
      if (
        !preview &&
        [
          'unfinished-turn',
          'overlapping-turns',
          'late-message',
          'no-readable-turns',
          'missing-parent',
          'broken-ordinal',
          'item-outside-turn',
          'end-mismatch',
          'unfinished-record',
          'duplicate-file',
        ].includes(reason)
      ) {
        preserve(ctx, row, reason)
      }
    }
  }
  return available
}
async function recoverAppends(ctx) {
  for (const [id, b] of Object.entries(ctx.state.bindings)) {
    if (!b.refresh) continue
    const row = ctx.rows.get(id)
    if (!row || row.active || row.compressed) continue
    try {
      const head = ctx.vault.data.families[b.root]?.heads.find((h) => h.branch === b.branch)
      check(head, 'missing-head')
      await withCodex(
        async (s) => {
          check((await s.owner()) === ctx.owner, 'account-changed')
          await s.resume(id, row.file, row.cwd)
          const now = inspect(row, ctx.owner, ctx.rows)
          check(same(now.turns, head.turns) || same(now.turns, b.turns), 'incomplete-append')
          await s.verify(id, now.summary)
          b.turns = now.turns
        },
        ctx.exe,
        ctx.root,
      )
      delete b.refresh
      b.stamp = statKey(row.file)
      ctx.save()
    } catch (e) {
      count(ctx.report, safeReason(e))
    }
  }
}
export async function sessionOwner(server, unified) {
  try {
    return await server.owner()
  } catch (e) {
    if (unified && e.reason === 'account-required') return null
    throw e
  }
}
export async function libraryVault() {
  const cfg = settings()
  check(fs.existsSync(path.join(cfg.shared, indexName)), 'vault-offline')
  const owner = cfg.unified ? cfg.owner : await withCodex((s) => s.owner())
  check(cfg.unified || owner === cfg.owner, 'account-changed')
  const vault = new Vault(cfg.shared, cfg.key, scopeOf(cfg, owner))
  vault.load()
  return vault
}
export async function labelSession(id, label) {
  check(idPattern.test(id), 'invalid-branch')
  const cfg = settings()
  check(
    fs.existsSync(path.join(cfg.shared, indexName)) && fs.lstatSync(cfg.shared).isDirectory(),
    'vault-offline',
  )
  const release = acquire(cfg.shared)
  try {
    return setLabel(await libraryVault(), id, label)
  } finally {
    release()
  }
}
function ledgerPath(cfg) {
  return cfg.unified ? path.join(local, 'bindings-' + cfg.owner + '.json') : stateFile
}
export function archivedCopies() {
  const ledger = readJSON(ledgerPath(settings()), { bindings: {} })
  return Object.entries(ledger.consolidated || {}).map(([id, { keep, branch, status, at }]) => ({
    id,
    keep,
    branch,
    status,
    at,
  }))
}
export async function restoreCopy(id) {
  const cfg = settings(),
    ledger = ledgerPath(cfg)
  check(idPattern.test(id), 'invalid-thread')
  check(
    fs.existsSync(path.join(cfg.shared, indexName)) && fs.lstatSync(cfg.shared).isDirectory(),
    'vault-offline',
  )
  const release = acquire(cfg.shared)
  try {
    const state = readJSON(ledger, { bindings: {} })
    return await withCodex((s) =>
      restoreDuplicate(
        { root: home, state, owner: cfg.owner, save: () => saveJSON(ledger, state) },
        s,
        id,
      ),
    )
  } finally {
    release()
  }
}
async function sidebar(ctx, s, list) {
  const { cfg, report } = ctx
  const accountIds = new Set(list.filter((t) => !t.archived).map((t) => t.id))
  let threads = list,
    projects = [],
    extra = []
  if (cfg.unified) {
    try {
      const rows = [...(await s.indexed(false, false)), ...(await s.indexed(true, false)), ...list]
      threads = [...new Map(rows.map((t) => [t.id, t])).values()]
    } catch (e) {
      count(report, safeReason(e))
    }
    try {
      extra = (await s.indexed(false, false, { sourceKinds: ['exec'] })).filter(
        (t) => !threads.some((v) => v.id === t.id),
      )
    } catch {}
  }
  try {
    projects = await s.projects()
  } catch (e) {
    count(report, safeReason(e))
    projects = null
  }
  return { threads, accountIds, projects, extra }
}
async function organize(ctx, s, preview) {
  const { report, vault, state } = ctx
  check((await s.owner()) === ctx.owner, 'account-changed')
  if (!preview && (report.received || report.extended)) {
    const list = [...(await s.indexed()), ...(await s.indexed(true))]
    Object.assign(ctx, await sidebar(ctx, s, list))
    // Newly materialized files must pass the same header and ownership checks before use.
    const replacement = await inventory(
      home,
      list,
      ctx.owner,
      ctx.cfg.unified,
      { attached: 0, otherProfiles: 0, archived: 0, legacy: 0, compressed: 0 },
      () => {},
    )
    ctx.rows = replacement.rows
  }
  const { threads, projects, accountIds } = ctx
  const jobs = duplicates(threads, accountIds, state, vault.data)
  report.duplicateCandidates = jobs.length
  if (!preview) {
    for (const job of jobs) {
      try {
        await consolidate(ctx, s, job)
        report.duplicatesArchived++
      } catch (e) {
        count(report, safeReason(e))
      }
    }
  }
  const targets = threads.filter((t) => accountIds.has(t.id))
  await applyDisplay(ctx, s, targets, projects, preview)
}
export async function findSessions(query) {
  const vault = await libraryVault()
  const cfg = settings()
  const state = readJSON(ledgerPath(cfg), { bindings: {} })
  const bindings = Object.entries(state.bindings)
  const list = listLibrary(vault)
  const slots = branchSlots(vault.data, state)
  for (const r of list) {
    if (r.recovery) continue
    const matches = bindings.filter(([, v]) => v.branch === r.id && !v.pending && !v.readOnly)
    matches.sort((a, b) => Number(!!b[1].preferred) - Number(!!a[1].preferred))
    const match = matches.find(([, v]) => v.turns.length === r.turns) || matches[0]
    if (!match) continue
    const [raw, b] = match
    const entry = state.consolidated?.[raw]
    const id = entry?.status === 'archived' ? entry.keep : raw
    if (!idPattern.test(id)) continue
    r.link = 'codex://threads/' + id
    const localInfo = state.display?.[id]
    if (localInfo?.cwd) r.cwd = localInfo.cwd
    if (r.cwd && path.isAbsolute(r.cwd)) r.unmapped = inside(path.join(local, 'unmapped'), r.cwd)
    if (localInfo?.name || vault.data.display?.[r.id]?.name)
      r.title = displayTitle(vault.data, b, slots, {
        id,
        cwd: r.cwd,
        name: localInfo?.name || r.title,
      })
    if (localInfo?.archived !== undefined) r.archived = !!localInfo.archived
    if (slots.has(r.id)) r.slot = slots.get(r.id).slot
  }
  return list.filter((r) => libraryMatch(r, query))
}
export function brief(key, value) {
  return key === 'imported' && Array.isArray(value) ? value.length : value
}
export async function audit({ index = false } = {}) {
  const cfg = settings()
  check(
    fs.existsSync(path.join(cfg.shared, indexName)) && fs.lstatSync(cfg.shared).isDirectory(),
    'vault-offline',
  )
  const release = index ? acquire(cfg.shared) : () => {}
  try {
    const vault = await libraryVault(),
      data = vault.data
    let indexed = 0
    const result = { revision: data.revision, branches: 0, turns: 0, bytes: 0 }
    for (const f of Object.values(data.families)) {
      for (const head of f.heads) {
        const tmp = fs.mkdtempSync(path.join(local, 'audit-'))
        try {
          const verified = unpack(vault, head, path.join(tmp, 'session'))
          if (
            index &&
            (head.contentKey !== verified.contentKey || head.ancestry !== verified.ancestry)
          ) {
            head.contentKey = verified.contentKey
            head.ancestry = verified.ancestry
            indexed++
          }
          result.branches++
          result.turns += verified.turns.length
          result.bytes += verified.size
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true })
        }
      }
    }
    result.preserved = 0
    for (const key of Object.keys(data.preserved || {})) {
      result.bytes += verifyPreserved(vault, key)
      result.preserved++
    }
    if (index) {
      if (indexed) vault.save()
      result.indexed = indexed
      result.revision = data.revision
    }
    return result
  } finally {
    release()
  }
}
export async function run({
  preview = false,
  automatic = false,
  publishOnly = false,
  progress = () => {},
} = {}) {
  const cfg = settings()
  if (automatic && !cfg.auto) return { paused: true }
  check(
    fs.existsSync(path.join(cfg.shared, indexName)),
    'vault-offline',
    'The original shared vault is not mounted.',
  )
  check(fs.lstatSync(cfg.shared).isDirectory(), 'unsafe-directory')
  const release = acquire(cfg.shared)
  try {
    const exe = findCodex()
    const report = {
      at: new Date().toISOString(),
      system: platform,
      preview,
      listed: 0,
      published: 0,
      unchanged: 0,
      stored: 0,
      preserved: 0,
      attached: 0,
      compressed: 0,
      archived: 0,
      legacy: 0,
      otherProfiles: 0,
      received: 0,
      extended: 0,
      newBranches: 0,
      unmapped: 0,
      skipped: {},
      metadataUpdates: 0,
      uniqueBranches: 0,
      aliasChanges: 0,
      duplicateCandidates: 0,
      duplicatesArchived: 0,
      titlesUpdated: 0,
      projectsCreated: 0,
      projectsLinked: 0,
      ambiguousProjects: 0,
      imported: [],
    }
    const ctx = { cfg, exe, report, root: home, privateDir: local }
    await withCodex(async (s) => {
      const owner = await sessionOwner(s, cfg.unified)
      check(cfg.unified || cfg.owner === owner, 'account-changed')
      const vault = new Vault(cfg.shared, cfg.key, scopeOf(cfg, owner))
      const ledger = ledgerPath(cfg)
      const state = readJSON(ledger, { schema: 1, bindings: {} })
      check(state.schema === 1, 'bad-state')
      const save = () => {
        if (!preview) saveJSON(ledger, state)
      }
      Object.assign(ctx, { state, save })
      vault.load()
      const list = owner ? await s.indexed() : []
      if (owner) list.push(...(await s.indexed(true)))
      report.listed = list.length
      if (cfg.organize && owner === cfg.owner) Object.assign(ctx, await sidebar(ctx, s, list))
      const { rows, occupied, protectedIds, workers, revisions } = await inventory(
        home,
        list,
        cfg.owner,
        cfg.unified,
        report,
        (code) => count(report, code),
        owner === cfg.owner,
      )
      report.eligible = rows.size
      report.revisionFiles = revisions.length
      progress('Checked ' + rows.size + ' standalone session headers')
      Object.assign(ctx, { owner, vault, rows, provider: await s.provider() })
      if (!preview && owner === cfg.owner) await recoverAppends(ctx)
      const available = new Set()
      let lastSaved = 0
      const priority = (r) => Number(!!r.forked) * 4 + Number(r.archived) * 2 + Number(r.compressed)
      for (const row of [...rows.values()].sort((a, b) => priority(a) - priority(b))) {
        const binding = state.bindings[row.id]
        const processRow = () => sendRows(ctx, preview, [row])
        try {
          const cached =
            binding?.stamp === row.sourceStamp &&
            vault.data.families[binding.root]?.heads.some((h) => h.branch === binding.branch)
          const sent =
            cached || row.active || binding?.pending
              ? processRow()
              : await withFiles(ctx, row, async () => {
                  // A legacy index may point at a different physical rollout for the same
                  // thread. Verify the native transcript before accepting a divergent version.
                  if (
                    binding &&
                    row.multipleGenerations &&
                    row.preferred &&
                    owner === cfg.owner &&
                    !row.foreign
                  ) {
                    const live = inspect(row, owner, rows)
                    if (!same(live.turns, binding.turns)) await s.verify(row.id, live.summary)
                  }
                  return processRow()
                })
          if (sent.has(row.id)) available.add(row.id)
        } catch (e) {
          count(report, safeReason(e))
        }
        if (!preview && report.published - lastSaved >= 10) {
          check((await sessionOwner(s, cfg.unified)) === owner, 'account-changed')
          vault.save()
          save()
          lastSaved = report.published
          progress('Encrypted ' + report.published + ' new or updated histories')
          saveJSON(reportFile, { ...report, inProgress: true })
        }
      }
      check((await sessionOwner(s, cfg.unified)) === owner, 'account-changed')
      if (ctx.threads) {
        report.aliasChanges = reconcileAliases(vault.data)
        report.metadataUpdates = collectDisplay(
          ctx,
          [...ctx.threads, ...ctx.extra],
          ctx.projects || [],
        )
      }
      if (!preview) {
        for (const entry of revisions) {
          try {
            preserve(ctx, entry, 'history-revision')
          } catch (e) {
            count(report, safeReason(e))
          }
        }
        for (const entry of workers) {
          try {
            preserve(ctx, entry, 'attached-worker')
          } catch (e) {
            count(report, safeReason(e))
          }
        }
        if (
          report.published > lastSaved ||
          report.stored ||
          report.metadataUpdates ||
          report.aliasChanges
        )
          vault.save()
      }
      save()
      report.publishOnly = publishOnly || (cfg.unified && cfg.owner !== owner)
      ctx.jobs = report.publishOnly
        ? []
        : pulls(vault.data, state, available, occupied, protectedIds)
      report.uniqueBranches = visibleHeads(vault.data).length
      report.families = Object.keys(vault.data.families).length
      report.branches = Object.values(vault.data.families).reduce((n, f) => n + f.heads.length, 0)
      if (ctx.threads && !report.publishOnly && (preview || !ctx.jobs.length))
        await organize(ctx, s, preview)
    }, exe)
    for (const [index, j] of ctx.jobs.entries()) {
      progress(
        (preview ? 'Planned ' : 'Checking ') +
          (index + 1) +
          '/' +
          ctx.jobs.length +
          ' incoming histories',
      )
      if (j.op === 'blocked') {
        count(report, 'protected-or-unavailable')
        continue
      }
      try {
        if (!preview) {
          const row = ctx.rows.get(j.id)
          check(!row?.archived, 'archived-local')
          const result = row
            ? await withFiles(ctx, row, () => receive(ctx, j))
            : await receive(ctx, j)
          if (result.fallback) report.unmapped++
          report.imported.push({
            id: j.id,
            slot: j.b.slot,
            turns: result.turns,
            unmapped: result.fallback,
          })
        }
        if (j.op === 'append') report.extended++
        else report.received++
        if (!preview)
          saveJSON(reportFile, { ...report, inProgress: true, totalIncoming: ctx.jobs.length })
      } catch (e) {
        if (j.b?.pending && !j.b.started) delete ctx.state.bindings[j.id]
        count(report, safeReason(e))
      }
    }
    if (!preview && ctx.threads && !report.publishOnly && ctx.jobs.length)
      await withCodex((s) => organize(ctx, s, false), exe)
    if (!preview) {
      ctx.save()
      report.finished = new Date().toISOString()
      saveJSON(reportFile, report)
    }
    return report
  } finally {
    release()
  }
}
