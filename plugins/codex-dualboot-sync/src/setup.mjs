import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import {
  dir,
  local,
  check,
  inside,
  home,
  saveJSON,
  readJSON,
  acquire,
  safePath,
  normalize,
} from './common.mjs'
import { Vault, keygen, indexName } from './vault.mjs'
import { findCodex, pluginName, withCodex } from './codex.mjs'
import { scopeOf } from './library.mjs'
import { profile, settings } from './sync.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
// Agent Plugins requires a bare executable name or a relative path inside the package.
export function localServer(server, platform = process.platform) {
  const env = { CODEX_HOME: home }
  if (platform === 'darwin') {
    return {
      ...server,
      command: 'sh',
      args: ['${PLUGIN_ROOT}/src/launch-macos.sh'],
      env: { ...env, DUALBOOT_NODE: process.execPath },
    }
  }
  return { ...server, command: 'node', env }
}
export function install() {
  const pkg = readJSON(path.join(source, 'package.json'))
  const marketplace = dir(path.join(local, 'marketplace'))
  const name = 'codex-dualboot-sync'
  const target = dir(path.join(marketplace, 'plugins', name + '-' + pkg.version))
  for (const rel of [...pkg.files, 'package.json']) {
    const p = path.join(source, rel)
    check(inside(source, p) && !fs.lstatSync(p).isSymbolicLink(), 'invalid-package')
    if (fs.realpathSync.native(source) === fs.realpathSync.native(target)) break
    fs.cpSync(p, path.join(target, rel), { recursive: true })
  }
  // Desktop apps do not always inherit the shell PATH (notably Homebrew on macOS).
  if (fs.realpathSync.native(source) !== fs.realpathSync.native(target)) {
    for (const name of ['mcp.json', '.mcp.json']) {
      const p = path.join(target, name),
        cfg = readJSON(p)
      cfg.mcpServers['dualboot-sync'] = localServer(cfg.mcpServers['dualboot-sync'])
      saveJSON(p, cfg)
    }
  }
  const catalog = dir(path.join(marketplace, '.agents', 'plugins'))
  saveJSON(path.join(catalog, 'marketplace.json'), {
    name: 'dualboot-tools',
    interface: { displayName: 'DualBoot Tools' },
    plugins: [
      {
        name,
        source: { source: 'local', path: './plugins/' + name + '-' + pkg.version },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Developer Tools',
      },
    ],
  })
  const exe = findCodex()
  for (const args of [
    ['marketplace', 'add', marketplace],
    ['add', pluginName],
  ]) {
    const r = spawnSync(exe, ['plugin', ...args, '--json'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120000,
    })
    check(
      r.status === 0,
      'plugin-install-failed',
      (r.stderr || 'Check your Codex CLI version').slice(-650),
    )
    const info = JSON.parse(r.stdout)
    check(info.marketplaceName === 'dualboot-tools', 'wrong-marketplace')
    if (args[0] === 'add')
      check(info.pluginId === pluginName && info.version === pkg.version, 'wrong-plugin-version')
  }
  return { installed: pluginName, version: pkg.version }
}
export function mapping(value) {
  const cut = value.indexOf('=')
  const win = value.slice(0, cut),
    mac = value.slice(cut + 1)
  check(
    cut > 0 &&
      /^[a-z]:[\\/]/i.test(win) &&
      mac.startsWith('/') &&
      safePath(mac, false) &&
      safePath(win, true) &&
      !mac.startsWith('//') &&
      !/[\\/]\.\.([\\/]|$)/.test(value),
    'bad-path-map',
    'Use --map "D:\\Work=/Volumes/DataD/Work"',
  )
  return [win, mac]
}
export function excludedRoot(value) {
  check(
    typeof value === 'string' &&
      (/^[a-z]:[\\/]/i.test(value) || value.startsWith('/')) &&
      safePath(value, /^[a-z]:/i.test(value)),
    'invalid-root-path',
  )
  return value
}
export function fallback(value) {
  const cut = value.indexOf('=')
  check(cut > 0, 'invalid-fallback', 'Use --fallback "source=local-alternative"')
  return [excludedRoot(value.slice(0, cut)), excludedRoot(value.slice(cut + 1))]
}
function amend(cfg, { maps = [], fallbacks = [], excluded = [], organize }) {
  for (const m of [...maps].reverse()) {
    cfg.maps = [
      m,
      ...(cfg.maps || []).filter(
        ([w, p]) =>
          normalize(w).toLowerCase() !== normalize(m[0]).toLowerCase() &&
          normalize(p) !== normalize(m[1]),
      ),
    ]
  }
  cfg.fallbacks = [
    ...new Map(
      [...(cfg.fallbacks || []), ...fallbacks].map((pair) => [JSON.stringify(pair), pair]),
    ).values(),
  ]
  cfg.excluded = [...new Set([...(cfg.excluded || []), ...excluded])]
  if (organize !== undefined) cfg.organize = !!organize
  return cfg
}
export function updateOptions(changes) {
  const c = amend(settings(), changes)
  saveJSON(profile, c)
  return {
    automatic: c.auto,
    organize: !!c.organize,
    mappings: c.maps,
    fallbacks: c.fallbacks,
    excluded: c.excluded,
  }
}
export async function setup({
  shared,
  key,
  maps = [],
  auto = true,
  unified = false,
  organize,
  fallbacks = [],
  excluded = [],
}) {
  check(
    shared && path.isAbsolute(shared),
    'shared-required',
    'Use --shared with the absolute path of a dedicated shared directory.',
  )
  const root = path.resolve(shared)
  check(
    root !== path.parse(root).root && !inside(home, root) && !inside(root, home) && home !== root,
    'unsafe-vault-location',
  )
  check(
    fs.existsSync(path.dirname(root)),
    'missing-shared-parent',
    'Mount the shared volume before setup.',
  )
  dir(local)
  const owner = await withCodex((s) => s.owner())
  if (fs.existsSync(profile)) {
    const cfg = settings()
    check(
      cfg.shared === root && (cfg.unified || cfg.owner === owner) && !!cfg.unified === unified,
      'different-pair',
      'Existing configuration belongs to a different path or account. It has been preserved.',
    )
    new Vault(root, cfg.key, scopeOf(cfg, owner)).load()
    if (maps.length || fallbacks.length || excluded.length || organize !== undefined)
      saveJSON(profile, amend(cfg, { maps, fallbacks, excluded, organize }))
    return {
      paired: true,
      existing: true,
      automatic: cfg.auto,
      unified: !!cfg.unified,
      organize: !!cfg.organize,
    }
  }
  const joining = fs.existsSync(path.join(root, indexName))
  check(
    !joining || key,
    'pairing-key-required',
    'Run pair-code on the first device and enter the result in this terminal.',
  )
  check(joining || !key, 'vault-offline', 'No existing vault here. Check the mounted disk path.')
  dir(root)
  check(
    !inside(fs.realpathSync.native(home), fs.realpathSync.native(root)),
    'unsafe-vault-location',
  )
  const release = acquire(root)
  try {
    check(!fs.existsSync(profile), 'already-configured')
    const cfg = amend(
      { schema: 1, owner, key: key || keygen(), shared: root, maps: [], auto, unified },
      { maps, fallbacks, excluded, organize: !!organize },
    )
    const v = new Vault(root, cfg.key, scopeOf(cfg, owner))
    if (joining) v.load()
    else {
      check(
        fs.readdirSync(root).every((n) => ['.sync-lock', '.DS_Store', 'desktop.ini'].includes(n)),
        'directory-not-empty',
        'Select an empty dedicated directory.',
      )
      v.create()
    }
    saveJSON(profile, cfg)
    return {
      paired: true,
      existing: false,
      createdVault: !joining,
      automatic: auto,
      unified,
      organize: !!organize,
    }
  } finally {
    release()
  }
}
