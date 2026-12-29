import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { dir, check, destination, fileOK } from './common.mjs'
import { statKey, inspect, unpack, adapt, analyze, lines, same, metadata } from './history.mjs'
import { withCodex } from './codex.mjs'

function rolloutPath(base, id, stamp) {
  const time = new Date(stamp)
  check(Number.isFinite(time.getTime()), 'invalid-date')
  const iso = time.toISOString().slice(0, 19).replaceAll(':', '-')
  const parent = dir(path.join(base, 'sessions', ...iso.slice(0, 10).split('-')))
  check(
    fs.realpathSync.native(parent).startsWith(fs.realpathSync.native(base) + path.sep),
    'unsafe-session-directory',
  )
  return path.join(parent, 'rollout-' + iso + '-' + id + '.jsonl')
}
async function proof(exe, tmp, source, id, turns, stamp) {
  const isolated = dir(path.join(tmp, 'testhome'))
  const file = rolloutPath(isolated, id, stamp)
  adapt(source, file, id, tmp, 'openai', 0, 0, null, isolated)
  await withCodex(
    async (s) => {
      await s.resume(id, file, tmp)
      await s.verify(id, turns)
    },
    exe,
    isolated,
  )
}
function addFile(file, from) {
  // The temp file and destination are on the same NTFS/APFS volume. Link fails if the target exists.
  const temp = path.join(path.dirname(file), randomUUID() + '.incoming')
  fs.copyFileSync(from, temp, fs.constants.COPYFILE_EXCL)
  try {
    fs.chmodSync(temp, 0o600)
    const fd = fs.openSync(temp, 'r+')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.linkSync(temp, file)
  } finally {
    fs.unlinkSync(temp)
  }
}
function appendUnderLease(file, suffix, stamp) {
  const bytes = fs.readFileSync(suffix)
  check(bytes.length && bytes.at(-1) === 10, 'empty-suffix')
  check(statKey(file) === stamp, 'target-changed')
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0)
  const fd = fs.openSync(file, flags)
  try {
    const opened = fs.fstatSync(fd)
    check(statKey(file) === stamp && fileOK(file).ino === opened.ino, 'target-changed')
    fs.writeFileSync(fd, bytes)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}
export async function receive(ctx, job) {
  const { root, privateDir, cfg, vault, owner, exe, provider, rows, save } = ctx
  const { head, id, b } = job
  const tmp = fs.mkdtempSync(path.join(privateDir, 'stage-'))
  try {
    const raw = path.join(tmp, 'source')
    const staged = path.join(tmp, 'verified')
    const parsed = unpack(vault, head, raw)
    const stamp = parsed.meta.timestamp || head.created
    const current = rows.get(id)
    const fresh = job.op !== 'append'
    const { cwd, fallback } = fresh ? destination(head, cfg) : { cwd: current.cwd, fallback: false }
    if (fallback) dir(cwd)
    check(path.isAbsolute(cwd) && fs.statSync(cwd).isDirectory(), 'unmapped-project')
    await proof(exe, tmp, raw, id, parsed.summary, stamp)
    const file = fresh
      ? rolloutPath(root, id, stamp)
      : current.compressed
        ? current.src.slice(0, -4)
        : current.file
    await withCodex(
      async (s) => {
        check((await s.owner()) === owner, 'account-changed')
        if (fresh) {
          if (job.op === 'recover' && fs.existsSync(file)) {
            metadata(file, owner, id)
            check(same(analyze(lines(file)).turns, head.turns), 'recovery-conflict')
          } else {
            check(!fs.existsSync(file) && !current, 'target-exists')
            adapt(raw, staged, id, cwd, provider, 0, 0, cfg.unified ? s.identity : null, privateDir)
            check(same(analyze(lines(staged)).turns, head.turns), 'staging-mismatch')
            b.started = true
            save()
            addFile(file, staged)
          }
          await s.resume(id, file, cwd)
          await s.call('thread/name/set', { threadId: id, name: job.title })
          await s.verify(id, parsed.summary)
        } else {
          check(
            current && !current.active && current.stamp === statKey(current.src || file),
            'target-changed',
          )
          // Codex takes its own per-thread writer lock on resume and handles its own compressed file.
          if (current.compressed) {
            check(!fs.existsSync(file), 'target-exists')
            await s.expand(id, cwd, file)
            current.compressed = false
            current.file = file
            current.src = file
          } else await s.resume(id, file, cwd)
          const lease = path.join(root, 'thread-writer-locks', id + '.lock')
          check(fs.statSync(lease, { throwIfNoEntry: false })?.isFile(), 'writer-lock-unsupported')
          const local = inspect(current, owner, rows)
          check(
            same(local.turns, b.turns) &&
              same(head.turns.slice(0, local.turns.length), local.turns),
            'target-changed',
          )
          await s.verify(id, local.summary)
          adapt(
            raw,
            staged,
            id,
            cwd,
            provider,
            parsed.summary[local.turns.length].start,
            local.meta.history_mode === 'paginated' ? local.recordsSeen : 0,
            null,
            privateDir,
          )
          check(!s.dead, 'lost-writer-lock')
          b.refresh = true
          save()
          appendUnderLease(file, staged, local.stamp)
        }
      },
      exe,
      root,
    )
    const finalFile = inspect({ file, id }, owner, rows)
    check(same(finalFile.turns, head.turns), 'post-write-mismatch')
    await withCodex(
      async (s) => {
        check((await s.owner()) === owner, 'account-changed')
        if (!fresh) await s.resume(id, file, cwd)
        const { thread } = await s.call('thread/read', { threadId: id, includeTurns: false })
        check(thread.id === id && (!fresh || thread.name === job.title), 'thread-not-registered')
        await s.verify(id, parsed.summary)
      },
      exe,
      root,
    )
    if (fresh && head.archived) {
      await withCodex(
        async (s) => {
          check((await s.owner()) === owner, 'account-changed')
          await s.call('thread/archive', { threadId: id })
        },
        exe,
        root,
      )
    }
    b.turns = head.turns
    b.stamp = fs.existsSync(file) ? statKey(file) : null
    delete b.pending
    delete b.started
    delete b.refresh
    save()
    return { fallback, turns: head.turns.length }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
