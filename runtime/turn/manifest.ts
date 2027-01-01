import { previousDeliveryReview } from '../workshop/deliverables.ts'
import { packResidentContext } from '../pack-resident.ts'
import { issueCheckpointContext } from '../issue-autonomy.ts'
import { sessionAllows } from '../toolkit/contracts.ts'
import { issueBuildSupervisorContext, issueQueueReplyContext } from '../issue-batches.ts'
import { consultationReplies } from '../work-handoffs.ts'
import { settledFor } from '../side-answers.ts'
import { limits } from '../store.ts'
import { freshnessNote, indexFreshness } from '../toolkit/sources.ts'
import type {
  Turn,
  TurnSelection,
  TurnJob,
  TurnWorkspace,
  TurnConversation,
  TurnRequest,
  TurnAccess,
  TurnSession,
} from './plan.ts'

export async function describeManifest(
  turn: Turn,
  plan: TurnSelection & TurnJob & TurnWorkspace & TurnConversation & TurnRequest & TurnAccess & TurnSession,
) {
  const { p, t } = turn
  const {
    ch,
    root,
    personal,
    followup,
    hiddenWorkingTasks,
    ops,
    recent,
    liveSource,
    privateDeckHistory,
    privateDeckTasks,
    privateRevision,
    maskLegacy,
    chiefSlack,
    taskScopedContext,
    contextRoots,
    contextRoot,
    availableTeammates,
    replies,
    path,
    memoryContext,
    catalogSkills,
    workspace,
    profile,
    working,
    composeWorking,
    workingRevision,
    nativeMode,
    noTools,
    readNotebookOnly,
    refreshed,
    document,
    personalWorkContext,
    editing,
    composing,
    toolkitAllowed,
    principal,
  } = plan
  const scope = {
    version: '0.1',
    pack: p.id,
    thread: ch.id,
    task: t.id,
    root: root.id,
    owner: t.owner,
    objective:
      !personal ||
      followup ||
      p.rows(
        `select 1 from events e join tasks r on r.id=e.task where r.root=? and e.author='owner' and e.kind='text' and json_extract(e.body,'$.text')=? and (json_extract(e.body,'$.workingRequest')=1 or exists(select 1 from relay_decisions rd where rd.source=e.id) or exists(select 1 from working_writes w where w.task=r.id and w.task in (${hiddenWorkingTasks}))) limit 1`,
        root.id,
        root.objective,
      ).length
        ? t.input
        : root.objective,
    criteria: t.criteria,
    ledger: ops,
    events: recent.map((x) => x.id),
    requestsUsed: root.requests,
    accountTurnsUsed: root.native_turns,
    limits: { ...limits, requests: root.request_limit },
    decisions: !personal
      ? []
      : p.rows(
          `select c.id,c.task,case when ${liveSource('c.task')} then c.scope end scope,case when not expired_task(c.task) and c.task not in (${hiddenWorkingTasks}) then c.answer end answer from cards c join tasks t on t.id=c.task where t.thread=? and c.kind='choice' and c.state='submitted'
                and (? is null or t.root in (select id from roots where id=? or context_root=?))
                and (? is null or t.root=?) ${privateDeckHistory ? 'and t.id not in (' + privateDeckTasks + ')' : ''}`,
          privateRevision,
          maskLegacy,
          ch.id,
          chiefSlack ?? null,
          chiefSlack ?? null,
          chiefSlack ?? null,
          taskScopedContext ? root.id : null,
          root.id,
        ),
    contributions: !personal
      ? []
      : p.rows(
          `select r.id,r.task,r.version,r.status,case when not expired_task(c.id) then substr(r.content,1,1800) end as excerpt from reports r join tasks c on c.id=r.task join tasks parent on c.parent=parent.id where parent.thread=? and c.root in (${contextRoots}) and not exists(select 1 from consultations k where k.child=c.id) and exists(select 1 from events e where e.task=c.id and e.kind='report')`,
          ch.id,
          contextRoot,
        ),
    grants: !personal ? [] : p.rows('select ref,scope,enabled from grants where member=?', t.owner),
  }
  // Keep orchestration identifiers in the manifest. Only the parts an agent
  // can act on belong in its conversation context.
  const checkpoint = JSON.stringify({
    objective: scope.objective,
    criteria: scope.criteria,
    operations: scope.ledger,
    decisions: scope.decisions.filter((d) => d.answer).map((d) => d.answer),
    contributions: scope.contributions.filter((c) => c.excerpt).map((c) => c.excerpt),
  })
  const replyOptions = availableTeammates.length
    ? consultationReplies(
        p,
        t.id,
        [
          ...recent.filter((e) => e.author === t.owner && e.kind === 'text').map((e) => e.id),
          ...[...replies, ...settledFor(p, t)].flatMap((reply) => (reply.answer ? [reply.answer] : [])),
        ],
        [t.owner],
      )
    : []
  const replyIds = new Set(replyOptions.map((reply) => reply.id))
  const manifest = {
    ...scope,
    ...path.manifest,
    ...(replyIds.size && { consultationReplies: [...replyIds] }),
    memoryContext,
    effectiveSkills: catalogSkills,
    skillGuidanceVersion: 1,
    workspace: workspace.manifest,
    privateRevision,
    ...(profile.length ? { profileSources: profile.map((fact) => fact.source) } : {}),
    ...(working
      ? {
          workingBase: working.id,
          workingCommand: composeWorking,
          workingRevision,
          workingWrite: composeWorking || (!nativeMode && !noTools && !readNotebookOnly),
        }
      : {}),
    ...(refreshed.length || document
      ? {
          knowledge: [...refreshed, ...(document ? [document] : [])].map(({ id, version, name, hash }) => ({
            id,
            version,
            name,
            hash,
          })),
        }
      : {}),
  }
  const residentContext = personalWorkContext ? packResidentContext(p, ch.id, t.owner) : undefined
  const builds = personalWorkContext ? issueBuildSupervisorContext(p, t.owner, ch.id) : undefined
  const issueQueue =
    personalWorkContext && !readNotebookOnly && !editing && !composing && !composeWorking && !path.assignmentOnly
      ? issueQueueReplyContext(p, t.owner, ch.id)
      : undefined
  const buildCheckpoint = issueCheckpointContext(p, t.id)
  const scheduled = p.rows(
    'select x.slot,x.routine,r.occurrences,original.input request from chat_routine_ticks x join chat_routines r on r.id=x.routine join tasks original on original.id=r.request_task where x.task=?',
    t.id,
  )[0]
  const routineReview = scheduled ? previousDeliveryReview(p, scheduled.routine, scheduled.slot) : undefined
  const browserHandoff = toolkitAllowed && !!principal.xBrowserHandoff && sessionAllows(principal, 'desktop.app')
  const homebaseIndex =
    toolkitAllowed && workspace.manifest.homebase
      ? p.rows("select * from kit_sources where kind='disk' and location=?", workspace.manifest.homebase)[0]
      : undefined
  const indexLag = homebaseIndex ? freshnessNote(await indexFreshness(homebaseIndex)) : ''

  return {
    scope,
    checkpoint,
    replyOptions,
    replyIds,
    manifest: { ...manifest, ...(routineReview && { routineReview }) },
    routineReview,
    residentContext,
    builds,
    issueQueue,
    buildCheckpoint,
    scheduled,
    browserHandoff,
    indexLag,
  }
}
