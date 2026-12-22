import { routineOwnerOrigin } from '../chat-routines.ts'
import { chiefAssignmentOrigin } from '../command-center.ts'
import type { Pack } from '../store.ts'
import type { Row } from './contracts.ts'

export type OwnerExecution = {
  event: string
  instructions: string[]
  delegated: boolean
  updates: { event: string; revision: number; text: string }[]
}

// peopleOwner is set by the authenticated device boundary for local owner messages.
// Match the actual task input and event, never a speaker label or a later follow-up.
export function privateOwnerRequest(p: Pack, task: string) {
  return p.rows(
    `select e.id, t.input from tasks t
    join roots r on r.id=t.root and r.cancelled=0
    join active_agents a on a.id=t.owner
    join app_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
    join events e on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
    where t.id=? and t.parent is null and t.state!='cancelled'
      and json_extract(e.body,'$.peopleOwner')=1 and json_extract(e.body,'$.text')=t.input
      and json_extract(e.body,'$.lane') is not 'operator'
      and json_extract(e.body,'$.workingRequest') is null
      and not exists(select 1 from groups where id=h.id)
      and not exists(select 1 from slack_conversations where thread=h.id)
      and not exists(select 1 from hidden_messages where event=e.id) limit 1`,
    task,
  )[0]
}

// Reconstruct the chain from the receiving Pack on each use. A handoff can narrow
// the request. It cannot turn a teammate's question into an owner instruction.
export function ownerExecution(p: Pack, task: Row, scheduled: boolean): OwnerExecution | undefined {
  const child =
    task.parent &&
    p.rows(
      `select w.request, child.input, e.kind, e.body from work_handoffs w
    join tasks child on child.id=w.child and child.input=w.question
    join tasks lead on lead.id=child.parent and lead.root=child.root and lead.parent is null
    join events e on e.id=w.request and e.task=lead.id and e.thread=lead.thread
    where child.id=? and lead.id=? and not exists(select 1 from hidden_messages where event=e.id)
      and not exists(select 1 from kit_disabled where tool='team.consult')
      and not exists(select 1 from kit_denials where member in (lead.owner,child.owner) and resource='team.consult')
      and not exists(select 1 from public_issue_handoffs h where h.child=child.id)
      and not exists(select 1 from model_evaluation_workers where task=child.id)`,
      task.id,
      task.parent,
    )[0]
  if (task.parent && !child) return
  const lead = task.parent || task.id
  // Rebuild the same scope on a fresh claim, including after a process restart.
  // Never send the lead's private steering to a teammate or a permission case.
  const scope = (event: string, instructions: string[], delegated = true): OwnerExecution => ({
    event,
    instructions,
    delegated,
    updates: p.rows(
      `select event,revision,text from conversation_instructions
       where task in (?, ?, (select task from events where id=?)) order by rowid`,
      task.id,
      lead,
      event,
    ) as OwnerExecution['updates'],
  })
  // The host quotes the selected excerpt when compiling a teammate's question.
  // It can only restrict what the independently checked original requested.
  const step = child ? [String(child.input).match(/“([^“”]+)”/u)?.[1] ?? child.input] : []
  if (scheduled) {
    const origin = routineOwnerOrigin(p, lead, child ? 'team.consult' : '')
    if (!origin) return
    const body = JSON.parse(origin.ownerBody)
    if (body.lane === 'operator' || (body.peopleOwner !== 1 && body.ownerRoutineEditor !== true)) return
    if (child && (child.kind !== 'routine_handoff' || JSON.parse(child.body).origin !== origin.origin)) return
    // The routine editor prefixes its saved instruction with a generated cadence.
    const original =
      body.ownerRoutineEditor === true ? origin.original.split('\n\n').slice(1).join('\n\n') : origin.original
    return scope(origin.origin, [original, origin.instruction, ...step])
  }
  const owner = privateOwnerRequest(p, lead)
  if (owner && (!child || owner.id === child.request)) return scope(owner.id, [owner.input, ...step], !!child)
  const chief = chiefAssignmentOrigin(p, lead)
  if (chief?.signedOwner && (!child || chief.event === child.request))
    return scope(chief.event, [chief.original, chief.request, ...step])
}

// Only a complete, affirmative request can confer a temporary plugin read.
// Never scan arbitrary prose or pasted material for a matching phrase.
function pluginReadSubject(instruction: string) {
  const text = instruction
    .trim()
    .toLowerCase()
    .replace(/[ \t]+/g, ' ')
    .replace(/[.!?]+$/, '')
  const request =
    /^(?:(?:can|could|will|would) you |i (?:need|want) you to )?(?:please )?(?:read|inspect|retrieve|audit|list|check|search|compare|show(?: me)?|monitor|review|verify|report(?: on)?|which|what|find|scan|fetch|coordinate a check of) (.+)$/u.exec(
      text,
    )
  if (!request) return
  const subject = request[1]
    .replace(
      /(?:[,.]? (?:without changing anything|do not change (?:anything|plugins|extensions)|with a teammate|please|now))$/u,
      '',
    )
    .replace(
      / (?:daily|weekly|hourly|every (?:\d+|five|ten|fifteen|thirty) (?:minutes|hours|days))(?: for (?:an?|\d+) (?:hours?|days?|weeks?))?$/u,
      '',
    )
  if (!/\b(?:plugins?|extensions?)\b/u.test(subject)) return
  if (
    !subject
      .split(/[, ]+/u)
      .every((word) =>
        /^(?:the|my|our|all|both|and|are|is|which|what|currently|live|local|installed|enabled|disabled|available|plugins?|extensions?|catalog(?:ue)?|registry|inventory|updates?|in|on|for|wolfpack|workshop)$/u.test(
          word,
        ),
      )
  )
    return
  // A filter ("for installed plugins") cannot add a second data source.
  return subject.split(' for ', 1)[0]
}

function requestsSource(target: string, resource: string) {
  // Resolve named sources across the whole request before interpreting modifiers.
  // "Installed and enabled" filters one catalog even when joined by "and".
  const catalog = /\b(?:catalog(?:ue)?|registry)\b/u.test(target)
  const inventory = /\binventory\b/u.test(target)
  if (catalog && inventory)
    return /\b(?:(?:catalog(?:ue)?|registry) and (?:the )?(?:installed )?(?:plugin )?inventory|inventory and (?:the )?(?:live )?(?:plugin )?(?:catalog(?:ue)?|registry))\b/u.test(
      target,
    )
  if (catalog) return resource === 'workshop.plugin_catalog'
  if (inventory) return resource === 'workshop.plugin_inventory'
  // With no named source, allow unambiguous requests such as "list installed plugins".
  const installed = /\b(?:installed|enabled|disabled)\b/u.test(target)
  const available = /\b(?:available|updates?)\b/u.test(target)
  if (installed === available) return false
  return resource === (installed ? 'workshop.plugin_inventory' : 'workshop.plugin_catalog')
}

// Steering ends this revision's temporary grant. A new task has its own scope.
export function requestedPluginRead(execution: OwnerExecution, resource: string) {
  if (resource !== 'workshop.plugin_inventory' && resource !== 'workshop.plugin_catalog') return false
  if (execution.updates.length) return false
  return execution.instructions.every((instruction) => {
    const text = pluginReadSubject(instruction)
    return !!text && requestsSource(text, resource)
  })
}
