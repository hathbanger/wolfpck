import { ownerTakesBackStop } from '../watch-stops.ts'
import { finishPolicy, setFinishPolicy } from '../apps/pr-finish.ts'
import { adoptReviewReadyWatch, reviewReadyPolicy, setReviewReadyPolicy } from '../apps/watch-review-ready.ts'
import { slackChannelInput } from '../slack-attachments.ts'
import { setPackAlpha, setPackSecond } from '../command-center-home.ts'
import { assertCouncilActive, saveCouncilSettings, setCouncilArchived } from '../council-settings.ts'
import { councilIssueOutputEnabled, queueCouncilIssuePost, resolveCouncilIssue } from '../council-outputs.ts'
import { telegramOwnerAnswer, telegramOwnerMessage, telegramOwnerReplies, telegramOwnerSource, telegramRepository } from '../telegram-owner.ts'
import { commandCenterPack } from '../command-center-id.ts'
import { reportNotificationSource } from '../report-notifications.ts'
import { answerNotice, directAnswer, directAnswerForPush } from '../answer-notifications.ts'
import { alphaReplyAccess, chiefChat } from '../command-center.ts'
import { slackDMReplies, slackDMVerdict } from '../slack-dm.ts'
import { acknowledgeSlackChannelReport, slackChannelMessage, slackChannelReplies, slackChannelReports, slackChannelScope, slackUser } from '../slack-channel.ts'
import { setMessageReaction } from '../message-reactions.ts'
import { workshopDeliverables, reviewDelivery } from '../workshop/deliverables.ts'
import { replyFeedback, setReplyFeedback } from '../reply-feedback.ts'
import { routineLeadershipReports } from '../routine-page-reports.ts'
import { agentInteract, assignPageLead, embedPoll, operatorRoom, pageInteract } from '../page-interactions.ts'
import { readOwnerReportPage } from '../owner-report-page.ts'
import { readHandoffOwnerPage } from '../workshop/owner-handoffs.ts'
import {enableParallelIssueBuilds,retryIssueBuild} from '../issue-batches.ts'
import { buildersAppId,issueBuilderLead,issueBuilderMessage,issueBuildersView } from '../issue-builder-view.ts'
import { addNativeReviewProof,reviewBots,setIssueReviewBots,setIssueReviewsRequired } from '../issue-autonomy.ts'
import { routeGithubSignal } from '../watch-signals.ts'
import {packResidentState,scanPackResident,setPackResidentMonitoring} from '../pack-resident.ts'
import { validPackColor } from '../pack-colors.ts'
import {answerPage, answerTelegramDM} from '../fast-conversation.ts'
import { repositoryIssueAction } from '../repository-issue-actions.ts'
import { repositoryIssues, repositoryIssueDetail, repositoryIssueOptions } from '../repository-issues.ts'
import { importOwnerInputs, ownerInputState, saveOwnerInput } from '../owner-inputs.ts'
import { interviewState, interviewTurn, applyInterview } from '../agent-interview.ts'
import { therapyCommand, therapyCommands } from '../agent-therapy.ts'
import { packPolling, setPackPolling } from '../apps/watch-policy.ts'
import { advancePullRequests, approvePullRequestRun, retryPullRequestCare, startPullRequestCare, stopPullRequestCare, unfollowPullRequest } from '../watch-controls.ts'
import { explained } from '../pr-refusals.ts'
import { pullRequestBoard, pullRequestDetail } from '../pr-board.ts'
import { hasManagedWatches, setBabysittingMonitor } from '../workshop/babysitting.ts'
import { memoryVerdict, recordMemoryFeedback, undoMemoryReview } from '../workshop/memory-reviews.ts'
import { setAutonomy } from '../workshop/autonomy.ts'
import { impactReportRoutes, setImpactReport } from '../workshop/impact-reports.ts'
import { dispatchSkillScout, queueScoutExample, setSkillScout, skillScoutState } from '../workshop/skill-scout.ts'
import { aegisThread } from '../workshop/dependency-watches.ts'
import { auditorThread } from '../workshop/homebase-audit.ts'
import { previewReview, submitReview, decide } from '../workshop/reviews.ts'
import { improvementsState } from '../workshop/activity.ts'
import { crewFeed, crewKinds } from '../workshop/crew-feed.ts'
import { skillCatalog, inspectVersion, releaseSkill, portableSkill } from '../workshop/skills.ts'
import { chatCommands } from '../chat-commands.ts'
import { SideRefused, listSides, reportDestination, showSide } from '../side-owner.ts'
import { linkPreview } from '../link-preview.ts'
import { browseSkills, inspectSkill, installSkill, installedSkills, setSkillOn } from '../skill-store.ts'
import { sageOutcomes, recordSageStep } from '../workshop/sage-outcomes.ts'
import { evidencePoints } from '../workshop/evidence-points.ts'
import { sourceCheckout, workshopIdentity, workshopPacks } from '../workshop/workspace.ts'
import { appsCommand, messageAppSelection, saveMessageSelection, startPullRequestWatch } from '../apps/runtime.ts'
import { githubLinkStates } from '../github-link-states.ts'
import { clearDeckItem, deckState, restoreDeckItem, resumeDeckItem, rootId } from '../deck.ts'
import { designAgent } from '../agent-design.ts'
import { packDashboard } from '../pack-dashboard.ts'
import { previewDM } from '../workshop/dm-preview.ts'
import { recentDMs, rateWolfReply, wolfReplies } from '../workshop/wolf-activity.ts'
import { blueprintRoster, blueprintState, reviewBlueprint, saveBlueprint } from '../workshop/blueprint.ts'
import { workshopAct, workshopAction, workshopHome } from '../workshop/home.ts'
import { runRate } from '../workshop/run-rate.ts'
import { pricing, readPrices } from '../model-prices.ts'
import { ownerAct } from '../owner-actions.ts'
import { commandCenterDeck } from '../command-center-home.ts'
import { setCapacityHiringPolicy } from '../pack-capacity-hire.ts'
import { acceptSentryPrReviewReceipt } from '../sentry-pr-reviews.ts'
import { addressDen, createDen, packDens } from '../dens.ts'
import { chatRoutineList, dispatchChatRoutine, stopChatRoutine } from '../chat-routines.ts'
import { checkWorkWatchNow } from '../work-watches.ts'
import { controlOwnerRoutine, createOwnerRoutine, createDenRoutines, rewriteOwnerRoutine } from '../owner-routines.ts'
import { settleSlackReport, slackReportConnector, slackReportDestination, slackReportJobs, slackReportOutcome, slackReportQueue } from '../slack-report-routines.ts'
import { githubRoutine, sentryRoutine } from '../routine-kinds.ts'
import { reviewUpdates } from '../pack-inbox.ts'
import { dispatchWatch, pollSlotOpensAt, stopWatch, packWatchList, packPullRequestWatches, setPullRequestWatchPaused, setPullRequestWatchMerge } from '../github-watches.ts'
import {connection} from '../management.ts'
import { wateringHoleCommand } from '../watering-hole.ts'
import { manageWateringHole, managesRoom, wateringHoleView } from '../watering-manage.ts'
import { settleRoom } from '../watering-queue.ts'
import { publicBase } from '../pages.ts'
import { endHearing, openHearing } from '../council-hearing.ts'
import { endGroupGuest, guestCall, guestPeerMessage, inviteGroupGuest, setGroupAppearance, setGroupArchived, setGroupFormat } from '../group-room.ts'
import { dispatchRoutine, routineState, saveRoutine, pauseRoutine } from '../routines.ts'
import { routineDay, runRoutineNow } from '../routine-day.ts'
import { routineIdeas } from '../routine-ideas.ts'
import { actOnGithubFinding } from '../github-triage-actions.ts'
import { saveTeammateProfile } from '../teammate-profile.ts'
import { checkoutRemotes } from '../team-evidence.ts'
import { discoverProjectFacts } from '../toolkit/project.ts'
import { startFirstAssignment } from '../first-assignment.ts'
import { teamReview, addRecommendedTeam, resetRecommendation } from '../team-audit.ts'
import { gameIconFile } from '../game-icon-path.ts'
import {
  discoverInstructions,
  selectInstructions
} from '../agent-instructions.ts'
import {
  workspaceForPack,
  patchPackWorkspace,
  saveWorkspace,
  storedWorkspace,
  markdown,
} from '../pack-config.ts'
import { approvedRoot } from '../toolkit/sources.ts'
import { toolkitCommand, syncHomebase } from '../toolkit/host.ts'
import { connectorImageInput, telegramUploadInput, attachFiles, attachmentSendReceipt, recordAttachmentSend, readAttachment, sendStoredAttachment } from '../chat-uploads.ts'
import { attachCouncilIssues, readCouncilIssue } from '../council-issues.ts'
import { loadSeat } from '../council-seat.ts'
import { createCouncilWatch, listCouncilWatches, revokeCouncilWatch } from '../council-watch.ts'
import { attachCouncilFiles, createCouncil, isCouncil, openSession, requestReport, startAssessment } from '../council.ts'
import {
  existsSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { Pack, bindingSchema, uid } from '../store.ts'
import { commandError } from '../host.ts'
import { unhandled, type RuntimeContext } from './context.ts'

const watchRevision = z.string().regex(/^\d+(?:\.[0-9a-f]{16})?$/)

export async function packCommands(rt: RuntimeContext, p: Pack, action: string, a: Record<string, any>, attachmentSession?: string): Promise<any> {
  if (action === 'answerNotificationRead') return directAnswerForPush(p,uid(a.thread),uid(a.event),a.manual===true)
  if (action === 'reportNotificationAuthorRead') {
    const thread = uid(a.thread), event = uid(a.event)
    const report = z.string().regex(/^[a-f0-9]{64}$/).parse(a.report)
    const source = reportNotificationSource(p,thread,event,report)
    return source ? {pack:p.id,thread,event,report,...source} : null
  }
  if (action === 'answerNotificationNotify') {
    const answer = directAnswer(p,uid(a.thread),uid(a.event),true)
    if (!answer) throw Error('This direct owner answer is unavailable.')
    rt.host.notice(answerNotice(answer))
    return {event:answer.event,thread:answer.thread}
  }
  if (action === 'wateringHole' || action === 'wateringHoleView') {
    if (p===rt.workshop || p.id===commandCenterPack) throw Error('Choose a regular Pack')
    if (action === 'wateringHoleView') return wateringHoleView(p,a.wateringBase)
    const settle=(page:string)=>void settleRoom(p,page,rt.pageAnswer(p)).catch(error=>
      console.error('Watering Hole reply:',error instanceof Error ? error.message : 'unexpected error'))
    if (managesRoom(a.operation?.action)) {
      const page=z.string().regex(/^[\da-f]{48}$/u).parse(a.page)
      const invite=manageWateringHole(p,page,a.operation)
      if (a.operation.action==='retry') settle(page)
      return invite ? {signIn:`${a.wateringBase ?? publicBase()}/invite/${invite.token}`,expires:invite.expires} : {page}
    }
    if (a.operation?.action==='say' || a.operation?.action==='consult' || a.operation?.action==='read' && a.operation.task===undefined) {
      const room=wateringHoleCommand(p,{action:'status'},a.wateringDevice,a.wateringBase,a.expected)
      if (!room?.page || !('member' in room) || !room.member) throw Error('This Pack’s Watering Hole is closed')
      const guest=a.operation.action==='consult' ? rt.findPack(uid(a.operation.pack)) : undefined
      if (guest && (guest===rt.workshop || guest.id===commandCenterPack)) throw Error('Choose a project Pack')
      const wait=a.wait!==false
      const shared=await operatorRoom(p,room.page,room.member,a.wateringDevice,a.operation,rt.pageAnswer(p),guest,wait)
      if (!wait) settle(room.page)
      return shared
    }
    return wateringHoleCommand(p,a.operation,a.wateringDevice,a.wateringBase,a.expected)
  }
  if (action === 'pageLeadSet') return assignPageLead(p,z.string().regex(/^[\da-f]{48}$/u).parse(a.id),uid(a.member))
  // Deliberately absent from runtimeCommands. Only the server's signed-in viewer route calls this.
  if (action === 'hostedAgentInteract') {
    return agentInteract(p,a.id,a.room,a.identity,a.operation,rt.pageAnswer(p))
  }
  if (action === 'pageEmbedPoll') {
    embedPoll(p,a.id,a.poll,a.remove===true)
    return {embedded:a.remove!==true}
  }
  if (action === 'hostedPageInteract') {
    return pageInteract(p,z.string().regex(/^[\da-f]{48}$/u).parse(a.id),
      {ownerPage:false,viewer:a.viewer,owner:a.owner===true,session:a.session},a.operation,rt.pageAnswer(p))
  }
  if (action === 'ownerPageRead' || action === 'ownerPageAsk') {
    const scope = a.ownerPageDeviceRead === true ? { thread: uid(a.thread) } : undefined
    const id = z.string().regex(/^[\da-f]{48}$/u).parse(a.id)
    let home = p, page = readOwnerReportPage(p, id, scope)
    // Paired devices stay scoped to their own conversation.
    // The hand-off fallback only reads. Follow-up questions stay in the Pack that owns the Page.
    if (!page && !scope && action === 'ownerPageRead' && rt.workshop && rt.workshop !== p) {
      page = readHandoffOwnerPage(p, rt.workshop, id)
      home = rt.workshop
    }
    if (!page) throw Error('This owner Page is unavailable.')
    const dialogue = await pageInteract(home,id,{ownerPage:true,scope},
      action === 'ownerPageAsk' ? {action:'ask',text:a.text,key:a.key} : {action:'read'},
      request=>answerPage(home,rt.broker,request))
    return {...page,...dialogue}
  }
  if (action === 'telegramOwnerMessage' || action === 'telegramOwnerReplies' || action === 'telegramOwnerAnswer') {
    if (p.id === commandCenterPack || workshopIdentity(p)) throw Error('Choose a project Pack.')
    const scope = {
      member: uid(a.member),
      source: telegramOwnerSource.parse(a.source),
      repository: telegramRepository.parse(a.repository),
      level: z.enum(['read','work']).optional().parse(a.level),
    }
    if (action === 'telegramOwnerMessage') return telegramOwnerMessage(p,scope,uid(a.key),rt.str(a.text,4000),connectorImageInput.optional().parse(a.image),z.string().max(3500).optional().parse(a.connectedReply),telegramUploadInput.optional().parse(a.telegramUpload))
    const origins = z.array(z.uuid()).max(64).parse(a.origins)
    if (action === 'telegramOwnerReplies') return telegramOwnerReplies(p,scope,origins)
    return telegramOwnerAnswer(p,scope,origins,uid(a.key),z.string().regex(/^[0-9a-f]{8}-[1-9]\d*$/).parse(a.reference),rt.str(a.answer,4000))
  }
  if (action === 'telegramDMAnswer') {
    if (p===rt.commandCenter) throw Error('Use the private Chief bot.')
    return answerTelegramDM(p, rt.broker, a)
  }

  if (action === 'slackDMReplies')
    return slackDMReplies(p,uid(a.thread),z.array(z.uuid()).min(1).max(64).parse(a.origins),
      rt.slackWorkspace.optional().parse(a.team),true,a.includeVerdicts===true)
  if (action === 'slackDMVerdict')
    return slackDMVerdict(p,uid(a.thread),rt.slackWorkspace.parse(a.team),uid(a.origin),uid(a.reply),uid(a.report))
  if (action === 'slackRoutineReportQueue' || action === 'slackRoutineReportClaim' || action === 'slackRoutineReportSettle') {
    if (p.id === commandCenterPack || workshopIdentity(p)) throw Error('Choose a project Pack.')
    if (action === 'slackRoutineReportQueue') return slackReportQueue(p,slackReportConnector.parse(a.connector))
    const target = slackReportDestination.parse(a.destination)
    if (action === 'slackRoutineReportSettle') return settleSlackReport(p,target,uid(a.tick),z.number().int().min(1).max(5).parse(a.attempt),slackReportOutcome.parse(a.result))
    return slackReportJobs(p,target,Date.now(),uid(a.tick))
  }
  if (action === 'slackChannelReports' || action === 'slackChannelReportDelivered') {
    if (p.id === commandCenterPack || workshopIdentity(p)) throw Error('Choose a project Pack.')
    const scope = slackChannelScope.omit({root:true}).parse(a)
    if (action === 'slackChannelReports') return slackChannelReports(p,scope)
    return acknowledgeSlackChannelReport(p,scope,uid(a.id),z.enum(['confirmed','unavailable','uncertain']).parse(a.status))
  }
  if (action === 'slackChannelMessage' || action === 'slackChannelReplies' || action === 'slackChannelResultAccess') {
    if (p.id === commandCenterPack || workshopIdentity(p)) throw Error('Choose a project Pack.')
    const scope = slackChannelScope.parse(a)
    if (action === 'slackChannelResultAccess') {
      const origin = uid(a.origin), reply = uid(a.reply)
      return slackChannelReplies(p,scope,[origin]).some(row=>row.id===reply && row.origin===origin) && alphaReplyAccess(p,origin)?.available===true
    }
    if (action === 'slackChannelReplies')
      return slackChannelReplies(p,scope,z.array(z.uuid()).min(1).max(64).parse(a.origins)).map(reply=>{
        const access = alphaReplyAccess(p,reply.origin,false)
        return access ? {...reply,ownerResult:true,...(!access.available && {text:'The earlier handoff result is no longer available for this Slack request.'})} : reply
      })
    return slackChannelMessage(p,{...scope,user:slackUser.parse(a.user),app:z.string().regex(/^A[A-Z0-9]+$/).parse(a.app)},uid(a.key),rt.str(a.text,4000),slackChannelInput.parse(a))
  }

  if (action === 'setMessageReaction') return setMessageReaction(p.db, a)
  if (action === 'replyFeedback') return replyFeedback(p,uid(a.thread))
  if (action === 'setReplyFeedback') return setReplyFeedback(p,rt.workshop,a)
  if (action === 'reviewProof') return addNativeReviewProof(p,a.proof)
  if (action === 'githubSignal') return routeGithubSignal(p,a.signal)
  if (action === 'issueBuilders') return issueBuildersView(p,uid(a.thread),a.build===undefined?undefined:uid(a.build))
  if (action === 'issueBuilderMessage') return issueBuilderMessage(p,uid(a.thread),uid(a.build),rt.str(a.text,1600),uid(a.request))
  if (action === 'issueBatchParallel') return enableParallelIssueBuilds(p,uid(a.batch),a.slots)
  if (action === 'issueBatchReviewBots') return setIssueReviewBots(p,uid(a.batch),z.array(z.enum(reviewBots)).max(2).parse(a.bots))
  if (action === 'issueBatchReviews') return setIssueReviewsRequired(p,uid(a.batch),z.boolean().parse(a.required))
  if (action === 'issueBuildRetry') return retryIssueBuild(p,uid(a.batch),rt.str(a.issue,1000),
    a.build===undefined ? undefined : {previousBuild:uid(a.build),ownerResume:true})
  if (action === 'packResidentScan') {
    scanPackResident(p,Date.now(),true)
    return packResidentState(p)
  }
  if (action === 'packResidentMonitoring') return setPackResidentMonitoring(p,z.boolean().parse(a.enabled))
  if (action === 'ownerInputState') return ownerInputState(p)
  if (action === 'saveOwnerInput') return saveOwnerInput(p, a.entry)
  if (action === 'importOwnerInputs') return importOwnerInputs(p, a.entries)
  if (action === 'chatCommands') return chatCommands(p, uid(a.thread))
  if (action === 'sideList' && a.reportCopy !== undefined)
    return reportDestination(p,uid(a.reportCopy)) ?? null
  if (action === 'sideList') {
    const returns = a.returnIds === undefined ? [] : z.array(z.uuid()).parse(a.returnIds)
    return listSides(p, uid(a.thread), a.chat === true, returns)
  }
  if (action === 'sideRead')
    return showSide(p, uid(a.id), a.from === undefined ? undefined : z.number().int().min(0).parse(a.from))
  if (action === 'agentSkills') {
    const member = uid(a.member)
    p.one('select id from active_agents where id=?', member)
    return skillCatalog(p, member, [member])
  }
  if (action === 'linkPreview') return linkPreview(rt.str(a.url, 2000), a.image === true)
  if (action === 'skillInstalled') return installedSkills(p)
  if (action === 'skillBrowse') return browseSkills(a.link === undefined ? undefined : rt.str(a.link, 400))
  if (action === 'skillInspect')
    return inspectSkill(p, rt.str(a.source, 600), a.member === undefined ? undefined : uid(a.member))
  if (action === 'skillInstall')
    return installSkill(p, rt.str(a.source, 600), rt.str(a.ref, 64), a.member === undefined ? undefined : uid(a.member))
  if (action === 'skillSet') return setSkillOn(p, { scope: a.scope, owner: a.owner, name: a.name, on: a.on })
  if (action === 'reviewPreview') return previewReview(p, uid(a.task))
  if (action === 'reviewSubmit') return submitReview(p, uid(a.task), rt.str(a.digest, 64))
  if (['workshopDependencyState','workshopDependencyScan','workshopDependencyItems','workshopDependencySourceSave','workshopDependencySourceRemove'].includes(action)) {
    const thread = p === rt.workshop && aegisThread(p)
    if (!thread || a.thread !== thread) throw Error('Open Aegis in Workshop.')
    if (action === 'workshopDependencyScan') void rt.dependencyWatches.scan(p, rt.packs)
    if (action === 'workshopDependencySourceSave') return rt.dependencyWatches.saveSubject(p,rt.packs,uid(a.source),rt.str(a.label,200),rt.str(a.url,2048))
    if (action === 'workshopDependencySourceRemove') return rt.dependencyWatches.removeSubject(p,uid(a.id))
    if (action === 'workshopDependencyItems') return rt.dependencyWatches.items(p, a.query === undefined ? '' : rt.str(a.query, 200), a.offset === undefined ? 0 : z.number().int().nonnegative().parse(a.offset))
    return rt.dependencyWatches.state(p)
  }
  if (['workshopAuditState','workshopAuditScan','workshopAuditBrief'].includes(action)) {
    const thread = p === rt.workshop && auditorThread(p)
    if (!thread || a.thread !== thread) throw Error('Open the Auditor in Workshop.')
    if (action === 'workshopAuditScan') await rt.homebaseAudits.scan(p, rt.packs)
    if (action === 'workshopAuditBrief') return rt.homebaseAudits.brief(p, rt.findPack(uid(a.source)), uid(a.recipient), rt.str(a.home,4096), z.number().int().parse(a.checked))
    return rt.homebaseAudits.state(p, rt.packs)
  }
  if (action === 'workshopFeedbackCases' || action === 'workshopFeedbackStep') {
    if (p !== rt.workshop || a.connectedOwner !== true) throw Error('Open Workshop as the owner.')
    return action === 'workshopFeedbackCases' ? sageOutcomes(p) : recordSageStep(p, a.step)
  }
  if (['workshopEvidence','workshopBlueprint','workshopBlueprintSave','workshopBlueprintFeedback','workshopBlueprintReplies','workshopBlueprintPreview'].includes(action)) {
    if (p !== rt.workshop) throw Error('Open the Workshop first.')
    const sources = workshopPacks(p).flatMap(host => {
      const oracle = rt.engine.oracles.get(host)
      return [{ pack: host, oracleFor: undefined }, ...(oracle ? [{ pack: oracle, oracleFor: host }] : [])]
    })
    if (action === 'workshopEvidence') {
      if (a.connectedOwner !== true) throw Error('Open Workshop as the owner.')
      const included=sources.filter(s=>(s.oracleFor??s.pack)!==rt.commandCenter)
      return evidencePoints(included.map(s=>s.pack),a.days===14||a.days===28?a.days:7,Date.now(),
        new Map(included.flatMap(s=>s.oracleFor?[[s.pack.id,s.oracleFor]]:[])))
    }
    if (action === 'workshopBlueprint' && a.source === undefined && a.member === undefined)
      return sources.flatMap(({pack,oracleFor}) => blueprintRoster(pack,oracleFor))
    const source = sources.find(s => s.pack.id === uid(a.source))?.pack
    if (!source) throw Error('This Pack is no longer available.')
    const member = uid(a.member)
    if (action === 'workshopBlueprint') return blueprintState(source,member)
    if (action === 'workshopBlueprintPreview' || (action === 'workshopBlueprintReplies' && a.replay === true)) {
      if (a.connectedOwner !== true) throw Error('Open Workshop as the owner.')
      source.one('select id from active_agents where id=?', member)
      if (action === 'workshopBlueprintReplies') return recentDMs(source, member)
      return previewDM(source, member, a, rt.broker)
    }
    if (action === 'workshopBlueprintReplies' || action === 'workshopBlueprintFeedback') {
      source.one('select id from active_agents where id=?', member)
      if (action === 'workshopBlueprintReplies') return wolfReplies(source, member)
      if (a.target === 'edit') return reviewBlueprint(source, member, a)
      if (a.target === 'reply') return rateWolfReply(source, p, member, a)
      throw Error('Choose a reply or Blueprint edit to rate.')
    }
    return saveBlueprint(source,{member:a.member,key:a.key,revision:a.revision,reason:a.reason,changes:a.changes})
  }
  if (action === 'workshopDeliverables' || action === 'workshopDeliveryReview') {
    if (p !== rt.workshop || a.connectedOwner !== true) throw Error('Open Workshop as the owner.')
    const sources = [...new Set([p,...workshopPacks(p),...(rt.commandCenter ? [rt.commandCenter] : [])])]
    if (action === 'workshopDeliverables') return workshopDeliverables(sources,a)
    const source = sources.find(s=>s.id===uid(a.source))
    if (!source) throw Error('This Pack is no longer available.')
    return reviewDelivery(source,a)
  }
  if (action === 'workshopHome' || action === 'workshopAct') {
    if (p !== rt.workshop) throw Error('Open the Workshop first.')
    const sources = workshopPacks(p).filter(source => source !== rt.commandCenter && source !== p)
    const ledger = rt.commandCenter ?? p
    if (action === 'workshopHome')
      return {
        ...workshopHome(p, sources, (await commandCenterDeck([p])).items, ledger, { all: a.all === true, days: a.days, routines: a.connectedOwner === true }),
        // It names every Pack, so only the owner gets it.
        ...(a.connectedOwner === true && a.all !== true && {
          runRate: runRate([...rt.packs, p, ledger], rt.engine.oracles, pricing(readPrices(dirname(rt.base)).file)),
        }),
      }
    if (a.connectedOwner !== true) throw Error('Only the owner can do this.')
    const key = uid(a.key)
    const act = z.record(z.string(), z.unknown()).parse(a.act)
    if (act.do === 'answer' || act.do === 'dismiss')
      return ownerAct(ledger, { ...act, pack: p.id }, key, (await commandCenterDeck([p])).items, rt.handleCommand)
    return workshopAct(p, sources, ledger, workshopAction.parse(act), key, rt.handleCommand)
  }
  if (action.startsWith('workshop')) {
    if (p !== rt.workshop || a.thread !== workshopIdentity(p)?.thread)
      throw Error('Open Improvements in Dexter’s Workshop conversation.')
    switch (action) {
      case 'workshopState':
        return {...improvementsState(p), impactReports:impactReportRoutes(p), unavailableReviewSources:p.rows('select pack from dexter_sources order by pack').filter(row=>![...rt.packs].some(source=>source.id===row.pack)), overdueReviews:p.rows(`select r.id,r.pack,t.state,j.retries from improvement_reviews r join dexter_jobs j on j.task=r.task join tasks t on t.id=r.task where r.status='submitted' and r.created<=? and t.state in ('blocked','interrupted') order by r.created,r.id`,Date.now()-48*3600000), scout:skillScoutState(p), monitorPaused:!!p.one('select paused from pack').paused, sources:[...rt.packs].filter(source=>source!==rt.commandCenter).map(source => ({
          id:source.id,name:source===p?'Workshop':source.one('select name from pack').name,
          managed:hasManagedWatches(source),
          monitor:p.rows('select checked from dexter_babysitting_sources where pack=?',source.id)[0],
          paused:!!source.one('select paused from pack').paused,
          enabled:!!p.rows('select 1 from dexter_sources where pack=?',source.id).length,
        }))}
      case 'workshopCrewFeed': {
        const o = z.object({ before:z.number().int().nonnegative().optional(), since:z.number().int().nonnegative().optional(), limit:z.number().int().min(1).max(200).optional(),
          kind:z.enum(crewKinds).optional(), pack:z.string().max(200).optional(), q:z.string().max(200).optional(), offset:z.number().int().min(-1440).max(1440).optional() }).parse({
          before:a.before, since:a.since, limit:a.limit, kind:a.kind||undefined, pack:a.team||undefined, q:a.q||undefined, offset:a.offset })
        return crewFeed(p, workshopPacks(p).filter(source=>source!==rt.commandCenter), o)
      }
      case 'workshopImpactReports':
        return setImpactReport(p,rt.findPack(uid(a.source)),z.boolean().parse(a.enabled))
      case 'workshopBabysitting':
        setBabysittingMonitor(p,rt.findPack(uid(a.source)),z.boolean().parse(a.enabled))
        return true
      case 'workshopAutonomy':
        setAutonomy(p,rt.findPack(uid(a.source)),z.boolean().parse(a.enabled))
        return true
      case 'workshopSkillScout':
        if (a.run===true) return dispatchSkillScout(p,Date.now(),true)
        setSkillScout(p,z.boolean().parse(a.enabled))
        return true
      case 'workshopMemoryFeedback':
        return recordMemoryFeedback(p,uid(a.event),uid(a.version),memoryVerdict.parse(a.verdict))
      case 'workshopUndoMemory':
        return undoMemoryReview(p, uid(a.event))
      case 'workshopScoutExample':
        return queueScoutExample(p,uid(a.event))
      case 'workshopDecide':
        return decide(p, uid(a.id), z.enum(['approve', 'reject', 'changes']).parse(a.decision), z.string().max(1200).parse(a.note ?? ''), a.canary)
      case 'workshopInspect':
        return inspectVersion(p, a.key)
      case 'workshopPackage':
        return portableSkill(p, a.key)
      case 'workshopRelease':
        return p.tx(() => {
          releaseSkill(p, a.key, z.number().int().positive().parse(a.generation), z.enum(['disabled', 'active']).parse(a.status))
          return true
        })
      case 'workshopFeedback': {
        const detail = rt.str(a.detail, 800)
        const invocation = uid(a.invocation)
        p.run(`insert into improvement_feedback(invocation,detail,at) select ?,?,?
          where not exists(select 1 from improvement_feedback where invocation=? and detail=?)`,
          invocation, detail, Date.now(), invocation, detail)
        return true
      }
    }
  }
  if (action.startsWith('apps')) {
    const state = await appsCommand(p, action, a)
    const buildLead = action==='appsList' && a.thread && issueBuilderLead(p,a.thread)
    if (buildLead) state.apps.unshift({
      id:buildersAppId,system:true,title:'Builders',description:'Open build conversations and follow test output.',
      version:'1',enabled:true,builder:buildLead,capabilities:[],pins:[a.thread],versions:[],activity:[],jobs:0,watches:0,
    })
    const identity = p === rt.workshop && workshopIdentity(p)
    if (action === 'appsList' && identity && a.thread === identity.thread) {
      state.apps.unshift({
        id: 'workshop.improvements', system: true, title: 'Improvements',
        description: 'Review proposed skills, revisions and evidence.',
        version: '1', enabled: true, builder: identity.dexter, capabilities: [],
        pins: [a.thread], versions: [], activity: [], jobs: 0, watches: 0,
      })
    }
    if (action === 'appsList' && identity && a.thread && a.thread === aegisThread(p)) {
      state.apps.unshift({
        id: 'workshop.dependencies', system: true, title: 'Dependency intelligence',
        description: 'Watch Pack dependencies, advisories, releases and models.',
        version: '1', enabled: true, builder: p.one('select owner from threads where id=?', a.thread).owner,
        capabilities: [], pins: [a.thread], versions: [], activity: [], jobs: 0, watches: 0,
      })
    }
    if (action === 'appsList' && identity && a.thread && a.thread === auditorThread(p)) {
      state.apps.unshift({
        id: 'workshop.homebase-audit', system: true, title: 'Homebase audit',
        description: 'Review cleanup findings and scan your Pack homebases.',
        version: '1', enabled: true, builder: p.one('select owner from threads where id=?', a.thread).owner,
        capabilities: [], pins: [a.thread], versions: [], activity: [], jobs: 0, watches: 0,
      })
    }
    return state
  }
  if (action === 'managementConnection') return connection(p,a.enable===undefined?undefined:z.boolean().parse(a.enable))
  if (action === 'inboxReview') return reviewUpdates(p,a.events,a.reviewed)
  if (action === 'githubTriageAction') return actOnGithubFinding(p,a)
  if (action === 'packPullRequestWatches') return packPullRequestWatches(p,a.expanded === undefined ? undefined : uid(a.expanded),a.only === true)
  if (action === 'pullRequestBoard') return a.id === undefined ? pullRequestBoard(p) : pullRequestDetail(p,uid(a.id))
  if (action === 'unfollowPullRequest') return unfollowPullRequest(p,uid(a.id),uid(a.thread))
  if (action === 'advancePullRequests') {
    const { act, items } = z.object({ act:z.enum(['fix','retry','override','resume']),
      items:z.array(z.object({ id:z.uuid(), revision:watchRevision })).min(1).max(500) }).parse(a)
    return advancePullRequests(p,act,items)
  }
  if (action === 'stopPullRequestCare') return stopPullRequestCare(p,uid(a.id),watchRevision.parse(a.revision))
  if (action === 'retryPullRequestCare') return retryPullRequestCare(p,uid(a.id),watchRevision.parse(a.revision))
  if (action === 'setPullRequestPolling') return setPackPolling(p,z.number().parse(a.minutes))
  if (action === 'startPullRequestCare') return startPullRequestCare(p,uid(a.id),watchRevision.parse(a.revision))
  if (action === 'approvePullRequestRun') {
    const run = z.object({
      id:z.uuid(), revision:z.string().regex(/^[0-9a-f]{64}$/), url:z.string().max(500), attempt:z.number().int().min(1),
    }).parse(a)
    return a.explain === true ? explained(p,run.id,'approve_run',() => approvePullRequestRun(p,run)) : approvePullRequestRun(p,run)
  }
  if (action === 'startPullRequestWatch') {
    const started = await startPullRequestWatch(p,a)
    if (a.connectedOwner === true) ownerTakesBackStop(p,String(started.watchId))
    return started
  }
  if (action === 'setPullRequestWatchPaused') {
    const set = setPullRequestWatchPaused(p,uid(a.id),watchRevision.parse(a.revision),z.boolean().parse(a.paused))
    if (set && a.paused === false && a.connectedOwner === true) ownerTakesBackStop(p,uid(a.id))
    return set
  }
  if (action === 'setPullRequestWatchMerge') {
    const id = uid(a.id), revision = z.string().regex(/^[0-9a-f]{64}$/).parse(a.revision), enabled = z.boolean().parse(a.enabled)
    const set = () => setPullRequestWatchMerge(p,id,revision,enabled)
    return a.explain === true ? explained(p,id,'merge',set) : set()
  }
  if (action === 'routineState') {
    if (a.overview === true) {
      const delivery = a.delivery ? p.rows('select routine from chat_routine_ticks where task=?', uid(a.delivery))[0] : null
      return {
        presets: { [sentryRoutine]: routineState(p, sentryRoutine), [githubRoutine]: routineState(p, githubRoutine) },
        watches: packWatchList(p, -1),
        pollMinutes: packPolling(p),
        chatRoutines: chatRoutineList(p, undefined, undefined, -1),
        selected: delivery?.routine,
        ...(a.day && { day: routineDay(p, z.number().int().nonnegative().parse(a.day.from), z.number().int().positive().parse(a.day.to)) }),
      }
    }
    return {...routineState(p,a.routine), watches:packWatchList(p), chatRoutines:chatRoutineList(p)}
  }
  if (action === 'workWatchCheckNow') {
    const id=uid(a.id),thread=uid(a.thread),now=Date.now()
    const watch=checkWorkWatchNow(p,id,thread,now)
    // Dispatch this watch without waiting behind unrelated due routines.
    return dispatchChatRoutine(p,now,id) ? chatRoutineList(p,thread,id)[0] : watch
  }
  if (action === 'routineLeadershipReports') return routineLeadershipReports(p,uid(a.id),z.boolean().optional().parse(a.enabled))
  if (action === 'chatRoutineControl') return controlOwnerRoutine(p,uid(a.id),a.control)
  if (action === 'routineRunNow') return runRoutineNow(p,uid(a.id))
  if (action === 'routineRewrite') return rewriteOwnerRoutine(p,uid(a.id),a.instruction,Date.now(),a.connectedOwner===true)
  if (action === 'routineIdeas') return routineIdeas(p,uid(a.member))
  if (action === 'chatRoutineStop') {stopChatRoutine(p,uid(a.id));return true}
  if (action === 'watchStop') {stopWatch(p,uid(a.id));return true}
  if (action === 'watchCheck') {
    const now=Date.now()
    const task=dispatchWatch(p,now,uid(a.id))
    const opens=task ? undefined : pollSlotOpensAt(p,now,true)
    if (opens) throw Error(`This Pack has used its GitHub checks for the hour. Try again in ${Math.max(1,Math.ceil((opens-now)/60000))} min.`)
    if (!task) throw Error('This watch already has a check pending, is stopped, or the Pack is paused.')
    return task
  }
  if (action === 'routineSave') return saveRoutine(p,a.settings)
  if (action === 'packDens' || action === 'denCreate' || action === 'denRoutineCreate') {
    if (p===rt.workshop || p.id===commandCenterPack) throw Error('Choose a project Pack.')
    if (action==='packDens') return a.den===undefined ? packDens(p) : addressDen(p,rt.str(a.den,60))
    if (action==='denCreate') return p.tx(()=>createDen(p,uid(a.alpha),uid(a.request),a.plan))
    return createDenRoutines(p,addressDen(p,rt.str(a.den,60)),a.routine)
  }
  if (action === 'routineCreate') return createOwnerRoutine(p,a.routine,Date.now(),false,a.connectedOwner===true)
  if (action === 'workshopModelEvaluationRoutineCreate') return createOwnerRoutine(p,a.routine,Date.now(),true)
  if (action === 'routinePause') return pauseRoutine(p,z.boolean().parse(a.paused),Date.now(),a.routine)
  if (action === 'routineRun') return dispatchRoutine(p,Date.now(),uid(a.request),a.routine)
  if (action === 'githubLinkStates') return githubLinkStates(p,a.urls)
  if (action === 'deck') return deckState(p)
  if (action === 'deckClear') return clearDeckItem(p,rootId.parse(a.root),a.note === undefined ? 'Cleared from the deck.' : rt.str(a.note,500))
  if (action === 'deckRestore') return restoreDeckItem(p,rootId.parse(a.root))
  if (action === 'deckResume') return resumeDeckItem(p,rootId.parse(a.root))
  if (action === 'agentInterviewState') return interviewState(p, uid(a.member))
  if (action === 'agentInterviewTurn') return interviewTurn(p, uid(a.member), a, rt.broker)
  if (action === 'agentInterviewApply') return applyInterview(p, uid(a.member), a.revision, a.draft)
  if ((therapyCommands as readonly string[]).includes(action)) return therapyCommand(p, action, a, rt.broker)
  if (action === 'agentDesign') return designAgent(p,a)
  if (action === 'resetTeam') {
    const members=resetRecommendation(p,uid(a.revision),z.boolean().parse(a.archive))
    for(const member of members) rt.engine.releaseMember(p,member)
    rt.teamAudits.sync(p)
    return teamReview(p)
  }
  if (action === 'packDashboard') {
    const view = await packDashboard(p, rt.engine)
    if (view.sentryPrReviews) {
      const remote = await rt.remotes.get(p, true)
      if (remote?.repository?.toLowerCase() !== view.sentryPrReviews.repository) view.sentryPrReviews = null
    }
    return p===rt.workshop || p.id===commandCenterPack ? {...view,capacityHiring:null,leadership:null} : view
  }
  if (action === 'importSentryPrReviewReceipt') {
    const remote = await rt.remotes.get(p, true)
    if (!remote?.repository) throw Error('Select a Pack with a configured GitHub repository.')
    return acceptSentryPrReviewReceipt(p, a.receipt, remote.repository)
  }
  if (action === 'teamReview') return teamReview(p)
  if (action === 'enterTeam') return rt.teamAudits.enter(p)
  if (action === 'answerTeam') return rt.teamAudits.answer(p, a.revision, a.brief)
  if (action === 'refreshTeamConnections') return rt.teamAudits.connections(p,a.revision)
  if (action === 'retryTeam') return rt.teamAudits.retry(p, a.revision)
  if (action === 'refreshTeam') {
    rt.teamAudits.sync(p, true)
    return teamReview(p)
  }
  if (action === 'startFirstAssignment') return startFirstAssignment(p, a.member, a.revision)
  if (action === 'addRecommendedTeam')
    return addRecommendedTeam(p, a.revision, a.picks, a.binding, z.boolean().default(false).parse(a.startAssignments))
  if (action === 'packIcon') {
    const icon = z.string().regex(/^Gi[A-Za-z0-9]{1,100}$/).parse(a.icon)
    if (!existsSync(new URL('../../dist/game-icons/'+gameIconFile(icon),import.meta.url))) throw Error('Choose an icon from the Game Icons collection.')
    p.run('update pack set icon=?',icon)
    return true
  }
  if (action === 'issueRemote') return rt.remotes.get(p, a.fresh === true)
  if (action === 'repositoryIssueAction') return repositoryIssueAction(p,a)
  if (action === 'repositoryIssueOptions') return repositoryIssueOptions(p,a)
  if (action === 'repositoryIssueDetail') return repositoryIssueDetail(p,a)
  if (action === 'repositoryIssues') return repositoryIssues(p,a)
  if (action === 'prFinishSettings' || action === 'prFinishSave') {
    const policy = action === 'prFinishSave'
      ? await setFinishPolicy(p, z.boolean().parse(a.enabled), AbortSignal.timeout(10000))
      : finishPolicy(p)
    return policy ? {repository:policy.repository} : null
  }
  if (action === 'reviewReadyAdopt') return adoptReviewReadyWatch(p,z.string().url().max(350).parse(a.target),AbortSignal.timeout(20000))
  if (action === 'reviewReadySettings' || action === 'reviewReadySave') {
    const policy = action === 'reviewReadySave'
      ? await setReviewReadyPolicy(p, z.object({repository:z.string(),preChecks:z.array(z.string()),postChecks:z.array(z.string()),advisoryChecks:z.array(z.string()).optional()}).nullable().parse(a.policy), AbortSignal.timeout(10000))
      : reviewReadyPolicy(p)
    return policy ? {repository:policy.repository,preChecks:policy.preChecks,postChecks:policy.postChecks,advisoryChecks:policy.advisoryChecks ?? []} : null
  }
  if (action === 'packProjectOverview') {
    const dir = storedWorkspace(p).homebase
    if (!dir) return { remotes: [], facts: [] }
    if ((await approvedRoot(p, dir).catch(() => null)) !== dir)
      throw Error('Check the saved homebase path and choose an accessible project directory.')
    const [remotes, facts] = await Promise.all([
      checkoutRemotes(dir, AbortSignal.timeout(10000)),
      discoverProjectFacts(dir, dir, homebase => rt.broker('projectEnvironment', {homebase})),
    ])
    if (storedWorkspace(p).homebase !== dir) throw Error('Homebase changed. Refresh project details.')
    return { remotes, facts }
  }
  if (action === 'packThemeSet') {
    if (p === rt.workshop || p.id === commandCenterPack) throw Error('Choose a project Pack.')
    if (!validPackColor(a.colorTheme)) throw Error('Choose a Pack color from the available palette.')
    p.run('update pack set colorTheme=?', a.colorTheme)
    return a.colorTheme
  }
  if (action === 'packCapacityHiringSet') {
    if (p===rt.workshop || p.id===commandCenterPack) throw Error('Choose a project Pack.')
    return setCapacityHiringPolicy(p,uid(a.member),z.boolean().parse(a.enabled))
  }
  if (action === 'packAlphaSet') {
    if (p===rt.workshop || p.id===commandCenterPack) throw Error('Choose an Alpha from a project Pack.')
    return setPackAlpha(p,uid(a.member))
  }
  if (action === 'packSecondSet') {
    if (p===rt.workshop || p.id===commandCenterPack) throw Error('Choose a Chief of Staff from a project Pack.')
    return setPackSecond(p,a.member===null ? null : uid(a.member))
  }
  if (action === 'editPack') {
    if (a.edits !== undefined) {
      const result = patchPackWorkspace(p, a.edits, homebase => {
        if (p === rt.workshop && sourceCheckout(storedWorkspace(p).homebase) && !sourceCheckout(homebase)) throw Error('Choose the Wolfpack source checkout for Workshop.')
      })
      if (!result.conflicts.length) {
        await syncHomebase(p)
        rt.teamAudits.sync(p)
      }
      return result
    }
    const { settings } = workspaceForPack(p, a.workspace)
    if(p===rt.workshop && sourceCheckout(storedWorkspace(p).homebase) && !sourceCheckout(settings.homebase)) throw Error('Choose the Wolfpack source checkout for Workshop.')
    saveWorkspace(p, rt.str(a.name, 80), settings)
    await syncHomebase(p)
    rt.teamAudits.sync(p)
    return true
  }
  if (action === 'agentInstructionOptions') return discoverInstructions(p)
  if (action === 'previewAgentInstruction') {
    const choice = discoverInstructions(p).find((item) => item.path === a.path)
    if (!choice)
      throw Error(
        'This instruction file is no longer available. Refresh the list.',
      )
    return markdown(choice.path).text.slice(0, 1600)
  }
  if (action === 'councilSetArchived')
    return setCouncilArchived(p,uid(a.thread),z.boolean().parse(a.archived))
  if (action === 'councilSettingsSave')
    return saveCouncilSettings(p,uid(a.thread),a.name,a.settings,a.baseline)
  if (action === 'councilIssuePost') return queueCouncilIssuePost(p,uid(a.session))
  if (action === 'councilIssueRun') {
    const thread = uid(a.thread)
    assertCouncilActive(p,thread)
    const objective = rt.str(a.objective)
    const output = await resolveCouncilIssue(p,a.output)
    if (output.mode==='post') councilIssueOutputEnabled(p)
    const issue = await readCouncilIssue(output)
    const used = p.rows('select 1 from council_sessions where council=? limit 1',thread).length>0
    const sitting = used ? openSession(p,thread,'Issue #'+output.number) : thread
    return {thread:sitting,session:startAssessment(p,sitting,objective,{output, issueDocument: issue})}
  }
  if (action === 'councilAssess') {
    await attachCouncilIssues(p, uid(a.thread), String(a.objective ?? ''), { required: true })
    return startAssessment(p, uid(a.thread), a.objective, { suppressLinkPreview: a.suppressLinkPreview === true })
  }
  if (action === 'councilReport') return requestReport(p, uid(a.thread))
  if (action === 'councilSession') return openSession(p, uid(a.thread), a.title)
  if (action === 'groupSetArchived') return setGroupArchived(p,uid(a.thread),z.boolean().parse(a.archived))
  if (action === 'groupFormat') return setGroupFormat(p,uid(a.thread),String(a.format))
  if (action === 'groupAppearance') return setGroupAppearance(p,uid(a.thread),a)
  if (action === 'groupGuestInvite') return inviteGroupGuest(p,uid(a.thread),a)
  if (action === 'groupGuestEnd') return endGroupGuest(p,uid(a.guest))
  if (action === 'groupGuestCall') return guestCall(p,uid(a.guest),a.identity,a.body)
  if (action === 'groupGuestPeer') return guestPeerMessage(p,a.message)
  if (action === 'councilHearing') return openHearing(p, join(dirname(rt.base), 'mcp'), uid(a.thread), a.name === undefined ? undefined : String(a.name))
  if (action === 'councilHearingEnd') return endHearing(p, uid(a.thread))
  if (action === 'councilWatchCreate') return createCouncilWatch(p, { thread: a.thread, ...(a.days === undefined ? {} : { days: a.days }) })
  if (action === 'councilWatchList') return listCouncilWatches(p, uid(a.thread))
  if (action === 'councilWatchRevoke') return revokeCouncilWatch(p, String(a.id))
  if (action === 'councilIssue') {
    const attached = await attachCouncilIssues(p, uid(a.thread), String(a.issue ?? ''), { required: true })
    if (!attached.length) throw Error('Paste a GitHub issue link, owner/repo#123, or #123 for this project’s repository.')
    return attached
  }
  if (action === 'councilReportText')
    return p.one('select markdown from council_reports where id=?', uid(a.id)).markdown
  if (action === 'councilSeat') return loadSeat(p, { markdown: a.markdown, council: a.thread })
  if (action === 'council')
    return createCouncil(p, { name: a.name, chair: a.chair, members: a.members })
  if (action === 'attachmentSendStatus') {
    if (!attachmentSession) throw Error('A signed-in session is required to check this attachment.')
    const thread = uid(a.thread), key = uid(a.key)
    p.one('select id from active_threads where id=?', thread)
    return attachmentSendReceipt(p, key, thread, attachmentSession) ?? { status: 'unconfirmed' }
  }
  if (action === 'attachFiles') {
    if (attachmentSession && a.composerSendReceipt === true && a.send === true && !isCouncil(p, a.thread)) {
      const thread = uid(a.thread), key = uid(a.key)
      p.one('select id from active_threads where id=?', thread)
      const prior = attachmentSendReceipt(p, key, thread, attachmentSession)
      if (prior?.status === 'rejected') return { composerSend: 'rejected-before-acceptance', message: prior.message }
      if (prior?.status === 'accepted') throw Error('This attachment was already sent. Check its receipt.')
      // A key occupied by a different session, conversation, or legacy upload
      // is not evidence that this attempt succeeded or failed.
      if (p.rows('select 1 from commands where id=?', 'attachment-send:' + key).length ||
          p.rows('select 1 from events where id=?', key).length)
        throw Error('This attachment key cannot be retried. Check the conversation.')
      try {
        const selected = messageAppSelection(p, thread, a.appSelection)
        return attachFiles(p, a, task => {
          if (chiefChat(p)?.thread === thread) p.run('insert or ignore into chief_requests values(?)', task)
          if (selected) saveMessageSelection(p, thread, task, selected)
          recordAttachmentSend(p, key, thread, attachmentSession, { status: 'accepted', key })
        })
      } catch (error) {
        const message = commandError(error)
        // A failed retry cannot settle an earlier request still in transit.
        if (a.attachmentRetry !== true)
          recordAttachmentSend(p, key, thread, attachmentSession, { status: 'rejected', message })
        return { composerSend: 'rejected-before-acceptance', message, ...(error instanceof SideRefused && { explained: true }) }
      }
    }
    const selected=messageAppSelection(p,a.thread,a.appSelection)
    const event=await attachCouncilFiles(p,a,attachFiles)
    const task=p.one('select task from events where id=?',event).task
    if(task && chiefChat(p)?.thread===a.thread) p.run('insert or ignore into chief_requests values(?)',task)
    if(task&&selected)saveMessageSelection(p,a.thread,task,selected)
    return event
  }
  if (action === 'sendStoredAttachment') return sendStoredAttachment(p, a)
  if (action === 'readAttachment') return readAttachment(p, a)
  const reusableProfiles = `select (select name from pack) as packName,k.profile,a.name,a.role,a.avatar,a.color,a.pattern,a.glasses,a.portrait_index,x.specialties,x.ownership,x.description,x.dayToDay
    from kit_profiles k join active_agents a on a.id=k.member left join teammate_profiles x on x.member=a.id`
  if (action === 'toolkitProfiles') {
    const existing = new Set(
      p.rows('select profile from kit_profiles').map((x) => x.profile),
    )
    const choices = new Map()
    for (const other of rt.packs)
      if (other !== p)
        for (const row of other.rows(
          reusableProfiles,
        )) {
          if (!existing.has(row.profile)) choices.set(row.profile, row)
        }
    return [...choices.values()]
  }
  if (action === 'toolkitReuse') {
    const profile = uid(a.profile)
    for (const other of rt.packs)
      if (other !== p) {
        const source = other.rows(
          reusableProfiles + ' where k.profile=?',
          profile,
        )[0]
        if (source)
          return p.tx(() => {
            if (
              p.rows('select 1 from kit_profiles where profile=?', profile)
                .length
            )
              throw Error('This profile already belongs to this Pack.')
            const memberDraft = { ...source, ...a.overrides }
            const thread = p.agent(
              rt.str(memberDraft.name, 60),
              rt.str(memberDraft.role, 4000),
              rt.str(memberDraft.avatar, 8),
              bindingSchema.parse(a.binding),
            )
            const member = p.one('select owner from threads where id=?', thread).owner
            saveTeammateProfile(p, member, memberDraft.specialties, memberDraft.ownership, memberDraft)
            rt.saveInitialToolAccess(p, member, a.excludedTools, a.desktopVerification)
            p.run(
              'update kit_profiles set profile=? where member=(select owner from threads where id=?)',
              profile,
              thread,
            )
            if (a.instructionFiles?.length)
              selectInstructions(
                p,
                p.one('select owner from threads where id=?', thread).owner,
                a.instructionFiles,
              )
            return thread
          })
      }
    throw Error('Agent profile unavailable.')
  }
  if (action.startsWith('toolkit')) return toolkitCommand(p, action, a)
  if (action === 'agentArchiveImpact' || action === 'removeMember') {
    if (p===rt.workshop && a.id===workshopIdentity(p)?.dexter) throw Error('Dexter maintains this Workshop. Edit the agent profile to adjust its configuration.')
    const id = uid(a.id)
    if (action === 'agentArchiveImpact') return p.memberArchiveImpact(id)
    const expected = a.expected === undefined ? undefined : z.string().regex(/^[a-f0-9]{64}$/).parse(a.expected)
    if (expected !== undefined) {
      if (p.rows('select 1 from removed_members where member=?', id).length) return { status: 'archived' }
      const impact = p.memberArchiveImpact(id)
      if (impact.token !== expected) return { status: 'changed', impact }
    }
    for (const turn of rt.engine.removeMember(p, id)) rt.conversation.stop({ pack: p, id: turn })
    return expected === undefined ? undefined : { status: 'archived' }
  }
  if (action === 'restoreMember') {
    const result = p.tx(() => {
      const id = uid(a.id)
      const { name } = p.one('select name from agents where id=?', id)
      const expected = a.expectedRemovedAt === undefined ? undefined : z.number().int().nonnegative().parse(a.expectedRemovedAt)
      const saved = p.rows('select removed_at from removed_members where member=?', id)[0]
      if (expected !== undefined) {
        if (!saved) return { status: 'restored', replies: [] as string[] }
        if (saved.removed_at !== expected) return { status: 'changed', replies: [] as string[] }
      }
      p.checkAgentName(name, id)
      const replies = saved ? p.stopMemberReplies(id) : []
      p.run('delete from removed_members where member=?', id)
      return { status: 'restored', replies }
    })
    for (const turn of result.replies) rt.conversation.stop({ pack: p, id: turn })
    return a.expectedRemovedAt === undefined ? undefined : { status: result.status }
  }
  return unhandled
}
