#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { check, saveJSON, problem, version } from './common.mjs'
import { setup, install, mapping, updateOptions, fallback, excludedRoot } from './setup.mjs'
import { extract } from './preserve.mjs'
import { writeView } from './view.mjs'
import {
  archivedCopies,
  restoreCopy,
  findSessions,
  libraryVault,
  audit,
  status,
  run,
  settings,
  profile,
  labelSession,
  brief,
} from './sync.mjs'
import { indexName } from './vault.mjs'
import { withCodex } from './codex.mjs'

const help =
  `Codex DualBoot Sync  ` +
  version +
  `
  setup --shared <absolute directory> [--join] [--map "E:\\=/Volumes/DataE"] [--manual] [--no-install] [--unified] [--organize]
  install      Install the local Codex plugin without pairing
  pair-code    Display the private pairing code in your local terminal
  preview      Compare histories without transferring data
  sync         Publish and receive verified histories
  publish-local   Export locally to the private vault only
  status       Show the last report
  panel        Open a local dashboard in the default browser (no Codex UI required)
  view         Generate a private, local HTML index without conversation bodies
  library [--search TEXT]    List local branch IDs and recovery entries
  label --id BRANCH --label TEXT  Set a searchable alias without renaming a chat
  extract --id ID --out FILE   Write an unencrypted local recovery file (never overwrite)
  audit [--index]    Authenticate every branch. --index also updates encrypted fingerprints
  map --map <windows=macOS>   Add or change a directory mapping
  map --fallback <from=local> | --exclude ROOT     Add a missing-path rule or skip a drive
  organize-on | organize-off   Enable or disable reversible desktop organization
  duplicates                    Show local records of duplicate archives
  restore-duplicate --id THREAD  Recover a copy and protect it from re-archiving
  pause | resume             Pause or resume plugin-initiated sync
  --brief      Omit per-thread transfer details from the report
  --version

Use one shared directory. By default both systems require the same ChatGPT account.
--unified is for one person's own CC Switch profiles. Use it at both ends.
It includes ALL readable local profile histories and archives. Only use on personal computers.
The profile active at setup receives imports. Other profiles can contribute locally.
--organize opts in to syncing titles, registering existing project folders and
archiving verified redundant copies. Use preview to inspect counts first.
The second terminal prompts for the pairing code. Never send it in chat.
`
async function secret() {
  check(
    process.stdin.isTTY && process.stdout.isTTY,
    'private-terminal-required',
    'Run setup in a private interactive terminal.',
  )
  process.stdout.write('Private pairing code / 配对码（输入隐藏） > ')
  const muted = new Writable({
    write(_data, _enc, cb) {
      cb()
    },
  })
  const rl = readline.createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
    historySize: 0,
  })
  try {
    return (await rl.question('')).trim()
  } finally {
    rl.close()
    process.stdout.write('\n')
  }
}
const progress = (msg) => {
  if (process.stderr.isTTY) console.error(msg)
}
async function cli() {
  const { values: v, positionals: p } = parseArgs({
    allowPositionals: true,
    options: {
      label: { type: 'string' },
      brief: { type: 'boolean' },
      id: { type: 'string' },
      out: { type: 'string' },
      search: { type: 'string' },
      shared: { type: 'string' },
      map: { type: 'string', multiple: true },
      fallback: { type: 'string', multiple: true },
      exclude: { type: 'string', multiple: true },
      organize: { type: 'boolean' },
      index: { type: 'boolean' },
      manual: { type: 'boolean' },
      unified: { type: 'boolean' },
      'no-install': { type: 'boolean' },
      join: { type: 'boolean' },
      version: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (v.version) return console.log(version)
  if (v.help || !p.length) return console.log(help)
  check(p.length === 1, 'unexpected-arguments')
  const cmd = p[0]
  const options = {
    maps: (v.map || []).map(mapping),
    fallbacks: (v.fallback || []).map(fallback),
    excluded: (v.exclude || []).map(excludedRoot),
  }
  if (cmd === 'install') return install()
  if (cmd === 'duplicates') return archivedCopies()
  if (cmd === 'restore-duplicate') return restoreCopy(v.id)
  if (cmd === 'organize-on' || cmd === 'organize-off')
    return updateOptions({ organize: cmd === 'organize-on' })
  if (cmd === 'map') {
    check(v.map?.length || v.fallback?.length || v.exclude?.length, 'map-required')
    return updateOptions(options)
  }
  if (cmd === 'status') return status()
  if (cmd === 'panel') return (await import('./standalone.mjs')).openPanel()
  if (cmd === 'publish-local') return run({ publishOnly: true, progress })
  if (cmd === 'audit') return audit({ index: v.index })
  if (cmd === 'library') return findSessions(v.search)
  if (cmd === 'view') return writeView(await findSessions(''))
  if (cmd === 'label') return labelSession(v.id, v.label)
  if (cmd === 'extract') {
    check(v.id && v.out, 'id-and-output-required')
    return extract(await libraryVault(), v.id, v.out)
  }
  if (cmd === 'preview' || cmd === 'sync') return run({ preview: cmd === 'preview', progress })
  if (cmd === 'setup') {
    check(
      v.shared && path.isAbsolute(v.shared),
      'shared-required',
      'Use --shared with an absolute directory.',
    )
    const join = fs.existsSync(path.join(v.shared, indexName))
    check(!v.join || join, 'vault-offline', 'The paired vault is missing. Check the disk mount.')
    const key = join && !fs.existsSync(profile) ? await secret() : undefined
    const result = await setup({
      shared: v.shared,
      key,
      ...options,
      organize: v.organize,
      auto: !v.manual,
      unified: !!v.unified,
    })
    if (!v['no-install']) Object.assign(result, install())
    if (result.createdVault)
      result.next =
        'Run pair-code privately. On the other OS use setup --join ' +
        (result.unified ? '--unified ' : '') +
        (result.organize ? '--organize ' : '') +
        '--shared <directory>.'
    if (result.automatic && !v['no-install']) result.initial = await run({ progress })
    return result
  }
  if (cmd === 'pair-code') {
    check(process.stdin.isTTY && process.stdout.isTTY, 'private-terminal-required')
    const c = settings()
    check(c.unified || (await withCodex((s) => s.owner())) === c.owner, 'account-changed')
    console.log('Private pairing code. Keep it out of chat, logs and shared files.\n' + c.key)
    return
  }
  if (cmd === 'pause' || cmd === 'resume') {
    const c = settings()
    c.auto = cmd === 'resume'
    saveJSON(profile, c)
    return { automatic: c.auto, mappings: c.maps }
  }
  throw problem('bad-command', help)
}
try {
  const out = await cli()
  if (out) console.log(JSON.stringify(out, process.argv.includes('--brief') ? brief : null, 2))
} catch (e) {
  console.error(
    e.reason || e.code || 'error',
    e.reason
      ? e.message
      : 'Run with --help for usage. No secrets are required on the command line.',
  )
  process.exitCode = 1
}
