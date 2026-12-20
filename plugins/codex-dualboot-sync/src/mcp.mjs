import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { home, local, version, problem, saveJSON, readJSON } from './common.mjs'
import { indexName } from './vault.mjs'
import { findSessions, run, settings, status, safeReason, profile, brief } from './sync.mjs'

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
  clearTimeout(timer)
  timer = setTimeout(async () => {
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
function connect() {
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
        schedule()
      }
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
      capabilities: { tools: {} },
      serverInfo: { name: 'dualboot-sync', version },
    })
  }
  if (method === 'ping') return reply(id, {})
  if (method === 'tools/list') return reply(id, { tools: methods })
  if (method !== 'tools/call') return error(id, -32601, 'Unknown method')
  const args = params?.arguments || {}
  const search = params?.name === 'sync_search'
  if (
    !methods.some((t) => t.name === params?.name) ||
    (search
      ? Object.keys(args).length !== 1 ||
        typeof args.query !== 'string' ||
        !args.query.trim() ||
        args.query.length > 100
      : Object.keys(args).length)
  )
    return error(id, -32602, 'Unknown tool or arguments')
  try {
    const value = search
      ? (await findSessions(args.query.trim())).slice(0, 20)
      : params.name === 'sync_status'
        ? { ...status(), automaticEvent: readJSON(eventPath, null) }
        : await execute({ preview: params.name === 'sync_preview' })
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
