import { commandCenterPack } from './command-center-id.ts'
import { bringBack } from './side-returns.ts'
import { sideSummaries } from './side-prompt.ts'
import { SideRefused, typedSide as typed } from './side-origin.ts'
import { sideRecord } from './side-read.ts'
import { sideById, sideSessionsOn, sideState, sideTask, startSide, type SideSession } from './side-sessions.ts'
import { ownerWaits, sideStatus } from './side-status.ts'
import { endSide, settleIdeas } from './side-work.ts'
import { limits, type Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

// What the owner does with side quests from the apps. Reading uses no model and wakes nobody.

export { SideRefused }

function shown(p: Pack, id: string): SideSession {
  const side = sideById(p, id)
  if (!side || !p.rows('select 1 from app_threads where id=?', side.parent).length)
    throw Error('This side quest is not available.')
  return side
}

/** A goal about one pull request makes that its subject, so nothing else works on it. */
function onlyPull(goal: string) {
  const pulls = new Set(
    (goal.match(/https:\/\/github\.com\/[^\s<>()"']+/gi) ?? []).flatMap((url) => {
      const link = githubItemLink(url.replace(/[.,;:!?]+$/, ''))
      return link?.kind === 'PR' ? [link.url] : []
    }),
  )
  return pulls.size === 1 ? [...pulls][0] : undefined
}

export const sideAlone = 'Send /quest with its goal and files only, without a reply, a recipient or a selected item.'
export const sideOnlyMessage =
  'Send a side quest a message, files, agent tags or a reply to one of its messages. Use the main chat for anything else.'
export const sideNotChief = 'Chief doesn’t start side quests. Send this in the chat of the agent that should do it.'
export const isSideCommand = (text: string) => typed.test(text)

/**
 * /quest <goal>, or /side as it was called first. The typed message is an owner message on a job that ends at once, and the session starts from that job.
 * So whatever asks what the owner said finds the message itself.
 */
export function ownerStartsSide(
  p: Pack,
  thread: string,
  key: string,
  text: string,
  from: { peopleOwner: boolean; connectedOwner: boolean },
): string {
  const prior = p.rows('select result from commands where id=?', key)[0]
  if (prior) return prior.result
  if (p.id === commandCenterPack) throw new SideRefused(sideNotChief)
  if (!sideSessionsOn(p)) throw new SideRefused('Side quests are off in this Pack.')
  const chat = p.rows(
    'select owner from app_threads where id=? and peer is null and id not in (select id from groups)',
    thread,
  )[0]
  if (!chat) throw new SideRefused('Start a side quest from an agent’s own chat.')
  const goal = typed.exec(text)?.[1]?.trim()
  if (!goal) throw new SideRefused('Say what it should get done: /quest <goal>.')
  if (goal.length > 1000) throw new SideRefused('Keep the goal under 1,000 characters.')
  const { open, name } = p.one(
    `select a.name,(select count(*) from side_sessions where member=a.id and kind='work' and closed is null) open from agents a where a.id=?`,
    chat.owner,
  )
  if (open >= limits.openSideSessions)
    throw new SideRefused(
      `${name} already has ${open} open side quests. Bring one back or stop one, then send this again.`,
    )
  const root = crypto.randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, text)
  const task = p.task(root, chat.owner, thread, text, 'completed')
  p.event(thread, task, 'owner', 'text', {
    text,
    requestKey: key,
    ...(from.peopleOwner && { peopleOwner: 1 }),
    ...(from.connectedOwner && { ownerReportAuthorized: 1 }),
  })
  const { side, existing } = startSide(p, { id: task, owner: chat.owner, thread }, { goal, subject: onlyPull(goal) })
  if (existing) throw new SideRefused(`A side quest already works on this: ${side.goal}`)
  p.run('insert into commands values(?,?)', key, task)
  return task
}

export function listSides(p: Pack, thread: string) {
  p.one('select id from app_threads where id=?', thread)
  return {
    on: sideSessionsOn(p),
    sides: sideSummaries(p, thread, 40).map((summary) => {
      const side = sideById(p, summary.id)!
      // Use timestamps from the same record as the detail panel, not the time the list was fetched.
      const { at } = p.one(
        `select max(at) at from (
          select max(e.at) at from events e where e.thread=?
            and not exists(select 1 from hidden_messages h where h.event=e.id)
          union all select max(at) from side_calls where side=?
          union all select max(at) from side_returns where side=?
          union all select max(max(at,coalesce(slept,at),coalesce(ended,at))) from side_waits where side=?
        )`,
        side.thread,
        side.id,
        side.id,
        side.id,
      )
      const { state: taskState } = sideTask(p, side)
      return {
        ...summary,
        thread: side.thread,
        ...sideStatus(p, side),
        lastActivity: new Date(Math.max(side.created, side.closed ?? 0, side.woken ?? 0, at ?? 0)).toISOString(),
        failed:
          taskState === 'failed' || (summary.state === 'resting' && ['blocked', 'interrupted'].includes(taskState)),
      }
    }),
  }
}

/** What a chat already shows of its own work: what was said and which tools ran, without their input and results. */
function visible(p: Pack, { entry, event }: ReturnType<typeof sideRecord>[number]): Row {
  const { input: _, result: __, inputCut: ___, resultCut: ____, details, ...shown } = entry
  if (shown.type === 'wait') return { ...shown, for: ownerWaits(p, shown.for) }
  const said = shown.type === 'text' && event ? { id: event.id } : {}
  if (!details) return { ...shown, ...said }
  return {
    ...shown,
    ...said,
    ...(details.quote && { quote: details.quote }),
    ...(details.mentions && { mentions: details.mentions }),
    ...(details.suppressLinkPreview && { suppressLinkPreview: true }),
    ...(whole.includes(shown.type) && { event: { ...event, kind: shown.type, author: shown.from, body: details } }),
    ...(details.sideGoal && { goal: true }),
    ...(details.sideMessage && { steered: true }),
    ...(details.watchNotice && { notice: true }),
    ...(details.deckResumed && { resumed: true }),
    ...(details.cause && { cause: details.cause }),
    ...(details.detail && { detail: details.detail }),
    ...(details.defaultView === 'full' && { full: true }),
  }
}
// Events the chat needs whole: cards the owner can answer, and files it opens by their event.
const whole = ['card', 'approval', 'report', 'upload']

const page = 60

/** The attempt the owner can retry: an idea that rests without having answered. */
const retryable = (p: Pack, side: SideSession) => {
  const { state, epoch } = sideTask(p, side)
  return side.kind === 'idea' && side.stage === 'returned' && ['blocked', 'interrupted'].includes(state)
    ? (epoch as number)
    : undefined
}

/** The newest entries, or everything since an entry the app already shows. */
export function showSide(p: Pack, id: string, from?: number) {
  const side = shown(p, id)
  const entries = sideRecord(p, side)
  const start = from ?? Math.max(0, entries.length - page)
  return {
    id,
    thread: side.thread,
    task: sideTask(p, side).id,
    goal: side.goal,
    started: new Date(side.created).toISOString(),
    ...(side.closed && { ended: new Date(side.closed).toISOString() }),
    state: sideState(p, side),
    ...sideStatus(p, side),
    subject: side.subject,
    open: !side.closed,
    ...(retryable(p, side) !== undefined && { retry: retryable(p, side) }),
    ...(side.met !== null && { met: side.met === 1 }),
    entries: entries.slice(start).map((entry) => visible(p, entry)),
    from: start,
  }
}

export function ownerEndsSide(p: Pack, id: string, how: 'bring_back' | 'stop') {
  // One that was just retried is at work, though it may still be marked as resting.
  settleIdeas(p, Date.now())
  const side = shown(p, id)
  // Either way the agent may not start it again by itself.
  if (!side.closed && !(side.kind === 'idea' && how === 'bring_back'))
    p.run("update side_sessions set stopped_by='owner' where id=?", id)
  // A resting idea has nothing running, but stopping it still means that the agent may not wake it.
  if (side.kind === 'idea' && how === 'stop' && side.stage === 'returned')
    p.run("update side_sessions set stage='stopped',stopped_by='owner' where id=?", id)
  else if (how === 'stop') endSide(p, side)
  else bringBack(p, side)
  return { state: sideState(p, sideById(p, id)!) }
}
