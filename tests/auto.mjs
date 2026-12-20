import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { temp, session, turn, extend, owner } from './fixtures.mjs'
import { dir, uuid7, saveJSON } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { Vault, keygen } from '../plugins/codex-dualboot-sync/src/vault.mjs'

// Only the disposable home has synthetic account/list responses. No real profiles are paired in this test.
if (process.argv[2] === 'fixture') {
  const { home } = await import('../plugins/codex-dualboot-sync/src/common.mjs')
  assert(
    home.startsWith(path.join(os.tmpdir(), 'codex-dualboot-')) &&
      fs.existsSync(path.join(home, 'fixture')),
  )
  const { RPC } = await import('../plugins/codex-dualboot-sync/src/codex.mjs')
  RPC.prototype.owner = async () => owner
  RPC.prototype.list = async function (archived = false) {
    return archived
      ? []
      : fs.globSync('sessions/**/rollout-*.jsonl', { cwd: home }).map((f) => ({
          id: f.slice(-42, -6),
          path: path.join(home, f),
          cwd: home,
          name: 'Example',
        }))
  }
  await import('../plugins/codex-dualboot-sync/src/mcp.mjs')
} else {
  const tmp = temp(),
    root = dir(path.join(tmp, 'profile')),
    folder = dir(path.join(root, 'dualboot-sync')),
    shared = dir(path.join(tmp, 'share'))
  fs.writeFileSync(path.join(root, 'fixture'), '')
  const key = keygen(),
    vault = new Vault(shared, key, owner)
  vault.create()
  const cfg = { schema: 1, shared, owner, key, auto: true, maps: [] }
  const config = path.join(folder, 'config.json')
  saveJSON(config, cfg)
  const id = uuid7(),
    p = session(root, id, turn(id, 'initial'))
  const c = spawn(process.execPath, [fileURLToPath(import.meta.url), 'fixture'], {
    env: { ...process.env, CODEX_HOME: root },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  })
  const closed = new Promise((resolve) => c.once('exit', resolve))
  const deadline = async (predicate) => {
    const start = Date.now()
    while (!predicate()) {
      if (Date.now() - start > 45000) throw Error('MCP did not process the event')
      await wait(250)
    }
  }
  const count = () => vault.load().families[id]?.heads[0].turns.length || 0
  try {
    c.stdin.write(
      '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
    )
    await deadline(() => count() === 1)
    await wait(700)
    extend(p, turn(id, 'on save'))
    await deadline(() => count() === 2)
    saveJSON(config, { ...cfg, auto: false })
    await wait(700)
    extend(p, turn(id, 'paused'))
    await wait(3000)
    assert.equal(count(), 2)
    saveJSON(config, cfg)
    await deadline(() => count() === 3)
    console.log('PASS startup, automatic change detection, pause, resume')
  } finally {
    c.stdin.end()
    await closed
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
