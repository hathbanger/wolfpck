import { handRunOrigin, routineOwnerOrigin } from '../chat-routines.ts'
import { chiefAssignmentOrigin } from '../command-center.ts'
import { chainBriefs } from '../lead-brief.ts'
import { ownerSinceFork, sideOfJob } from '../side-origin.ts'
import type { Pack } from '../store.ts'
import { withoutAgentBackground } from '../order-background.ts'
import type { Row } from './contracts.ts'
import { approvedPlans, handoffChain, ownerAnswers } from './owner-chain.ts'

export type OwnerExecution = {
  // The owner's answers and the whole plans they said yes to. They can only limit delegated work.
  answers: string[]
  // What each lead wrote when passing the work on. It can only limit, and never permits.
  briefs: string[]
  event: string
  instructions: string[]
  delegated: boolean
  // It rests on a routine the owner ran by hand, which gives no more than its scheduled run.
  byHand?: true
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
  const chain = task.parent ? handoffChain(p, task.id) : { lead: String(task.id), links: [] }
  if (!chain) return
  const lead = chain.lead
  // The first handoff is the one that answers the owner's message.
  const child = chain.links.at(-1)
  // Rebuild the same scope on a fresh claim, including after a process restart.
  // Never send the lead's private steering to a teammate or a permission case.
  const scope = (event: string, instructions: string[], delegated = true): OwnerExecution => ({
    event,
    instructions,
    delegated,
    briefs: chainBriefs(p, String(task.id)).flatMap(({ note }) => note ?? []),
    answers: chain.links.length
      ? [lead, ...chain.links.map((link) => String(link.id))].flatMap((id) => [
          ...ownerAnswers(p, id),
          ...approvedPlans(p, id, true).map((plan) => plan.text),
        ])
      : [],
    updates: p.rows(
      `select event,revision,text from conversation_instructions
       where task in (select value from json_each(?)) or task=(select task from events where id=?) order by rowid`,
      JSON.stringify([lead, ...chain.links.map((link) => link.id)]),
      event,
    ) as OwnerExecution['updates'],
  })
  // The host quotes the selected excerpt when compiling a teammate's question.
  // Every link can only restrict what the independently checked original requested.
  const step = chain.links.map((link) => String(link.input).match(/“([^“”]+)”/u)?.[1] ?? String(link.input)).reverse()
  const side = sideOfJob(p, p.one('select * from tasks where id=?', lead))
  if (side) {
    const origin = ownerExecution(p, p.one('select * from tasks where id=?', side.origin), scheduled)
    if (!origin) return
    // The words that started it stay a limit when the goal is changed later.
    const { input } = p.one('select input from tasks where root=? order by rowid limit 1', side.root)
    const own = scope(origin.event, [...origin.instructions, String(input), ...step])
    return {
      ...own,
      ...(origin.byHand && { byHand: true as const }),
      briefs: [...origin.briefs, ...own.briefs],
      // The session has the rights of the job that started it, as its main chat has. What the owner writes later reaches
      // it word for word in its prompt. A teammate working for it does not see those chats, so it is held to them here.
      answers: [
        ...origin.answers,
        ...(chain.links.length ? ownerSinceFork(p, side, 'instructions') : []),
        ...own.answers,
      ],
      updates: origin.updates,
    }
  }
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
  const byHand = handRunOrigin(p, lead)
  if (byHand && (!child || byHand.event === child.request))
    return { ...scope(byHand.event, [byHand.instruction, ...step], !!child), byHand: true }
  const chief = chiefAssignmentOrigin(p, lead)
  if (chief?.signedOwner && (!child || chief.event === child.request))
    return scope(chief.event, [chief.original, chief.request, ...step])
}

// A delegated command line can change anything, so any limit on changes in the owner's words,
// a later correction or a handoff step holds it back. "Without changing anything else" still
// asks for the change itself. Unclear wording is treated as a limit.
const restraint =
  /\b(?:without|do not|don['’]?t|must not|should not|shouldn['’]?t|never|not|no|avoid)\s+(?:[\w’']+\s+){0,3}?(?:chang|modif|edit|touch|alter|updat|delet|remov|writ|install|restart|deploy|fix|repair)\w*(?![^.!?\n]{0,30}\b(?:else|other)\b)|\b(?:chang|modif|edit|touch|alter)\w*\s+nothing\b(?!\s+else)|\bread[- ]only\b|\b(?:just|only)\s+(?:a\s+)?look\b|\blook(?:ing)?[- ]only\b|\bhands[- ]off\b/iu

// "Skip it when its relay is not installed" describes a state, so it limits nothing.
const stateCondition =
  /\b(?:if|when|because|since)\s+(?:(?!(?:not|never|no|without|don['’]?t|avoid)\b)[\w’'-]+\s+){1,6}?(?:is|are|was|were)\s+not\s+(?:yet\s+)?(?:installed|deployed|fixed|repaired)\b/giu

const restrainsText = (text: string) => restraint.test(text.replace(stateCondition, ''))

/** The same for one message of the owner's own. */
export const messageRestrains = (text: string) => restrainsText(withoutAgentBackground(text))

// Only the owner's words are read this way. A teammate sets a limit with lookOnly, and the worker reads their wording.
export function restrainsChanges(execution: OwnerExecution) {
  return [
    withoutAgentBackground(execution.instructions[0]!),
    ...execution.updates.map((update) => update.text),
    ...execution.answers,
  ].some(restrainsText)
}

// A delegate's run ends when the request behind it changes. An answer to a question the work asked continues that
// request, unless it is the first word to limit changes.
export function sameOwnerExecution(before: OwnerExecution, now: OwnerExecution | undefined) {
  if (!now) return false
  const { answers: earlier, briefs: had, ...request } = before
  const { answers, briefs, ...current } = now
  if (JSON.stringify(request) !== JSON.stringify(current)) return false
  const left = [...answers]
  const kept = earlier.every((answer) => {
    const at = left.indexOf(answer)
    if (at >= 0) left.splice(at, 1)
    return at >= 0
  })
  // A lead may add to its brief on the same terms.
  const same = !left.length && briefs.length === had.length
  return (
    kept && had.every((brief) => briefs.includes(brief)) && (same || restrainsChanges(before) || !restrainsChanges(now))
  )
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
