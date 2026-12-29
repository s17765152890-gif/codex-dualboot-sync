import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { ownerOf, uuid7, dir } from '../plugins/codex-dualboot-sync/src/common.mjs'

export function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'codex-dualboot-'))
}
const identity = { creator_user_id: 'sample-user', creator_account_id: 'sample-account' }
export const owner = ownerOf(identity)
export const date = '2026-11-01T02:03:04.000Z'
function row(type, payload) {
  return JSON.stringify({ timestamp: date, ordinal: 0, type, payload }) + '\n'
}
export function numbered(data, offset = 0) {
  return data
    .trimEnd()
    .split('\n')
    .map((l) => JSON.stringify({ ...JSON.parse(l), ordinal: offset++ }) + '\n')
    .join('')
}
export function extend(file, body) {
  const n = fs.readFileSync(file, 'utf8').trimEnd().split('\n').length
  fs.appendFileSync(file, numbered(body, n))
}
export function header(id, extra = {}) {
  return row('session_meta', {
    ...identity,
    account_scoped: true,
    id,
    session_id: id,
    timestamp: date,
    cwd: '/Volumes/DataE/projects/demo',
    runtime_workspace_roots: ['/Volumes/DataE/projects/demo'],
    cli_version: '0.179.0',
    originator: 'Codex Desktop',
    model_provider: 'openai',
    history_mode: 'paginated',
    source: 'vscode',
    ...extra,
  })
}
export function turn(id, text = 'hello', turnId = uuid7(), finish = true) {
  const msg = (type, extra = {}) => row('event_msg', { type, turn_id: turnId, ...extra })
  let data = msg('task_started', { root_turn_id: turnId, started_at: 1793498584 })
  for (const [role, body] of [
    ['user', text],
    ['assistant', 'Reply ' + text],
  ]) {
    const user = role === 'user'
    data += row('response_item', {
      type: 'message',
      role,
      content: [{ type: user ? 'input_text' : 'output_text', text: body }],
    })
    const item = user
      ? {
          type: 'UserMessage',
          id: randomUUID(),
          content: [{ type: 'text', text: body, text_elements: [] }],
        }
      : {
          type: 'AgentMessage',
          id: randomUUID(),
          content: [{ type: 'Text', text: body }],
          phase: 'final_answer',
        }
    data += msg('item_completed', {
      thread_id: id,
      item,
      started_at_ms: 1793498584000,
      completed_at_ms: 1793498584500,
    })
  }
  if (finish)
    data += msg('task_complete', {
      root_turn_id: turnId,
      last_agent_message: 'Reply ' + text,
      started_at: 1793498584,
      completed_at: 1793498585,
      duration_ms: 1000,
    })
  return data
}
export function session(root, id, body, meta) {
  const file = path.join(
    dir(path.join(root, 'sessions', '2026', '11', '01')),
    'rollout-2026-11-01T02-03-04-' + id + '.jsonl',
  )
  fs.writeFileSync(file, numbered(header(id, meta) + body))
  return file
}

// A synthetic one-pixel PNG with a foreign absolute path.
export function imageTurn(id, text) {
  const turnId = uuid7()
  const events = turn(id, text, turnId).trimEnd().split('\n')
  const image = {
    type: 'ImageGeneration',
    kind: 'image_gen.generation',
    id: 'exec-' + uuid7(),
    status: 'completed',
    savedPath:
      process.platform === 'win32'
        ? '/example folder/images/pixel.png'
        : 'C:\\Example Folder\\images\\pixel.png',
    result:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  }
  const event = JSON.parse(events.at(-2))
  event.payload.item = image
  events.splice(-1, 0, JSON.stringify(event))
  return events.join('\n') + '\n'
}
