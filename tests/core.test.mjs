import { resolveHome } from '../plugins/codex-dualboot-sync/src/common.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { temp, owner, session, turn, imageTurn, extend, numbered, header } from './fixtures.mjs'
import {
  acquire,
  dir,
  forkTitle,
  uuid7,
  translate,
  hash,
} from '../plugins/codex-dualboot-sync/src/common.mjs'
import { Vault, keygen } from '../plugins/codex-dualboot-sync/src/vault.mjs'
import {
  inspect,
  lines,
  analyze,
  adapt,
  unpack,
  publishBlocks,
  foreignImagePath,
  metadata,
  statKey,
} from '../plugins/codex-dualboot-sync/src/history.mjs'
import { matchBranch, reconcile, pulls } from '../plugins/codex-dualboot-sync/src/plan.mjs'
import { scanRows, sendRows } from '../plugins/codex-dualboot-sync/src/sync.mjs'
import { mapping, localServer } from '../plugins/codex-dualboot-sync/src/setup.mjs'

test('local installations keep plugin-compatible commands and pin the macOS runtime', () => {
  const server = { command: 'node', args: ['${PLUGIN_ROOT}/src/mcp.mjs'] }
  const win = localServer(server, 'win32')
  assert.equal(win.command, 'node')
  assert.equal(win.args[0], server.args[0])
  const mac = localServer(server, 'darwin')
  assert.equal(mac.command, 'sh')
  assert.equal(mac.env.DUALBOOT_NODE, process.execPath)
  assert.equal(mac.env.CODEX_HOME, win.env.CODEX_HOME)
  assert.equal(mac.args[0], '${PLUGIN_ROOT}/src/launch-macos.sh')
})
test('isolated Git plugin homes survive a filtered host environment', (t) => {
  const root = sandbox(t),
    defaultRoot = path.join(root, 'main'),
    profile = path.join(root, 'other')
  const cached = path.join(
    profile,
    'plugins',
    'cache',
    'dualboot-tools',
    'codex-dualboot-sync',
    '1.2.3',
  )
  assert.equal(resolveHome(undefined, cached, defaultRoot), profile)
  assert.equal(resolveHome(defaultRoot, cached, defaultRoot), defaultRoot)
  assert.equal(
    resolveHome(undefined, path.join(profile, 'plugins', 'codex-dualboot-sync'), defaultRoot),
    defaultRoot,
  )
})
function sandbox(t) {
  const root = temp()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
test('Windows/macOS mapping: nested roots, spaces, Chinese, boundary and traversal', () => {
  assert.equal(translate('/Volumes/DataE/例子/a b', 'windows'), 'E:\\例子\\a b')
  assert.equal(translate('E:\\例子\\a b', 'macos'), '/Volumes/DataE/例子/a b')
  assert.equal(
    translate('D:\\Work\\一', 'macos', [
      mapping('D:\\=/Volumes/Work'),
      mapping('D:\\Work=/Volumes/X'),
    ]),
    '/Volumes/X/一',
  )
  assert.equal(translate('/Volumes/某盘/a', 'windows', [mapping('F:\\=/Volumes/某盘')]), 'F:\\a')
  assert.equal(translate('/Volumes/DataExample', 'windows'), null)
  assert.equal(
    translate('/Users/one/Projects/abc', 'windows', [], 'C:\\Users\\two'),
    'C:\\Users\\two\\Projects\\abc',
  )
  assert.equal(
    translate('C:\\Users\\two\\Projects', 'macos', [], '/Users/one'),
    '/Users/one/Projects',
  )
  assert.throws(() => translate('/Volumes/DataE/../../etc', 'windows'))
  assert.throws(() => mapping('Bad'))
})
test('vault and block confidentiality, wrong key, wrong workspace, flipped byte', (t) => {
  const root = sandbox(t),
    key = keygen(),
    vault = new Vault(root, key, owner)
  vault.create()
  vault.data.families.sample = { title: 'very-private-title' }
  vault.save()
  assert.equal(fs.readFileSync(vault.file).includes('very-private-title'), false)
  const id = vault.put(Buffer.from('private text'))
  assert.equal(id, vault.put(Buffer.from('private text')))
  assert.equal(String(vault.get(id)), 'private text')
  assert.throws(() => new Vault(root, keygen(), owner).load(), { reason: 'authentication-failed' })
  assert.throws(() => new Vault(root, key, hash('other')).load(), {
    reason: 'authentication-failed',
  })
  assert.throws(() => vault.get('../outside'), { reason: 'invalid-address' })
  const block = fs.readFileSync(vault.objectPath(id))
  block[18] ^= 1
  fs.writeFileSync(vault.objectPath(id), block)
  assert.throws(() => vault.get(id), { reason: 'authentication-failed' })
})
test('concurrent sync is refused; lock is releasable', (t) => {
  const root = sandbox(t),
    release = acquire(root)
  assert.throws(() => acquire(root), { reason: 'busy' })
  release()
  acquire(root)()
})
test('numbered branches, no prefix stacking, no fork loops on return', () => {
  const data = { families: {} },
    state = { bindings: {} },
    root = uuid7()
  const devices = []
  for (let i = 0; i < 6; i++) {
    const d = { bindings: {} },
      row = { id: root, turns: ['seed', 'version' + i], name: 'Demo' }
    assert.equal(
      reconcile(data, d, row, () => ({})),
      i ? 'fork' : 'new',
    )
    devices.push({ d, row })
  }
  for (const { d, row } of devices) {
    const jobs = pulls(data, d, new Set([root]), new Set([root]))
    assert.deepEqual(
      jobs.map((j) => j.title),
      ['(fork) Demo', '(fork2) Demo', '(fork3) Demo', '(fork4) Demo', '(fork5) Demo'],
    )
    for (const j of jobs) {
      j.b.turns = j.head.turns
      delete j.b.pending
    }
    assert.equal(
      reconcile(data, d, row, () => assert.fail()),
      'same',
    )
    assert.equal(
      pulls(data, d, new Set(Object.keys(d.bindings)), new Set(Object.keys(d.bindings))).length,
      0,
    )
  }
  assert.equal(forkTitle('(fork) (fork3) Z', 2), '(fork2) Z')
  assert.equal(data.families[root].heads.length, 6)
})
test('same title in unrelated projects is not a fork; fast-forward works both ways', () => {
  const data = { families: {} },
    state = { bindings: {} }
  for (const id of [uuid7(), uuid7()]) {
    const row = { id, turns: ['start'], name: 'A' }
    assert.equal(
      reconcile(data, state, row, () => ({})),
      'new',
    )
    assert.equal(
      reconcile(data, state, { ...row, turns: ['start', 'second'] }, () => ({})),
      'push',
    )
    assert.equal(matchBranch(data.families[id].heads, ['start'], id).op, 'pull')
  }
  assert.equal(Object.keys(data.families).length, 2)
})
test('archived or missing originals are not recreated; occupied IDs are protected', () => {
  const id = uuid7(),
    data = {
      families: {
        [id]: { title: 'X', heads: [{ source: id, branch: id, turns: ['one', 'two'] }] },
      },
    }
  assert.equal(pulls(data, { bindings: {} }, new Set(), new Set([id]))[0].op, 'blocked')
  const state = { bindings: { [id]: { root: id, branch: id, turns: ['one'], slot: 0 } } }
  assert.equal(pulls(data, state, new Set(), new Set())[0].op, 'blocked')
})
test('fully authenticated round trip, block reuse, payload preservation, no overwrite', (t) => {
  const root = sandbox(t),
    id = uuid7(),
    file = session(root, id, turn(id, 'private marker'))
  const vault = new Vault(dir(path.join(root, 'disk')), keygen(), owner)
  vault.create()
  const row = { id, file },
    p = new Map(),
    info = inspect(row, owner, p)
  const blocks = publishBlocks(vault, row, owner, p, info.stamp)
  assert.equal(fs.readdirSync(vault.objects).length, 1)
  const raw = path.join(root, 'raw')
  unpack(vault, { blocks, source: id, size: info.size, turns: info.turns }, raw)
  assert.deepEqual(fs.readFileSync(raw), fs.readFileSync(file))
  const target = path.join(root, 'new')
  adapt(raw, target, id, root, 'openai')
  const after = analyze(lines(target))
  assert.deepEqual(info.turns, after.turns)
  assert.equal(after.meta.cwd, root)
  assert.throws(() => adapt(raw, target, id, root, 'openai'), { code: 'EEXIST' })
  extend(file, turn(id, 'more'))
  assert.throws(() => publishBlocks(vault, row, owner, p, info.stamp), { reason: 'source-changed' })
})
test('incremental large-block writes, authenticated suffix with different destination ordinals', (t) => {
  const root = sandbox(t),
    id = uuid7(),
    file = session(root, id, turn(id, 'a'.repeat(1100000)))
  const vault = new Vault(dir(path.join(root, 'disk')), keygen(), owner)
  vault.create()
  const row = { id, file },
    p = new Map()
  const blocks = publishBlocks(vault, row, owner, p, statKey(file))
  assert.ok(blocks.length > 1)
  extend(file, turn(id, 'two'))
  const all = inspect(row, owner, p)
  assert.equal(publishBlocks(vault, row, owner, p, all.stamp)[0], blocks[0])
  const suffix = path.join(root, 'suffix')
  adapt(file, suffix, uuid7(), root, 'openai', all.summary[1].start, 123)
  assert.equal(JSON.parse(lines(suffix).next().value).ordinal, 123)
})
test('unverified owner, unfinished and malformed records never publish', (t) => {
  const root = sandbox(t),
    id = uuid7(),
    file = session(root, id, turn(id, 'message', uuid7(), false))
  assert.throws(() => metadata(file, hash('other'), id), { reason: 'owner-unverified' })
  assert.throws(() => analyze(lines(file)), { reason: 'unfinished-turn' })
  fs.appendFileSync(file, '{"bad"')
  assert.throws(() => analyze(lines(file)), { reason: 'unfinished-record' })
  const report = { skipped: {} }
  assert.equal(scanRows([{ id, path: file }], root, hash('other'), report).size, 0)
  assert.equal(report.skipped['owner-unverified'], 1)
})
test('legacy and paginated histories, parent flattening, missing ancestry', (t) => {
  const root = sandbox(t),
    a = uuid7(),
    b = uuid7(),
    file = session(root, a, turn(a))
  const base = { thread_id: a, end_byte_offset: fs.statSync(file).size, end_ordinal_exclusive: 7 }
  const dest = session(root, b, turn(b), { forked_from_id: a, history_base: base })
  fs.writeFileSync(dest, numbered(fs.readFileSync(dest, 'utf8'), 7))
  const child = { id: b, file: dest }
  assert.throws(() => inspect(child, owner, new Map()), { reason: 'missing-parent' })
  const parsed = inspect(child, owner, new Map([[a, { file }]]))
  assert.equal(parsed.turns.length, 2)
  assert.equal(parsed.meta.history_base, undefined)
  const legacyId = uuid7(),
    msg = (t) => JSON.stringify({ type: 'event_msg', payload: t }) + '\n'
  const old = session(
    root,
    legacyId,
    msg({ type: 'task_started' }) +
      msg({ type: 'user_message', message: 'old' }) +
      msg({ type: 'task_complete' }),
    { history_mode: 'legacy' },
  )
  assert.deepEqual(analyze(lines(old)).summary[0].texts, [['u', ['old']]])
})
test('preview computes changes without creating blocks', (t) => {
  const root = sandbox(t),
    id = uuid7(),
    file = session(root, id, turn(id)),
    vault = new Vault(dir(path.join(root, 'disk')), keygen(), owner)
  vault.create()
  const report = { skipped: {}, published: 0 },
    rows = scanRows([{ id, path: file, name: 'Demo' }], root, owner, report)
  sendRows({ rows, owner, vault, state: { bindings: {} }, report }, true)
  assert.equal(report.published, 1)
  assert.equal(fs.readdirSync(vault.objects).length, 0)
  assert.equal(Object.keys(vault.load().families).length, 0)
})
test('MCP handshake, invalid arguments, unpaired startup and no leaked config', (t) => {
  const root = sandbox(t)
  const input = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'sync_status' } },
    {
      id: 4,
      method: 'tools/call',
      params: { name: 'sync_now', arguments: { arbitrary: 'input' } },
    },
  ]
  const p = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../plugins/codex-dualboot-sync/src/mcp.mjs', import.meta.url))],
    {
      env: { ...process.env, CODEX_HOME: root },
      encoding: 'utf8',
      timeout: 8000,
      input: input.map((m) => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n',
    },
  )
  assert.equal(p.status, 0)
  const out = p.stdout
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(out[0].result.protocolVersion, '2025-06-18')
  assert.equal(out[1].result.tools.length, 5)
  assert.equal(JSON.parse(out[2].result.content[0].text).configured, false)
  assert.equal(out[3].error.code, -32602)
  assert.deepEqual(fs.readdirSync(root), [])
})

test('generated image paths distinguish Windows drives and shares from POSIX roots', () => {
  for (const p of [
    'C:\\Example\\one.png',
    'D:/folder/a.png',
    '\\\\example\\share\\photo.png',
    '//example/share/photo.png',
  ]) {
    assert.equal(foreignImagePath(p, 'darwin'), true)
    assert.equal(foreignImagePath(p, 'win32'), false)
  }
  for (const p of ['/example folder/test.png', '/示例/照片.png']) {
    assert.equal(foreignImagePath(p, 'darwin'), false)
    assert.equal(foreignImagePath(p, 'win32'), true)
  }
  for (const p of [undefined, '', 'relative/pixel.png', 'C:relative.png', '/bad\0name']) {
    for (const platform of ['win32', 'darwin']) assert.equal(foreignImagePath(p, platform), false)
  }
})

test('foreign PNG paths round-trip without changing branch identity or overwriting files', (t) => {
  const root = sandbox(t)
  const id = uuid7()
  const source = session(root, id, imageTurn(id, 'portable'), {
    cwd: root,
    runtime_workspace_roots: [root],
  })
  const target = path.join(root, 'copy')
  const convert = (out) => adapt(source, out, id, root, 'openai', 0, 0, null, root)
  const original = analyze(lines(source))
  convert(target)
  const row = [...lines(target)].map((line) => JSON.parse(line)).find((r) => r.dualbootImageSource)
  const item = row.payload.item
  assert.equal(foreignImagePath(item.savedPath), false)
  assert.equal(foreignImagePath(row.dualbootImageSource), true)
  assert.equal(path.dirname(item.savedPath), path.join(fs.realpathSync(root), 'portable-images'))
  assert.deepEqual(fs.readFileSync(item.savedPath), Buffer.from(item.result, 'base64'))
  assert.deepEqual(analyze(lines(target)).turns, original.turns)
  const local = { id, file: target }
  const info = inspect(local, owner, new Map())
  assert.equal(info.contentKey, original.contentKey)
  const vault = new Vault(dir(path.join(root, 'relay')), keygen(), owner)
  vault.create()
  const blocks = publishBlocks(vault, local, owner, new Map(), info.stamp)
  const raw = path.join(root, 'return')
  unpack(vault, { source: id, blocks, size: info.size, turns: original.turns }, raw)
  assert.deepEqual(fs.readFileSync(raw), fs.readFileSync(source))
  convert(path.join(root, 'duplicate'))
  assert.equal(fs.readdirSync(path.dirname(item.savedPath)).length, 1)
  fs.writeFileSync(item.savedPath, 'keep')
  assert.throws(() => convert(path.join(root, 'other')), { reason: 'image-conflict' })
  assert.equal(fs.readFileSync(item.savedPath, 'utf8'), 'keep')
})

test('reject invalid embedded PNG data and a mismatched local image mapping', (t) => {
  const root = sandbox(t)
  const id = uuid7()
  const body = imageTurn(id, 'invalid mapping')
  const records = body
    .trimEnd()
    .split('\n')
    .map((s) => JSON.parse(s))
  const row = records.find((r) => r.payload.item?.kind === 'image_gen.generation')
  const encode = () => records.map((r) => JSON.stringify(r)).join('\n') + '\n'
  const png = row.payload.item.result
  row.payload.item.result = Buffer.from('not a PNG').toString('base64')
  const source = session(root, id, encode())
  assert.throws(() => adapt(source, path.join(root, 'new'), id, root, 'openai', 0, 0, null, root), {
    reason: 'invalid-embedded-png',
  })
  assert(!fs.existsSync(path.join(root, 'portable-images')))
  row.payload.item.result = png
  row.dualbootImageSource = row.payload.item.savedPath
  row.payload.item.savedPath = path.join(root, 'different.png')
  assert.throws(() => analyze(lines(session(root, id, encode()))), {
    reason: 'invalid-image-mapping',
  })
})

test('a linked image cache cannot redirect extraction into another folder', (t) => {
  const root = sandbox(t)
  const id = uuid7()
  const source = session(root, id, imageTurn(id, 'linked cache'))
  const outside = dir(path.join(root, 'outside'))
  const local = dir(path.join(root, 'local'))
  fs.symlinkSync(
    outside,
    path.join(local, 'portable-images'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  assert.throws(
    () => adapt(source, path.join(root, 'copy'), id, root, 'openai', 0, 0, null, local),
    { reason: 'unsafe-directory' },
  )
  assert.deepEqual(fs.readdirSync(outside), [])
})

test('a bound main does not switch to a sibling still at the fork point', () => {
  const id = uuid7(),
    fork = uuid7()
  const seed = ['first']
  const data = {
    families: {
      [id]: {
        title: 'Example',
        heads: [
          { branch: fork, source: fork, turns: seed },
          { branch: id, source: id, turns: [...seed, 'second'] },
        ],
      },
    },
  }
  const state = {
    bindings: {
      [id]: { root: id, branch: id, slot: 0, turns: seed },
      [fork]: { root: id, branch: fork, slot: 1, turns: seed },
    },
  }
  assert.equal(
    reconcile(data, state, { id, turns: seed }, () => assert.fail()),
    'pull',
  )
  assert.equal(state.bindings[id].branch, id)
  const known = new Set([id, fork])
  const jobs = pulls(data, state, known, known)
  assert.deepEqual(
    jobs.map((j) => [j.id, j.op]),
    [[id, 'append']],
  )
  jobs[0].b.turns = jobs[0].head.turns
  assert.deepEqual(pulls(data, state, known, known), [])
})

test('only a complete dead local lock is archived, preserving the exact record', (t) => {
  const root = sandbox(t)
  const file = path.join(root, '.sync-lock')
  const module = new URL('../plugins/codex-dualboot-sync/src/common.mjs', import.meta.url)
  const child = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    'import {acquire} from ' + JSON.stringify(module.href) + '; acquire(process.argv[1])',
    root,
  ])
  assert.equal(child.status, 0)
  const raw = fs.readFileSync(file)
  const old = JSON.parse(raw)
  for (const changed of [{ host: hash('foreign') }, { token: null }, { time: 0 }, { pid: -1 }]) {
    const body = JSON.stringify({ ...old, ...changed })
    fs.writeFileSync(file, body)
    assert.throws(() => acquire(root), { reason: 'busy' })
    assert.equal(fs.readFileSync(file, 'utf8'), body)
  }
  fs.writeFileSync(file, raw)
  fs.writeFileSync(file + '.recovering', 'another contender')
  assert.throws(() => acquire(root), { reason: 'busy' })
  assert.deepEqual(fs.readFileSync(file), raw)
  fs.unlinkSync(file + '.recovering')
  acquire(root)()
  const stale = fs.readdirSync(root).filter((entry) => entry.startsWith('.sync-lock.stale-'))
  assert.equal(stale.length, 1)
  assert.deepEqual(fs.readFileSync(path.join(root, stale[0])), raw)
})
