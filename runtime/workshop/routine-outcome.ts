import { toolId, toolSpec } from '../toolkit/contracts.ts'
import type { Pack } from '../store.ts'
import { commandCenterPack } from '../command-center-id.ts'
import { modelEvaluationInput } from './model-evaluation-schema.ts'

type Level = 'confirmed' | 'checked' | 'unverified' | 'attention' | 'waiting'
const result = (level: Level, label: string, reason: string) => ({ level, label, reason })
type Run = {
  task: string | null
  member: string
  kind: string
  page: string | null
  comparison: boolean
  slack: boolean
  leadership: boolean
}

// Follow the source receipt to the exact event in the receiving Pack. A row
// in the sender's database alone cannot establish that the copy is readable.
function leadershipOutcome(p: Pack, packs: Pack[], run: Run) {
  const destinations = p.rows(
    `select role,pack,thread,event from routine_leadership_deliveries
    where task=? and token=?`,
    run.task,
    run.page,
  )
  const seen = new Set<string>()
  for (const d of destinations) {
    const target = d.role === 'chief' ? commandCenterPack : p.id
    const dest = packs.find((item) => item.id === d.pack && item.id === target)
    if (!dest) continue
    const event = dest.rows(
      `select 1 from events e join active_threads t on t.id=e.thread and t.peer is null
      where e.id=? and e.thread=? and e.kind='text' and e.author=case when ?='chief' then t.owner else ? end
        and e.body->>'$.routinePageReport.sourcePack'=? and e.body->>'$.routinePageReport.sourceTask'=?
        and e.body->>'$.routinePageReport.role'=? and e.body->>'$.routinePageReport.token'=?
        and not exists(select 1 from hidden_messages h where h.event=e.id)
        and not context_expired(e.body->>'segment') and not expired_task(e.task)`,
      d.event,
      d.thread,
      d.role,
      run.member,
      p.id,
      run.task,
      d.role,
      run.page,
    )
    if (event.length) seen.add(d.role)
  }
  if (seen.has('alpha') && seen.has('chief'))
    return result(
      'confirmed',
      run.slack ? 'All copies delivered' : 'Both copies delivered',
      run.slack
        ? 'The Alpha and Chief chats contain the report. Slack confirmed its own copy for this run.'
        : 'The Alpha and Chief chats each contain this run’s Page. This confirms delivery only.',
    )
  return result(
    'attention',
    'Copy missing',
    !seen.size
      ? 'Neither destination has a visible receipt for this Page.'
      : (seen.has('alpha') ? 'Chief' : 'Alpha') + ' has no visible receipt for this Page.',
  )
}

function comparisonOutcome(p: Pack, run: Run) {
  const missing = result(
    'attention',
    'Incomplete comparison',
    'Check the saved grade, both worker replies and their standard-tier usage before counting this case.',
  )
  const [record, ...extra] = p.rows(
    `select e.body from model_evaluation_records e join segments s on s.id=e.segment and s.task=e.task
    where e.task=? and e.evaluator=? and e.provenance='gauge_recorded' and json_valid(e.body)
      and not exists(select 1 from hidden_messages h where h.event=e.source_event)`,
    run.task,
    run.member,
  )
  if (!record || extra.length) return missing
  const parsed = modelEvaluationInput.safeParse(JSON.parse(record.body))
  if (!parsed.success || parsed.data.cases !== 1) return missing
  const workers = p.rows(
    `select t.id,t.owner,w.binding from tasks t join model_evaluation_workers w on w.task=t.id
    join active_threads th on th.id=t.thread join active_agents a on a.id=t.owner
    join consultations c on c.child=t.id join events e on e.id=c.answer and e.task=t.id and e.thread=t.thread and e.author=t.owner
    where t.parent=? and t.state='completed' and json_valid(w.binding) and not expired_task(t.id) and not context_expired(e.body->>'segment')
    and not exists(select 1 from hidden_messages h where h.event in (c.request,e.id))`,
    run.task,
  )
  if (workers.length !== 2 || workers[0].owner === workers[1].owner) return missing
  const { baseline, candidate } = parsed.data
  for (const sample of [baseline, candidate]) {
    const worker = workers.find((w) => {
      const binding = JSON.parse(w.binding)
      return (
        sample.provider === binding.provider &&
        sample.model === binding.model &&
        (sample.effort ?? null) === (binding.effort ?? null)
      )
    })
    if (!worker || sample.attempted !== 1) return missing
    const usage = p.rows(
      'select provider,model,effort,tier,member,outcome,measured from model_usage where task=?',
      worker.id,
    )
    if (
      !usage.some((u) => u.outcome === 'ok') ||
      usage.some(
        (u) =>
          u.member !== worker.owner ||
          u.provider !== sample.provider ||
          u.model !== sample.model ||
          u.effort !== (sample.effort ?? null) ||
          u.tier !== 'standard' ||
          u.measured !== 1,
      )
    )
      return missing
    workers.splice(workers.indexOf(worker), 1)
  }
  if (!baseline.accepted || !candidate.accepted)
    return result(
      'attention',
      'Comparison failed',
      'One or both answers failed the evaluator’s criteria. Keep this failure in the record.',
    )
  return result(
    'confirmed',
    'Comparison recorded',
    'The saved grade matches two worker replies and both measured usage records. The evaluator accepted both answers.',
  )
}

// Count only recorded reads on this task, never discovery, writes, or
// activity from a different task in the same conversation.
function sourceRead(tool: string) {
  if (['pack.schema', 'toolkit.list', 'toolkit.check', 'computer.tools', 'computer.output'].includes(tool)) return false
  try {
    return ['read', 'verify', 'inspect'].includes(toolSpec(toolId(tool)).permission)
  } catch {
    return false
  } // A removed extension cannot substantiate the read.
}

function reportOutcome(p: Pack, run: Run) {
  const calls = p.rows(
    `select k.tool,k.outcome from tasks t join segments s on s.task=t.id and s.thread=t.thread
    join kit_activity k on k.root=t.root and k.run=s.id and k.session=t.thread and k.member=t.owner
    where t.id=? and t.owner=? and k.actor='agent' and k.finished is not null`,
    run.task,
    run.member,
  )
  const success = calls.filter((c) => c.outcome === 'ok')
  if (success.some((c) => c.tool === 'work.proof')) {
    const checks = p.rows(
      `select m.body->>'status' status
      from tasks t join live_messages m on m.author=t.owner and m.thread=t.thread
      cross join json_each(m.body,'$.rows') r
      join kit_activity k on k.id=substr(r.value->>'value',instr(r.value->>'value',' · ')+3)
      join segments s on s.id=k.run and s.task=t.id and s.thread=t.thread
      where t.id=? and m.writer='native' and m.app='Verification' and m.source like 'work-proof/%'
        and k.root=t.root and k.member=t.owner and k.session=t.thread and k.outcome='ok' and k.finished<=m.updated
        and r.value->>'label'='Evidence' and r.value->>'value'=k.tool||' · '||k.id
        and not exists(select 1 from hidden_messages h where h.event in (m.id,m.anchor))`,
      run.task,
    )
    if (checks.some((c) => c.status === 'blocked'))
      return result(
        'attention',
        'Check failed',
        'A verification attempt for this run could not confirm the requested result.',
      )
    if (checks.some((c) => c.status === 'succeeded'))
      return result(
        'checked',
        'Evidence attached',
        'The wolf linked a successful read from this run. Its conclusion still needs independent review.',
      )
  }
  if (run.page)
    return result(
      'checked',
      'Page published',
      'A published Page matches this run and wolf. Publication alone cannot show whether someone acted on it.',
    )
  const reads = success.filter((c) => sourceRead(c.tool)).length
  const failures = calls.length - success.length
  if (reads)
    return result(
      'checked',
      'Source checked',
      reads +
        ' successful source ' +
        (reads === 1 ? 'read' : 'reads') +
        ' on this run. ' +
        (failures
          ? failures + ' other tool ' + (failures === 1 ? 'call did not succeed.' : 'calls did not succeed.')
          : 'Check the conclusions against the source before acting.'),
    )
  if (
    success.some((c) => c.tool === 'team.consult') &&
    p.rows(
      `select 1 from tasks t join consultations c on c.child=t.id
    join events e on e.id=c.answer and e.task=t.id and e.author=t.owner
    join active_threads th on th.id=t.thread join active_agents a on a.id=t.owner
    where t.parent=? and t.state='completed' and not expired_task(t.id)
     and not context_expired(e.body->>'segment') and not exists(select 1 from hidden_messages h where h.event in (c.request,e.id))`,
      run.task,
    ).length
  )
    return result(
      'checked',
      'Teammate replied',
      'A teammate completed a consultation and returned a visible answer on this run. Check the report before relying on it.',
    )
  if (success.some((c) => c.tool === 'computer.run'))
    return result(
      'unverified',
      'Command ran',
      'A local command finished. There is no linked verification of the result. Choose “Show evidence” to request a check next time.',
    )
  return result(
    'unverified',
    'No supporting evidence',
    failures
      ? 'A tool did not finish successfully and no source read was confirmed. Check the source before relying on this result.'
      : 'The report has no linked source read or receiving receipt.',
  )
}

// These are observations about the exact run. Neither a completion nor an
// owner preference is evidence of a downstream effect or a quality grade.
export function routineOutcome(p: Pack, packs: Pack[], run: Run) {
  if (run.kind === 'Restricted')
    return result(
      'attention',
      'Source unavailable',
      'The original source is hidden, revoked or no longer accessible. Only the run receipt remains.',
    )
  if (run.kind === 'No evaluation')
    return result(
      'attention',
      'No saved grade',
      'Check the preceding receipt and the worker records before another comparison.',
    )
  if (run.kind === 'Unconfirmed')
    return result('attention', 'Delivery uncertain', 'Check the destination before resending.')
  if (run.kind === 'Stopped early' || run.kind === 'Missing' || run.kind === 'Overdue')
    return result('attention', 'No final result', 'Check the run history before deciding whether to retry.')
  if (!run.task || run.kind === 'In progress')
    return result('waiting', 'Awaiting result', 'Evidence is checked when a scheduled run finishes.')
  if (run.comparison) return comparisonOutcome(p, run)
  if (run.leadership)
    return run.page
      ? leadershipOutcome(p, packs, run)
      : result(
          'attention',
          'No Page to deliver',
          'This routine sends Pages to the Alpha and Chief. No published Page was found for this run.',
        )
  if (run.slack)
    return result('confirmed', 'Slack delivery recorded', 'The Slack receipt matches this exact run and Page.')
  return reportOutcome(p, run)
}
