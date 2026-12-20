import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { temp, session, turn, owner, extend } from './fixtures.mjs'
import { dir, uuid7, ownerOf } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { Vault, keygen } from '../plugins/codex-dualboot-sync/src/vault.mjs'
import { inventory, catalog, unifiedScope } from '../plugins/codex-dualboot-sync/src/library.mjs'
import { RPC, withCodex, findCodex } from '../plugins/codex-dualboot-sync/src/codex.mjs'
import {
  duplicates,
  consolidate,
  restoreDuplicate,
} from '../plugins/codex-dualboot-sync/src/duplicates.mjs'
import { inspect, adapt, publishBlocks } from '../plugins/codex-dualboot-sync/src/history.mjs'
const root = temp(),
  privateDir = dir(path.join(root, 'private')),
  vault = new Vault(dir(path.join(root, 'vault')), keygen(), unifiedScope)
const id = uuid7(),
  copyId = uuid7()
const real = RPC.prototype.owner
RPC.prototype.owner = async () => owner
try {
  vault.create()
  const original = session(root, id, turn(id, 'same branch'), {
    cwd: root,
    creator_user_id: 'earlier',
  })
  const copy = original.replace(id, copyId)
  adapt(original, copy, copyId, root, 'openai', 0, 0, {
    creator_user_id: 'sample-user',
    creator_account_id: 'sample-account',
  })
  const list = [
    { id, path: original, cwd: root },
    { id: copyId, path: copy, cwd: root },
  ]
  const { rows } = await inventory(root, list, owner, true, {}, () => {})
  const data = inspect(rows.get(id), owner, rows)
  const { turns, stamp, size } = data
  const blocks = publishBlocks(vault, rows.get(id), owner, rows, stamp)
  const head = { turns, source: id, reader: ownerOf(data.meta), branch: id, size, blocks }
  vault.data.families[id] = { title: 'One', heads: [head] }
  vault.save()
  const b = { root: id, branch: id, turns, slot: 0 }
  const state = { bindings: { [id]: { ...b, readOnly: true }, [copyId]: { ...b, managed: true } } }
  const ctx = { state, vault, root, rows, owner, privateDir, save() {} }
  const plan = () => duplicates(list, new Set([copyId]), state, vault.data)
  assert.equal(plan().length, 1)
  const undo = async (s) => restoreDuplicate(ctx, s, id)
  await withCodex(
    async (s) => {
      for (const t of list) await s.resume(t.id, t.path, root)
    },
    findCodex(),
    root,
  )
  await withCodex(
    async (s) => {
      await consolidate(ctx, s, plan()[0])
      assert.equal(catalog(root).get(id).archived, true)
      assert.equal(catalog(root).get(copyId).archived, false)
      assert.equal(plan().length, 0)
      await undo(s)
      assert.equal(catalog(root).get(id).archived, false)
      assert.equal(plan().length, 0)
      delete state.consolidated[id]
      const job = plan()[0]
      extend(copy, turn(copyId, 'a new turn'))
      await assert.rejects(consolidate(ctx, s, job), { reason: 'distinct-histories' })
      assert.equal(catalog(root).get(id).archived, false)
    },
    findCodex(),
    root,
  )
  console.log('PASS native duplicate proof, archive, restore, recheck and changed-file protection')
} finally {
  RPC.prototype.owner = real
  fs.rmSync(root, { recursive: true, force: true })
}
