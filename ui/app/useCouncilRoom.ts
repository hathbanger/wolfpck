import type { Row } from '../cards'
import { councilTitle } from '../../runtime/council-title.ts'
import { defaultCouncilSettings } from '../../runtime/council-settings'
import { hasCouncilResults } from '../council-results'
import type { ShellState } from './useShell'
import type { OverlaysState } from './useOverlays'
import type { TranscriptViewState } from './useTranscriptView'
import type { ActionsState } from './useActions'

export function useCouncilRoom({
  shell,
  overlays,
  view,
  actions,
}: {
  shell: ShellState
  overlays: OverlaysState
  view: TranscriptViewState
  actions: ActionsState
}) {
  const { council, data, group, ch, other, agent, page, inspected, pack, thread } = shell
  const { setCouncilDetailsTab, setInvite } = overlays
  const { selectInspection, transcriptReport, chatJump } = view
  const { act } = actions
  const councilMembers: Row[] = council ? (data?.councilMembers ?? []).filter((x: Row) => x.council === council.id) : []
  const councilSession: Row | undefined =
    council && (data?.councilSessions ?? []).filter((x: Row) => x.council === council.id).at(-1)
  const councilMurmurs: Row[] = (data?.councilMurmurs ?? []).filter((x: Row) => x.session === councilSession?.id)
  const councilTemperatures: Row[] = (data?.councilTemperatures ?? []).filter(
    (x: Row) => x.session === councilSession?.id,
  )
  const councilReadings: number[] = [...new Map(councilTemperatures.map((t: Row) => [t.member, t.value])).values()]
  const councilHearing: Row | undefined = (data?.councilHearings ?? [])
    .filter((x: Row) => x.session === councilSession?.id)
    .at(-1)
  const councilDocket: Row[] = (data?.councilDocket ?? []).filter((x: Row) => x.hearing === councilHearing?.id)
  const name = council
    ? councilTitle(council.name, council.subtitle).title
    : group
      ? group.title || 'Group conversation'
      : ch?.peer
        ? other?.name + ' & ' + agent?.name
        : agent?.name
  const currentCouncilSettings = data?.councilSettings?.[council?.series!] ?? defaultCouncilSettings
  const currentCouncilOutput = (data?.councilIssueOutputs ?? []).find((row: Row) => row.session === councilSession?.id)
  const councilPanelKey = council && 'council:' + council.series
  const councilPanelOpen = page === 'Chats' && !!councilPanelKey && inspected === councilPanelKey
  function showCouncilPanel(tab: 'Setup' | 'Issue output') {
    if (!councilPanelKey) return
    setCouncilDetailsTab(tab)
    if (!councilPanelOpen) selectInspection(councilPanelKey)
  }
  const latestCouncilReport = (data?.councilReports ?? [])
    .filter((r: Row) => r.session === councilSession?.id)
    .at(-1) as Row | undefined
  const councilReportKey = latestCouncilReport && pack + ':' + latestCouncilReport.id
  const councilHasResults =
    !!council &&
    hasCouncilResults(
      latestCouncilReport?.at,
      councilHearing && { state: councilHearing.state, joined: !!councilHearing.joined, opened: councilHearing.opened },
      councilSession?.phase,
    )
  const showCouncilResults =
    councilHasResults && transcriptReport !== councilReportKey && chatJump?.key !== pack + ':' + thread
  const inviteOutsideAgent = async () => {
    const result = await act('councilHearing', { thread })
    if (result) setInvite({ ...result, thread })
  }
  return {
    showCouncilResults,
    councilReportKey,
    name,
    councilPanelOpen,
    showCouncilPanel,
    councilMembers,
    councilSession,
    councilMurmurs,
    councilReadings,
    councilHearing,
    councilDocket,
    inviteOutsideAgent,
    currentCouncilOutput,
    councilHasResults,
    councilTemperatures,
    latestCouncilReport,
    currentCouncilSettings,
    councilPanelKey,
  }
}

export type CouncilRoomState = ReturnType<typeof useCouncilRoom>
