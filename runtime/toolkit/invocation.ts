import { StoppedForMainChat } from '../side-turns.ts'
import { oracleHost } from '../oracle/store.ts'
import { readsPack } from '../oracle/policy.ts'
import { pausableTimeout } from './slots.ts'
import { recordPluginRead } from '../workshop/permissions-cases.ts'
import { recordRefusal, type Refusal } from '../authority/refusals.ts'
import { captureGoalReceipt, goalReceiptTool } from '../owner-goal-assessment.ts'
import { fullAccessRun } from '../full-access.ts'
import { observeCall } from '../outside-content.ts'
import { recordSideCall } from '../side-calls.ts'
import { connectedTool } from '../extensions/connected.ts'
import type { HandoffReason } from '../workshop/handoff-reasons.ts'
import { recordConversationDelivery } from '../conversation-work.ts'
import { recordAgentOperation, recordInvocationScope } from '../workshop/operational-feed.ts'
import { recordSentryOutcomes, type SentryResolution } from '../pack-outcomes.ts'
import { buildTurn, jobToolAllowance, jobToolkitCalls, takeLastAsk } from '../job-budget-renewals.ts'
import { githubItemLink } from './evidence-url.ts'
import { isCoding, config as codingConfig } from './coding/settings.ts'
import { recordCareRead } from '../github-watches.ts'
import { checkOrigins } from '../verification-origin.ts'
import { githubRead, githubReadMark } from '../work-proof.ts'
import { type RepositoryProvider } from './github-repository.ts'
import { describeInputError } from './input-errors.ts'
import { commandHint, commandInput } from './command-input.ts'
import { describeFault, logFault } from './tool-fault.ts'
import { recordGithubSignIn } from '../github-sign-in.ts'
import { commandLogKind, type CommandLog } from './command-output.ts'
import { projectLookup } from './project.ts'
import { noteLimitHit } from '../apps/repair-restarts.ts'
import { rememberSources } from '../source-context.ts'
import { isCoreTool, prAction, type ExecutionToolId } from './contracts.ts'
import { toolAudience, toolSpec, toolOutput } from './contracts.ts'
import { recordAccess } from './access.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { type Pack } from '../store.ts'
import { scrub, KitError, envelope, type FailureReason, type Principal, type Row, type ToolId } from './contracts.ts'
import { clipSummary, summaryLimit } from '../extensions/registry.ts'
import { vaultCitation } from './sources.ts'
import { recordSourceFailure } from './source-recovery.ts'
import { access, active, checkHostAction, consultInputHint, queued, rememberHealth, running } from './host.ts'

export type InvokeState = {
  readonly p: Pack
  /** The Oracle's store, when `p` is the Pack it reads. The job itself lives there. */
  readonly asker?: Pack
  readonly c: Principal
  readonly key: ReturnType<typeof randomUUID>
  readonly tool: ExecutionToolId
  readonly interfaceTool: ToolId
  /** The request as recorded, with the action a split interface fixes. */
  readonly input: unknown
  /** The request exactly as the caller sent it, which the interface's own schema checks. */
  readonly given: unknown
  readonly settings: Row
  readonly result: z.infer<typeof envelope>
  readonly projectResources: Set<string>
  readonly saveCommandLog: (log: CommandLog | undefined) => { outputEvidence?: string }
  readonly originalVaultFormat: boolean
  readonly librarianPreparation: { task: Row } | undefined
  readonly repositoryProvider: RepositoryProvider | undefined
  readonly token: string | undefined
  a: Row
  signal: AbortSignal
  codingTask?: string
  integrationRevision?: string
  githubAccountRead?: boolean
  sentryOutcomes: SentryResolution[]
  /** The outside service a change was sent to. Its receipt settles with this call. */
  remoteWrite?: { service: string; receipt: string }
  windowInput: boolean
  windowObservation?: { ref: string; target: string }
  desktopReadback?: { id: string; ref: string; target: string; table: 'kit_chrome_receipts' | 'kit_window_receipts' }
  chromeAction: boolean
  chromeObservation?: { ref: string; target: string | null }
  visualImage?: string
  nativeDelivery?: { task: string; operation: string; recovered?: true }
  browserReceipt?: string
  inspectedDestination?: string
  deniedReason?: string
  refusal?: Refusal
  failureReason?: FailureReason
  runtimeFault: boolean
  turnEnded?: boolean
  pluginGrant?: string
  handoffReason?: HandoffReason
  inConsultation: boolean
}

type InvocationStart = Pick<
  InvokeState,
  | 'p'
  | 'c'
  | 'tool'
  | 'interfaceTool'
  | 'input'
  | 'signal'
  | 'token'
  | 'originalVaultFormat'
  | 'librarianPreparation'
  | 'repositoryProvider'
>

export function beginInvocation(start: InvocationStart, allowance: ReturnType<typeof jobToolAllowance>): InvokeState {
  const { p, c, tool: t } = start,
    given = t === 'computer.run' ? commandInput(start.input) : start.input,
    action = prAction(start.interfaceTool),
    input = action && given && typeof given === 'object' ? { ...given, action } : given,
    key = randomUUID(),
    d = toolSpec(t),
    settings = p.one('select * from kit_settings')
  // Only service-derived identity is persisted. No parameters, URLs, payloads or upstream errors.
  active(p, c.member)
  p.run(
    'insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,job_allowance) values(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    key,
    c.actor,
    c.member,
    p.one('select profile from kit_profiles where member=?', c.member).profile,
    c.session,
    c.run,
    c.root,
    t,
    d.provider,
    settings.revision,
    Date.now(),
    'queued',
    allowance,
  )
  if (c.sideCheckRequest && t === 'computer.run')
    p.run(
      "update side_checks set invocation=? where request=? and run=? and state='running'",
      key,
      c.sideCheckRequest,
      c.run,
    )
  recordInvocationScope(p, c, t, input, key)
  const saveCommandLog = (log: CommandLog | undefined) => {
    if (!log || c.actor !== 'agent') return {}
    const id = randomUUID()
    p.run(
      'insert into kit_evidence values(?,?,?,?,?,?,?)',
      id,
      key,
      c.member,
      c.session,
      commandLogKind,
      Buffer.from(JSON.stringify(log)),
      Date.now() + settings.retention * 86400000,
    )
    return { outputEvidence: id }
  }
  return {
    ...start,
    input,
    given,
    key,
    settings,
    saveCommandLog,
    a: {},
    projectResources: new Set(),
    result: { id: key, outcome: 'ok', summary: '', data: null, artifacts: [], provenance: [], next: null },
    sentryOutcomes: [],
    windowInput: false,
    chromeAction: false,
    runtimeFault: false,
    inConsultation: false,
  }
}

/** A call that was refused before it reached the tool, so the same job can later say what blocked it. */
export function recordRefusedCall(
  p: Pack,
  c: Principal,
  tool: ToolId,
  { id, outcome, summary }: { id: string; outcome: string; summary: string },
  reason: string,
  refusal?: Refusal,
) {
  const now = Date.now()
  const kind =
    outcome === 'setup_required' ? 'dependency' : ['grant', 'context', 'input'].includes(reason) ? reason : 'permission'
  p.tx(() => {
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
        values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      c.actor,
      c.member,
      p.one('select profile from kit_profiles where member=?', c.member).profile,
      c.session,
      c.run,
      c.root,
      tool,
      toolSpec(tool).provider,
      p.one('select revision from kit_settings').revision,
      now,
      now,
      outcome,
    )
    p.run('insert into toolkit_failures values(?,?,?)', id, kind, scrub(summary).slice(0, 360))
    recordRefusal(p, id, refusal, kind)
  })
}

export function checkToolBudget(inv: InvokeState, allowance: ReturnType<typeof jobToolAllowance>) {
  const { p, c, signal, settings, tool: t } = inv
  signal.throwIfAborted()
  if (
    (!t.startsWith('council.') || t === 'council.records' || t === 'council.convene') &&
    jobToolkitCalls(p, c.root, allowance, c.council ? c.member : null, buildTurn(p, c.root, c.run)) > settings.budget
  ) {
    if (t === 'team.ask_owner' && c.actor === 'agent' && takeLastAsk(p, c.root, c.run, allowance, inv.key)) return
    if (c.actor === 'agent')
      p.run(
        `update segments set manifest=json_set(manifest,'$.jobToolkitLimit',1,'$.jobToolkitAllowance',?)
        where id=? and exists(select 1 from tasks t where t.id=segments.task and t.root=?
          and t.thread=? and t.owner=? and t.state='running')`,
        allowance,
        c.run,
        c.root,
        c.session,
        c.member,
      )
    throw new KitError(
      'limited',
      'Toolkit call budget reached. Continue the blocked task with an owner-authorized allowance.',
    )
  }
}

export function joinQueue(inv: InvokeState, abort: AbortController, waiting: AbortSignal) {
  const { p, c, key, input, tool: t } = inv,
    d = toolSpec(t)
  if (isCoding(t) && c.actor === 'agent') {
    inv.codingTask = p.one('select task from segments where id=? and thread=?', c.run, c.session).task
    for (const old of running.values())
      if (old.p === p && old.task === inv.codingTask && old.c.run !== c.run) old.abort.abort()
  }
  const source = typeof (input as Row)?.source === 'string' ? (input as Row).source : undefined
  if ([...queued.values()].filter((x) => x.p === p).length >= 32)
    throw new KitError('limited', 'The Pack toolkit queue is full. Retry after an active call finishes.')
  queued.set(key, {
    p,
    c,
    tool: t,
    abort,
    source,
    task: inv.codingTask,
    limit: t === 'computer.chrome' ? 1 : isCoding(t) ? codingConfig(p, t).concurrency : 4,
    wake: () => {},
  })
  inv.signal = AbortSignal.any([waiting, AbortSignal.timeout(360_000)])
}

export function claimSlot(inv: InvokeState, abort: AbortController, waiting: AbortSignal) {
  const { p, c, key, input, tool: t } = inv,
    d = toolSpec(t)
  const source = typeof (input as Row)?.source === 'string' ? (input as Row).source : undefined
  inv.signal.throwIfAborted()
  access(p, c, t)
  const all = [...running.values()]
  const held = all.filter((x) => x.p === p)
  const active = held.filter((x) => !x.reading)
  const first = [...queued].find(
    ([, x]) =>
      x.p === p &&
      !x.abort.signal.aborted &&
      !(x.task && held.some((r) => r.task === x.task && r.c.run !== x.c.run)) &&
      (x.tool !== 'knowledge.librarian' || !held.some((r) => r.tool === x.tool && r.c.member === x.c.member)) &&
      (!x.c.buildLead || active.filter((r) => r.c.buildLead).length < 3) &&
      active.filter((r) => r.tool === x.tool).length < x.limit &&
      (x.tool !== 'desktop.verify' || !all.some((r) => r.tool === 'desktop.verify')),
  )
  if (active.length >= 4 || first?.[0] !== key) return false
  queued.delete(key)
  p.run("update kit_activity set outcome='running' where id=?", key)
  const clock = pausableTimeout(isCoding(t) ? codingConfig(p, t).timeout * 1000 : d.timeoutMs)
  inv.signal = AbortSignal.any([waiting, clock.signal])
  running.set(key, {
    p,
    c,
    task: inv.codingTask,
    abort,
    tool: t,
    source,
    clock,
  })
  return true
}

export function readingInSlot(key: string, change: 1 | -1) {
  const entry = running.get(key)
  if (!entry) return
  const before = entry.reading ?? 0
  entry.reading = before + change
  if (!before) entry.clock.pause()
  if (!entry.reading) entry.clock.resume()
  if (entry.reading) for (const next of queued.values()) if (next.p === entry.p) next.wake()
}

export async function nextTurn(inv: InvokeState) {
  const { key } = inv
  const ready = Promise.withResolvers<void>()
  const wake = () => ready.resolve()
  queued.get(key)!.wake = wake
  inv.signal.addEventListener('abort', wake, { once: true })
  try {
    await ready.promise
  } finally {
    inv.signal.removeEventListener('abort', wake)
  }
}

export function parseToolInput(inv: InvokeState) {
  const { p, c, key, given: input, tool: t, interfaceTool } = inv,
    d = toolSpec(interfaceTool)
  const parsed = d.input.safeParse(input)
  if (!parsed.success) {
    const hint =
      t === 'builders.list'
        ? ' Start with {}. Use offset 0 or the returned next value and a limit of 1 to 25.'
        : t === 'team.consult'
          ? consultInputHint(c, parsed.error)
          : commandHint(t, parsed.error)
    throw new KitError(
      'failed',
      'Correct ' + interfaceTool + ' input (' + describeInputError(d.input, parsed.error, input) + ').' + hint,
      undefined,
      t === 'team.consult' ? 'invalid-input' : undefined,
    )
  }
  const action = prAction(interfaceTool)
  const a = (inv.a = action ? { ...parsed.data, action } : (parsed.data as Row))
  checkHostAction(c, t, a)
  if (c.care && ['github.pull_request', 'github.issue_update', 'github.watch'].includes(t))
    p.run('insert or replace into watch_work_steps values(?,?)', key, a.action ?? 'inspect')
}

/** An Oracle's reads run against its Pack, as the Oracle, so what the Pack keeps private from others stays closed. */
export function onPack(inv: InvokeState): InvokeState {
  const host = inv.c.oracle && readsPack(inv.tool) ? oracleHost(inv.p) : undefined
  return host ? Object.create(inv, { p: { value: host }, asker: { value: inv.p } }) : inv
}

export async function recordUse(inv: InvokeState) {
  const { p, c, a, key, signal, result, projectResources, tool: t } = inv,
    d = toolSpec(t)
  access(p, c, t)
  signal.throwIfAborted()
  const resources = new Set([String(t), ...projectResources])
  if (t === 'pack.query' && result.outcome === 'failed') resources.add('pack.schema')
  if (inv.originalVaultFormat) resources.add('vault')
  if (a.source) resources.add(a.source)
  if (t === 'knowledge.search' && !inv.originalVaultFormat)
    for (const h of (result.data as Row).hits) resources.add(h.source)
  if (
    p.rows(
      "select 1 from kit_sources where kind='memory' and id in(select value from json_each(?))",
      JSON.stringify([...resources]),
    ).length
  )
    resources.add('memory.search')
  if (t === 'memory.search') for (const m of result.data as Row[]) resources.add('memory/' + m.id)
  if (
    c.actor === 'agent' &&
    !inv.originalVaultFormat &&
    resources.has('vault') &&
    (t === 'knowledge.search' || t === 'source.read')
  ) {
    const hits = t === 'source.read' ? [result.data as Row] : ((result.data as Row).hits as Row[])
    const library = onPack(inv).p
    library.knowledge.sync()
    const refs = hits.filter((h) => h.source === 'vault').map((h) => vaultCitation(library, h.path, h.hash))
    const row = p.rows('select manifest from segments where id=? and thread=?', c.run, c.session)[0]
    if (row && refs.length) {
      const manifest = JSON.parse(row.manifest)
      manifest.knowledge ??= []
      for (const ref of refs)
        if (!manifest.knowledge.some((s: Row) => s.id === ref.id && s.version === ref.version))
          manifest.knowledge.push(ref)
      p.tx(() => {
        rememberSources(p, c.run, refs)
        p.run('update segments set manifest=? where id=?', JSON.stringify(manifest), c.run)
      })
    }
  }
  recordAccess(p, c, resources)
  if (t === 'github.issues') recordAccess(p, { ...c, run: key }, resources)
  if (isCoding(t) || t === 'desktop.verify') {
    for (const resource of resources)
      for (const member of toolAudience(c, resource))
        p.run(
          'insert or ignore into kit_exposure values(?,?,?,coalesce((select epoch from kit_epoch where member=? and resource=?),0))',
          key,
          member,
          resource,
          member,
          resource,
        )
    const inspected = inv.inspectedDestination
    if (inspected)
      p.tx(() => {
        const scope = [c.member, c.session, c.root]
        const receipts = p.rows(
          "select t.token from kit_browser_targets t join kit_receipts r using(member,session,root,token) where t.member=? and t.session=? and t.root=? and t.destination=? and r.result='unknown'",
          ...scope,
          inspected,
        )
        for (const { token } of receipts) {
          p.run(
            'delete from kit_browser_targets where member=? and session=? and root=? and token=? and destination=?',
            ...scope,
            token,
            inspected,
          )
          if (
            !p.rows(
              'select 1 from kit_browser_targets where member=? and session=? and root=? and token=?',
              ...scope,
              token,
            ).length
          )
            p.run(
              "update kit_receipts set result='inspected' where member=? and session=? and root=? and token=?",
              ...scope,
              token,
            )
        }
      })
  }
  if (
    c.actor === 'agent' &&
    c.privateAccess &&
    (t === 'browser.verify' ||
      t === 'desktop.verify' ||
      t === 'diagnostics.query' ||
      (t === 'memory.search' && (result.data as Row[]).some((r) => r.visibility === 'private')) ||
      p.rows(
        'select 1 from kit_sources where owner is not null and id in(select value from json_each(?)) union all select 1 from kit_denials where resource in(select value from json_each(?)) limit 1',
        JSON.stringify([...resources]),
        JSON.stringify([...resources]),
      ).length)
  )
    p.run("update segments set manifest=json_set(manifest,'$.privatePeerReply',1) where id=?", c.run)
  if (!inv.originalVaultFormat) result.data = toolOutput(t).parse(result.data)
  const data = result.data as Row
  if (!result.provenance.length)
    result.provenance =
      t === 'code.inspect'
        ? [data.source + '#' + data.revision]
        : t === 'docs.lookup'
          ? [a.source + '/' + data.path + '#' + data.hash, data.url]
          : t.startsWith('memory.')
            ? (Array.isArray(data) ? data : [data]).slice(0, 10).map((m) => 'memory/' + m.id + '@' + m.version)
            : t === 'diagnostics.query'
              ? data.records.map((r: Row) => 'event/' + r.id)
              : [d.provider]
  if (
    c.care &&
    ((t === 'github.pull_request' && a.action === 'update') ||
      (t === 'github.issue_update' && ['resolve_thread', 'comment'].includes(a.action)) ||
      (t === 'github.watch' && a.action === 'report'))
  ) {
    // A successful write retains its receipt even if the follow-up read is unavailable.
    p.run("update github_watches set next_at=min(next_at,?) where id=? and status='watching'", Date.now(), c.care.watch)
    try {
      const target = githubItemLink(c.care.url)!
      access(p, c, 'github.issues')
      const fresh = await projectLookup(
        p,
        c,
        'github.issues',
        { number: target.number, expectedRepository: target.repo },
        signal,
        undefined,
        projectResources,
      )
      access(p, c, 'github.issues')
      recordCareRead(p, c, fresh)
    } catch {
      /* The scheduled watch retains its own retry and authorization. */
    }
  }
  result.summary ||=
    d.category + ' · ' + (t.startsWith('memory.') && t !== 'memory.search' ? 'Memory saved' : 'Completed')
}

const assignsWork = (input: unknown) => (input as Row)?.mode === 'assign' || (input as Row)?.background === true

export function explainFailure(inv: InvokeState, e: unknown) {
  const { p, c, key, input, signal, result, tool: t } = inv
  const ended =
    !(e instanceof KitError) && e instanceof Error && !signal.aborted
      ? e.message === 'Work instructions changed or cancellation was requested'
        ? 'changed'
        : e.message === 'Run stopped'
          ? 'stopped'
          : undefined
      : undefined
  if (e instanceof KitError) {
    inv.deniedReason = e.reason
    inv.refusal = e.refusal
    inv.failureReason = e.code
  }
  inv.runtimeFault = !signal.aborted && !(e instanceof KitError) && !ended
  if (inv.runtimeFault) logFault(t, e)
  inv.turnEnded = !!ended
  if (t === 'team.consult' && !signal.aborted) {
    inv.handoffReason = e instanceof KitError ? e.handoffReason : inv.inConsultation ? 'runtime-fault' : undefined
  }
  if (e instanceof KitError && e.githubLimit && c.care) noteLimitHit(p, c.care.task, e.githubLimit)
  result.outcome = signal.aborted
    ? inv.browserReceipt ||
      inv.remoteWrite ||
      inv.chromeAction ||
      inv.windowInput ||
      t === 'computer.terminal' ||
      (t === 'desktop.app' && ['press', 'fill', 'send'].includes((input as Row)?.action))
      ? 'unknown'
      : 'cancelled'
    : e instanceof KitError
      ? e.outcome
      : ended === 'changed' && t !== 'team.consult'
        ? 'stale'
        : 'failed'
  result.summary = signal.aborted
    ? signal.reason instanceof StoppedForMainChat
      ? signal.reason.message
      : result.outcome === 'unknown'
        ? t === 'desktop.app' || t === 'computer.chrome' || t === 'computer.window'
          ? 'Desktop action interrupted. Inspect the destination before trying again.'
          : t === 'computer.terminal'
            ? 'Command interrupted. Inspect the destination before trying again.'
            : inv.remoteWrite
              ? inv.remoteWrite.service + ' write interrupted. Inspect the destination before trying again.'
              : 'Preview interrupted. Inspect the destination before retrying the action.'
        : 'Call cancelled or timed out.'
    : e instanceof KitError
      ? e.message
      : ended === 'changed'
        ? 'The owner sent new instructions, so this turn is over and nothing ran. Stop calling tools and end the turn; the next turn starts with the new message.'
        : ended === 'stopped'
          ? 'This run was stopped, paused or cancelled, so nothing ran. Stop calling tools and end the turn.'
          : (t.startsWith('skills.') || t === 'sessions.inspect' || t === 'workshop.onboard') && e instanceof Error
            ? scrub(e.message)
            : describeFault(t, e)
  if (
    t === 'github.issue_update' &&
    result.outcome === 'stale' &&
    c.actor === 'agent' &&
    ['comment', 'review', 'line_comment'].includes((input as Row)?.action)
  ) {
    const target = githubItemLink((input as Row).target)
    if (target?.kind === 'PR')
      p.run(
        "update segments set manifest=json_set(manifest,'$.pendingReview',?) where id=? and thread=?",
        target.url,
        c.run,
        c.session,
      )
  }
  // A refused assignment is remembered so the turn cannot end as completed with no work handed out.
  if (
    t === 'team.consult' &&
    result.outcome === 'denied' &&
    inv.deniedReason !== 'context' &&
    c.actor === 'agent' &&
    assignsWork(input)
  )
    p.run(
      "update segments set manifest=json_set(manifest,'$.refusedAssignment',?) where id=? and thread=?",
      result.summary,
      c.run,
      c.session,
    )
  if (result.outcome === 'stale' && recordSourceFailure(p, c, key, t, e))
    result.summary =
      clipSummary(result.summary, 440) +
      ' To wait for this approved homebase, use team.ask_owner with sourceBlocker set to this invocation ID.'
  result.data = null
  result.artifacts = []
  result.provenance = []
  p.run('delete from kit_evidence where invocation=?', key)
}

const changeApproach =
  ' You have hit this failure at least three times in this run. Stop retrying it: check what the call depends on, use another tool, or finish the rest and report what is blocked.'

/** Failures of one tool in one run that open with the same words. Commands fail for unrelated reasons with the same words. */
function similarFailures(p: Pack, run: string, tool: ToolId, key: string) {
  if (tool.startsWith('computer.')) return 0
  return p.one(
    `select count(*) n from toolkit_failures f cross join kit_activity k on k.id=f.invocation
      where k.run=? and k.tool=? and substr(f.detail,1,60)=(select substr(detail,1,60) from toolkit_failures where invocation=?)`,
    run,
    tool,
    key,
  ).n as number
}

export function settleInvocation(inv: InvokeState) {
  const { p, c, key, input, result, settings, tool: t } = inv
  // An over-long error must reach the agent, not fail the job that made the call.
  result.summary = clipSummary(result.summary)
  if (c.actor === 'agent')
    recordGithubSignIn(
      p,
      c.run,
      c.session,
      inv.githubAccountRead ? 'github.repository' : t,
      result.outcome,
      result.summary,
    )
  const prConnection =
    t === 'github.pull_request' &&
    (result.outcome === 'ok' ||
      (inv.given != null &&
        typeof inv.given === 'object' &&
        !Array.isArray(inv.given) &&
        Object.keys(inv.given).length === 0))
  if (
    (t === 'github.create_issue' ||
      t === 'github.issue_update' ||
      t === 'github.issues' ||
      prConnection ||
      t === 'github.repository' ||
      t === 'npm.trust' ||
      (t === 'github.watch' && (input as Row)?.action === 'start')) &&
    ['ok', 'failed', 'setup_required'].includes(result.outcome) &&
    settings.revision === p.one('select revision from kit_settings').revision
  )
    p.run(
      "insert into kit_integrations(tool,target,revision,checked,health,detail) values(?,'',?,?,?,?) on conflict(tool) do update set checked=excluded.checked,health=excluded.health,detail=excluded.detail",
      t,
      randomUUID(),
      Date.now(),
      result.outcome,
      result.summary,
    )
  if (inv.integrationRevision && ['ok', 'failed', 'setup_required'].includes(result.outcome))
    p.run(
      'update kit_integrations set checked=?, health=?, detail=? where tool=? and revision=?',
      Date.now(),
      result.outcome,
      result.summary,
      t,
      inv.integrationRevision,
    )
  // A later segment of the same task still sees that work was handed out.
  if (t === 'team.consult' && result.outcome === 'ok' && c.actor === 'agent' && assignsWork(input))
    p.run("update segments set manifest=json_set(manifest,'$.assigned',1) where id=? and thread=?", c.run, c.session)
  if (inv.remoteWrite)
    p.run(
      'update kit_receipts set result=? where kind=? and member=? and session=? and root=? and token=?',
      result.outcome,
      inv.remoteWrite.receipt,
      c.member,
      c.session,
      c.root,
      key,
    )
  if (inv.browserReceipt)
    p.run(
      "update kit_receipts set result=? where kind='browser.verify' and member=? and session=? and root=? and token=?",
      result.outcome,
      c.member,
      c.session,
      c.root,
      inv.browserReceipt,
    )
  if (isCoding(t)) {
    if (
      settings.revision === p.one('select revision from kit_settings').revision &&
      ['failed', 'setup_required'].includes(result.outcome)
    )
      rememberHealth(p, t, result.outcome === 'setup_required' ? 'setup required' : 'failed', result.summary)
    if (c.actor === 'agent') {
      const segment = p.rows('select task from segments where id=? and thread=?', c.run, c.session)[0]
      if (segment) {
        if (result.outcome === 'waiting_for_authorization') {
          const edit = result.data as Row
          p.tx(() => {
            p.run(
              "insert into operations values(?,?, 'coding.edit',?, 'pending')",
              key,
              segment.task,
              JSON.stringify({ path: edit.path, base: edit.base, target: edit.target, fingerprint: edit.fingerprint }),
            )
            p.event(c.session, segment.task, c.member, 'approval', { id: key })
          })
        } else
          p.event(c.session, segment.task, c.member, 'coding_tool', {
            id: key,
            tool: t,
            summary: result.summary,
            outcome: result.outcome,
          })
      }
    }
  }
  for (const entry of queued.values()) if (entry.p === p || t === 'desktop.verify') entry.wake()
  const finished = Date.now()
  const provenance =
    t === 'desktop.app' && c.nativeXHandoff?.chief && (input as Row)?.action === 'send'
      ? [...result.provenance, 'chief-native-x/send']
      : githubRead(t, (input as Row)?.action)
        ? [...result.provenance, githubReadMark]
        : result.provenance
  p.tx(() => {
    if (inv.chromeObservation && result.outcome === 'ok')
      p.run(
        "insert into kit_chrome_receipts values(?,'observation',?,?)",
        key,
        inv.chromeObservation.ref,
        inv.chromeObservation.target,
      )
    if (inv.windowObservation && result.outcome === 'ok')
      p.run(
        "insert into kit_window_receipts values(?,'observation',?,?)",
        key,
        inv.windowObservation.ref,
        inv.windowObservation.target,
      )
    if (
      inv.desktopReadback &&
      (result.outcome === 'ok' ||
        result.outcome === 'unknown' ||
        (t === 'computer.window' && (input as Row)?.action === 'wait_for' && result.outcome === 'failed'))
    ) {
      const { id, ref, target, table } = inv.desktopReadback
      p.run(
        `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
          select ?,actor,member,profile,session,run,root,tool,provider,config,?,?,'ok','[]' from kit_activity where id=?`,
        id,
        finished,
        finished,
        key,
      )
      p.run(`insert into ${table} values(?,'observation',?,?)`, id, ref, target)
    }
    const origins = result.outcome === 'ok' ? checkOrigins(t, result.data as Row) : []
    p.run(
      'insert or replace into kit_provenance values(?,?)',
      key,
      JSON.stringify(origins.length ? [...provenance, ...origins] : provenance),
    )
    p.run(
      'update kit_activity set finished=?,outcome=?,evidence=? where id=?',
      finished,
      result.outcome,
      JSON.stringify(result.artifacts),
      key,
    )
    if (c.actor === 'agent' && result.outcome === 'ok' && result.data != null && goalReceiptTool(t, input as Row)) {
      const task = p.rows(
        'select s.task from segments s join durable_goal_tasks g on g.task=s.task where s.id=? and s.thread=?',
        c.run,
        c.session,
      )[0]?.task
      if (task)
        captureGoalReceipt(
          p,
          task,
          c.session,
          c.run,
          key,
          c.member,
          finished + settings.retention * 86400000,
          t,
          input as Row,
          result.data,
        )
    }
    if (
      result.outcome === 'ok' &&
      c.actor === 'agent' &&
      !c.externalConversation &&
      inv.sentryOutcomes.length &&
      p.rows(
        `select 1 from kit_integrations where tool=? and revision=?
            and not exists(select 1 from segments s join routine_runs x on x.task=s.task
              join routines r on r.id=x.routine where s.id=? and (r.member!=? or r.revision!=x.revision))`,
        t,
        inv.integrationRevision ?? '',
        c.run,
        c.member,
      ).length
    )
      recordSentryOutcomes(p, inv.sentryOutcomes, c.member, key)
    if (inv.nativeDelivery && (!inv.nativeDelivery.recovered || result.outcome === 'ok')) {
      const verified = result.outcome === 'ok' && (result.data as Row)?.submitted === true
      const uncertain =
        result.outcome === 'unknown' || result.outcome === 'conflict' || (result.outcome === 'ok' && !verified)
      recordConversationDelivery(
        p,
        inv.nativeDelivery.task,
        inv.nativeDelivery.operation,
        verified ? 'verified' : uncertain ? 'unverified' : 'blocked',
        verified
          ? 'Verified the X DM in the conversation.'
          : uncertain
            ? 'X DM delivery is unconfirmed.'
            : 'The X DM was blocked.',
      )
    }
    if (
      [
        'failed',
        'denied',
        'conflict',
        'limited',
        'stale',
        'setup_required',
        'unknown',
        'cancelled',
        'review_expired',
      ].includes(result.outcome)
    ) {
      const kind =
        result.outcome === 'denied'
          ? (inv.deniedReason ?? 'permission')
          : result.outcome === 'setup_required'
            ? 'dependency'
            : result.outcome === 'unknown'
              ? 'unconfirmed'
              : ['limited', 'cancelled', 'review_expired'].includes(result.outcome) ||
                  /timed? out|rate limit|retry after|temporar(?:y|ily)|finishing a previous turn/i.test(result.summary)
                ? 'transient'
                : inv.runtimeFault
                  ? 'runtime'
                  : 'input'
      p.run('insert or replace into toolkit_failures values(?,?,?)', key, kind, scrub(result.summary).slice(0, 360))
      recordRefusal(p, key, inv.refusal, kind)
      if (inv.failureReason) p.run('insert or replace into toolkit_failure_reasons values(?,?)', key, inv.failureReason)
      if (input != null) {
        const evidence = scrub(JSON.stringify(input))
        // A truncated PR edit is not parseable. Keep its known operation rather
        // than a fragment of source text with no usable action field.
        const action = (input as Row).action
        const stored =
          t === 'github.pull_request' &&
          evidence.length > 600 &&
          ['update', 'check', 'open', 'inspect'].includes(action)
            ? JSON.stringify({ action })
            : evidence.slice(0, 600)
        p.run('insert or replace into toolkit_failure_inputs values(?,?)', key, stored)
      }
      const repeats =
        c.actor === 'agent' && !inv.turnEnded && kind !== 'transient' ? similarFailures(p, c.run, t, key) : 0
      if (repeats > 2)
        result.summary = clipSummary(result.summary, summaryLimit - changeApproach.length) + changeApproach
    }
    if (
      inv.pluginGrant &&
      !inv.pluginGrant.startsWith('task/') &&
      (result.outcome === 'ok' || result.outcome === 'failed')
    )
      recordPluginRead(p, c.member, t, inv.pluginGrant, key, result.outcome === 'ok')
    recordAgentOperation(p, c, t, input, key, result.outcome, inv.handoffReason)
  })
  // After the commit, because a storage error can roll back the whole transaction even when it is caught.
  recordSideCall(p, c, { id: key, tool: t, input, result, at: finished })
  if (c.actor === 'agent')
    observeCall(p, c.run, {
      id: key,
      tool: t,
      input: (input ?? {}) as Row,
      outcome: result.outcome,
      refs: provenance,
      plugin: !isCoreTool(t),
      effect: connectedTool(t)?.spec.verb === 'write' ? 'publish' : undefined,
      guest: !!(c.externalConversation || c.telegramGuestLevel),
      unsandboxed: () => t === 'computer.terminal' || (t === 'computer.run' && fullAccessRun(p, c)),
      scheduled: !!c.scheduled,
      at: finished,
    })
}
