// Use real Codex for storage, writer protection and readback. Fake only the two test identities and listing.
// Run with 'node tests/native.mjs'. No real rollout, API key, or user configuration is needed.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { temp, owner, turn, imageTurn, session, extend } from './fixtures.mjs'
import { dir, uuid7 } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { Vault, keygen } from '../plugins/codex-dualboot-sync/src/vault.mjs'
import { analyze, lines } from '../plugins/codex-dualboot-sync/src/history.mjs'
import { RPC, findCodex, withCodex } from '../plugins/codex-dualboot-sync/src/codex.mjs'
import { receive } from '../plugins/codex-dualboot-sync/src/transfer.mjs'
import { sendRows, scanRows } from '../plugins/codex-dualboot-sync/src/sync.mjs'
import { pulls } from '../plugins/codex-dualboot-sync/src/plan.mjs'
const tmp = temp(),
  vault = new Vault(dir(path.join(tmp, 'shared')), keygen(), owner)
vault.create()
const exe = findCodex()
const profile = (n) => ({
  root: dir(path.join(tmp, n)),
  privateDir: dir(path.join(tmp, n, 'state')),
  cfg: { maps: [] },
  exe,
  provider: 'openai',
  owner,
  vault,
  state: { bindings: {} },
  save() {},
})
const a = profile('a'),
  b = profile('b'),
  id = uuid7()
const first = imageTurn(id, 'Seed 测试')
const file = session(a.root, id, first, { cwd: tmp })
function inventory(ctx) {
  const list = []
  for (const f of fs.globSync('sessions/**/*.jsonl', { cwd: ctx.root })) {
    const p = path.join(ctx.root, f)
    const m = analyze(lines(p)).meta
    list.push({ path: p, id: m.id, cwd: m.cwd, name: 'Demo', active: false })
  }
  ctx.report = { published: 0, unchanged: 0, newBranches: 0, skipped: {} }
  ctx.rows = scanRows(list, ctx.root, owner, ctx.report)
  return new Set(list.map((t) => t.id))
}
async function cycle(ctx) {
  vault.load()
  const existing = inventory(ctx)
  const available = sendRows(ctx, false)
  assert.deepEqual(ctx.report.skipped, {})
  if (ctx.report.published) vault.save()
  const jobs = pulls(vault.data, ctx.state, available, existing)
  console.log(
    path.basename(ctx.root),
    ctx.report.published,
    jobs.map((j) => j.op),
  )
  for (const j of jobs) {
    assert.notEqual(j.op, 'blocked')
    await receive(ctx, j)
  }
  return jobs.length
}
function checkImportedImage(file, privateDir) {
  const mapped = [...lines(file)]
    .map((line) => JSON.parse(line))
    .filter((r) => r.dualbootImageSource)
  assert.equal(mapped.length, 1)
  const item = mapped[0].payload.item
  assert.equal(
    path.dirname(item.savedPath),
    path.join(fs.realpathSync(privateDir), 'portable-images'),
  )
  assert.deepEqual(fs.readFileSync(item.savedPath), Buffer.from(item.result, 'base64'))
}
const real = RPC.prototype.owner
RPC.prototype.owner = async () => owner
try {
  await cycle(a)
  assert.equal(await cycle(b), 1)
  inventory(b)
  const dest = b.rows.get(id).file
  assert.equal(analyze(lines(dest)).summary[0].texts[0][1][0], 'Seed 测试')
  checkImportedImage(dest, b.privateDir)
  extend(dest, imageTurn(id, 'From B'))
  await cycle(b)
  const before = fs.readFileSync(file)
  assert.equal(await cycle(a), 1)
  assert.ok(fs.readFileSync(file).subarray(0, before.length).equals(before))
  checkImportedImage(file, a.privateDir)
  assert.equal(analyze(lines(file)).summary.length, 2)
  assert.equal(await cycle(a), 0)
  assert.equal(await cycle(b), 0)
  extend(file, turn(id, 'A conflict'))
  extend(dest, turn(id, 'B conflict'))
  await cycle(a)
  assert.equal(await cycle(b), 1)
  assert.equal(await cycle(a), 1)
  assert.equal(await cycle(a), 0)
  assert.equal(await cycle(b), 0)
  for (const ctx of [a, b]) {
    inventory(ctx)
    assert.equal(ctx.rows.size, 2)
    const fork = [...ctx.rows.keys()].find((x) => x !== id)
    await withCodex(
      async (s) => {
        const thread = (await s.call('thread/read', { threadId: fork, includeTurns: false })).thread
        assert.equal(thread.name, '(fork) Demo')
        assert.equal(await s.verify(fork, analyze(lines(ctx.rows.get(fork).file)).summary), 3)
      },
      exe,
      ctx.root,
    )
  }
  console.log(
    'PASS native PNG import and reverse append, original prefix preserved, conflicts, fresh reads and idempotence',
  )
} finally {
  RPC.prototype.owner = real
  fs.rmSync(tmp, { recursive: true, force: true })
}
