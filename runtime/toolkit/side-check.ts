import { hasOwnWorktree } from '../worktree-jobs.ts'
import { typecheckArgs } from './check-receipts.ts'
import { checksOn, withCheckSignal } from '../side-checks.ts'
import { runRevoked } from '../side-calls.ts'
import { unreadBeforeCheck } from '../side-news.ts'
import { currentWait, sideOfThread, type SideSession } from '../side-sessions.ts'
import type { Pack } from '../store.ts'
import { KitError, type Principal, type Row } from './contracts.ts'
import { access, checkCommandSource, invoke } from './host.ts'
import type { InvokeState } from './invocation.ts'
import { readOnlyEffects } from './session-policy.ts'
import { sideCheck } from './side-tool-input.ts'

function command(input: unknown) {
  const check = sideCheck.parse(input)
  return check === 'typecheck'
    ? { location: 'workspace', command: 'tsc', args: [...typecheckArgs] }
    : { location: 'workspace', command: 'node', args: ['--test', ...new Set(check.tests)] }
}

function eligible(p: Pack, c: Principal, side: SideSession) {
  return (
    c.actor === 'agent' &&
    c.side === 'side' &&
    !c.scheduled &&
    !c.readOnlyTask &&
    !readOnlyEffects(c) &&
    side.kind === 'work' &&
    side.stage === 'open' &&
    side.member === c.member &&
    side.root === c.root &&
    checksOn(p, c.member)
  )
}

export function requestSideCheck({ p, c, key, a, settings }: InvokeState, side: SideSession): [Row, string] {
  if (!eligible(p, c, side))
    throw new KitError('denied', 'Checks require an enabled work quest with command access.', 'context')
  if (!a.check) throw new KitError('failed', 'Choose typecheck or named test files.')
  const input = command(a.check)
  access(p, c, 'computer.run', input)
  const { source } = checkCommandSource(p, c, 'computer.run', input)
  if (!source) throw new KitError('failed', 'Choose a homebase first.')
  if (hasOwnWorktree(p, c.member, source.location))
    throw new KitError(
      'conflict',
      'This agent has a separate worktree. Managed checks only run in the homebase. Check the intended worktree directly.',
    )
  if (p.rows("select 1 from side_checks where side=? and state='unknown'", side.id).length)
    throw new KitError(
      'conflict',
      'An earlier check was interrupted. Inspect its effects before starting any new work. Managed checks are paused for this quest.',
    )
  if (currentWait(p, side.id) || p.rows("select 1 from side_returns where side=? and kind='return'", side.id).length)
    throw new KitError('conflict', 'This step already saved a wait or return.')
  if (p.rows('select 1 from side_checks where run=?', c.run).length)
    throw new KitError('conflict', 'This step already requested a check. End your step now.')
  if (p.one('select count(*) n from side_checks where side=?', side.id).n >= 3)
    throw new KitError(
      'limited',
      'This quest has used its three managed checks. Inspect the results before continuing.',
    )
  p.run(
    "insert into side_checks(request,side,run,source,revision,requested,state) values(?,?,?,?,?,?,'pending')",
    key,
    side.id,
    c.run,
    source.id,
    settings.revision,
    Date.now(),
  )
  return [
    { request: key, state: 'pending' },
    'Check requested. End your step now. The command result will arrive in the next step.',
  ]
}

// The provider has returned. Keep the original guarded turn alive for just this command.
// Only this segment can claim it. If the process disappears, no later turn replays the launch.
export async function runSideCheck(p: Pack, c: Principal, signal: AbortSignal) {
  const job = p.rows(
    `select j.*,case when json_valid(s.input) then s.input -> '$.check' end as "check" from side_checks j left join side_calls s on s.invocation=j.request and s.side=j.side
    and s.outcome='ok' and s.tool='work.side' and exists(select 1 from kit_activity a where a.id=j.request and a.run=j.run) and not ${runRevoked('j.run')}
    where j.run=? and j.state='pending'`,
    c.run,
  )[0]
  if (!job) return
  const side = sideOfThread(p, c.session)
  const check = sideCheck.safeParse(job.check && JSON.parse(job.check))
  if (
    !side ||
    side.id !== job.side ||
    !eligible(p, c, side) ||
    !check.success ||
    unreadBeforeCheck(p, side) ||
    p.one('select revision from kit_settings').revision !== job.revision ||
    p.rows("select 1 from side_returns where side=? and kind='return'", side.id).length
  ) {
    p.run("update side_checks set state='skipped',finished=? where request=?", Date.now(), job.request)
    return
  }
  signal.throwIfAborted()
  const input = command(check.data)
  const principal = {
    ...c,
    sideCheckRequest: job.request,
    guard: () => {
      c.guard()
      if (
        !checksOn(p, c.member) ||
        p.one('select revision from kit_settings').revision !== job.revision ||
        checkCommandSource(p, c, 'computer.run', input).source?.id !== job.source
      )
        throw new KitError('denied', 'The check lost its original workspace or permissions.', 'context')
    },
  }
  if (
    !p.run(
      "update side_checks set state='running',started=? where request=? and state='pending'",
      Date.now(),
      job.request,
    ).changes
  )
    return
  await withCheckSignal(p, side, signal, async (stop) => invoke(p, principal, 'computer.run', input, stop))
}
