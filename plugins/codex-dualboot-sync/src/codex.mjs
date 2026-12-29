import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline'
import { spawn, spawnSync } from 'node:child_process'
import { check, problem, ownerOf, home, version } from './common.mjs'

export const pluginName = 'codex-dualboot-sync@dualboot-tools'
export function findCodex() {
  const win = process.platform === 'win32'
  const candidates = [process.env.CODEX_BIN, process.env.CODEX_CLI_PATH]
  for (const file of candidates) {
    if (
      file &&
      path.isAbsolute(file) &&
      /^codex(\.exe)?$/i.test(path.basename(file)) &&
      fs.statSync(file, { throwIfNoEntry: false })?.isFile()
    )
      return file
  }
  if (win) {
    const powershell = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const r = spawnSync(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    )
    if (r.stdout?.trim())
      candidates.push(path.join(r.stdout.trim(), 'app', 'resources', 'codex.exe'))
  } else {
    for (const base of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      for (const app of ['Codex', 'ChatGPT']) {
        const resources = path.join(base, app + '.app', 'Contents/Resources')
        candidates.push(
          path.join(resources, 'codex-cli/CodexCLI.app/Contents/MacOS/codex'),
          path.join(resources, 'codex'),
        )
      }
    }
  }
  for (const base of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(base)) continue
    candidates.push(path.join(base, win ? 'codex.exe' : 'codex'))
    if (win) {
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
      const vendor = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
      for (const mod of [
        'codex/node_modules/@openai/codex-win32-' + arch,
        'codex-win32-' + arch,
        'codex',
      ]) {
        for (const bin of ['bin', 'codex'])
          candidates.push(
            path.join(base, 'node_modules/@openai', mod, 'vendor', vendor, bin, 'codex.exe'),
          )
      }
    }
  }
  for (const file of candidates) {
    if (!file || !path.isAbsolute(file) || !/^codex(\.exe)?$/i.test(path.basename(file))) continue
    if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file
  }
  throw problem(
    'codex-missing',
    'Install Codex or set CODEX_BIN to the absolute path of the Codex CLI.',
  )
}
export class RPC {
  constructor(exe = findCodex(), codexHome = home) {
    this.seq = 0
    this.pending = new Map()
    this.proc = spawn(exe, ['-c', 'plugins."' + pluginName + '".enabled=false', 'app-server'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      cwd: os.homedir(),
      env: { ...process.env, CODEX_HOME: codexHome, CDS_CHILD: '1' },
    })
    const fail = () => {
      this.dead = true
      for (const p of this.pending.values()) p.reject(problem('codex-closed'))
      this.pending.clear()
    }
    this.proc.once('error', fail)
    this.proc.once('exit', fail)
    this.proc.stdin.on('error', fail)
    readline
      .createInterface({ input: this.proc.stdout, crlfDelay: Infinity })
      .on('line', (line) => {
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          return
        }
        if (msg.method) {
          if (msg.id != null)
            this.send({ id: msg.id, error: { code: -32601, message: 'No interactive requests' } })
          return
        }
        const pending = this.pending.get(msg.id)
        if (!pending) return
        this.pending.delete(msg.id)
        if (msg.error) {
          const busy = /active writer|writer lock|in progress|already loaded/i.test(
            msg.error.message,
          )
          pending.reject(
            problem(busy ? 'active-writer' : 'rpc-' + pending.method.replaceAll('/', '-')),
          )
        } else pending.resolve(msg.result)
      })
  }
  send(m) {
    this.proc.stdin.write(JSON.stringify(m) + '\n')
  }
  call(method, params = {}) {
    check(!this.dead, 'codex-closed')
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(problem('rpc-timeout'))
      }, 120000)
      this.pending.set(id, {
        method,
        resolve: (r) => {
          clearTimeout(timer)
          resolve(r)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      this.send({ id, method, params })
    })
  }
  async start() {
    await this.call('initialize', {
      clientInfo: { name: 'codex_dualboot_sync', title: 'DualBoot Sync', version },
      capabilities: { experimentalApi: true },
    })
    this.send({ method: 'initialized' })
    return this
  }
  async owner() {
    const u = await this.call('account/read', { refreshToken: false })
    this.identity = {
      creator_user_id: u.userId,
      creator_account_id: u.workspaceRouting?.chatgptAccountId,
    }
    const id = ownerOf(this.identity)
    check(
      id,
      'account-required',
      'Sign in to the same ChatGPT account and workspace in Codex. Account IDs are required.',
    )
    return id
  }
  async provider() {
    return (
      (await this.call('config/read', { includeLayers: false })).config.model_provider || 'openai'
    )
  }
  async projects() {
    const result = [],
      params = { limit: 100 }
    do {
      const page = await this.call('project/list', params)
      result.push(...page.data)
      check(!params.cursor || page.nextCursor !== params.cursor, 'stuck-pagination')
      params.cursor = page.nextCursor
    } while (params.cursor)
    return result
  }
  async indexed(archived = false, only = true, options = {}) {
    try {
      return await this.list(archived, only, { ...options, limit: 500, useStateDbOnly: true })
    } catch (e) {
      if (e.reason !== 'rpc-thread-list') throw e
      return this.list(archived, only, options)
    }
  }
  async list(archived = false, currentAccountOnly = true, options = {}) {
    const params = { archived, limit: 100, currentAccountOnly, modelProviders: [], ...options }
    const seen = new Set(),
      rows = []
    do {
      const page = await this.call('thread/list', params)
      for (const t of page.data)
        if (!seen.has(t.id)) {
          seen.add(t.id)
          rows.push({
            id: t.id,
            cwd: t.cwd,
            name: t.name,
            path: t.path,
            active: t.status?.type === 'active',
            forked: t.forkedFromId,
            projectId: t.projectId,
            source: t.source,
            section: t.section,
            archived,
            createdAt: t.createdAt,
            preview:
              !t.name || /^(?:\(fork\d*\)\s*)?Codex \d{4}-\d\d-\d\d$/i.test(t.name)
                ? t.preview?.slice(0, 240)
                : undefined,
          })
        }
      check(!params.cursor || params.cursor !== page.nextCursor, 'stuck-pagination')
      params.cursor = page.nextCursor
    } while (params.cursor)
    return rows
  }
  async resume(id, file, cwd) {
    const r = await this.call('thread/resume', {
      threadId: id,
      path: file,
      cwd,
      runtimeWorkspaceRoots: [cwd],
      excludeTurns: true,
    })
    check(
      r.thread.id === id &&
        r.thread.path &&
        fs.realpathSync.native(r.thread.path) === fs.realpathSync.native(file),
      'resume-mismatch',
    )
  }
  async expand(id, cwd, expectedPath) {
    const r = await this.call('thread/resume', { threadId: id, cwd, excludeTurns: true })
    check(
      r.thread.id === id &&
        r.thread.path &&
        fs.realpathSync.native(r.thread.path) === fs.realpathSync.native(expectedPath),
      'resume-mismatch',
    )
  }
  async verify(id, summary) {
    const params = { threadId: id, itemsView: 'full', sortDirection: 'asc', limit: 3 }
    let n = 0
    do {
      const page = await this.call('thread/turns/list', params)
      for (const t of page.data) {
        check(t.itemsView === 'full' && t.status !== 'inProgress', 'invalid-readback')
        const expected = summary[n++]
        check(expected && (!expected.id || expected.id === t.id), 'turn-mismatch')
        const texts = []
        for (const it of t.items) {
          if (it.type === 'userMessage') texts.push(['u', it.content.map((c) => c.text ?? '')])
          if (it.type === 'agentMessage') texts.push(['a', it.text])
        }
        check(JSON.stringify(texts) === JSON.stringify(expected.texts), 'message-mismatch')
        if (expected.items.length) {
          const required = (id) => !(expected.optional || []).includes(id)
          const left = expected.items.filter(required),
            right = t.items.map((i) => i.id).filter(required)
          if (expected.late) {
            left.sort()
            right.sort()
          }
          check(JSON.stringify(left) === JSON.stringify(right), 'item-mismatch')
        }
      }
      check(!params.cursor || params.cursor !== page.nextCursor, 'stuck-pagination')
      params.cursor = page.nextCursor
    } while (params.cursor)
    check(n === summary.length, 'turn-count-mismatch')
    return n
  }
  async close() {
    if (this.dead) return
    const done = new Promise((resolve) => this.proc.once('exit', resolve))
    this.proc.stdin.end()
    const timer = setTimeout(() => this.proc.kill(), 8000)
    await done
    clearTimeout(timer)
  }
}
export async function withCodex(fn, exe, root) {
  const s = new RPC(exe, root)
  try {
    await s.start()
    return await fn(s)
  } finally {
    await s.close()
  }
}
