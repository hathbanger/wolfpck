import { startupMemoryReadable } from '../toolkit/startup-memory.ts'
import { senderScope } from '../operator-lane.ts'
import { learnedGuidanceVersion } from '../workshop/memory-reviews.ts'
import { vaultReadable } from '../document-proposals.ts'
import { sideOfThread } from '../side-sessions.ts'
import { oracleHost } from '../oracle/host.ts'
import { isOracleFork, oracleSessionHistory } from '../oracle/sessions.ts'
import { digest } from '../store.ts'
import { threadSurface } from '../model-usage.ts'
import { toolSurface } from '../toolkit/native-wire.ts'
import { codexSandbox } from '../codex.ts'
import { councilTurn } from '../council.ts'
import { contextExpired, replacements, currentCitations, sourcesFor } from '../source-context.ts'
import type { Turn, TurnSelection, TurnJob, TurnWorkspace, TurnConversation, TurnRequest, TurnAccess } from './plan.ts'

export function restoreSession(
  turn: Turn,
  plan: TurnSelection & TurnJob & TurnWorkspace & TurnConversation & TurnRequest & TurnAccess,
) {
  const { p, t } = turn
  const {
    taskScopedContext,
    chiefSlack,
    nativeMode,
    workspace,
    nativeToolkit,
    principal,
    catalogSkills,
    agent,
    editing,
    document,
    accountNativeTools,
    accountMode,
    draftRecipient,
    candidates,
    toolkitAllowed,
    live,
    peerDirectory,
    handoffMembers,
    personal,
    memory,
    learnedVersion,
    readableVersions,
    learned,
    related,
    workingRevision,
    composeWorking,
    profile,
    path,
    ch,
    chiefReview,
    privateDeckHistory,
    personalWork,
    followup,
    personalWorkContext,
    privateDeckTasks,
    privateRevision,
    group,
    root,
    telegramRepository,
    operatorLane,
  } = plan
  const { binding } = live
  const memoryContext = JSON.stringify([
    ...senderScope(personal, operatorLane),
    ...(taskScopedContext ? ['task-scoped-context', t.id] : []),
    ...path.sessionKey,
    ...(chiefSlack ? ['chief-slack', chiefSlack] : []),
    ...(nativeMode ? [codexSandbox(workspace.manifest.homebase ?? undefined, nativeToolkit)] : []),
    ...(catalogSkills.length ? ['skill-catalog', catalogSkills.map((x) => [x.name, x.scope, x.version, x.ref])] : []),
    t.owner,
    digest(JSON.stringify([agent.name, agent.role, agent.description, agent.ownership, agent.dayToDay])),
    ...(workspace.manifest.homebase || workspace.manifest.instructionMode !== 'none' || workspace.files.length
      ? ['pack-workspace', workspace.manifest]
      : []),
    ...(editing ? ['document-draft', document!.version] : []),
    ...(accountNativeTools
      ? ['account-app-server-v1', digest(JSON.stringify(nativeToolkit!.tools))]
      : accountMode
        ? [
            'account-wire-v4',
            draftRecipient
              ? 'consultation-draft'
              : candidates.length
                ? 'consultation'
                : toolkitAllowed
                  ? 'toolkit'
                  : 'answer',
          ]
        : []),
    ...(nativeMode && String(binding.provider) === 'codex-local' ? ['host-tools-v6'] : []),
    ...(peerDirectory.length ? ['team-directory-v3', digest(JSON.stringify(peerDirectory))] : []),
    ...(handoffMembers.length ? ['handoff', handoffMembers] : []),
    personal ? 'personal' : 'team',
    personal ? memory.id : null,
    ...(related.length ? ['related-feedback', digest(JSON.stringify(related))] : []),
    ...(learnedVersion ? ['learned-guidance', learnedVersion, learnedGuidanceVersion(learned) ?? 'none'] : []),
    ...(workingRevision ? [workingRevision] : []),
    ...(composeWorking ? ['writing-working-note'] : []),
    ...(profile.length ? [profile.map(({ field, source }) => JSON.stringify([field, source])).sort()] : []),
  ])
  const last = !path.resumes
    ? undefined
    : p.rows(
        `select id,task,binding,native,file,json_extract(s.manifest,'$.codexSessionScope') as codexSessionScope,json_extract(s.manifest,'$.memoryContext') as context,json_extract(s.manifest,'$.privatePeerReply') as privatePeerReply,json_extract(s.manifest,'$.heldMessage') as heldMessage,json_extract(s.manifest,'$.chiefDeckReview') as chiefDeckReview
         from segments s where thread=? and (? is null or task=?) and json_type(s.manifest,'$.githubWatch') is null
         and not exists(select 1 from issue_build_chat b where b.task=s.task)
         and not exists(select 1 from message_handoffs h where h.task=s.task)
         and not exists(select 1 from watch_care_jobs j where j.task=s.task)
         and (json_type(s.manifest,'$.buildConsultation') is null or s.task=?)
         and case when ? then json_extract(s.manifest,'$.prJob')=1
           else json_type(s.manifest,'$.prJob') is null
             and not exists(select 1 from issue_batch_reviews r where r.task=s.task)
             and not exists(select 1 from issue_batch_previous_reviews r where r.task=s.task)
             and not exists(select 1 from issue_batch_repairs r where r.task=s.task)
         end order by s.rowid desc limit 1`,
        ch.id,
        taskScopedContext || chiefReview || chiefSlack || privateDeckHistory ? t.id : (path.sessionTask ?? null),
        t.id,
        t.id,
        Number(!!path.manifest.prJob),
      )[0]
  const retiredSession =
    last && (contextExpired(p, last.id) || !startupMemoryReadable(p, principal, sourcesFor(p, { contexts: [last.id] })))
  // Account menus are already part of memoryContext. Also reject an old
  // registration before fitting the prompt so a fresh thread gets its inbox.
  const registeredSurface = nativeMode && last?.native ? threadSurface(p, last.native) : undefined
  const compatibleSession =
    path.resumes &&
    !editing &&
    !!last?.native &&
    (!nativeMode || registeredSurface === toolSurface || (last.task === t.id && !registeredSurface)) &&
    JSON.parse(last.binding).provider === binding.provider &&
    last.context === memoryContext &&
    !retiredSession &&
    !p.rows('select 1 from retired_working_segments where segment=? limit 1', last.id).length
  const replacementsAllowed = personalWork && vaultReadable(p, [t.owner])
  const refreshed =
    retiredSession &&
    replacementsAllowed &&
    !p.rows(
      "select 1 from kit_denials where member=? and resource in ('vault','knowledge.search') union all select 1 from kit_disabled where tool='knowledge.search'",
      t.owner,
    ).length &&
    last.context === memoryContext &&
    personal &&
    !followup
      ? replacements(p, last.id, ch.id)
      : !taskScopedContext && ch.previous_binding && last && !retiredSession && replacementsAllowed
        ? currentCitations(p, last.id, ch.id)
        : []
  const hiddenWorking = personalWorkContext
    ? 'select segment from retired_working_segments'
    : 'select segment from working_exposures'
  const hiddenWorkingTasks = `select task from segments where id in (${hiddenWorking})`
  const sameSlackThread = `task in (select t.id from tasks t join roots r on r.id=t.root where r.id=? or r.context_root=?)
        and not exists(select 1 from hidden_messages m where m.event=events.id)`
  // A side session knows its parent chat up to where it split off. It reads the same messages, not a copy.
  const side = sideOfThread(p, ch.id)
  const fork = !!oracleHost(p) && isOracleFork(p, ch.id)
  const conversationScope = side ? '(thread=? or (thread=? and rowid<=?))' : fork ? oracleSessionHistory : 'thread=?'
  const chatHistory = (selected?: string) =>
    !path.history
      ? []
      : p
          .rows(
            `select id,task,author,kind,body from events where not exists(select 1 from issue_build_chat b where b.task=events.task) and (author='owner' and kind='text' or case when json_extract(body,'$.segment') is not null then not context_expired(json_extract(events.body,'$.segment')) else not expired_task(events.task) end) and (author='owner' and kind='text' or case when json_extract(body,'$.segment') is not null then json_extract(body,'$.segment') not in (${hiddenWorking}) else task is null or task not in (${hiddenWorkingTasks}) end) and json_extract(body,'$.workingRequest') is null and json_extract(body,'$.relayReceipt') is null and not exists(select 1 from relay_decisions rd where rd.source=events.id) and (author<>'owner' or task is null or not exists(select 1 from working_writes w where w.task=events.task and w.task in (${hiddenWorkingTasks}))) and ${conversationScope} and (? is null or task=?) ${chiefSlack ? 'and ' + sameSlackThread : ''} ${privateDeckHistory ? 'and (task is null or task not in (' + privateDeckTasks + '))' : ''} and kind in ('text','decision','switch','outcome') and (author='owner' or (rowid>? and (json_extract(body,'$.privateRevision') is null or json_extract(body,'$.privateRevision')=?))) and (json_extract(body,'$.learnedVersion') is null or json_extract(body,'$.learnedVersion') in (select value from json_each(?))) and (?=1 or task=?) ${
              selected
                ? `and id=? and kind='text' and not exists(select 1 from hidden_messages m where m.event=events.id)
            and not expired_task(events.task)
            and not context_expired(json_extract(events.body,'$.segment'))`
                : ''
            } order by rowid desc limit ${side ? 60 : 16}`,
            ch.id,
            ...(side ? [side.parent, side.forked_at] : fork ? [ch.id] : []),
            taskScopedContext || path.ownSession || path.ownMessages || (ch.peer && t.parent) ? t.id : null,
            t.id,
            ...(chiefSlack ? [chiefSlack, chiefSlack] : []),
            personal && memory.previous ? memory.boundary : 0,
            privateRevision,
            JSON.stringify(readableVersions),
            personal || group || ch.peer ? 1 : 0,
            t.id,
            ...(selected ? [selected] : []),
          )
          .reverse()
          .filter((e) => {
            if (e.author === 'owner' && e.kind === 'text') return true
            if (councilTurn(p, t.id)?.kind === 'assess') return false
            const context = JSON.parse(e.body).segment
            return startupMemoryReadable(
              p,
              principal,
              sourcesFor(p, context ? { contexts: [context] } : { tasks: e.task ? [e.task] : [] }),
            )
          })
  const recent = chatHistory()
  // An operation or choice can outlive the native segment that proposed it.
  // Keep its canonical outcome, omitting source material from superseded private runs.
  const superseded = `select s.task from segments s where s.task is not null and
        ((json_extract(s.manifest,'$.privateRevision') is not null and json_extract(s.manifest,'$.privateRevision') is not ?)
        or (? and json_type(s.manifest,'$.memoryContext') is null)) union all ${hiddenWorkingTasks}`
  const liveSource = (task: string) => `(${task} not in (${superseded}) and not expired_task(${task}))`
  const maskLegacy = memory.previous || !personal ? 1 : 0
  const contextRoots = taskScopedContext ? 'select ?' : 'select id from conversation_roots_view where context=?'
  const contextRoot = taskScopedContext ? root.id : (root.context_root ?? root.id)
  const ops = !path.history
    ? []
    : p.rows(
        `select o.id,o.task,o.kind,o.state, case when ? and ${liveSource('o.task')} then o.args end args
           from operations o join tasks t on t.id=o.task where t.root in (${contextRoots}) and t.owner=? and (? is null or t.id=?)`,
        personal ? 1 : 0,
        privateRevision,
        maskLegacy,
        contextRoot,
        t.owner,
        ch.peer || path.ownOperations ? t.id : null,
        t.id,
      )
  const deliveries =
    personal && path.history && !telegramRepository
      ? p.rows(
          `select operation,state,detail from conversation_deliveries where task=?
        order by case state when 'unverified' then 0 when 'waiting' then 1 else 2 end,updated desc limit 6`,
          t.id,
        )
      : []

  return {
    memoryContext,
    last,
    retiredSession,
    compatibleSession,
    refreshed,
    hiddenWorkingTasks,
    chatHistory,
    recent,
    liveSource,
    maskLegacy,
    contextRoots,
    contextRoot,
    ops,
    deliveries,
  }
}
