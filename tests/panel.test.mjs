import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script } from 'node:vm'
import { temp } from './fixtures.mjs'
import { version } from '../plugins/codex-dualboot-sync/src/common.mjs'
import {
  panelTool,
  panelResource,
  panelHTML,
  summary,
} from '../plugins/codex-dualboot-sync/src/panel.mjs'
import { servePanel } from '../plugins/codex-dualboot-sync/src/standalone.mjs'

function sandbox(t) {
  const dir = temp()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
function mcp(
  home,
  messages,
  file = new URL('../plugins/codex-dualboot-sync/src/mcp.mjs', import.meta.url),
) {
  const input =
    messages
      .map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', method, params, id }))
      .join('\n') + '\n'
  const child = spawnSync(process.execPath, [fileURLToPath(file)], {
    input,
    env: { ...process.env, CODEX_HOME: home },
    timeout: 10000,
    encoding: 'utf8',
  })
  assert.equal(child.status, 0, child.stderr)
  return child.stdout
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
}
test('global tool, resource and read-only status expose no private configuration', (t) => {
  const home = sandbox(t)
  const local = path.join(home, 'dualboot-sync')
  fs.mkdirSync(local)
  const marker = 'private-test-marker'
  fs.writeFileSync(
    path.join(local, 'config.json'),
    JSON.stringify({
      schema: 1,
      auto: false,
      shared: path.join(home, marker),
      key: marker,
      owner: marker,
      maps: [[marker, marker]],
    }),
  )
  const last = {
    published: 8,
    skipped: { 'unfinished-turn': 1 },
    imported: [{ id: marker }],
    unknown: marker,
  }
  fs.writeFileSync(path.join(local, 'last.json'), JSON.stringify(last))
  const [init, tools, resources, read, other, panel, bad, invalid] = mcp(home, [
    ['initialize', {}],
    ['tools/list'],
    ['resources/list'],
    ['resources/read', { uri: panelResource.uri }],
    ['resources/read', { uri: 'file:///other' }],
    ['tools/call', { name: 'sync_panel', arguments: {} }],
    ['tools/call', { name: 'sync_panel', arguments: { sync: true } }],
    ['tools/call', { name: 'sync_now', arguments: [] }],
  ])
  assert.deepEqual(init.result.capabilities.resources, {})
  const tool = tools.result.tools.find((x) => x.name === 'sync_panel')
  assert.deepEqual(tool, panelTool())
  assert.deepEqual(tool._meta['openai/ui'].entrypoints, [{ type: 'global' }])
  assert.equal(tool._meta.ui.resourceUri, resources.result.resources[0].uri)
  assert.equal(tool.title, 'Codex 双系统会话同步')
  assert(tool.annotations.readOnlyHint)
  const content = read.result.contents[0]
  assert.equal(content.mimeType, 'text/html;profile=mcp-app')
  assert.equal(content.text, panelHTML())
  assert(!content.text.includes('@@'))
  assert.match(content.text, /data-mode="mcp"/)
  assert.match(panelHTML(true), /data-mode="local"/)
  new Script(content.text.match(/<script>([\s\S]+)<\/script>/)[1])
  assert.equal(other.error.code, -32002)
  assert.equal(panel.result.structuredContent.version, version)
  assert.deepEqual(panel.result.structuredContent.last, summary(last))
  assert(!JSON.stringify(panel).includes(marker))
  assert.equal(bad.error.code, -32602)
  assert.equal(invalid.error.code, -32602)
  assert.deepEqual(fs.readdirSync(local).sort(), ['config.json', 'last.json'])
})
test('missing HTML still allows text tools and the original CLI', (t) => {
  const home = sandbox(t)
  const src = new URL('../plugins/codex-dualboot-sync/src/', import.meta.url)
  const target = path.join(home, 'copy')
  fs.cpSync(src, target, { recursive: true, filter: (p) => !String(p).endsWith('panel.html') })
  const [read, status, tools, missing] = mcp(
    home,
    [
      ['resources/read', { uri: panelResource.uri }],
      ['tools/call', { name: 'sync_status' }],
      ['tools/list'],
      ['tools/call', { name: 'sync_panel' }],
    ],
    pathToFileURL(path.join(target, 'mcp.mjs')),
  )
  assert.equal(read.error.code, -32603)
  assert.equal(tools.result.tools.length, 4)
  assert.equal(missing.error.code, -32602)
  assert.equal(JSON.parse(status.result.content[0].text).configured, false)
  const cli = spawnSync(process.execPath, [path.join(target, 'cli.mjs'), 'status'], {
    env: { ...process.env, CODEX_HOME: home },
    encoding: 'utf8',
  })
  assert.equal(JSON.parse(cli.stdout).configured, false)
})
test('an incomplete panel module cannot break the original MCP service', (t) => {
  const home = sandbox(t)
  const target = path.join(home, 'copy')
  fs.cpSync(new URL('../plugins/codex-dualboot-sync/src/', import.meta.url), target, {
    recursive: true,
    filter: (p) => !String(p).endsWith('panel.mjs'),
  })
  const [tools, resources, status] = mcp(
    home,
    [['tools/list'], ['resources/list'], ['tools/call', { name: 'sync_status' }]],
    pathToFileURL(path.join(target, 'mcp.mjs')),
  )
  assert.equal(tools.result.tools.length, 4)
  assert.deepEqual(resources.result.resources, [])
  assert.equal(JSON.parse(status.result.content[0].text).configured, false)
})
test('fallback requires origin, token and explicit write intent, omits per-thread data', async (t) => {
  const calls = []
  const { url, server } = await servePanel({
    status: () => ({ configured: true }),
    execute: async ({ preview }) => {
      calls.push(preview)
      return { preview, published: 4, imported: [{ id: 'not-for-ui' }] }
    },
  })
  t.after(() => server.close())
  const { hash, origin } = new URL(url)
  assert.equal(server.address().address, '127.0.0.1')
  const index = await fetch(origin)
  assert.equal(index.headers.get('x-frame-options'), 'DENY')
  const html = await index.text()
  assert(!html.includes(hash.slice(1)))
  assert.equal(html, panelHTML(true))
  const post = (endpoint, headers = {}) =>
    fetch(origin + '/' + endpoint, { method: 'POST', headers })
  const headers = { Origin: origin, Authorization: 'Bearer ' + hash.slice(1) }
  assert.equal((await post('sync_now')).status, 403)
  assert.equal(
    (await post('sync_panel', { ...headers, Origin: 'https://example.org' })).status,
    403,
  )
  assert.equal((await post('sync_panel', { ...headers, Authorization: 'Bearer bad' })).status, 403)
  assert.equal((await post('sync_now', headers)).status, 403)
  assert.equal((await post('other', headers)).status, 404)
  assert.equal((await fetch(origin + '/sync_now', { headers })).status, 403)
  assert.deepEqual(await (await post('sync_panel', headers)).json(), { configured: true })
  assert.deepEqual(calls, [])
  const preview = await (await post('sync_preview', headers)).json()
  assert.equal(preview.preview, true)
  const done = await (await post('sync_now', { ...headers, 'X-Confirm-Sync': 'yes' })).json()
  assert.equal(done.published, 4)
  assert(!JSON.stringify(done).includes('not-for-ui'))
  assert.deepEqual(calls, [true, false])
})
test('fallback rejects simultaneous sync and stops after inactivity', async (t) => {
  const start = Promise.withResolvers(),
    finish = Promise.withResolvers()
  const { url, server } = await servePanel({
    idleMs: 350,
    execute: async () => {
      start.resolve()
      return finish.promise
    },
  })
  t.after(() => {
    finish.resolve({})
    server.close()
  })
  const { origin, hash } = new URL(url)
  const call = () =>
    fetch(origin + '/sync_now', {
      method: 'POST',
      headers: { origin, Authorization: 'Bearer ' + hash.slice(1), 'X-Confirm-Sync': 'yes' },
    })
  const running = call()
  await start.promise
  assert.equal((await call()).status, 409)
  const ended = once(server, 'close')
  finish.resolve({ published: 1 })
  assert.equal((await running).status, 200)
  await ended
  assert(!server.listening)
})
