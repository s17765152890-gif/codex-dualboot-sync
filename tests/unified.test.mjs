import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { temp, session, turn, owner, header, numbered } from './fixtures.mjs'
import { uuid7, dir, hash, ownerOf } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { Vault, keygen } from '../plugins/codex-dualboot-sync/src/vault.mjs'
import {
  inspect,
  adapt,
  lines,
  analyze,
  unpack,
} from '../plugins/codex-dualboot-sync/src/history.mjs'
import {
  inventory,
  withFiles,
  unifiedScope,
  scopeOf,
} from '../plugins/codex-dualboot-sync/src/library.mjs'
import {
  listLibrary,
  extract,
  preserve,
  verifyPreserved,
  setLabel,
} from '../plugins/codex-dualboot-sync/src/preserve.mjs'
import { sendRows, sessionOwner } from '../plugins/codex-dualboot-sync/src/sync.mjs'
import { pulls, reconcile } from '../plugins/codex-dualboot-sync/src/plan.mjs'

function sandbox(t) {
  const root = temp()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
function zip(file) {
  fs.writeFileSync(file + '.zst', zstdCompressSync(fs.readFileSync(file)))
  fs.unlinkSync(file)
  return file + '.zst'
}
const report = () => ({
  archived: 0,
  otherProfiles: 0,
  attached: 0,
  compressed: 0,
  legacy: 0,
  skipped: {},
  newBranches: 0,
  published: 0,
  unchanged: 0,
  stored: 0,
  preserved: 0,
})
test('unified, explicit local profile import, different receiver identity, no second copy', async (t) => {
  const root = sandbox(t),
    id = uuid7()
  const file = session(root, id, turn(id, 'cross-profile'), { creator_user_id: 'prior-user' })
  const original = fs.readFileSync(file)
  const r = report(),
    list = [{ id, name: 'Project', path: file, cwd: root }]
  assert.equal((await inventory(root, list, owner, false, r, () => {})).rows.size, 0)
  const { rows, occupied, protectedIds } = await inventory(root, list, owner, true, r, () => {})
  const vault = new Vault(
    dir(path.join(root, 'vault')),
    keygen(),
    scopeOf({ unified: true }, owner),
  )
  vault.create()
  const state = { bindings: {} },
    ctx = { rows, state, vault, owner, report: r }
  const available = sendRows(ctx, false)
  const jobs = pulls(vault.data, state, available, occupied, protectedIds)
  assert.equal(jobs.length, 1)
  const j = jobs[0]
  assert.notEqual(j.id, id)
  assert.equal(j.title, 'Project')
  assert.throws(() => setLabel(vault, uuid7(), 'Unknown'), { reason: 'unknown-branch' })
  assert.throws(() => setLabel(vault, id, '  '), { reason: 'invalid-label' })
  setLabel(vault, id, '例子项目')
  assert.equal(fs.readFileSync(vault.file).includes('例子项目'), false)
  vault.load()
  assert.equal(listLibrary(vault, '例子')[0].title, 'Project')
  assert.equal(listLibrary(vault, id)[0].label, '例子项目')
  const raw = path.join(root, 'raw'),
    out = path.join(root, 'current')
  unpack(vault, j.head, raw)
  const profile = { creator_user_id: 'my-current-profile', creator_account_id: 'current-workspace' }
  adapt(raw, out, j.id, root, 'openai', 0, 0, profile)
  const info = analyze(lines(out))
  assert.equal(ownerOf(info.meta), ownerOf(profile))
  assert.deepEqual(info.turns, j.head.turns)
  assert.deepEqual(fs.readFileSync(file), original)
  assert.deepEqual(fs.readFileSync(raw), original)
  j.b.turns = info.turns
  delete j.b.pending
  assert.equal(pulls(vault.data, state, available, occupied, protectedIds).length, 0)
  assert.notEqual(unifiedScope, scopeOf({}, owner))
})
test('one logical session across compressed generations', async (t) => {
  const root = sandbox(t),
    id = uuid7(),
    gen = uuid7()
  const base = session(root, id, turn(id, 'earlier')),
    prefix = fs.readFileSync(base)
  const n = prefix.toString().trimEnd().split('\n').length
  const next = base.replace('.jsonl', '_' + gen + '.jsonl')
  fs.writeFileSync(
    next,
    numbered(
      header(id, {
        history_base: { thread_id: id, end_ordinal_exclusive: n, end_byte_offset: prefix.length },
      }) + turn(id, 'later'),
      n,
    ),
  )
  zip(base)
  zip(next)
  const r = report()
  const { rows, revisions } = await inventory(root, [{ id, path: next }], owner, true, r, () => {})
  assert.deepEqual(
    revisions.map((r) => r.fileId),
    [id],
  )
  assert.equal(rows.get(id).multipleGenerations, true)
  assert.equal(r.generations, 1)
  assert.equal(rows.size, 1)
  const item = rows.get(id)
  assert.equal(item.fileId, gen)
  const value = await withFiles({ privateDir: root, rows }, item, () => inspect(item, owner, rows))
  assert.equal(value.turns.length, 2)
  assert.equal(value.summary[1].texts[0][1][0], 'later')
  assert.equal(
    fs.readdirSync(root).some((n) => n.startsWith('expand-')),
    false,
  )
})
test('archived, missing, attached and compressed source types are separate', async (t) => {
  const root = sandbox(t),
    id = uuid7()
  const f = session(root, id, turn(id))
  const dest = path.join(dir(path.join(root, 'archived_sessions')), path.basename(f))
  fs.renameSync(f, dest)
  zip(dest)
  const other = uuid7()
  session(root, other, turn(other), { source: { subagent: 'review' } })
  const r = report(),
    skip = []
  const { rows, workers } = await inventory(
    root,
    [{ id, path: dest }, { id: uuid7() }],
    owner,
    true,
    r,
    (v) => skip.push(v),
  )
  assert.deepEqual(
    [rows.size, r.archived, r.compressed, r.attached, workers.length],
    [1, 1, 1, 1, 1],
  )
  assert.deepEqual(skip, ['missing-file'])
})
test('interrupted historical turns and late command completions retain their original IDs', (t) => {
  const root = sandbox(t),
    id = uuid7(),
    first = uuid7(),
    item = uuid7()
  const late =
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        turn_id: first,
        item: { type: 'CommandExecution', id: item },
      },
    }) + '\n'
  const more = turn(id, 'more').split('\n')
  more.splice(2, 0, late.trimEnd())
  const file = session(root, id, turn(id, 'start', first, false) + more.join('\n'))
  const a = analyze(lines(file))
  assert.equal(a.turns.length, 2)
  assert.equal(a.summary[0].items.at(-1), item)
  assert.equal(a.summary[1].items.includes(item), false)
})
test('CC Switch provider settings and workspace roots follow the destination', (t) => {
  const root = sandbox(t),
    id = uuid7()
  const settings = {
    type: 'event_msg',
    payload: {
      type: 'thread_settings_applied',
      thread_settings: { model_provider_id: 'old', cwd: '/old', runtime_workspace_roots: ['/old'] },
    },
  }
  const file = session(root, id, turn(id, 'old') + JSON.stringify(settings) + '\n', {
    model_provider: 'old',
  })
  const out = path.join(root, 'adapted')
  adapt(file, out, id, root, 'current')
  const rows = [...lines(out)].map((b) => JSON.parse(b))
  assert.equal(rows[0].payload.model_provider, 'current')
  assert.deepEqual(rows.at(-1).payload.thread_settings, {
    model_provider_id: 'current',
    cwd: root,
    runtime_workspace_roots: [root],
  })
  assert.deepEqual(analyze(lines(out)).turns, analyze(lines(file)).turns)
})
test('recovery entries are authenticated, searchable and extracted exactly once', (t) => {
  const root = sandbox(t),
    id = uuid7(),
    src = zip(session(root, id, turn(id)))
  const vault = new Vault(dir(path.join(root, 'disk')), keygen(), unifiedScope)
  vault.create()
  const ctx = { vault, state: {}, cfg: { unified: true }, report: report() }
  const entry = { id, src, compressed: true }
  assert.equal(preserve(ctx, entry, 'attached-worker'), true)
  assert.equal(preserve(ctx, entry, 'attached-worker'), true)
  assert.equal(ctx.report.stored, 1)
  const key = hash(fs.readFileSync(src))
  assert.equal(listLibrary(vault, id).length, 1)
  assert.equal(verifyPreserved(vault, key), fs.statSync(src).size)
  const out = path.join(root, 'restored.zst')
  extract(vault, key, out)
  assert.deepEqual(fs.readFileSync(out), fs.readFileSync(src))
  assert.throws(() => extract(vault, key, out))
  assert.throws(() => extract(vault, key, path.join(vault.root, 'forbidden')))
})
test('protected ID preserves original; native slot cannot be renamed by a conflicting import', () => {
  const id = uuid7(),
    state = { bindings: {} },
    data = { families: {} }
  reconcile(data, { bindings: {} }, { id, turns: ['same'], name: 'T' }, () => ({}))
  const jobs = pulls(data, state, new Set(), new Set([id]), new Set([id]))
  assert.equal(jobs[0].title, '(fork) T')
  assert.notEqual(jobs[0].id, id)
})
test('old full format converts in a new file, including exec to user-facing history', async (t) => {
  const root = sandbox(t),
    id = uuid7()
  const file = session(root, id, turn(id), {
    source: 'exec',
    history_mode: 'full',
    context_window: 200000,
  })
  const before = fs.readFileSync(file)
  const result = await inventory(root, [], owner, true, report(), () => {})
  assert.equal(result.rows.get(id).needsCopy, true)
  const adapted = path.join(root, 'copy')
  adapt(file, adapted, uuid7(), root, 'openai', 0, 0, {
    creator_user_id: 'receiver',
    creator_account_id: 'receiver-workspace',
  })
  const parsed = analyze(lines(adapted))
  assert.equal(parsed.meta.source, 'vscode')
  assert.equal(parsed.meta.history_mode, 'paginated')
  assert.equal(parsed.meta.context_window, undefined)
  assert.deepEqual(parsed.turns, analyze(lines(file)).turns)
  assert.deepEqual(fs.readFileSync(file), before)
})
test('CC Switch API-only mode can contribute but cannot act as the receiving account', async () => {
  const fake = (reason) => ({
    owner: async () => {
      throw Object.assign(new Error(reason), { reason })
    },
  })
  assert.equal(await sessionOwner(fake('account-required'), true), null)
  await assert.rejects(sessionOwner(fake('account-required'), false), {
    reason: 'account-required',
  })
  await assert.rejects(sessionOwner(fake('unexpected'), true), { reason: 'unexpected' })
})
test('an existing native profile copy is preferred for a remote continuation', () => {
  const data = { families: {} },
    state = { bindings: {} },
    id = uuid7(),
    copy = uuid7()
  const original = { id, name: 'Example', turns: ['start'], legacy: true }
  const alias = { ...original, id: copy, legacy: false, forked: id }
  assert.equal(
    reconcile(data, state, original, () => ({})),
    'new',
  )
  assert.equal(
    reconcile(data, state, alias, () => assert.fail()),
    'duplicate',
  )
  assert.equal(state.bindings[copy].preferred, true)
  assert.equal(
    reconcile(data, state, alias, () => assert.fail()),
    'same',
  )
  data.families[id].heads[0].turns = ['start', 'sent']
  const jobs = pulls(data, state, new Set([id, copy]), new Set([id, copy]))
  assert.deepEqual(
    jobs.map((j) => [j.id, j.op]),
    [[copy, 'append']],
  )
  assert.equal(data.families[id].heads.length, 1)
})
test('trailing tool results remain attached after task completion', (t) => {
  const root = sandbox(t),
    id = uuid7(),
    first = uuid7(),
    item = uuid7()
  const late =
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        turn_id: first,
        item: { type: 'CommandExecution', id: item },
      },
    }) + '\n'
  const file = session(root, id, turn(id, 'start', first) + late)
  const a = analyze(lines(file))
  assert.equal(a.summary[0].items.at(-1), item)
  assert.equal(a.summary[0].late, true)
})
