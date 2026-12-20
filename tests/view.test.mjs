import test from 'node:test'
import assert from 'node:assert/strict'
import { libraryHTML } from '../plugins/codex-dualboot-sync/src/view.mjs'
import { libraryMatch } from '../plugins/codex-dualboot-sync/src/preserve.mjs'
import { uuid7 } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { branchSlots } from '../plugins/codex-dualboot-sync/src/display.mjs'
import { analyze } from '../plugins/codex-dualboot-sync/src/history.mjs'
import { header, turn, numbered } from './fixtures.mjs'

test('local view has a strict allowlist, validated deep links, text-only display, and no remote content', () => {
  const id = uuid7(),
    link = 'codex://threads/' + id
  const sample = {
    id,
    link,
    cwd: 'E:\\城市',
    title: '</script><script>bad()</script>',
    turns: 2,
    key: 'unrelated-key',
    messages: ['Never display me'],
  }
  const markup = libraryHTML([
    sample,
    { ...sample, link: 'javascript:alert(1)', title: 'Sample' },
    { id: 'recovery-only', recovery: 'invalid' },
  ])
  for (const token of [
    '</script><script>bad()',
    'javascript:alert(1)',
    'unrelated-key',
    'Never display me',
    'recovery-only',
    'innerHTML',
    'eval(',
    'fetch(',
  ])
    assert(!markup.includes(token), token)
  assert(markup.includes("default-src 'none'"))
  assert.equal(markup.split('<script ').length, 3)
  const data = JSON.parse(markup.match(/id="payload">([^<]+)<\/script>/)[1])
  assert.equal(data.items[0].title, sample.title)
  assert.equal(data.items[0].url, link)
  assert.equal(data.items[1].url, '')
  assert.equal(data.recovery, 1)
})
test('local search resolves a volume alias and Unicode across systems', () => {
  assert(libraryMatch({ cwd: 'E:\\空间\\Café' }, '/Volumes/DataE/空间/Cafe\u0301'))
  assert(libraryMatch({ cwd: '/Volumes/DataE/资料/Example' }, 'e:\\资料\\example'))
  assert(libraryMatch({ sourcePath: '/Volumes/Work/X', cwd: 'G:\\X' }, '/Volumes/Work'))
  assert(!libraryMatch({ cwd: 'F:\\项目' }, 'E:\\项目'))
})
test('a shared first turn ID and transcript group migrated forks without equating their full histories', () => {
  const root = uuid7(),
    fork = uuid7(),
    turnId = uuid7()
  function parse(id, text) {
    return analyze(
      numbered(header(id) + turn(id, text, turnId))
        .trimEnd()
        .split('\n')
        .map((l) => Buffer.from(l + '\n')),
    )
  }
  const a = parse(root, 'same'),
    b = parse(fork, 'same')
  assert.equal(a.ancestry, b.ancestry)
  assert.notEqual(a.ancestry, parse(fork, 'other').ancestry)
  assert.notDeepEqual(a.turns, b.turns)
  const head = (branch, t) => ({ branch, turns: t.turns, ancestry: t.ancestry })
  const data = {
    families: { [fork]: { heads: [head(fork, b)] }, [root]: { heads: [head(root, a)] } },
    display: { [fork]: { originalSlot: 1 } },
  }
  const state = {
    bindings: { [root]: { branch: root, slot: 0 }, [fork]: { branch: fork, slot: 0 } },
  }
  const slots = branchSlots(data, state)
  assert.equal(slots.get(root).slot, 0)
  assert.equal(slots.get(fork).slot, 1)
  assert.equal(slots.get(root).total, 2)
})
