import { commandCenterPack } from './command-center-id.ts'
import { bringBack } from './side-returns.ts'
import { sideSummaries } from './side-prompt.ts'
import { sideEntries } from './side-read.ts'
import { typedSide as typed } from './side-origin.ts'
import { sideById, sideSessionsOn, sideState, startSide, type SideSession } from './side-sessions.ts'
import { endSide } from './side-work.ts'
import { limits, type Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

// What the owner does with side sessions from the apps. Reading uses no model and wakes nobody.

/** Nothing was started. The app gives the typed text back with this reason. */
export class SideRefused extends Error {}

function shown(p: Pack, id: string): SideSession {
  const side = sideById(p, id)
  if (!side || !p.rows('select 1 from app_threads where id=?', side.parent).length)
    throw Error('This side session is not available.')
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

export const sideAlone = 'Send /side with its goal and files only, without a reply, a recipient or a selected item.'
export const sideNotChief = 'Chief doesn’t start side sessions. Send this in the chat of the agent that should do it.'
export const isSideCommand = (text: string) => typed.test(text)

/**
 * /side <goal>. The typed message is an owner message on a job that ends at once, and the session starts from that job.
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
  if (!sideSessionsOn(p)) throw new SideRefused('Side sessions are off in this Pack.')
  const chat = p.rows(
    'select owner from app_threads where id=? and peer is null and id not in (select id from groups)',
    thread,
  )[0]
  if (!chat) throw new SideRefused('Start a side session from an agent’s own chat.')
  const goal = typed.exec(text)?.[1]?.trim()
  if (!goal) throw new SideRefused('Say what it should get done: /side <goal>.')
  if (goal.length > 1000) throw new SideRefused('Keep the goal under 1,000 characters.')
  const { open, name } = p.one(
    `select a.name,(select count(*) from side_sessions where member=a.id and closed is null) open from agents a where a.id=?`,
    chat.owner,
  )
  if (open >= limits.openSideSessions)
    throw new SideRefused(
      `${name} already has ${open} open side sessions. Bring one back or stop one, then send this again.`,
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
  if (existing) throw new SideRefused(`A side session already works on this: ${side.goal}`)
  p.run('insert into commands values(?,?)', key, task)
  return task
}

export function listSides(p: Pack, thread: string) {
  p.one('select id from app_threads where id=?', thread)
  return {
    on: sideSessionsOn(p),
    sides: sideSummaries(p, thread, 40).map((side) => ({ ...side, thread: sideById(p, side.id)!.thread })),
  }
}

/** What a chat already shows of its own work: what was said and which tools ran, without their input and results. */
const visible = ({ input: _, result: __, inputCut: ___, resultCut: ____, details: _____, ...entry }: Row): Row => entry

const page = 60
/** The newest entries, or everything since an entry the app already shows. */
export function showSide(p: Pack, id: string, from?: number) {
  const side = shown(p, id)
  const entries = sideEntries(p, side)
  const start = from ?? Math.max(0, entries.length - page)
  return {
    id,
    thread: side.thread,
    goal: side.goal,
    state: sideState(p, side),
    subject: side.subject,
    open: !side.closed,
    entries: entries.slice(start).map(visible),
    from: start,
  }
}

export function ownerEndsSide(p: Pack, id: string, how: 'bring_back' | 'stop') {
  const side = shown(p, id)
  if (how === 'stop') endSide(p, side)
  else bringBack(p, side)
  return { state: sideState(p, sideById(p, id)!) }
}
