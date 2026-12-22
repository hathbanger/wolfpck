import type { Row } from '../cards'
import { TeamConsultation } from '../TeamConsultation'
import { Face } from '../Chrome'
import { ArrowUpRight } from 'lucide-react'
import type { ChatRoundsState } from './chatRounds'
import type { ChatEventsState } from './chatEvents'
import type { ShellState } from './useShell'
import type { NavigationState } from './useNavigation'
import type { ActionsState } from './useActions'
import type { ChatStatusState } from './chatStatus'

export function contactContent({
  shell,
  navigation,
  actions,
  talk,
  work,
  progress,
  e,
  data,
}: {
  shell: ShellState
  navigation: NavigationState
  actions: ActionsState
  talk: ChatEventsState
  work: ChatRoundsState
  progress: ChatStatusState
  e: Row
  data: NonNullable<ShellState['data']>
}) {
  const { member, thread } = shell
  const { nav } = navigation
  const { act } = actions
  const { tasks, forwardedTasks } = talk
  const { peersByChild, contactByChild } = work
  const { currentTask } = progress

  const round = peersByChild.get(e.task)
  if (round) {
    const lead = tasks.find((t) => t.id === (round.find((c) => !c.background) ?? round[0]).continuation)
    const peers = round.map((c) => {
      const contact = contactByChild.get(c.child)
      const id = c.member
      return {
        agent: member(id) ?? data?.removed.find((a: Row) => a.id === id),
        thread: contact?.body.pair,
        delivered: data?.outbox.some((o: Row) => o.id === contact?.body.id && o.state === 'persisted'),
        answer: !!c.answer,
        state: tasks.find((t) => t.id === c.child)?.state,
        criteria: tasks.find((t) => t.id === c.child)?.criteria,
        background: !!c.background,
        unavailable: c.unavailable ?? (!c.answer && lead?.state === 'cancelled' ? 'Job stopped' : undefined),
      }
    })
    return (
      <div className="handoff">
        <TeamConsultation peers={peers} open={nav} />
        {lead && ['interrupted', 'blocked'].includes(lead.state) && (
          <button className="followup-action" onClick={() => act('retry', { id: lead.id })}>
            Retry {member(lead.owner)?.name}’s reply
          </button>
        )}
        {lead?.state === 'waiting_for_teammate' && lead.id !== currentTask?.id && (
          <button className="followup-action" onClick={() => act('finishWithReplies', { id: lead.id, thread })}>
            Finish with available replies
          </button>
        )}
      </div>
    )
  }
  const consult = data?.consultations.find((c: Row) => c.child === e.task)
  const agent = member(e.body.to)?.name ?? 'teammate'
  const delivery = data?.outbox.find((o: Row) => o.id === e.body.id)?.state
  const child = tasks.find((t) => t.id === e.task)
  const report = data?.reports.find((r: Row) => r.task === e.task && r.status === 'proposed')
  const continuation = tasks.find((t) => t.id === (consult?.continuation ?? child?.parent))
  const blocked = [child, continuation].find((t) => t && ['blocked', 'interrupted'].includes(t.state))
  const stopped = child?.state === 'cancelled' || data?.roots.find((r: Row) => r.id === child?.root)?.cancelled
  return (
    <div className="handoff">
      <button className="activity" title="Open teammate conversation" onClick={() => nav(e.body.pair)}>
        <Face agent={member(e.body.to)} />
        {e.body.heldLabel
          ? delivery === 'persisted'
            ? agent + ' saved your message'
            : 'Sending a message to ' + agent
          : consult?.unavailable
            ? agent + ' · ' + consult.unavailable
            : report
              ? 'Review ' + agent + '’s report'
              : consult && child && blocked?.id === child.id
                ? 'No reply from ' + agent
                : delivery === 'persisted'
                  ? consult?.background
                    ? 'Assigned to ' + agent
                    : 'Asked ' + agent
                  : 'Contacting ' + agent + ' about it'}
        <ArrowUpRight size={14} />
        {['unknown', 'expired', 'cancelled'].includes(delivery!) && (
          <small>{delivery === 'unknown' ? 'Delivery unconfirmed' : delivery}</small>
        )}
      </button>
      {continuation?.state === 'completed' && !stopped && forwardedTasks.has(continuation.id) && (
        <button
          className="followup-action"
          onClick={() =>
            act('finishConsultation', {
              thread,
              id: consult!.child,
            })
          }
        >
          Get {member(continuation.owner)?.name}’s take
        </button>
      )}
      {consult && !consult.unavailable && blocked && !stopped && (
        <button className="followup-action" onClick={() => act('retry', { id: blocked.id })}>
          Retry {member(blocked.owner)?.name}’s reply
        </button>
      )}
      {consult &&
        !consult.unavailable &&
        !consult.answer &&
        child &&
        blocked?.id === child.id &&
        continuation?.state === 'waiting_for_teammate' &&
        !stopped && (
          <button className="followup-action" onClick={() => act('finishWithReplies', { id: continuation.id, thread })}>
            Continue without {agent}
          </button>
        )}
    </div>
  )
}
