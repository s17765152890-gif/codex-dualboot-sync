#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { check, saveJSON, problem, version } from './common.mjs'
import { setup, install, mapping } from './setup.mjs'
import { extract } from './preserve.mjs'
import {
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
  setup --shared <absolute directory> [--join] [--map "E:\\=/Volumes/DataE"] [--manual] [--no-install] [--unified]
  install      Install the local Codex plugin without pairing
  pair-code    Display the private pairing code in your local terminal
  preview      Compare histories without transferring data
  sync         Publish and receive verified histories
  publish-local   Export locally to the private vault only
  status       Show the last report
  library [--search TEXT]    List local branch IDs and recovery entries
  label --id BRANCH --label TEXT  Set a searchable alias without renaming a chat
  extract --id ID --out FILE   Write an unencrypted local recovery file (never overwrite)
  audit        Authenticate and read back every current branch
  map --map <windows=macOS>   Add or change a directory mapping
  pause | resume             Pause or resume plugin-initiated sync
  --brief      Omit per-thread transfer details from the report
  --version

Use one shared directory. By default both systems require the same ChatGPT account.
--unified is for one person's own CC Switch profiles. Use it at both ends.
It includes ALL readable local profile histories and archives. Only use on personal computers.
The profile active at setup receives imports. Other profiles can contribute locally.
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
  if (cmd === 'install') return install()
  if (cmd === 'status') return status()
  if (cmd === 'publish-local') return run({ publishOnly: true, progress })
  if (cmd === 'audit') return audit()
  if (cmd === 'library') return findSessions(v.search)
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
      maps: (v.map || []).map(mapping),
      auto: !v.manual,
      unified: !!v.unified,
    })
    if (!v['no-install']) Object.assign(result, install())
    if (result.createdVault)
      result.next =
        'Run pair-code privately. On the other OS use setup --join ' +
        (result.unified ? '--unified ' : '') +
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
  if (cmd === 'pause' || cmd === 'resume' || cmd === 'map') {
    const c = settings()
    if (cmd === 'map') {
      check(v.map?.length, 'map-required')
      for (const s of v.map) {
        const m = mapping(s)
        c.maps = [m, ...c.maps.filter(([w, p]) => w !== m[0] && p !== m[1])]
      }
    } else c.auto = cmd === 'resume'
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
