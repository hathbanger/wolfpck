import { Card, type Row } from '../cards'
import type { ShellState } from './useShell'
import type { ChatEventsState } from './chatEvents'
import type { PackSnapshotState } from './usePackSnapshot'
import type { ActionsState } from './useActions'
import type { NavigationState } from './useNavigation'
import type { TranscriptViewState } from './useTranscriptView'
import { approvalCard } from './approvalCard'
import { reportCard } from './reportCard'

export function decisionCards({
  shell,
  view,
  feed,
  navigation,
  actions,
  talk,
}: {
  shell: ShellState
  view: TranscriptViewState
  feed: PackSnapshotState
  navigation: NavigationState
  actions: ActionsState
  talk: ChatEventsState
}) {
  const { data, pack, member, E } = shell
  const { maintenance } = feed
  const { answerAssignment, act } = actions
  const { tasks } = talk
  function decisionContent(e: Row, inChat = false) {
    return e.kind === 'card' ? (
      <Card
        key={e.body.id}
        card={data?.cards.find((c: Row) => c.id === e.body.id)!}
        pack={pack}
        packName={data?.pack.name!}
        agent={member(e.author)?.name ?? ''}
        resume={tasks.find((task) => task.id === e.task)?.input}
        maintenance={maintenance}
        answerAssignment={answerAssignment}
        act={act}
        fail={E}
      />
    ) : e.kind === 'approval' ? (
      approvalCard({ shell, navigation, actions, e })
    ) : e.kind === 'report' ? (
      reportCard({ shell, view, actions, talk, e, inChat })
    ) : null
  }
  return { decisionContent }
}

export type DecisionCardsState = ReturnType<typeof decisionCards>
