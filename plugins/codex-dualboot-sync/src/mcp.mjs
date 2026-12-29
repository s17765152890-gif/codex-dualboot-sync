import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { home, local, version, problem, saveJSON, readJSON, inside } from './common.mjs'
import { indexName } from './vault.mjs'
import { findSessions, run, settings, status, safeReason, profile, brief } from './sync.mjs'

// A partially installed UI must not prevent the listener and the four text tools from starting.
let panelModule
try {
  if (fs.existsSync(new URL('./panel.html', import.meta.url))) {
    panelModule = await import('./panel.mjs')
  }
} catch {}

// The worker also calls Codex. Never let that child start its own synchronization cycle.
const nested = process.env.CDS_CHILD === '1'
const methods = [
  [
    'sync_status',
    'Return local pairing, mount and last sync status. Does not read message bodies.',
    true,
  ],
  ['sync_preview', 'Estimate changes without publishing or importing conversations.', true],
  [
    'sync_now',
    'Synchronize completed Codex sessions with the paired local shared directory. Preserves divergent histories.',
    false,
  ],
].map(([name, description, readOnlyHint]) => ({
  name,
  description,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  ...(['sync_preview', 'sync_now'].includes(name)
    ? { _meta: { ui: { visibility: ['app', 'model'] } } }
    : {}),
  annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false, idempotentHint: true },
}))
methods.push({
  name: 'sync_search',
  description:
    'Find Codex sessions in the paired library by project, label, title or ID. Returns up to 20 metadata matches without message bodies.',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string', minLength: 1, maxLength: 100 } },
    required: ['query'],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
    idempotentHint: true,
  },
})
let busy = false,
  dirty = false,
  closed = false,
  timer,
  due = 0,
  retries = 0,
  started = false
const watchers = []
const eventPath = path.join(local, 'events.json')
function note(code) {
  if (fs.existsSync(local))
    try {
      saveJSON(eventPath, { at: new Date().toISOString(), code })
    } catch {}
}
function schedule(delay = 1800) {
  if (nested || closed) return
  if (due > Date.now() && Date.now() + delay >= due) return
  clearTimeout(timer)
  due = Date.now() + delay
  timer = setTimeout(async () => {
    due = 0
    if (busy) {
      dirty = true
      return
    }
    try {
      const result = await execute({ automatic: true })
      if (!result.paused) note('complete')
      // Finished turns cause their own write event. Old interrupted sessions must not start a retry loop.
    } catch (e) {
      const code = safeReason(e)
      note(code)
      if (code === 'busy' && retries < 3) {
        retries++
        schedule(6000)
      }
    }
  }, delay)
}
async function execute(options) {
  if (busy) throw problem('busy')
  if (nested) throw problem('nested-worker')
  busy = true
  try {
    return await run(options)
  } finally {
    busy = false
    if (dirty) {
      dirty = false
      schedule()
    }
  }
}
function watch(folder, recursive, fn) {
  if (!fs.existsSync(folder)) return
  try {
    const watcher = fs.watch(folder, { recursive }, (_, file) => fn(String(file || '')))
    watcher.on('error', () => note('watch-failed'))
    watchers.push(watcher)
  } catch {
    note('watch-failed')
  }
}
// Large live rollouts receive frequent partial writes. Only inspect the tail of a regular,
// locally contained file and coalesce unfinished writes without delaying completed turns.
function updateDelay(folder, name) {
  if (!name.endsWith('.jsonl')) return 2000
  try {
    const p = path.resolve(folder, name)
    if (
      !inside(folder, p) ||
      !fs.lstatSync(p).isFile() ||
      !inside(fs.realpathSync.native(folder), fs.realpathSync.native(p))
    )
      return 3000
    const fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    try {
      const size = fs.fstatSync(fd).size
      const buf = Buffer.alloc(Math.min(size, 65536))
      const n = fs.readSync(fd, buf, 0, buf.length, size - buf.length)
      const tail = buf.subarray(0, n).toString()
      const start = tail.lastIndexOf('"task_started"')
      const end = Math.max(tail.lastIndexOf('"task_complete"'), tail.lastIndexOf('"turn_aborted"'))
      return end > start ? 1800 : 30000
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return 3000
  }
}
function connect() {
  clearTimeout(timer)
  due = 0
  for (const w of watchers.splice(0)) w.close()
  if (closed || nested) return
  const configDir = fs.existsSync(local) ? local : home
  watch(configDir, false, (name) => {
    if (name === path.basename(profile) || name === path.basename(local)) setImmediate(connect)
  })
  if (!fs.existsSync(profile)) return
  let cfg
  try {
    cfg = settings()
  } catch {
    note('bad-configuration')
    return
  }
  if (!cfg.auto) return
  for (const folder of ['sessions', 'archived_sessions'])
    watch(path.join(home, folder), true, (name) => {
      if (!name || name.endsWith('.jsonl') || name.endsWith('.jsonl.zst')) {
        retries = 0
        schedule(updateDelay(path.join(home, folder), name))
      }
    })
  if (cfg.organize)
    watch(home, false, (name) => {
      if (name === 'session_index.jsonl') schedule(2500)
    })
  watch(cfg.shared, false, (name) => {
    if (name === indexName) schedule()
  })
  schedule(350)
}
const send = (msg) => {
  if (!closed) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
}
const reply = (id, result) => send({ id, result })
const error = (id, code, message) => send({ id, error: { code, message } })
async function handle(line) {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return error(null, -32700, 'Invalid JSON')
  }
  const { id, method, params } = msg
  if (method === 'notifications/initialized') {
    if (!started) {
      started = true
      connect()
    }
    return
  }
  if (id == null) return
  if (method === 'initialize') {
    const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
    return reply(id, {
      protocolVersion: supported.includes(params?.protocolVersion)
        ? params.protocolVersion
        : supported[0],
      capabilities: panelModule ? { tools: {}, resources: {} } : { tools: {} },
      serverInfo: { name: 'dualboot-sync', version },
    })
  }
  if (method === 'ping') return reply(id, {})
  if (method === 'tools/list')
    return reply(id, { tools: panelModule ? [...methods, panelModule.panelTool()] : methods })
  if (method === 'resources/list')
    return reply(id, { resources: panelModule ? [panelModule.panelResource] : [] })
  if (method === 'resources/templates/list') return reply(id, { resourceTemplates: [] })
  if (method === 'resources/read') {
    if (!panelModule) return error(id, -32603, 'Dashboard unavailable. Use sync_status.')
    if (params?.uri !== panelModule.panelResource.uri) return error(id, -32002, 'Unknown resource')
    try {
      return reply(id, { contents: [panelModule.readPanel()] })
    } catch {
      return error(id, -32603, 'Dashboard unavailable. Use sync_status or reinstall this plugin.')
    }
  }
  if (method !== 'tools/call') return error(id, -32601, 'Unknown method')
  const args = params?.arguments === undefined ? {} : params.arguments
  const panel = !!panelModule && params?.name === 'sync_panel'
  const search = params?.name === 'sync_search'
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    (!panel && !methods.some((t) => t.name === params?.name)) ||
    (search
      ? Object.keys(args).length !== 1 ||
        typeof args.query !== 'string' ||
        !args.query.trim() ||
        args.query.length > 100
      : Object.keys(args).length)
  )
    return error(id, -32602, 'Unknown tool or arguments')
  try {
    if (panel) {
      const data = panelModule.panelStatus()
      return reply(id, {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        structuredContent: data,
      })
    }
    let value
    if (search) value = (await findSessions(args.query.trim())).slice(0, 20)
    else if (params.name === 'sync_status')
      value = { ...status(), automaticEvent: readJSON(eventPath, null) }
    else if (params.name === 'sync_preview') value = await execute({ preview: true })
    else if (params.name === 'sync_now') value = await execute({ preview: false })
    else return error(id, -32602, 'Unknown tool')
    return reply(id, { content: [{ type: 'text', text: JSON.stringify(value, brief) }] })
  } catch (e) {
    return reply(id, { isError: true, content: [{ type: 'text', text: safeReason(e) }] })
  }
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => handle(line).catch(() => error(null, -32603, 'Local plugin error')))
rl.on('close', () => {
  closed = true
  clearTimeout(timer)
  for (const w of watchers) w.close()
})
