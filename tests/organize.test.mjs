import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { temp, turn, session, owner } from './fixtures.mjs'
import {
  hash,
  uuid7,
  dir,
  configuredPath,
  safePath,
  translate,
  platform,
} from '../plugins/codex-dualboot-sync/src/common.mjs'
import { fallback, excludedRoot, mapping } from '../plugins/codex-dualboot-sync/src/setup.mjs'
import {
  collectDisplay,
  applyDisplay,
  branchSlots,
  displayTitle,
  matchingProjects,
  folderCandidate,
} from '../plugins/codex-dualboot-sync/src/display.mjs'
import {
  reconcileAliases,
  visibleHeads,
  portableFolder,
} from '../plugins/codex-dualboot-sync/src/equivalents.mjs'
import { analyze, lines } from '../plugins/codex-dualboot-sync/src/history.mjs'
import { reconcile, pulls } from '../plugins/codex-dualboot-sync/src/plan.mjs'
import { duplicates } from '../plugins/codex-dualboot-sync/src/duplicates.mjs'
import { listLibrary } from '../plugins/codex-dualboot-sync/src/preserve.mjs'

test('portable volume names, Windows device prefix, decomposed Unicode, exact path segments', () => {
  const sample = 'E:\\Café\\文档 项目'
  for (const alias of ['/Volumes/DataE', '/Volumes/E', '/Volumes/dataE']) {
    assert.equal(
      configuredPath(alias + '/Cafe\u0301/文档 项目', {}, 'windows', () => true),
      sample,
    )
  }
  assert.equal(
    configuredPath('\\\\?\\' + sample, {}, 'macos', () => true),
    '/Volumes/DataE/Café/文档 项目',
  )
  assert.equal(portableFolder(sample), portableFolder('/Volumes/DataE/Cafe\u0301/文档 项目'))
  assert.equal(translate('/Volumes/DataExtra/work', 'windows'), null)
  assert.equal(
    translate('C:\\Users\\example\\开发', 'macos', [], '/Users/user'),
    '/Users/user/开发',
  )
  assert.equal(
    configuredPath(
      '/Volumes/Shared/a/b',
      { maps: [mapping('K:\\=/Volumes/Shared'), mapping('M:\\demo=/Volumes/Shared/a')] },
      'windows',
      () => true,
    ),
    'M:\\demo\\b',
  )
})
test('never probe excluded drives, network roots, traversal or reserved device paths', () => {
  const cfg = { excluded: ['X:\\', '/Volumes/DataX'] }
  const deny = () => {
    throw Error('unexpected filesystem probe')
  }
  for (const s of [
    '/Volumes/X/a',
    '/Volumes/DataX/b',
    'X:\\test',
    'x:\\foo',
    '\\\\server\\share',
    '\\\\?\\UNC\\server\\x',
    'E:\\CON.txt',
    'E:\\a\\..\\b',
    'E:\\a:stream',
    'E:\\thing.',
    '/Volumes/DataD/NUL',
    '/Volumes/DataD/a?b',
  ]) {
    assert.equal(configuredPath(s, cfg, 'windows', deny), null, s)
  }
  assert.equal(configuredPath('X:\\docs', cfg, 'macos', deny), null)
  for (const s of ['..', 'test/../folder', '//server/data', 'C:relative'])
    assert.throws(() => excludedRoot(s))
  assert.throws(() => fallback('bad'))
  assert.throws(() => mapping('C:\\Work=/Volumes/Shared/../Secret'))
  assert.equal(safePath('E:\\Users\\readme', true), true)
})
test('fallback paths require an explicit rule, a missing original and a unique destination', () => {
  const from = 'D:\\Work\\test'
  const cfg = {
    maps: [mapping('D:\\=/Volumes/Main')],
    fallbacks: [fallback('D:\\Work=/Volumes/Archive/Work')],
  }
  assert.equal(
    configuredPath(from, cfg, 'macos', () => true),
    '/Volumes/Main/Work/test',
  )
  const offline = (s) => !s.startsWith('/Volumes/Main/')
  assert.equal(configuredPath(from, cfg, 'macos', offline), '/Volumes/Archive/Work/test')
  cfg.fallbacks.push(fallback('D:\\Work=/Volumes/Backup/Work'))
  assert.equal(configuredPath(from, cfg, 'macos', offline), null)
  assert.equal(configuredPath('D:\\Work2\\test', cfg, 'macos', offline), null)
  assert.equal(
    configuredPath(from, { fallbacks: [fallback('D:\\Work=F:\\Work')] }, 'windows', (s) =>
      s.startsWith('F:'),
    ),
    'F:\\Work\\test',
  )
})
function synthetic() {
  const id = uuid7(),
    b = { root: id, branch: id, turns: [hash('t')], slot: 0 }
  const ctx = {
    vault: {
      data: {
        families: {
          [id]: { title: 'Codex 2026-01-01', heads: [{ branch: id, source: id, turns: b.turns }] },
        },
      },
    },
    state: { bindings: { [id]: b } },
    rows: new Map(),
    provisional: {},
    owner,
    report: {
      projectsCreated: 0,
      projectsLinked: 0,
      titlesUpdated: 0,
      ambiguousProjects: 0,
      skipped: {},
    },
  }
  return { id, ctx, b }
}
test('native Mac title supersedes an imported temporary name and respects a later explicit rename', () => {
  const { id, ctx, b } = synthetic()
  const t = { id, name: '论文 · 临时名', cwd: 'E:\\研究' }
  ctx.provisional[id] = { temporary: t.name }
  collectDisplay(ctx, [t], [], 'windows')
  assert.equal(ctx.vault.data.display[id].score, 1)
  const mac = { ...ctx, provisional: {}, state: { bindings: { [id]: { ...b } } } }
  const m = { id, name: '原始标题', cwd: '/Volumes/DataE/研究' }
  assert.equal(collectDisplay(mac, [m], [], 'macos'), 1)
  assert.equal(collectDisplay(mac, [m], [], 'macos'), 0)
  assert.equal(collectDisplay(ctx, [t], [], 'windows'), 0)
  assert.equal(ctx.vault.data.display[id].name, '原始标题')
  t.name = '用户的新名字'
  assert.equal(collectDisplay(ctx, [t], [], 'windows'), 1)
  assert.equal(ctx.vault.data.display[id].previous, '原始标题')
  assert.equal(collectDisplay(mac, [m], [], 'macos'), 0)
  assert.equal(ctx.vault.data.display[id].name, '用户的新名字')
})
test('index names beat date placeholders, repeated imports cannot outrank a native title', () => {
  const { ctx, id, b } = synthetic()
  const t = { id, cwd: '/Volumes/DataE/demo', name: 'Codex 2026-01-01' }
  ctx.rows.set(id, { name: 'Index title' })
  collectDisplay(ctx, [t], [], 'macos')
  const peer = { ...ctx, state: { bindings: { [id]: { ...b, managed: true } } } }
  collectDisplay(peer, [{ ...t, name: 'Win copy' }], [], 'windows')
  assert.equal(ctx.vault.data.display[id].name, 'Index title')
  assert.equal(ctx.vault.data.display[id].score, 5)
})
test('common ancestry numbers only true branches, including cross-family migrations', () => {
  const { id, ctx, b } = synthetic(),
    data = ctx.vault.data
  for (let n = 1; n < 5; n++) {
    const branch = uuid7()
    data.families[branch] = {
      title: 'Demo',
      heads: [{ branch, source: branch, turns: [b.turns[0], hash(String(n))] }],
    }
    ctx.state.bindings[branch] = { branch, root: branch, slot: 0 }
  }
  const slots = branchSlots(data, ctx.state)
  const names = Object.entries(ctx.state.bindings).map(([id, v]) =>
    displayTitle(data, v, slots, { id, name: '(fork3) Demo' }),
  )
  assert.deepEqual(names, ['Demo', '(fork) Demo', '(fork2) Demo', '(fork3) Demo', '(fork4) Demo'])
  assert.equal(slots.get(id).total, 5)
})
test('two different IDs with the same complete turn signatures share one binding without copying on round-trip', () => {
  const { ctx, id, b } = synthetic(),
    data = ctx.vault.data,
    other = uuid7()
  const op = reconcile(
    data,
    ctx.state,
    { id: other, turns: b.turns, name: 'Different label' },
    () => assert.fail('unexpected publish'),
  )
  assert.equal(op, 'duplicate')
  assert.equal(ctx.state.bindings[other].branch, id)
  assert.equal(ctx.state.bindings[other].alias, true)
  assert.equal(pulls(data, ctx.state, new Set([other]), new Set([other])).length, 0)
})
test('different tool data or images never match a regenerated history', (t) => {
  const root = temp()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  function make(extra) {
    const id = uuid7()
    const body =
      turn(id, 'identical words') +
      (extra ? JSON.stringify({ type: 'response_item', payload: extra }) + '\n' : '')
    return analyze(lines(session(root, id, body)))
  }
  const a = make(),
    b = make()
  assert.notDeepEqual(a.turns, b.turns)
  assert.equal(a.contentKey, b.contentKey)
  assert.notEqual(
    a.contentKey,
    make({ type: 'function_call_output', call_id: 'a', output: 'new' }).contentKey,
  )
  assert.notEqual(
    a.contentKey,
    make({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_image', image_url: 'data:dummy' }],
    }).contentKey,
  )
})
test('content-equivalent aliases survive primary append, split on independent edit and remain recoverable', () => {
  const { ctx, id, b } = synthetic(),
    data = ctx.vault.data
  const original = data.families[id].heads[0],
    branch = uuid7()
  Object.assign(original, {
    created: '2026-01-01T00:00:00Z',
    contentKey: hash('messages and tools'),
    cwd: 'E:\\study',
  })
  const second = {
    ...original,
    source: branch,
    branch,
    cwd: '/Volumes/DataE/study',
    turns: [hash('new ID')],
  }
  data.families[branch] = { title: 'Migrated', heads: [second] }
  assert.equal(reconcileAliases(data), 1)
  assert.equal(reconcileAliases(data), 0)
  assert.equal(visibleHeads(data).length, 1)
  assert.equal(listLibrary(ctx.vault).length, 1)
  assert.equal(pulls(data, ctx.state, new Set([id]), new Set([id])).length, 0)
  original.turns = [...b.turns, hash('more')]
  original.contentKey = hash('longer')
  assert.equal(reconcileAliases(data), 0)
  second.contentKey = hash('changed')
  assert.equal(reconcileAliases(data), 1)
  assert.equal(visibleHeads(data).length, 2)
  assert.equal(second.alias, undefined)
})
test('identical short answers in unrelated sessions or different workspaces remain separate', () => {
  const { ctx, id } = synthetic(),
    data = ctx.vault.data
  const a = data.families[id].heads[0]
  Object.assign(a, { created: 'T1', cwd: 'E:\\work', contentKey: hash('hi') })
  for (const [cwd, created] of [
    ['E:\\work', 'T2'],
    ['F:\\work', 'T1'],
  ]) {
    const branch = uuid7()
    data.families[branch] = { title: 'Greeting', heads: [{ ...a, branch, cwd, created }] }
  }
  assert.equal(reconcileAliases(data), 0)
  assert.equal(visibleHeads(data).length, 3)
})
test('pinned originals, other project membership and restored copies are protected', () => {
  const { id, ctx, b } = synthetic(),
    copy = uuid7(),
    cwd = path.resolve('test')
  ctx.state.bindings[copy] = { ...b, managed: true, preferred: true }
  ctx.state.bindings[id].readOnly = true
  const check = (extra) =>
    duplicates(
      [
        { id, cwd, ...extra },
        { id: copy, cwd },
      ],
      new Set([copy]),
      ctx.state,
      ctx.vault.data,
    ).length
  assert.equal(check({}), 1)
  assert.equal(check({ section: { id: 'pinned' } }), 0)
  assert.equal(check({ projectId: uuid7() }), 0)
  assert.equal(check({ active: true }), 0)
  ctx.state.consolidated = { [id]: { status: 'restored' } }
  assert.equal(check({}), 0)
})
test('project association prefers a unique dedicated root and preserves ambiguous and detached entries', async (t) => {
  const top = temp()
  t.after(() => fs.rmSync(top, { recursive: true, force: true }))
  const { ctx, id, b } = synthetic()
  b.managed = true
  const cwd = dir(path.join(top, '研究')),
    cfg = (ctx.cfg = { shared: dir(path.join(top, 'vault')) })
  const single = { id: uuid7(), name: '研究', roots: [{ path: cwd }] },
    multi = { ...single, id: uuid7(), roots: [{ path: top }, { path: cwd }] }
  assert.deepEqual(matchingProjects([multi, single], cwd), [single])
  assert.equal(matchingProjects([single, { ...single, id: uuid7() }], cwd).length, 2)
  assert.equal(folderCandidate(cfg.shared, cfg), false)
  ctx.vault.data.display = {
    [id]: { name: 'Demo', score: 5, project: { name: '研究', root: cwd, system: platform } },
  }
  const thread = { id, cwd, name: 'Demo' },
    s = { owner: async () => owner, call: () => assert.fail('dry run wrote data') }
  await applyDisplay(ctx, s, [thread], [single, { ...single, id: uuid7() }], true)
  assert.equal(ctx.report.ambiguousProjects, 1)
  ctx.state.display[id].detached = true
  await applyDisplay(ctx, s, [thread], [single], true)
  assert.equal(ctx.report.projectsLinked, 0)
  ctx.state.display[id].detached = false
  await applyDisplay(ctx, s, [thread], [], true)
  assert.equal(ctx.report.projectsCreated, 1)
  assert.equal(ctx.report.projectsLinked, 1)
})
