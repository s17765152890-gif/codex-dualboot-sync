import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { findCodex } from '../plugins/codex-dualboot-sync/src/codex.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = process.env.CODEX_HOME
assert(
  root && root.startsWith(os.tmpdir()) && root !== os.tmpdir(),
  'Supply a clean temporary CODEX_HOME',
)
const useMarker = process.argv.includes('--marker')
const marker = path.join(root, 'fixture-marker')
if (useMarker) {
  const base = path.join(root, 'dualboot-sync')
  fs.mkdirSync(base, { recursive: true })
  fs.writeFileSync(
    path.join(base, 'config.json'),
    JSON.stringify({ schema: 1, auto: false, shared: marker, maps: [] }),
    { flag: 'wx' },
  )
}
const child = spawn(findCodex(), ['app-server'], {
  stdio: ['pipe', 'pipe', 'ignore'],
  windowsHide: true,
})
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let seq = 0
async function call(method, params) {
  const id = ++seq
  child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
  for (;;) {
    const msg = JSON.parse((await lines.next()).value)
    if (msg.method || msg.id !== id) continue
    if (msg.error) throw Error(method + ' ' + msg.error.message.slice(0, 350))
    return msg.result
  }
}
const timer = setTimeout(() => child.kill(), 90000)
try {
  await call('initialize', {
    clientInfo: { name: 'dualboot_test', version: '0.2.0' },
    capabilities: { experimentalApi: true },
  })
  child.stdin.write('{"method":"initialized"}\n')
  const { thread } = await call('thread/start', { cwd: path.resolve(root), ephemeral: true })
  const threadId = thread.id,
    server = 'dualboot-sync'
  const r = await call('mcpServerStatus/list', { threadId, serverName: server })
  const names = Object.keys(r.data.find((x) => x.name === server)?.tools || {})
  console.log('Discovered', names)
  assert.equal(names.length, 4)
  const out = await call('mcpServer/tool/call', {
    threadId,
    server,
    tool: 'sync_status',
    arguments: {},
  })
  const status = JSON.parse(out.content[0].text)
  assert.equal(status.configured, useMarker)
  if (useMarker) assert.equal(status.shared, marker)
  console.log('PASS status call on real Codex via MCP')
} finally {
  child.stdin.end()
  clearTimeout(timer)
}
