import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { findCodex } from '../plugins/codex-dualboot-sync/src/codex.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { version } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { panelHTML, panelResource } from '../plugins/codex-dualboot-sync/src/panel.mjs'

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
    clientInfo: { name: 'dualboot_test', version },
    capabilities: { experimentalApi: true },
  })
  child.stdin.write('{"method":"initialized"}\n')
  const { thread } = await call('thread/start', { cwd: path.resolve(root), ephemeral: true })
  const threadId = thread.id,
    server = 'dualboot-sync'
  const r = await call('mcpServerStatus/list', { threadId, serverName: server })
  const names = Object.keys(r.data.find((x) => x.name === server)?.tools || {})
  console.log('Discovered', names)
  assert.equal(names.length, 5)
  const catalog = await call('mcpServerStatus/list', {
    serverName: server,
    detail: 'toolsAndAuthOnly',
  })
  const entry = catalog.data.find((x) => x.name === server)
  assert.equal(entry.pluginId, 'codex-dualboot-sync@dualboot-tools')
  const ui = Object.values(entry.tools).find((tool) => tool.name === 'sync_panel')
  assert.equal(ui.title ?? ui.annotations.title, 'Codex 双系统会话同步')
  assert.deepEqual(ui._meta['openai/ui'].entrypoints, [{ type: 'global' }])
  assert.equal(ui._meta.ui.resourceUri, panelResource.uri)
  assert.match(ui.icons[0].src, /^data:image\/svg\+xml;base64,/)
  const resource = await call('mcpServer/resource/read', { server, uri: ui._meta.ui.resourceUri })
  assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app')
  assert.equal(resource.contents[0].text, panelHTML())
  const panel = await call('mcpServer/tool/call', {
    threadId,
    server,
    tool: ui.name,
    arguments: {},
  })
  assert.equal(panel.structuredContent.configured, useMarker)
  assert.equal(panel.structuredContent.online, false)
  assert.equal(panel.structuredContent.version, version)
  assert(!JSON.stringify(panel).includes('fixture-marker'))
  console.log('PASS global sidebar entry, icon, app resource and tool launch')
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
