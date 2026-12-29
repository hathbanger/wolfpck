import { CouncilBar } from '../Council'
import type { Row } from '../cards'
import { setOwnerInput } from '../owner-inputs'
import { councilOutputStatus } from '../CouncilDetails'
import type { ShellState } from './useShell'
import type { CouncilRoomState } from './useCouncilRoom'
import type { NavigationState } from './useNavigation'
import type { OverlaysState } from './useOverlays'
import type { ActionsState } from './useActions'
import type { ComposerDraftState } from './useComposerDraft'

export function CouncilHeader({
  shell,
  overlays,
  compose,
  navigation,
  actions,
  sittings,
}: {
  shell: ShellState
  overlays: OverlaysState
  compose: ComposerDraftState
  navigation: NavigationState
  actions: ActionsState
  sittings: CouncilRoomState
}) {
  const { council, page, agents, data, thread, pack, E } = shell
  const { setVerdict, setWatchLinks } = overlays
  const { draft, S } = compose
  const { nav, M } = navigation
  const { act } = actions
  const {
    councilMembers,
    councilSession,
    councilMurmurs,
    councilReadings,
    councilHearing,
    councilDocket,
    inviteOutsideAgent,
    currentCouncilOutput,
    showCouncilPanel,
  } = sittings
  return (
    council &&
    page === 'Chats' && (
      <CouncilBar
        agents={agents}
        members={councilMembers}
        artifacts={(data?.councilArtifacts ?? []).filter((x: Row) => x.council === council.id)}
        council={council}
        sessions={(data?.councils ?? [])
          .filter((c: Row) => c.series === council.series)
          .sort((a: Row, b: Row) => a.number - b.number)
          .map((c: Row) => ({
            ...c,
            phase: (data?.councilSessions ?? []).filter((x: Row) => x.council === c.id).at(-1)?.phase,
          }))}
        openSession={nav}
        session={councilSession}
        turns={(data?.councilTurns ?? []).filter((x: Row) => x.session === councilSession?.id)}
        murmurs={councilMurmurs}
        latest={(data?.councilReports ?? []).filter((r: Row) => r.session === councilSession?.id).at(-1)}
        verdict={() => setVerdict(thread)}
        temperature={
          councilReadings.length
            ? Math.round(councilReadings.reduce((a, b) => a + b, 0) / councilReadings.length)
            : undefined
        }
        pack={pack}
        fail={E}
        addIssue={async (issue) => !!(await act('councilIssue', { thread, issue }))}
        seatDelegate={async (markdown) => !!(await act('councilSeat', { thread, markdown }))}
        newSession={async (title) => {
          const id = await act('councilSession', { thread, title })
          if (id) nav(id)
          return !!id
        }}
        assess={async () => {
          const objective =
            draft.trim() || 'Evaluate the attached proposal from each lens and tell me whether we should pursue it.'
          if (await act('councilAssess', { thread, objective, suppressLinkPreview: compose.suppressLinkPreview })) {
            S('')
            setOwnerInput(pack, 'draft:' + thread, '')
          }
        }}
        report={() => void act('councilReport', { thread })}
        hearing={councilHearing?.state === 'open' ? councilHearing : undefined}
        answered={councilDocket.filter((d: Row) => d.answer).length + ' of ' + councilDocket.length + ' answered'}
        invite={inviteOutsideAgent}
        watchLinks={() => setWatchLinks(thread)}
        seatInterviews={() => M('Seat interviews')}
        issueOutput={currentCouncilOutput ? councilOutputStatus(currentCouncilOutput.state) : undefined}
        showIssueOutput={() => showCouncilPanel('Issue output')}
      />
    )
  )
}
