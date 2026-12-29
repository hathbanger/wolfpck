import type { Pack } from '../store.ts'
import { postNextQuestion } from '../open-questions.ts'
import { toolLabels } from '../tool-labels.ts'
import { openToolAccess } from '../toolkit/access.ts'
import type { Principal, Row } from '../toolkit/contracts.ts'
import { wentUnanswered } from '../unanswered-questions.ts'
import { decide } from './decide.ts'
import { mayAskToMerge, ownerRequest } from './owner-request.ts'
import { decisionLifetime, type ProposedAction } from './reader.ts'
import { switchedOffAt } from './refusals.ts'

/** One exact change. With no agents, it is the switch for the whole Pack, which only a card can turn on. */
export type GrantChange = { pack: string; packName: string; tool: string; agents: { id: string; name: string }[] }

export const turnOn = 'Turn it on'
export const turnOnForEveryone = 'Turn it on for everyone'
export const notNow = 'Not now'

export const grantSummary = ({ tool, agents, packName }: Pick<GrantChange, 'tool' | 'agents' | 'packName'>) => {
  const who = agents.map(({ name }) => name).join(' and ')
  return (
    `Turn on the tool ${tool} for the agent ${who} in the Pack ${packName}, and leave it on. ` +
    'It was switched off, so this changes a standing permission. ' +
    `It is approved only if they plainly want ${who} to have this access: they ask for the access, or they ask for this agent’s missing or blocked access to this tool to be fixed. ` +
    'Asking for work that would need the tool does not ask for the access, so that is not_asked. ' +
    'They must mean this tool and this agent. Naming the tool by what it does is enough. A different tool, agent or Pack is not this change, and an exception that covers this agent or tool holds it. ' +
    'If they ask for access without saying which tool, or could mean another agent, the decision is unclear. ' +
    'Access for one time, one job, a trial or a set period is less than this change, so the decision is unclear. ' +
    'A question about whether the agent has, needs or should have the access, a complaint that asks for nothing, a plan, or a wish to look into it first is not approval. ' +
    'If any remark could mean they want to decide later or see something first, the decision is unclear'
  )
}

export const grantAction = (change: GrantChange, chatWith: string): ProposedAction => ({
  kind: 'grant',
  summary: grantSummary(change),
  facts: {
    tool: change.tool,
    ...(toolLabels[change.tool] && { what_the_tool_does: toolLabels[change.tool] }),
    agent: change.agents.map(({ name }) => name).join(' and '),
    pack: change.packName,
    these_messages_are_written_to: chatWith,
  },
})

export type GrantAuthority =
  | { state: 'approved'; event: string }
  /** The owner wants it off, or said to hold it. Their words go only to the agent they wrote them to. */
  | { state: 'declined'; quote?: string }
  | { state: 'limited' }
  | { state: 'changed' }
  | { state: 'nobody' }
  | { state: 'ask'; why: string }

const sameChange = `json_extract(c.scope,'$.grant.pack')=? and json_extract(c.scope,'$.grant.tool')=? and json_extract(c.scope,'$.grant.agents')=json(?)`
const changeKey = (change: GrantChange) =>
  [change.pack, change.tool, JSON.stringify(change.agents.map(({ id }) => id))] as const

/** Whether the owner's own words ask for exactly this change. Anything short of a plain yes is a question for them. */
export async function grantAuthority(
  p: Pack,
  task: Row,
  target: Pack,
  change: GrantChange,
  scheduled: boolean,
  signal: AbortSignal,
): Promise<GrantAuthority> {
  const request = ownerRequest(p, task)
  if (!request || !mayAskToMerge(request, scheduled)) return { state: 'nobody' }
  if (request.readOnly) return { state: 'limited' }
  const last = request.said.findLast((one) => !one.limitsOnly)
  if (
    last?.text === notNow &&
    p.rows(
      `select 1 from cards c join events e on json_extract(e.body,'$.request')=c.id where e.id=? and ${sameChange}`,
      last.id,
      ...changeKey(change),
    ).length
  )
    return { state: 'declined' }
  if (!change.agents.length) return { state: 'ask', why: 'It is off for the whole Pack, so only you can turn it on.' }
  const { root, owner } = request.lead
  const chat = String(p.one('select name from agents where id=?', owner).name)
  const decision = await decide(
    p,
    {
      scope: { root, member: owner, task: task.id },
      action: grantAction(change, chat),
      said: () => {
        const now = ownerRequest(p, task)
        return now?.readOnly ? undefined : now?.said
      },
    },
    signal,
  )
  if (decision.unread === 'changed') return { state: 'changed' }
  if (decision.decision === 'held') {
    const from = request.said.filter((one) => decision.quote && one.text.includes(decision.quote))
    const lead = from.length > 0 && from.every((one) => one.limitsOnly === 'a teammate passing the work on')
    if (lead) return { state: 'limited' }
    const theirs = request.lead.id === task.id && from.some((one) => one.limitsOnly !== 'in another chat')
    return { state: 'declined', ...(theirs && { quote: decision.quote }) }
  }
  if (decision.decision !== 'approved' || !decision.quoted)
    return {
      state: 'ask',
      why:
        decision.unread === 'unavailable'
          ? 'Wolfpack could not check your messages for an approval just now.'
          : decision.expired
            ? 'You asked for this more than a day ago, so it needs a fresh yes.'
            : 'You have not clearly asked for this access.',
    }
  if (decision.waits_for.length) return { state: 'ask', why: 'You asked for this with a condition.' }
  const at = request.said.find((one) => one.id === decision.quoted)?.at
  const agents = change.agents.map(({ id }) => id)
  if (at === undefined || switchedOffAt(target, change.tool, agents) >= at)
    return { state: 'ask', why: 'It was turned off after you asked for it.' }
  return { state: 'approved', event: decision.quoted }
}

const epochs = (target: Pack, change: { tool: string; agents: readonly string[] }) =>
  Number(
    target.one(
      'select coalesce(sum(epoch),0) n from kit_epoch where resource=? and (?=0 or member in (select value from json_each(?)))',
      change.tool,
      change.agents.length,
      JSON.stringify(change.agents),
    ).n,
  )

export type GrantCard = { kind: 'tool'; pack: string; tool: string; agents: string[]; epoch: number; button: string }
/** A waiting card for the same change carries its id, so its answer also continues this job. */
export type Asked =
  { state: 'asked'; card: string } | { state: 'waiting'; card?: string } | { state: 'unanswered' | 'answered' }

const sameCards = (p: Pack, change: GrantChange) =>
  p.rows(
    `select c.id,c.state,c.task,t.root,(select max(e.at) from events e where e.author='owner' and json_extract(e.body,'$.request')=c.id) answered
      from cards c join tasks t on t.id=c.task join roots r on r.id=t.root
      where c.kind='input' and r.cancelled=0 and ${sameChange} order by c.rowid desc`,
    ...changeKey(change),
  )

/** Their own words settled it, so the open card has nothing left to ask. */
export function withdrawGrantCard(p: Pack, change: GrantChange) {
  for (const card of sameCards(p, change))
    if (p.run("update cards set state='cancelled' where id=? and state in ('pending','queued')", card.id).changes)
      postNextQuestion(p, card.task)
}

/** Posts one card for this exact change. The job keeps going with whatever does not need it. */
export function askToGrant(p: Pack, c: Principal, task: Row, target: Pack, change: GrantChange, why: string): Asked {
  return p.tx(() => {
    c.guard()
    const same = sameCards(p, change)
    const open = same.find(({ state }) => state === 'pending' || state === 'queued')
    if (open) return { state: 'waiting' as const, card: String(open.id) }
    // They answered this exact question in this job without turning it on. Asking again would not change that.
    if (same.some((card) => card.root === task.root && card.answered + decisionLifetime > Date.now()))
      return { state: 'answered' as const }
    if (
      p.rows(
        `select 1 from cards c where c.task=? and c.state in ('pending','queued') and json_extract(c.scope,'$.approval')=1`,
        task.id,
      ).length
    )
      return { state: 'waiting' as const }
    if (wentUnanswered(p, task.id)) return { state: 'unanswered' as const }
    const names = change.agents.map(({ name }) => name).join(' and ')
    const label = toolLabels[change.tool]
    const button = change.agents.length ? turnOn : turnOnForEveryone
    const card = p.askOwner(
      task,
      `Turn on ${label ? `“${label}”` : change.tool} for ${names || 'everyone in ' + change.packName}?`,
      [button, notNow],
      `If you choose “${button}”, it stays on until you turn it off, and the blocked work continues by itself.`,
      [`Tool: ${change.tool}`, `Pack: ${change.packName}`, why].join('\n\n'),
      undefined,
      true,
    )
    const agents = change.agents.map(({ id }) => id)
    const grant: GrantCard = {
      kind: 'tool',
      pack: change.pack,
      tool: change.tool,
      agents,
      epoch: epochs(target, { tool: change.tool, agents }),
      button,
    }
    p.run("update cards set scope=json_set(scope,'$.grant',json(?)) where id=?", JSON.stringify(grant), card)
    return { state: 'asked' as const, card }
  })
}

export function openGrant(target: Pack, { tool, agents }: { tool: string; agents: readonly string[] }) {
  if (agents.length) for (const agent of agents) openToolAccess(target, tool, agent)
  else openToolAccess(target, tool)
  target.run('update kit_settings set revision=revision+1')
}

/** Turns on what a card showed, unless the owner changed that switch after the card was made. */
export function openFromCard(target: Pack, grant: GrantCard) {
  if (grant.pack !== target.id || epochs(target, grant) !== grant.epoch) return false
  const active = grant.agents.every((id) => target.rows('select 1 from active_agents where id=?', id).length)
  if (active) openGrant(target, grant)
  return active
}

/** Runs in the same transaction as the owner's answer, so the job never continues without the access they gave. */
export function pressGrantCard(p: Pack, card: string, answer: string) {
  const grant = JSON.parse(p.one('select scope from cards where id=?', card).scope).grant as GrantCard | undefined
  if (grant?.kind === 'tool' && grant.pack === p.id && answer === grant.button) openFromCard(p, grant)
}
