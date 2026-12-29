import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { version } from '../plugins/codex-dualboot-sync/src/common.mjs'
import { pluginName } from '../plugins/codex-dualboot-sync/src/codex.mjs'

const repo = fileURLToPath(new URL('../', import.meta.url))
const code = 'codex-dualboot-sync'
const plugin = path.join(repo, 'plugins', code)
const read = (s, base = plugin) => fs.readFileSync(path.join(base, s), 'utf8')
const json = (s, base = plugin) => JSON.parse(read(s, base))
const pkg = json('package.json'),
  standard = json('plugin.json'),
  custom = json('.codex-plugin/plugin.json')
const marketplace = json('.agents/plugins/marketplace.json', repo)
assert.equal(marketplace.name, 'dualboot-tools')
assert.equal(marketplace.plugins.length, 1)
assert.equal(marketplace.plugins[0].name, code)
assert.equal(marketplace.plugins[0].source.path, './plugins/' + code)
assert.equal(pluginName, code + '@' + marketplace.name)
assert.equal(pkg.name, '@baixiangguo/' + code)
assert.equal(pkg.version, version)
assert.equal(pkg.bin[code], 'src/cli.mjs')
assert.equal(pkg.dependencies, undefined)
assert.equal(pkg.scripts, undefined)
assert.equal(read('README.md'), read('README.md', repo))
assert.equal(read('LICENSE'), read('LICENSE', repo))
for (const p of [standard, custom]) {
  assert.equal(p.name, code)
  for (const field of ['version', 'description', 'author', 'license', 'homepage'])
    assert.deepEqual(p[field], pkg[field])
}
assert.deepEqual(standard.extensions['com.openai'].interface, custom.interface)
for (const field of ['logo', 'composerIcon']) {
  const svg = read(custom.interface[field])
  assert.match(svg, /<svg[^>]*width="192" height="192"/)
  assert.doesNotMatch(svg, /<script|<image|<foreignObject|href=|\son\w+=/i)
}
assert.equal(custom.skills, './skills/')
assert.equal(custom.mcpServers, './.mcp.json')
for (const manifest of ['mcp.json', '.mcp.json']) {
  const { mcpServers } = json(manifest)
  assert.deepEqual(Object.keys(mcpServers), ['dualboot-sync'])
  const s = mcpServers['dualboot-sync']
  assert.equal(s.command, 'node')
  assert.equal(s.cwd, '$' + '{PLUGIN_ROOT}')
  assert.deepEqual(s.args, [s.cwd + '/src/mcp.mjs'])
}
assert.match(
  read('skills/session-sync/SKILL.md'),
  /^---\r?\nname: session-sync\r?\ndescription: .+\r?\n---/,
)
assert.ok(read('src/cli.mjs').startsWith('#!/usr/bin/env node\n'))
assert.ok(read('README.md').includes(pkg.name + '@' + version))
const expected = [
  '.codex-plugin/plugin.json',
  '.mcp.json',
  'LICENSE',
  'README.md',
  'assets/logo.svg',
  'mcp.json',
  'package.json',
  'plugin.json',
  'skills/session-sync/SKILL.md',
  'src/launch-macos.sh',
  'src/panel.html',
  'src/panel.mjs',
  'src/standalone.mjs',
  ...'cli codex common display duplicates equivalents history library mcp plan preserve setup sync transfer vault view'
    .split(' ')
    .map((n) => 'src/' + n + '.mjs'),
].sort()
const found = []
function walk(folder) {
  for (const f of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, f.name)
    assert(!f.isSymbolicLink(), f.name)
    if (f.isDirectory()) walk(full)
    else {
      const rel = path.relative(plugin, full).replaceAll('\\', '/')
      assert(f.isFile() && fs.statSync(full).size < 300000, rel)
      const s = read(rel)
      assert.doesNotMatch(
        s,
        /(?:github_pat_|gh[pousr]_|npm_)[A-Za-z0-9_]{25,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[A-Za-z0-9_]{25,}/,
        rel,
      )
      assert(!s.includes('\0'), rel)
      assert(
        pkg.files.some((r) => r === rel || rel.startsWith(r + '/')) || rel === 'package.json',
        rel,
      )
      if (rel.endsWith('.mjs'))
        for (const [, spec] of s.matchAll(/from\s+['"]([^'"]+)['"]/g))
          assert(spec.startsWith('node:') || spec.startsWith('./'), spec)
      found.push(rel)
    }
  }
}
walk(plugin)
assert.deepEqual(found.sort(), expected)
console.log(
  'PASS',
  pluginName,
  version,
  found.length,
  'allowlisted package files, manifests, tools, icon and skill',
)
