import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, randomBytes, createHash } from 'node:crypto'

// A direct Git marketplace installation can run under a filtered environment.
// Resolve the cache's own profile instead of silently falling back to another Codex home.
export function resolveHome(explicit, pluginRoot, defaultHome) {
  if (explicit) return path.resolve(explicit)
  const base = path.resolve(pluginRoot, '../../../../..')
  const relative = path.relative(base, pluginRoot).split(path.sep)
  if (
    relative.length === 5 &&
    relative[0] === 'plugins' &&
    relative[1] === 'cache' &&
    relative[2] === 'dualboot-tools' &&
    relative[3] === 'codex-dualboot-sync' &&
    relative[4]
  ) {
    return base
  }
  return defaultHome
}
export const home = resolveHome(
  process.env.CODEX_HOME,
  fileURLToPath(new URL('../', import.meta.url)),
  path.join(os.homedir(), '.codex'),
)
export const local = path.join(home, 'dualboot-sync')
export const version = '0.1.1'
export const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const platform = process.platform === 'win32' ? 'windows' : 'macos'
export const hash = (x) => createHash('sha256').update(x).digest('hex')
export const problem = (code, detail = code) => Object.assign(new Error(detail), { reason: code })
export function check(condition, code, detail) {
  if (!condition) throw problem(code, detail)
}
export function uuid7() {
  const b = randomBytes(16)
  b.writeUIntBE(Date.now(), 0, 6)
  b[6] = (b[6] & 15) | 112
  b[8] = (b[8] & 63) | 128
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.*)$/, '$1-$2-$3-$4-$5')
}
export function dir(p) {
  fs.mkdirSync(p, { recursive: true, mode: 0o700 })
  check(fs.lstatSync(p).isDirectory(), 'unsafe-directory')
  return p
}
export function inside(root, file) {
  const rel = path.relative(root, file)
  return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}
export function fileOK(p) {
  const st = fs.lstatSync(p)
  check(st.isFile(), 'unsafe-file')
  return st
}
export function readJSON(p, fallback) {
  if (!fs.existsSync(p) && fallback !== undefined) return fallback
  fileOK(p)
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}
export function atomic(p, data) {
  const tmp = path.join(path.dirname(p), '.' + randomUUID() + '.part')
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try {
      fs.writeFileSync(fd, data)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, p)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
export function saveJSON(p, x) {
  atomic(p, JSON.stringify(x) + '\n')
}
export function acquire(root) {
  const p = path.join(root, '.sync-lock')
  const owner = {
    pid: process.pid,
    host: hash(os.hostname() + '|' + process.platform),
    token: randomUUID(),
    time: Date.now(),
  }
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(p, JSON.stringify(owner), { flag: 'wx', mode: 0o600 })
      return () => {
        if (readJSON(p, {}).token === owner.token) fs.unlinkSync(p)
      }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      let dead = false
      try {
        const old = readJSON(p)
        if (old.host === owner.host && Number.isInteger(old.pid)) {
          try {
            process.kill(old.pid, 0)
          } catch (e) {
            dead = e.code === 'ESRCH'
          }
        }
      } catch {}
      if (!dead)
        throw problem('busy', 'Sync is locked. Check whether another Codex process is syncing.')
      fs.renameSync(p, p + '.stale-' + randomUUID())
    }
  }
  throw problem('busy')
}
const normalize = (p) => p.replaceAll('\\', '/').replace(/\/+$/, '')
export function translate(src, to, mappings = [], targetHome = os.homedir()) {
  const s = normalize(src)
  check(!s.includes('\0') && !s.split('/').some((v) => v === '..' || v === '.'), 'unsafe-path')
  const win = to === 'windows'
  const rules = mappings.map(([w, m]) =>
    win ? [normalize(m), normalize(w)] : [normalize(w), normalize(m)],
  )
  if (win) {
    const match = s.match(/^\/Volumes\/Data([a-z])(?=\/|$)/i)
    if (match) rules.push([match[0], match[1].toUpperCase() + ':'])
    const user = s.match(/^\/Users\/[^/]+(?=\/|$)/)
    if (user) rules.push([user[0], normalize(targetHome)])
  } else {
    const match = s.match(/^([A-Z]):(?=\/|$)/i)
    if (match) rules.push([match[0], '/Volumes/Data' + match[1].toUpperCase()])
    const user = s.match(/^C:\/Users\/[^/]+(?=\/|$)/i)
    if (user) rules.push([user[0], normalize(targetHome)])
  }
  for (const [from, dest] of rules.sort((a, b) => b[0].length - a[0].length)) {
    if (
      !from ||
      !(
        s.toLowerCase() === from.toLowerCase() ||
        s.toLowerCase().startsWith(from.toLowerCase() + '/')
      )
    )
      continue
    const value = dest + s.slice(from.length)
    if (win) {
      if (!/^[a-z]:($|\/)/i.test(value) || /[<>:"|?*]/.test(value.slice(2))) return null
      return value.replaceAll('/', '\\') + (value.length === 2 ? '\\' : '')
    }
    if (value.startsWith('/') && !value.startsWith('//')) return value
  }
  return null
}
export function destination(head, cfg) {
  const mapped = head.system === platform ? head.cwd : translate(head.cwd, platform, cfg.maps)
  if (
    mapped &&
    path.isAbsolute(mapped) &&
    fs.existsSync(mapped) &&
    fs.statSync(mapped).isDirectory()
  )
    return { cwd: mapped, fallback: false }
  return { cwd: path.join(local, 'unmapped', hash(head.cwd).slice(0, 16)), fallback: true }
}
export function forkTitle(title, slot) {
  const stripped = title.replace(/^(?:\(fork\d*\)\s*)+/i, '').trim() || 'Codex'
  return slot === 0 ? title : '(fork' + (slot === 1 ? '' : slot) + ') ' + stripped
}
export function ownerOf(meta) {
  const pair = [meta.creator_user_id, meta.creator_account_id]
  return pair.every((v) => typeof v === 'string' && v.length) ? hash(JSON.stringify(pair)) : null
}
