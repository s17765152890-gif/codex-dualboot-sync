import fs from 'node:fs'
import path from 'node:path'
import { local, platform, version, readJSON } from './common.mjs'
import { status } from './sync.mjs'

const title = 'Codex 双系统会话同步'
const uri = 'ui://dualboot-sync/panel-v' + version
const mimeType = 'text/html;profile=mcp-app'

// Read static assets on demand so a missing panel never disables the original tools.
export function panelTool() {
  const tool = {
    name: 'sync_panel',
    title,
    description:
      'Open the local DualBoot Sync dashboard. Read-only until the user selects an action.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      title,
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
      idempotentHint: true,
    },
    _meta: {
      ui: { resourceUri: uri, visibility: ['app', 'model'] },
      'openai/ui': { entrypoints: [{ type: 'global' }] },
    },
  }
  try {
    const icon = fs.readFileSync(new URL('../assets/logo.svg', import.meta.url), 'base64')
    tool.icons = [
      { src: 'data:image/svg+xml;base64,' + icon, mimeType: 'image/svg+xml', sizes: ['any'] },
    ]
  } catch {}
  return tool
}
export const panelResource = { uri, mimeType, name: 'dualboot-sync-panel', title }
export function panelHTML(standalone = false) {
  return fs
    .readFileSync(new URL('./panel.html', import.meta.url), 'utf8')
    .replace('@@VERSION@@', version)
    .replace('@@MODE@@', standalone ? 'local' : 'mcp')
}
export function readPanel() {
  return {
    ...panelResource,
    text: panelHTML(),
    _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } },
  }
}

// Never forward the profile, vault paths, thread IDs or arbitrary report properties.
export function summary(report) {
  if (!report) return null
  const result = {
    preview: !!report.preview,
    inProgress: !!report.inProgress,
    publishOnly: !!report.publishOnly,
    skipped: {},
    at: timestamp(report.at),
    finished: timestamp(report.finished),
  }
  for (const key of [
    'published',
    'received',
    'extended',
    'newBranches',
    'uniqueBranches',
    'families',
    'titlesUpdated',
    'projectsCreated',
    'projectsLinked',
    'duplicateCandidates',
    'duplicatesArchived',
    'unmapped',
    'unchanged',
  ]) {
    if (Number.isSafeInteger(report[key]) && report[key] >= 0) result[key] = report[key]
  }
  for (const [key, count] of Object.entries(report.skipped || {})) {
    if (/^[a-z][a-z0-9-]{0,55}$/.test(key) && Number.isSafeInteger(count) && count > 0)
      result.skipped[key] = count
  }
  return result
}
function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null
}
export function panelStatus() {
  const state = status()
  let event
  try {
    event = readJSON(path.join(local, 'events.json'), null)
  } catch {}
  return {
    version,
    platform,
    configured: state.configured,
    online: !!state.online,
    automatic: !!state.automatic,
    unified: !!state.unified,
    organize: !!state.organize,
    last: summary(state.last),
    automaticEvent:
      event && /^[a-z][a-z0-9-]{0,55}$/.test(event.code)
        ? { at: timestamp(event.at), code: event.code }
        : null,
  }
}
