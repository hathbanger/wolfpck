import { type SpecialistContact, TeamConsultation } from '../TeamConsultation'
import type { Row } from '../cards'
import type { FoldHandoffsState } from './foldHandoffs'
import type { ChatRoundsState } from './chatRounds'
import type { ShellState } from './useShell'
import type { ActionsState } from './useActions'
import type { ChatEventsState } from './chatEvents'
import type { NavigationState } from './useNavigation'

export function handoffEntry({
  shell,
  navigation,
  actions,
  talk,
  work,
  folding,
  handoff,
  slot,
}: {
  shell: ShellState
  navigation: NavigationState
  actions: ActionsState
  talk: ChatEventsState
  work: ChatRoundsState
  folding: FoldHandoffsState
  handoff: { members: Map<string, Row>; events: Row[] }
  slot: Row
}) {
  const { member, data, thread } = shell
  const { nav } = navigation
  const { act } = actions
  const { forwardedTasks } = talk
  const { contactByChild } = work
  const { tasksById, outbox, cancelledRoots } = folding

  const errors = handoff.events.filter((event) => event.kind === 'error')
  const retryShown = new Set<string>()
  const peers: SpecialistContact[] = [...handoff.members.values()].map((consult) => {
    const child = tasksById.get(consult.child)
    const lead = tasksById.get(consult.continuation)
    const contact = contactByChild.get(consult.child)
    const delivery = outbox.get(contact?.body.id)?.state
    const stopped = child?.state === 'cancelled' || cancelledRoots.has(child?.root)
    const retry = [child, lead].find((task) => task && ['blocked', 'interrupted'].includes(task.state))
    const canRetry = !!retry && !retryShown.has(retry.id) && !stopped && !consult.unavailable
    if (canRetry) retryShown.add(retry.id)
    const answer = handoff.events.find(
      (event) => event.kind === 'orchestration_receipt' && event.body.target?.id === consult.answer,
    )
    return {
      id: consult.child,
      agent: member(consult.member) ?? data?.removed.find((a: Row) => a.id === consult.member),
      thread: contact?.body.pair ?? child?.thread,
      answer: !!consult.answer,
      answerEvent: answer?.body.target?.id,
      delivered: delivery === 'persisted',
      unavailable: consult.unavailable ?? (delivery === 'unknown' ? 'Delivery unconfirmed' : undefined),
      state: child?.state,
      criteria: child?.criteria,
      background: !!consult.background,
      recovery: canRetry
        ? {
            label: 'Retry ' + (member(retry.owner)?.name ?? 'agent') + '’s reply',
            run: () => act('retry', { id: retry.id }),
          }
        : undefined,
      followup:
        !stopped && lead?.state === 'completed' && forwardedTasks.has(lead.id)
          ? {
              label: 'Get ' + (member(lead.owner)?.name ?? 'the lead') + '’s take',
              run: () => act('finishConsultation', { thread, id: consult.child }),
            }
          : !stopped && lead?.state === 'waiting_for_teammate' && retry && retry.id === child?.id && !consult.answer
            ? { label: 'Continue with available replies', run: () => act('finishWithReplies', { id: lead.id, thread }) }
            : undefined,
    }
  })
  return (
    <TeamConsultation
      key={slot.id}
      id={slot.id}
      peers={peers}
      open={nav}
      aliases={handoff.events.slice(1).map((event) => event.id)}
      errors={errors.map((event) => String(event.body.text ?? '')).filter(Boolean)}
    />
  )
}
