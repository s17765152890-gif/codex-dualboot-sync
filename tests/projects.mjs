// Real project, rename and thread RPCs in an isolated home. Only the fixture identity is synthetic.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { dir, uuid7, hash } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { applyDisplay, collectDisplay } from '../plugins/codex-dualboot-sync/src/display.mjs'
import { temp, session, turn, owner } from './fixtures.mjs'
import { withCodex, findCodex } from '../plugins/codex-dualboot-sync/src/codex.mjs'
const root = temp(),
  folder = dir(path.join(root, '资料', '实际项目')),
  id = uuid7(),
  second = uuid7()
const state = { bindings: {} },
  data = { families: {}, display: {} }
const reset = () => ({
  projectsCreated: 0,
  projectsLinked: 0,
  titlesUpdated: 0,
  ambiguousProjects: 0,
  skipped: {},
})
const ctx = {
  cfg: { shared: dir(path.join(root, 'share')) },
  privateDir: root,
  vault: { data },
  state,
  owner,
  report: reset(),
  provisional: {},
}
const project = { root: folder, name: '项目 · 样例' }
const files = [id, second].map((branch, slot) => {
  const file = session(root, branch, turn(branch, 'Sample ' + slot), { cwd: folder })
  const turns = [hash('same'), hash('item ' + slot)]
  const family = (data.families[id] ??= { title: 'Demo', heads: [] })
  family.heads.push({ branch, source: branch, turns })
  state.bindings[branch] = { root: id, branch, slot, turns, managed: true }
  data.display[branch] = { name: '原始标题', score: 5, project }
  return [branch, file]
})
try {
  await withCodex(
    async (s) => {
      for (const [branch, file] of files) await s.resume(branch, file, folder)
    },
    findCodex(),
    root,
  )
  await withCodex(
    async (s) => {
      s.owner = async () => owner
      const rows = async () =>
        Promise.all(
          files.map(
            async ([threadId]) =>
              (await s.call('thread/read', { threadId, includeTurns: false })).thread,
          ),
        )
      const threads = await rows()
      const planned = structuredClone(ctx)
      await applyDisplay(planned, s, threads, await s.projects(), true)
      assert.deepEqual(planned.report, {
        ...reset(),
        projectsCreated: 1,
        projectsLinked: 2,
        titlesUpdated: 2,
      })
      assert.equal((await s.projects()).length, 0)
      await applyDisplay(ctx, s, threads, await s.projects())
      assert.deepEqual(ctx.report, planned.report)
      const projects = await s.projects()
      assert.equal(projects.length, 1)
      assert.equal(projects[0].name, project.name)
      const current = await rows()
      assert(current.every((t) => t.projectId === projects[0].id))
      assert.deepEqual(
        current.map((t) => t.name),
        ['原始标题', '(fork) 原始标题'],
      )
      ctx.report = reset()
      assert.equal(collectDisplay(ctx, current, projects), 0)
      await applyDisplay(ctx, s, current, projects)
      assert.deepEqual(ctx.report, reset())
      await s.call('thread/name/set', { threadId: id, name: '手动改名' })
      await s.call('thread/metadata/update', { threadId: id, projectId: '' })
      const edited = await rows()
      assert.equal(collectDisplay(ctx, edited, projects), 1)
      await applyDisplay(ctx, s, edited, projects)
      assert.deepEqual(ctx.report, reset())
      assert.equal(data.display[id].name, '手动改名')
      assert.equal((await rows())[0].projectId, null)
      console.log(
        'PASS native project creation, binding, numbering, rename, detach and idempotence',
      )
    },
    findCodex(),
    root,
  )
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
