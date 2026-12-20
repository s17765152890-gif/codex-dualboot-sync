// Two isolated Codex homes, real project/thread RPCs and a simulated account per home.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { temp, session, turn } from './fixtures.mjs'
import { home, dir, uuid7, ownerOf, readJSON } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { findCodex, withCodex, RPC } from '../plugins/codex-dualboot-sync/src/codex.mjs'
import { setup } from '../plugins/codex-dualboot-sync/src/setup.mjs'
import { run, findSessions } from '../plugins/codex-dualboot-sync/src/sync.mjs'

if (process.argv[2] === 'fixture') {
  const top = path.dirname(home)
  assert(
    top.startsWith(path.join(os.tmpdir(), 'codex-dualboot-')) &&
      fs.existsSync(path.join(top, 'fixture')),
  )
  const receiver = path.basename(home)
  const { id, work, shared } = readJSON(path.join(top, 'fixture'))
  const identity = { creator_account_id: 'test-accounts', creator_user_id: 'test-' + receiver }
  RPC.prototype.owner = async function () {
    this.identity = identity
    return ownerOf(identity)
  }
  // The disposable server has no login. Only the synthetic accounts exist in this home.
  const list = RPC.prototype.list
  RPC.prototype.list = function (archived, _only, opts) {
    return list.call(this, archived, false, opts)
  }
  const mode = process.argv[3]
  if (mode === 'init') {
    const key =
      receiver === 'first'
        ? undefined
        : readJSON(path.join(top, 'first', 'dualboot-sync', 'config.json')).key
    await setup({ shared, unified: true, organize: true, auto: false, key })
    if (receiver === 'first') {
      const file = session(home, id, turn(id, 'demo'), { cwd: work, ...identity })
      await withCodex(async (s) => {
        await s.resume(id, file, work)
        await s.call('thread/name/set', { threadId: id, name: '来源标题' })
        const p = (
          await s.call('project/create', {
            name: '独立项目',
            roots: [{ path: work }],
            idempotencyKey: uuid7(),
          })
        ).project
        await s.call('thread/metadata/update', { threadId: id, projectId: p.id })
      })
    }
  }
  if (mode === 'rename') {
    await withCodex((s) => s.call('thread/name/set', { threadId: id, name: '修订后的标题' }))
  }
  const r = await run()
  assert.deepEqual(r.skipped, {})
  assert.equal(r.uniqueBranches, 1)
  const result = await withCodex(async (s) => {
    const t = (await s.call('thread/read', { threadId: id, includeTurns: false })).thread
    const projects = await s.projects()
    assert.equal(projects.length, 1)
    assert.equal(projects[0].id, t.projectId)
    assert.equal(projects[0].name, '独立项目')
    const entries = await findSessions('独立项目')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].link, 'codex://threads/' + id)
    assert.equal(entries[0].title, t.name)
    return {
      name: t.name,
      transfers: r.published + r.received + r.extended,
      creates: r.projectsCreated,
      assigned: r.projectsLinked,
      renames: r.titlesUpdated,
    }
  })
  console.log(JSON.stringify(result))
} else {
  const top = temp(),
    work = dir(path.join(top, '示例项目')),
    first = dir(path.join(top, 'first')),
    second = dir(path.join(top, 'second'))
  const shared = path.join(top, 'vault'),
    id = uuid7(),
    exe = findCodex()
  fs.writeFileSync(path.join(top, 'fixture'), JSON.stringify({ work, shared, id }))
  const cycle = (profile, mode = 'check') => {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'fixture', mode], {
      env: { ...process.env, CODEX_HOME: profile, CODEX_BIN: exe },
      windowsHide: true,
      encoding: 'utf8',
      timeout: 120000,
    })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  try {
    const base = { name: '来源标题', transfers: 1, creates: 0, assigned: 0, renames: 0 }
    assert.deepEqual(cycle(first, 'init'), base)
    assert.deepEqual(cycle(second, 'init'), { ...base, creates: 1, assigned: 1 })
    assert.deepEqual(cycle(second), { ...base, transfers: 0 })
    const changed = { ...base, name: '修订后的标题', transfers: 0 }
    assert.deepEqual(cycle(second, 'rename'), changed)
    assert.deepEqual(cycle(first), { ...changed, renames: 1 })
    assert.deepEqual(cycle(first), changed)
    assert.deepEqual(cycle(second), changed)
    console.log(
      'PASS two homes, separate accounts, imported project and original title, reverse rename and no repeat changes',
    )
  } finally {
    fs.rmSync(top, { recursive: true, force: true })
  }
}
