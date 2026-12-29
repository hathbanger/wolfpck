import { conversationHasUnconfirmedEffects } from './conversation-work.ts'
import { digest, type Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

const minute = 60_000
const recent = 6 * 60 * minute
export const continueLimits = { allowance: 3, provider: 3, command: 2 } as const
type Kind = keyof typeof continueLimits

const providerDrop =
  /^(?:Codex stopped before returning|Codex disconnected|Codex returned an incomplete response|(?:thread\/(?:start|resume)|account\/read) timed out|Wolfpack couldn’t read the account from Codex)/

const notes: Record<Kind, string> = {
  allowance: 'This job used up its allowance. Continuing it with a fresh one.',
  provider: 'The model stopped before finishing. Trying again.',
  command: 'A command was cut off before it reported back. Checking what it did, then continuing.',
}

const guidance: Record<Kind, string> = {
  allowance:
    'This assignment used a full allowance and Wolfpack gave it another. Continue from the work already done and do not repeat it. Finish the most important remaining step first. If the same step keeps failing, change the approach or report exactly what is left.',
  provider: 'The previous attempt ended because the model provider stopped. Continue from the work already done.',
  command:
    'A terminal command in this assignment was cut off, so its result is unknown. Before anything else, inspect what it was meant to change, such as the service, branch, release or file. If the change happened, record that and move on. Repeat the command only if you can see that it did not happen.',
}

// These say only that the turn ended. The cut-off command is the real reason.
const cutOffStop = /operation was aborted|earlier action has no confirmed result/i

function stopKind(p: Pack, job: Row): { kind: Kind; position: number } | undefined {
  const cutOff = p.rows(
    "select at from kit_activity where root=? and tool='computer.terminal' and outcome='unknown' and at>=? order by at desc limit 1",
    job.root,
    job.since,
  )[0]
  const stop = p.rows(
    `select rowid position,body from events where task=? and author='system' and kind in ('error','outcome') and at>=?
      order by rowid desc limit 1`,
    job.id,
    job.since,
  )[0]
  const position = Number(stop?.position ?? p.one('select max(rowid) n from events where task=?', job.id).n)
  const body = stop ? JSON.parse(stop.body) : {}
  const text = String(body.text ?? '')
  const kind = body.budgetLimit || body.toolBudgetLimit ? 'allowance' : providerDrop.test(text) ? 'provider' : undefined
  if (cutOff) return kind || !stop || cutOffStop.test(text) ? { kind: 'command', position } : undefined
  return kind && { kind, position }
}

const commandDigest = (input: unknown) => digest(JSON.stringify(input))

/** Remembers which command ran, so a cut-off one can be recognised if the resumed agent sends it again. */
export function noteTerminalCommand(p: Pack, invocation: string, root: string, input: unknown, now = Date.now()) {
  p.run('delete from terminal_commands where at<?', now - 7 * 24 * 60 * minute)
  p.run(
    'insert or replace into terminal_commands(invocation,root,digest,at) values(?,?,?,?)',
    invocation,
    root,
    commandDigest(input),
    now,
  )
}

/** The host holds a repeat of a cut-off command until the resumed agent has looked at something. */
export function repeatsCutOffCommand(p: Pack, root: string, input: unknown) {
  return (
    p.rows(
      `select 1 from terminal_commands c join self_continuations s on s.root=c.root and s.kind='command' and s.at>=c.at
        join kit_activity cut on cut.id=c.invocation and cut.outcome='cancelled'
        where c.root=? and c.digest=? and not exists(select 1 from kit_activity k where k.root=c.root and k.outcome='ok' and k.at>=s.at)`,
      root,
      commandDigest(input),
    ).length > 0
  )
}

/** Continues the owner's own stopped jobs when nothing but a "Continue" was missing. Each reason has a fixed number of tries. */
export function continueStoppedWork(p: Pack, now = Date.now()) {
  const jobs = p.rows(
    `select t.id,t.root,t.thread,t.epoch,max(?,coalesce((select max(e.at) from events e where e.task=t.id and e.author='owner'),0)) since,
        (select max(e.at) from events e where e.task=t.id) last
      from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
      where t.state in ('blocked','interrupted') and t.parent is null and r.cancelled=0
        and not exists(select 1 from groups where id=t.thread)
        and not exists(select 1 from task_pauses where task=t.id)
        and not exists(select 1 from conversation_work w where w.task=t.id and w.cancel_requested is not null)
        and not exists(select 1 from issue_build_tasks where task=t.id)
        and not exists(select 1 from issue_batches where task=t.id)
        and not exists(select 1 from watch_care_jobs where task=t.id)
        and not exists(select 1 from tasks x where x.root=t.root and x.state in ('running','queued','waiting_for_teammate'))
        and not exists(select 1 from cards c join tasks x on x.id=c.task where x.root=t.root and c.state='pending'
          and coalesce(json_extract(c.scope,'$.assignmentQuestion'),0)=0)
        and not exists(select 1 from operations o join tasks x on x.id=o.task where x.root=t.root and o.state in ('pending','unknown','executing'))`,
    now - recent,
  )
  let continued = 0
  for (const job of jobs) {
    const stop = stopKind(p, job)
    // Anything the owner wrote in this chat since then may be about this job, so a person decides.
    if (
      !stop ||
      p.rows(
        "select 1 from events where thread=? and author='owner' and kind='text' and rowid>? limit 1",
        job.thread,
        stop.position,
      ).length
    )
      continue
    const { kind } = stop
    const tries = p.one('select count(*) n from self_continuations where root=? and kind=?', job.root, kind).n
    if (tries >= continueLimits[kind] || now - job.last < minute * 4 ** tries) continue
    try {
      p.tx(() => {
        // The command's outcome becomes the resumed agent's first job to find out.
        if (kind === 'command')
          p.run(
            "update kit_activity set outcome='cancelled' where root=? and tool='computer.terminal' and outcome='unknown'",
            job.root,
          )
        if (conversationHasUnconfirmedEffects(p, job.root)) throw Error('Another action is unconfirmed.')
        p.run(
          'insert into self_continuations(task,epoch,root,kind,at) values(?,?,?,?,?)',
          job.id,
          job.epoch,
          job.root,
          kind,
          now,
        )
        p.retry(job.id, true)
        p.event(job.thread, job.id, 'system', 'outcome', { text: notes[kind], deckResumed: job.root })
      })
      continued++
    } catch {
      continue
    }
  }
  return continued
}

/** Tells the resumed agent why it is running. It adds no permission, and a newer owner message replaces it. */
export function selfContinueContext(p: Pack, task: string) {
  const row = p.rows(
    `select kind from self_continuations s where task=? and not exists(select 1 from events e
      where e.task=s.task and e.author='owner' and e.kind='text' and e.at>s.at) order by at desc limit 1`,
    task,
  )[0]
  return row ? '\n' + guidance[row.kind as Kind] : ''
}
