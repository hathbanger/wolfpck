import { CouncilAssessments, CouncilBench, CouncilResults } from '../Council'
import { CouncilWatchLinks } from '../CouncilWatchLinks'
import { CouncilDocket, CouncilInvite } from '../CouncilHearing'
import type { Row } from '../cards'
import { CouncilVerdict } from '../CouncilVerdict'
import type { ShellState } from './useShell'
import type { CouncilRoomState } from './useCouncilRoom'
import type { OverlaysState } from './useOverlays'
import type { ActionsState } from './useActions'
import type { ChatTimelineEntriesState } from './chatTimeline'
import type { TranscriptViewState } from './useTranscriptView'

export function CouncilStage({
  shell,
  overlays,
  view,
  actions,
  sittings,
  lineup,
}: {
  shell: ShellState
  overlays: OverlaysState
  view: TranscriptViewState
  actions: ActionsState
  sittings: CouncilRoomState
  lineup: ChatTimelineEntriesState
}) {
  const { council, agents, thread, pack, data, E } = shell
  const { watchLinks, setWatchLinks, invite, setInvite, verdict, setVerdict } = overlays
  const { setTranscriptReport } = view
  const { act } = actions
  const {
    councilMembers,
    councilMurmurs,
    councilTemperatures,
    councilHearing,
    councilSession,
    showCouncilResults,
    latestCouncilReport,
    councilReportKey,
    inviteOutsideAgent,
  } = sittings
  const { timeline } = lineup
  return (
    <>
      {council && (
        <CouncilBench
          agents={agents}
          members={councilMembers}
          murmurs={councilMurmurs}
          temperatures={councilTemperatures}
          guest={councilHearing?.state === 'open' ? councilHearing : undefined}
        />
      )}
      {council && watchLinks === thread && (
        <CouncilWatchLinks pack={pack} thread={thread} name={council.name} close={() => setWatchLinks('')} />
      )}
      {invite?.thread === thread && (
        <CouncilInvite
          invite={invite}
          close={() => setInvite(undefined)}
          end={() => {
            void act('councilHearingEnd', { thread })
            setInvite(undefined)
          }}
        />
      )}
      {council &&
        councilSession &&
        verdict === thread &&
        (() => {
          const reports = (data?.councilReports ?? []).filter((r: Row) => r.session === councilSession.id)
          const report = reports.at(-1)
          return (
            <CouncilVerdict
              title={council.name + (council.title ? ' · ' + council.title : '')}
              objective={councilSession.objective ?? ''}
              members={councilMembers}
              agents={agents}
              temperatures={councilTemperatures}
              pack={pack}
              fail={E}
              assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === councilSession.id)}
              positions={(data?.councilPositions ?? []).filter((x: Row) => x.session === councilSession.id)}
              posts={(data?.councilPosts ?? []).filter((x: Row) => x.session === councilSession.id)}
              report={report && { ...report, at: reports[0].at }}
              brief={(data?.councilBriefs ?? []).find((b: Row) => b.report === report?.id)}
              events={timeline}
              streams={(data?.councilStreams ?? []).filter((x: Row) => x.thread === thread)}
              send={async (text) => {
                if (!(await act('message', { thread, text, key: crypto.randomUUID() })))
                  throw Error('The question was not sent.')
              }}
              close={() => setVerdict('')}
            />
          )
        })()}
      {council && showCouncilResults && latestCouncilReport && councilReportKey && (
        <CouncilResults
          key={councilReportKey}
          title={council.name + (council.title ? ' · ' + council.title : '')}
          report={latestCouncilReport}
          pack={pack}
          fail={E}
          verdict={() => setVerdict(thread)}
          transcript={() => setTranscriptReport(councilReportKey)}
          invite={councilSession?.phase === 'assessed' ? inviteOutsideAgent : undefined}
          pending={councilHearing?.state === 'open'}
          members={councilMembers}
          agents={agents}
          temperatures={councilTemperatures}
          assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === councilSession?.id)}
          positions={(data?.councilPositions ?? []).filter((r: Row) => r.session === councilSession?.id)}
          posts={(data?.councilPosts ?? []).filter((r: Row) => r.session === councilSession?.id)}
        />
      )}
    </>
  )
}

export function CouncilSide({ shell, sittings }: { shell: ShellState; sittings: CouncilRoomState }) {
  const { council, agents, data, thread } = shell
  const { councilSession, councilHearing, councilDocket, councilMembers, councilMurmurs, councilTemperatures } =
    sittings
  return (
    council &&
    councilSession && (
      <aside className="council-side" aria-label="Assessments">
        {councilHearing && <CouncilDocket hearing={councilHearing} docket={councilDocket} members={councilMembers} />}
        <CouncilAssessments
          live={councilSession.phase === 'assessing'}
          agents={agents}
          members={councilMembers}
          murmurs={councilMurmurs}
          temperatures={councilTemperatures}
          streams={(data?.councilStreams ?? []).filter((x: Row) => x.thread === thread)}
          assessments={(data?.councilAssessments ?? []).filter((a: Row) => a.session === councilSession.id)}
          positions={(data?.councilPositions ?? []).filter((x: Row) => x.session === councilSession.id)}
        />
      </aside>
    )
  )
}
