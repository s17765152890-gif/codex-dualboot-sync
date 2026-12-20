// Cross-profile, compressed and API-only transitions with synthetic data in two isolated homes.
// The actual Codex binary handles all resume, writer-lock and history operations.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { zstdCompressSync } from 'node:zlib'
import { session, turn, extend, temp } from './fixtures.mjs'
import {
  dir,
  home,
  ownerOf,
  uuid7,
  problem,
  readJSON,
} from '../plugins/codex-dualboot-sync/src/common.mjs'
import { RPC, findCodex } from '../plugins/codex-dualboot-sync/src/codex.mjs'
import { run, findSessions, settings } from '../plugins/codex-dualboot-sync/src/sync.mjs'
import { setup } from '../plugins/codex-dualboot-sync/src/setup.mjs'
import { catalog } from '../plugins/codex-dualboot-sync/src/library.mjs'
import { analyze, lines } from '../plugins/codex-dualboot-sync/src/history.mjs'

const profile = (key) => ({ creator_user_id: 'fixture-' + key, creator_account_id: 'sample-space' })
if (process.argv[2] === 'isolated') {
  const parent = path.dirname(home),
    device = path.basename(home)
  assert(
    parent.startsWith(path.join(os.tmpdir(), 'codex-dualboot-')) &&
      fs.existsSync(path.join(parent, 'marker')),
  )
  const login = process.argv[3] || device
  RPC.prototype.owner = async function () {
    if (login === 'api') throw problem('account-required')
    this.identity = profile(login)
    return ownerOf(this.identity)
  }
  RPC.prototype.list = async (archived) =>
    [...catalog(home).values()]
      .filter((f) => f.archived === archived || (!archived && !f.archived))
      .map((f) => ({ id: f.id, path: f.src, cwd: parent, name: 'Synthetic example' }))
  const shared = path.join(parent, 'shared')
  if (!fs.existsSync(path.join(home, 'dualboot-sync', 'config.json'))) {
    const key =
      device === 'A'
        ? undefined
        : readJSON(path.join(parent, 'A', 'dualboot-sync', 'config.json')).key
    await setup({ shared, key, unified: true })
  }
  const r = await run()
  assert.equal(settings().owner, ownerOf(profile(device)))
  const entries = await findSessions('')
  console.log(
    JSON.stringify({
      published: r.published,
      received: r.received,
      extended: r.extended,
      skipped: r.skipped,
      publishOnly: r.publishOnly,
      branches: r.branches,
      links: entries.filter((e) => e.link).length,
    }),
  )
} else {
  const top = temp(),
    a = dir(path.join(top, 'A')),
    b = dir(path.join(top, 'B'))
  fs.writeFileSync(path.join(top, 'marker'), 'fixture')
  const exe = findCodex()
  function cycle(root, login = '') {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'isolated', login], {
      env: { ...process.env, CODEX_HOME: root, CODEX_BIN: exe },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 180000,
    })
    assert.equal(child.status, 0, child.stderr)
    const result = JSON.parse(child.stdout)
    console.log(path.basename(root), login || 'receiver', result)
    assert.deepEqual(result.skipped, {})
    return result
  }
  try {
    const id = uuid7(),
      prior = uuid7()
    const seed = session(a, id, turn(id, 'initial'), { cwd: top, ...profile('A') })
    const old = session(a, prior, turn(prior, 'legacy'), { cwd: top, ...profile('old') })
    const before = fs.readFileSync(old)
    assert.equal(cycle(a).received, 1)
    assert.deepEqual(fs.readFileSync(old), before)
    assert.equal(cycle(b).received, 2)
    const dest = catalog(b).get(id).src
    assert.equal(ownerOf(analyze(lines(dest)).meta), ownerOf(profile('B')))
    assert.equal(cycle(b).received, 0)
    fs.writeFileSync(dest + '.zst', zstdCompressSync(fs.readFileSync(dest)))
    fs.unlinkSync(dest)
    extend(seed, turn(id, 'updates while switched'))
    assert.equal(cycle(a, 'api').publishOnly, true)
    assert.equal(cycle(b, 'other').publishOnly, true)
    assert.equal(fs.existsSync(dest + '.zst'), true)
    const updated = cycle(b)
    assert.equal(updated.extended, 1)
    assert.equal(analyze(lines(dest)).turns.length, 2)
    extend(dest, turn(id, 'reply on B'))
    assert.equal(cycle(b).published, 1)
    assert.equal(cycle(a).extended, 1)
    assert.deepEqual(analyze(lines(seed)).turns, analyze(lines(dest)).turns)
    for (const root of [a, b]) {
      const r = cycle(root)
      assert.deepEqual([r.published, r.received, r.extended, r.branches, r.links], [0, 0, 0, 2, 2])
    }
    assert.deepEqual(fs.readFileSync(old), before)
    console.log(
      'PASS unified receivers, CC Switch profile changes, compressed target, both directions, repeat sync',
    )
  } finally {
    fs.rmSync(top, { recursive: true, force: true })
  }
}
