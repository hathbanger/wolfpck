import { beingChecked } from './answerable.ts'
import { conversationModelSettings } from './fast-conversation.ts'

import { activeBackups, recoveryPolicies } from './subscription-recovery.ts'
import { modelPlacementPolicies, modelPlacementReceipts } from './model-placement.ts'
import { councilSeriesSettings } from './council-settings.ts'
import { chiefChat } from './command-center.ts'
import { withGithubActivity } from './github-activity.ts'
import { actionReceipts } from './orchestration-receipts.ts'
import { conversationModes } from './conversation-profile.ts'
import { quietWatchCheck } from './task-visibility.ts'
import { liveMessageView } from './live-messages.ts'
import { serialIssueBatchView } from './issue-batches.ts'
import { packResidentState } from './pack-resident.ts'
import { conversationTasks, conversationTasksShown } from './conversation-work.ts'
import { auditorThread } from './workshop/homebase-audit.ts'
import { permissionsResident } from './workshop/permissions-resident.ts'
import { workshopAlphaThread } from './workshop/alpha.ts'
import { workshopIdentity } from './workshop/workspace.ts'
import { countWorkshopUpdates, inboxUpdates, pendingNotificationItems } from './pack-inbox.ts'
import { taskInboxView } from './task-inbox.ts'
import { chatMergeStatuses } from './github-watches.ts'
import { hearingSnapshot } from './council-hearing.ts'
import { archivedGroups, groupRoomSnapshot } from './group-room.ts'
import { routineChatState } from './routines.ts'
import { githubTriageReceipts } from './github-triage-actions.ts'
import { firstAssignments } from './first-assignment.ts'
import { storedWorkspace } from './pack-config.ts'
import { citationSegments } from './source-context.ts'
import { councilMurmurs, councilSittings, councilStreams } from './council.ts'
import { syncSeq } from './sync-feed.ts'
import { snapshotEvents } from './snapshot-events.ts'
import type { SQLInputValue } from 'node:sqlite'
import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'
import type {
  PackSnapshot,
  SnapshotCard,
  SnapshotConversationTurn,
  SnapshotEvent,
  SnapshotRoot,
  SnapshotTask,
} from './pack-snapshot.ts'

export const workshopNews = countWorkshopUpdates

// Live projections and the merge-receipt write stay on the owning daemon thread.
export function snapshotMain(p: Pack, workshop: Pack | undefined, commandCenter: Pack | undefined) {
  return {
    isWorkshop: p === workshop,
    workshopNews: workshop ? workshopNews(workshop) : 0,
    chief: p === commandCenter ? chiefChat(p)?.member : undefined,
    chatMergeStatuses: chatMergeStatuses(p),
    councilMurmurs: councilMurmurs(p),
    councilStreams: councilStreams(p),
    hearing: hearingSnapshot(p),
    group: groupRoomSnapshot(p),
  }
}
export type SnapshotMain = ReturnType<typeof snapshotMain>

type Stored<T, K extends keyof T> = Omit<T, K> & Record<K, string>
type StoredSnapshotEvent = Stored<SnapshotEvent, 'body'>
type StoredCard = Stored<SnapshotCard, 'scope'>
type StoredTurn = Stored<SnapshotConversationTurn, 'diagnostics'>
type StoredOperation = Stored<PackSnapshot['operations'][number], 'args'>
type StoredAssessment = Stored<PackSnapshot['councilAssessments'][number], 'body'>
const rows = <T = Row>(p: Pack, query: string, ...args: SQLInputValue[]) => p.rows(query, ...args) as T[]

export const snapshotWindow = 60
const finishedTask = "('completed','cancelled','failed')"
// Keep watch repair checkpoints in the task log, including older ones. Only their chat projection is quiet.
const watchCheckpoint = `(e.kind='status' and e.author='system' and json_type(e.body,'$.inputBudgetCheckpoint') is 'object'
  and exists(select 1 from watch_care_jobs j where j.task=e.task))`
export const visibleEvent = `(not exists(select 1 from issue_build_chat b where b.task=e.task) and not exists(select 1 from issue_build_tasks b where b.task=e.task)
  or (e.kind in ('card','text') and json_extract(e.body,'$.routedBuildQuestion')=1))
  and not ${watchCheckpoint}
  and (json_extract(e.body,'$.pair') is null or json_extract(e.body,'$.pair') in (select id from active_threads))`
const recentEvents = `select seq,thread,n from (select e.rowid seq,e.thread,row_number() over (partition by e.thread order by e.rowid desc) n
  from events e where e.thread in (select id from active_threads)) where n<=${snapshotWindow * 3 + 1}`
const pinnedEvents = `select e.rowid seq from events e where e.id in (select value from json_each(?))
  union select e.rowid from tasks t join events e on e.task=t.id and e.kind in ('card','approval','report') where t.state not in ${finishedTask}
  union select e.rowid from teammate_preferences x join events e on e.id=x.source
  union select e.rowid from owner_relays x join events e on e.id=x.source
  union select e.rowid from profile_facts x join events e on e.id=x.source`

function eventWindow(p: Pack, inbox: string[]) {
  const recent = p.rows(recentEvents)
  const crowded = new Set(recent.filter((row) => row.n > snapshotWindow * 3).map((row) => row.thread))
  const candidates = JSON.stringify(recent.filter((row) => row.n <= snapshotWindow * 3).map((row) => row.seq))
  const threads = new Map<string, Row[]>()
  const visible = p.rows(
    `select e.rowid seq,e.thread,e.id from events e where e.rowid in (select value from json_each(?)) and ${visibleEvent} order by e.rowid desc`,
    candidates,
  )
  for (const row of visible) {
    const rows = threads.get(row.thread) ?? []
    rows.push(row)
    threads.set(row.thread, rows)
  }
  // A busy watch can fill the entire candidate window. Look further back only in those threads so the
  // normal recent-events scan can still use the timeline index without reading every event body.
  for (const thread of crowded) {
    if ((threads.get(thread)?.length ?? 0) >= snapshotWindow) continue
    const older = p.rows(
      `select e.rowid seq,e.thread,e.id from events e where e.thread=? and ${visibleEvent} order by e.rowid desc limit ?`,
      thread,
      snapshotWindow + 1,
    )
    threads.set(thread, older)
    crowded.delete(thread)
  }
  const seqs = p.rows(pinnedEvents, JSON.stringify(inbox)).map((row) => row.seq as number)
  const cursors: Record<string, string> = {}
  for (const [thread, rows] of threads) {
    const shown = rows.slice(0, snapshotWindow)
    seqs.push(...shown.map((row) => row.seq))
    if (rows.length > snapshotWindow || crowded.has(thread)) cursors[thread] = shown.at(-1)!.id
  }
  return { seqs, cursors }
}

export function snapshotEventRows(p: Pack, scope: string, ...params: SQLInputValue[]) {
  return rows<StoredSnapshotEvent>(
    p,
    `select e.*,exists(select 1 from segments s join tasks t on t.id=s.task where ${citationSegments}) hasSources,exists(select 1 from hidden_messages hm where hm.event=e.id) as hidden,exists(select 1 from relay_decisions rd where rd.source=e.id) as relay_recorded,(select topic from teammate_preferences where source=e.id) as teammate_topic,(select group_concat(field, ', ' order by field) from profile_facts where source=e.id) as profile_field,
          exists(select 1 from github_watch_checks poll where poll.task=e.task) as watch_observation,
          case when e.kind='error' then (
            select json_extract(r.operation,'$.action') || coalesce(
              ' · ' || case json_extract(w.snapshot,'$.kind') when 'pull_request' then 'PR #' else 'Issue #' end || w.number,'')
            from app_requests r left join watch_details d on 'github:'||d.provider_id=json_extract(r.operation,'$.id')
            join github_watches w on w.id=d.watch or 'watch:'||w.id=json_extract(r.operation,'$.id')
            where r.task=e.task and r.thread=e.thread limit 1
          ) end as watch_action,c.result as sent_task,l.label as relay_label,a.name as relay_audience from events e left join owner_relays l on l.source=e.id left join agents a on a.id=l.audience join active_threads h on h.id=e.thread left join commands c on c.id=e.id
    where ${visibleEvent} and ${scope} order by e.rowid`,
    ...params,
  )
}

// A repair of a watched pull request runs beside the other work of its chat.
const followUp = 'exists(select 1 from watch_care_jobs c where c.task=t.id) as followUp'
// A card that is still being read against the wolf's lessons is not the owner's yet, so its job shows as running.
const checked = `${beingChecked()} as checked`
type ReadTask = SnapshotTask & { checked: number }
const shown = ({ checked, ...task }: ReadTask): SnapshotTask =>
  checked && task.state === 'waiting_for_input' ? { ...task, state: 'running' } : task

export function referencedTasks(p: Pack, events: Row[], open: boolean, workshop: boolean) {
  const ids = JSON.stringify([...new Set(events.map((event) => event.task).filter(Boolean))])
  const tasks = rows<ReadTask>(
    p,
    `select t.*,${followUp},${checked}${workshop ? ',exists(select 1 from dexter_jobs j where j.task=t.id) as automaticReview' : ''} from tasks t
    where t.thread in (select id from active_threads) and not ${quietWatchCheck}
    and (${open ? `t.state not in ${finishedTask} or ` : ''}t.id in (select value from json_each(?1))
      or t.id in (select parent from tasks where id in (select value from json_each(?1)))
      or t.id in (select continuation from consultations where child in (select value from json_each(?1)))
      or t.id in (select child from consultations where continuation in (select value from json_each(?1))))
    order by t.rowid`,
    ids,
  ).map(shown)
  const roots = rows<SnapshotRoot>(
    p,
    'select * from roots where id in (select value from json_each(?))',
    JSON.stringify([...new Set(tasks.map((task) => task.root))]),
  )
  return { tasks, roots }
}

export function allTasks(p: Pack, workshop: boolean) {
  const tasks = rows<ReadTask>(
    p,
    workshop
      ? `select t.*,${followUp},${checked},exists(select 1 from dexter_jobs j where j.task=t.id) as automaticReview from tasks t where t.thread in (select id from active_threads) and not ${quietWatchCheck} order by t.rowid`
      : `select t.*,${followUp},${checked} from tasks t where t.thread in (select id from active_threads) and not ${quietWatchCheck} order by t.rowid`,
  ).map(shown)
  const roots = rows<SnapshotRoot>(
    p,
    `select * from roots where id in (select t.root from tasks t where t.thread in (select id from active_threads) and not ${quietWatchCheck})`,
  )
  return { tasks, roots }
}

export function buildPackSnapshot(
  p: Pack,
  full: boolean,
  main: SnapshotMain,
  projectEvents: ReturnType<typeof snapshotEvents<Pack>>,
): PackSnapshot {
  const councils = councilSittings(p)
  const archivedCouncils = councilSittings(p, 'archived')
  const removedGroups = archivedGroups(p)
  const archivedThreads = new Set([
    ...archivedCouncils.map((sitting) => sitting.id),
    ...removedGroups.map((group) => group.id),
  ])
  const updates = inboxUpdates(p)
  const window = full
    ? undefined
    : eventWindow(
        p,
        updates.map((update) => update.id),
      )
  const events = window
    ? projectEvents(
        p,
        snapshotEventRows(p, 'e.rowid in (select value from json_each(?))', JSON.stringify(window.seqs)),
        archivedThreads,
      )
    : projectEvents(p, snapshotEventRows(p, '1'), archivedThreads)
  const work = window ? referencedTasks(p, events, true, main.isWorkshop) : allTasks(p, main.isWorkshop)
  const cursors = window?.cursors ?? {}
  const since = Object.fromEntries(
    events.filter((event) => cursors[event.thread] === event.id).map((event) => [event.thread, event.at]),
  )
  return withGithubActivity({
    workshopNews: main.workshopNews,
    resident: packResidentState(p),
    serialIssues: serialIssueBatchView(p),
    liveMessages: window
      ? liveMessageView(
          p,
          events.map((event) => event.id),
          since,
        )
      : liveMessageView(p),
    workshop: main.isWorkshop
      ? {
          ...workshopIdentity(p),
          auditor: auditorThread(p),
          alpha: workshopAlphaThread(p),
          permissions: permissionsResident(p),
        }
      : null,
    sidebarOrder: JSON.parse(
      p.rows("select value from owner_inputs where key='sidebar-agent-order'")[0]?.value ?? '[]',
    ),
    nextPortraitIndex: p.one('select coalesce(max(rowid),0) n from agents').n,
    lastAgentModel: JSON.parse(
      p.rows('select binding from roster_agents order by portrait_index desc limit 1')[0]?.binding || 'null',
    ),
    inboxUpdates: updates,
    pendingNotificationItems: pendingNotificationItems(p),
    taskInbox: taskInboxView(p),
    issueBatchTasks: rows(
      p,
      "select b.task from issue_batches b join tasks t on t.id=b.task where t.state='waiting_for_teammate'",
    ).map((row) => row.task),
    firstAssignments: firstAssignments(p),
    routineChat: routineChatState(p),
    githubTriage: githubTriageReceipts(p) as PackSnapshot['githubTriage'],
    chatMergeStatuses: main.chatMergeStatuses,
    orchestration: actionReceipts(p),
    consultations: rows(
      p,
      `select c.*,t.owner member,exists(select 1 from background_assignments b where b.child=c.child) background,
        (select invocation from goal_consultations g where g.child=c.child) invocation from consultations c join tasks t on t.id=c.child join active_threads h on h.id=t.thread
        union all select c.child,c.request,c.continuation,null,null,coalesce(c.unavailable,'Agent removed'),child.owner,exists(select 1 from background_assignments b where b.child=c.child),
        (select invocation from goal_consultations g where g.child=c.child) from consultations c
        join tasks parent on parent.id=c.continuation join active_threads h on h.id=parent.thread
        join tasks child on child.id=c.child where child.thread not in (select id from active_threads) and exists(select 1 from consultations sibling where sibling.continuation=c.continuation and sibling.child!=c.child)`,
    ),
    reports: rows(
      p,
      "select * from reports r where not exists(select 1 from consultations c where c.child=r.task) and exists(select 1 from events e where e.kind='report' and e.thread in (select id from active_threads) and json_extract(e.body,'$.id')=r.id)",
    ),
    switches: rows(p, 'select * from switches where thread in (select id from active_threads)'),
    groups: rows<PackSnapshot['groups'][number]>(
      p,
      `select g.*,coalesce(n.title,'') title from groups g left join group_titles n on n.thread=g.id where g.id in (select id from active_threads)`,
    ).filter((group) => !archivedThreads.has(group.id)),
    archivedGroups: removedGroups,
    councils,
    archivedCouncils,
    councilSettings: Object.fromEntries(
      [...new Set(councils.map((sitting) => sitting.series))].map((series) => [
        series,
        councilSeriesSettings(p, series),
      ]),
    ),
    councilIssueOutputs: rows(p, 'select * from council_issue_outputs order by rowid'),
    councilMembers: rows(
      p,
      'select council,id,kind,name,lens,chair,decider from council_members where council in (select id from active_threads) order by chair desc,rowid',
    ),
    councilMurmurs: main.councilMurmurs,
    councilStreams: main.councilStreams,
    ...main.hearing,
    ...main.group,
    councilPosts: rows(p, 'select session,member,text,at from council_posts order by at,rowid'),
    councilTemperatures: rows(p, 'select session,member,value,note,at from council_temperatures order by at,rowid'),
    councilPositions: rows(
      p,
      'select session,member,target,finding,position,reason from council_positions order by at,rowid',
    ),
    councilSessions: rows(
      p,
      "select id,council,objective,case when phase='assessing' and exists(select 1 from council_debates d where d.session=council_sessions.id) then 'debating' else phase end phase,(select round from council_debates d where d.session=council_sessions.id) round,(select rounds from council_debates d where d.session=council_sessions.id) rounds,opened from council_sessions where council in (select id from active_threads) order by opened,rowid",
    ),
    councilTurns: rows(
      p,
      'select c.session,c.member,c.kind,t.state from council_turns c join tasks t on t.id=c.task where c.attempt=(select max(attempt) from council_turns x where x.session=c.session and x.member=c.member and x.kind=c.kind)',
    ),
    councilAssessments: rows<StoredAssessment>(p, 'select session,member,stance,body from council_assessments').map(
      (a) => ({ ...a, body: JSON.parse(a.body) }),
    ),
    councilReports: rows(p, 'select id,session,version,markdown,at from council_reports order by at,rowid'),
    councilBriefs: rows(p, 'select report,body from council_briefs').map((b) => ({
      report: b.report,
      ...JSON.parse(b.body),
    })),
    councilArtifacts: rows(
      p,
      'select id,council,name,lines,pages,event,at from council_artifacts where council in (select id from active_threads) order by at,rowid',
    ),
    pack: {
      ...(p.one('select * from pack') as Omit<PackSnapshot['pack'], 'id' | 'workspace'>),
      id: p.id,
      workspace: storedWorkspace(p),
    },
    memberInstructions: rows(p, 'select member,path from member_instructions order by position'),
    agents: rows<PackSnapshot['agents'][number]>(
      p,
      "select a.id,a.name,a.avatar,a.role,a.binding,a.portrait_index,a.color,a.pattern,a.glasses,d.id denId,d.name denName,d.mission denMission,coalesce(x.specialties,'') specialties,coalesce(x.ownership,'') ownership,coalesce(x.description,'') description,coalesce(x.dayToDay,'') dayToDay,(select id from private_revisions r where r.member=a.id order by r.rowid desc limit 1) memory_version,(select id from working_revisions w where w.member=a.id order by rowid desc limit 1) working_version from roster_agents a left join teammate_profiles x on x.member=a.id left join den_members dm on dm.member=a.id left join dens d on d.id=dm.den order by a.portrait_index",
    ).map((agent) => (agent.id === main.chief ? { ...agent, chief: true } : agent)),
    removed: rows(
      p,
      'select a.id,a.name,a.role,a.avatar,a.color,a.pattern,a.glasses,a.rowid-1 as portrait_index,m.removed_at from removed_members m join agents a on a.id=m.member order by m.removed_at desc',
    ),
    threads: rows<PackSnapshot['threads'][number]>(
      p,
      `select h.id,h.owner,h.peer,h.root,h.binding,
        case when s.thread is not null then 'slack' end surface
        from threads h left join slack_conversations s on s.thread=h.id
        where h.id in (select id from active_threads) order by h.rowid`,
    ).filter((thread) => !archivedThreads.has(thread.id)),
    messageReactions: rows(
      p,
      'select r.event,r.emoji,r.device from message_reactions r join events e on e.id=r.event join active_threads h on h.id=e.thread order by r.event,r.emoji,r.device',
    ),
    hiddenEvents: rows(
      p,
      'select m.event from hidden_messages m join events e on e.id=m.event join active_threads h on h.id=e.thread',
    ).map((row) => row.event),
    events,
    eventHistory: cursors,
    syncSeq: syncSeq(p),
    conversationWork: (window
      ? conversationTasksShown(
          p,
          work.tasks.map((task) => task.id),
          events.map((event) => event.id),
          true,
        )
      : conversationTasks(p)
    ).filter((task) => !archivedThreads.has(task.thread)),
    groupRecipients: true,
    agentMentions: true,
    designReviewImports: true,
    groupNames: true,
    conversationModels: conversationModelSettings(p),
    subscriptionRecovery: recoveryPolicies(p),
    activeBackups: activeBackups(p),
    modelPlacement: modelPlacementPolicies(p),
    modelPlacementReceipts: modelPlacementReceipts(p),
    conversationModes: conversationModes(p),
    conversationTurns: rows<StoredTurn>(
      p,
      `select id,thread,member,state,queued,diagnostics from conversation_turns
        where state!='completed' or id in (select id from conversation_turns order by rowid desc limit 100)
        order by rowid desc`,
    ).map((row) => ({ ...row, diagnostics: JSON.parse(row.diagnostics ?? 'null') })),
    tasks: work.tasks.filter((task) => !archivedThreads.has(task.thread)),
    roots: work.roots,
    outbox: rows(p, 'select id,state,tries from outbox'),
    operations: rows<StoredOperation>(
      p,
      'select * from operations where task in (select id from tasks where thread in (select id from active_threads))',
    ).map((o) => {
      const args = JSON.parse(o.args)
      if (o.kind !== 'team.assignment') return { ...o, args }
      const { member, question, criteria, homebase, child, decision } = args
      const rule = !!p.rows('select 1 from assignment_approval_rules where operation=?', o.id).length
      return { ...o, args: { member, question, criteria, homebase, child, decision, rule } }
    }),
    cards: rows<StoredCard>(
      p,
      "select * from cards where json_extract(scope,'$.checking') is null and task in (select id from tasks where thread in (select id from active_threads))",
    ).map((c) => ({
      ...c,
      scope: JSON.parse(c.scope),
      answer: c.answer ? JSON.parse(c.answer) : null,
    })),
    grants: rows(p, 'select * from grants where member in (select id from active_agents)'),
  })
}
