import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import type { Pack } from '../../store.ts'
import { deny, KitError, scrub, type Principal } from '../contracts.ts'
import { mountedRoot, queue, safeFile } from '../sources.ts'
import {
  digest,
  homeSource,
  pathGranted,
  run,
  scratch,
  type Snapshot,
} from './local.ts'
import { config, type CodingId } from './settings.ts'

export async function preview(
  p: Pack,
  id: string,
  s: Snapshot,
  path: string,
  after: string,
  signal: AbortSignal,
  guard: () => void,
) {
  const before = s.files.get(path)
  if (before === undefined || before === after)
    throw new KitError(
      'failed',
      'The operation produced no change to the selected source.',
    )
  if (
    scrub(after) !== after ||
    before.includes('[redacted]') ||
    after.includes('[redacted]')
  )
    throw new KitError(
      'denied',
      'Choose a source and replacement without protected content.',
    )
  const base = digest(before),
    target = digest(after),
    fingerprint = digest(JSON.stringify([s.source, path, base, target]))
  const dir = await scratch()
  try {
    await Promise.all([
      fs.writeFile(join(dir, 'before'), before),
      fs.writeFile(join(dir, 'after'), after),
    ])
    const diff = await run(
      '/usr/bin/diff',
      ['-u', '-L', 'a/' + path, '-L', 'b/' + path, 'before', 'after'],
      dir,
      signal,
    )
    if (diff.code !== 1 || Buffer.byteLength(diff.stdout) > 48000)
      throw new KitError(
        'limited',
        'Narrow the rewrite to a smaller reviewable patch.',
      )
    guard()
    p.run(
      "insert into kit_coding_edits values(?,?,?,?,?,?,?,?,'pending',?)",
      id,
      s.source,
      path,
      base,
      target,
      after,
      diff.stdout,
      fingerprint,
      Date.now() + 86400000,
    )
    return { preview: id, path, base, target, fingerprint, diff: diff.stdout }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
// Desktop owner decision only. Re-read and fence immediately before replacement;
// once the claim is durable, a crash requires reconciliation against both hashes.
export async function decideEdit(
  p: Pack,
  c: Principal,
  id: string,
  fingerprint: string,
  allow: boolean,
  guard: (tool: CodingId) => void,
) {
  const row = p.one(
    'select e.*,a.member,a.tool from kit_coding_edits e join kit_activity a on a.id=e.id where e.id=?',
    id,
  )
  if (
    c.actor !== 'owner' ||
    row.member !== c.member ||
    row.fingerprint !== fingerprint
  )
    deny()
  const source = homeSource(p, c),
    root = await mountedRoot(p, source),
    path = join(root, row.path)
  guard(row.tool)
  if (
    homeSource(p, c).id !== row.source ||
    source.id !== row.source ||
    !pathGranted(p, c, root, row.path, config(p, row.tool).excluded)
  )
    deny()
  const op = p.rows(
    "select o.task,t.thread,o.state,r.cancelled from operations o join tasks t on t.id=o.task join roots r on r.id=t.root where o.id=? and o.kind='coding.edit'",
    id,
  )[0]
  if (op?.cancelled) throw new KitError('denied', 'This task was cancelled.')
  function record(state: string) {
    p.tx(() => {
      p.run('update kit_coding_edits set state=? where id=?', state, id)
      if (state === 'stale' || state === 'unknown')
        p.run('update kit_activity set outcome=? where id=?', state, id)
      if (['applied', 'declined'].includes(state)) {
        p.run(
          'update kit_activity set outcome=? where id=?',
          state === 'applied' ? 'ok' : 'denied',
          id,
        )
        if (op && row.state !== state)
          p.event(op.thread, op.task, 'system', 'outcome', {
            operation: id,
            text:
              (state === 'applied'
                ? 'Applied reviewed patch to '
                : 'Declined proposed patch to ') + row.path,
          })
      }
      if (op)
        p.run(
          'update operations set state=? where id=?',
          (
            {
              applied: 'completed',
              declined: 'denied',
              applying: 'executing',
            } as Record<string, string>
          )[state] ?? state,
          id,
        )
    })
  }
  if (['applied', 'unknown', 'applying'].includes(row.state)) {
    // On Linux an interrupted exchange can leave the approved bytes in place
    // without having verified their metadata. The recovery copy is still live.
    const recoveryUncertain =
      process.platform === 'linux' &&
      row.state !== 'applied' &&
      (await fs.lstat(join(dirname(path), `.wolfpack-recovery-${id}`)).then(
        () => true,
        (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
      ))
    if (
      recoveryUncertain ||
      digest((await safeFile(root, path)).body) !== row.target
    )
      throw new KitError(
        'conflict',
        'The earlier apply has an uncertain outcome. Inspect the file and its recovery copy before a fresh preview.',
      )
    record('applied')
    if (row.state !== 'applied') queue(p, source.id)
    return { state: 'applied', path: row.path, hash: row.target }
  }
  function checkPending() {
    if (
      p.one('select state from kit_coding_edits where id=?', id).state !==
      'pending'
    )
      throw new KitError(
        'stale',
        'This preview is no longer pending. Refresh the review.',
      )
    if (
      op &&
      p.one(
        'select r.cancelled from roots r join tasks t on t.root=r.id where t.id=?',
        op.task,
      ).cancelled
    )
      throw new KitError('denied', 'This task was cancelled.')
    const hasGrant = p.rows(
      'select 1 from kit_exposure where context=? and member=? and resource=? limit 1',
      id,
      row.member,
      row.tool,
    ).length
    if (
      !hasGrant ||
      row.expires < Date.now() ||
      p.rows('select 1 from expired_context where context=? limit 1', id).length
    ) {
      record('stale')
      throw new KitError(
        'stale',
        'The preview expired or its permissions changed. Generate a new preview.',
      )
    }
  }
  checkPending()
  if (!allow) {
    record('declined')
    return { state: 'declined' }
  }
  const helper = fileURLToPath(
    new URL('../../../.build/native/coding-edit', import.meta.url),
  )
  if (
    (process.platform !== 'darwin' && process.platform !== 'linux') ||
    !(await fs.access(helper).then(
      () => true,
      () => false,
    ))
  )
    throw new KitError(
      'setup_required',
      'Build the native file-edit helper before applying changes (node scripts/build-coding-edit.mjs).',
    )
  // No await between the final policy check, the durable claim and the atomic exchange.
  guard(row.tool)
  if (
    homeSource(p, c).id !== row.source ||
    !pathGranted(p, c, root, row.path, config(p, row.tool).excluded)
  )
    throw new KitError('stale', 'The preview or worktree changed.')
  checkPending()
  record('applying')
  const res = spawnSync(
    helper,
    [
      root,
      String(source.device),
      String(source.inode),
      row.path,
      row.base,
      row.target,
      id,
    ],
    { input: row.body, env: {}, cwd: root, timeout: 5000, maxBuffer: 1024 },
  )
  if (res.status !== 0) {
    record(res.status === 3 ? 'stale' : 'unknown')
    if (res.status === 3)
      throw new KitError(
        'stale',
        'The source changed after preview. Review a fresh patch.',
      )
    throw new KitError(
      'conflict',
      'Inspect ' +
        row.path +
        ' and any sibling .wolfpack-recovery-' +
        id +
        ' before retrying.',
    )
  }
  record('applied')
  queue(p, source.id)
  return { state: 'applied', path: row.path, hash: row.target }
}
