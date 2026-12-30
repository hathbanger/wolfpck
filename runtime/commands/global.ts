import { sendWithMentions } from '../agent-mentions.ts'
import { mobileReports } from '../mobile-reports.ts'
import { mobileWork } from '../mobile-work.ts'
import { slackDMFilesInput } from '../slack-attachments.ts'
import { externalConversations } from '../external-conversations.ts'
import { peopleDirectory, peoplePending, createPersonInvite, rememberPerson, reviewFact, reviewPerson } from '../people.ts'
import { slackForwardsInput } from '../slack-forwarding.ts'
import { recordModelEvaluation } from '../workshop/model-evaluations.ts'
import { commandCenterDeck, commandCenterHome, mobileActivityOutcomes, mobileChatActivity, mobileNavigation } from '../command-center-home.ts'
import { commandCenterPack } from '../command-center-id.ts'
import { chiefChat, chiefConnectorMessage, chiefConnectorReplies, chiefTelegramAnswer, chiefMessage, commandCenterState, refreshCommandCenterBrief, routineOutcomes, setupCommandCenter } from '../command-center.ts'
import { dailyHowlArchive, dailyHowlView, howlAct } from '../daily-howl.ts'
import { remotePathAllowed } from '../path-policy.ts'
import { publicBase } from '../pages.ts'
import { buildInfo } from '../version.ts'
import { hostPermissionCommand } from '../host-permissions.ts'
import {provisionPackResident} from '../pack-resident.ts'
import { chiefForwardOptions, chiefForwardReply } from '../chief-forward.ts'
import { chiefIntake, chiefIntakeOptions, chiefIntakeRecovery, chiefIntakeSource } from '../chief-intake.ts'
import { externalForwardOptions, externalForwardSend } from '../external-forward.ts'
import { ownerHandoff } from '../workshop/owner-handoffs.ts'
import { installHomebaseAuditor } from '../workshop/homebase-audit.ts'
import { installPermissionsResident } from '../workshop/permissions-resident.ts'
import { installModelAdvisor } from '../workshop/model-advisor.ts'
import { installSteward } from '../workshop/steward.ts'
import { installReviews } from '../workshop/reviews.ts'
import { installSkillTables } from '../workshop/skills.ts'
import { latestWorkshopBuild, masonNewPackPrompt, workshopAlpha } from '../workshop/alpha.ts'
import { setupRoomAgent, setupRoomCommand, setupRoomView } from '../workshop/setup-room.ts'
import { answerSetupRoom } from '../fast-conversation.ts'
import { connectWorkshop, createWorkshop, developmentCheckout, sourceCheckout, workshopIdentity } from '../workshop/workspace.ts'
import { messageAppSelection, saveMessageSelection } from '../apps/runtime.ts'
import { chiefReleaseGoalCommand } from '../chief-release-goals.ts'
import { chiefTaskAmendment, isChiefTaskAmendment } from '../chief-task-amendments.ts'
import { isReleaseGoalCommand } from '../release-goals.ts'
import { SideRefused, isSideCommand, sideNotChief } from '../side-owner.ts'
import {
  resolveWorkspace,
  workspaceForPack,
  saveWorkspace,
  storedWorkspace
} from '../pack-config.ts'
import { provisionServerWorkspace } from '../server-workspace.ts'
import { connectedDeliveryAuthorized, syncHomebase } from '../toolkit/host.ts'
import { connectorImageInput, slackImageInputs, telegramUploadInput } from '../chat-uploads.ts'
import { randomUUID as uuid } from 'node:crypto'
import {
  existsSync,
  realpathSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { Pack, uid, digest } from '../store.ts'
import { iosShareCatalog, parseIOSShare } from '../ios-sharing.ts'
import { iosWidgetSummary } from '../ios-widgets.ts'
import { commandError } from '../host.ts'
import { ownerIntent } from '../extensions/registry.ts'
import { extensionServiceCommand } from '../extensions/commands.ts'
import { unhandled, type RuntimeContext } from './context.ts'
import { countWorkshopUpdates } from '../pack-inbox.ts'
import { listenTargets, wakeFromEvent } from '../watch-signals.ts'

export const howlMoney = (rt: Pick<RuntimeContext, 'base' | 'workshop' | 'commandCenterCosts'>) =>
  rt.commandCenterCosts.read(dirname(rt.base), rt.workshop).meter?.recommendation?.changes ?? []

export async function globalCommands(rt: RuntimeContext, action: string, a: Record<string, any>): Promise<any> {
  if (action==='connectedMessageGuard') return connectedDeliveryAuthorized(rt.findPack(uid(a.authorization?.pack)),a)
  if (action === 'iosWidgetSummary') return iosWidgetSummary([...rt.packs].filter((p) => p !== rt.workshop && p.id !== commandCenterPack))
  if (action === 'iosShareCatalog' || action === 'iosShareDelivery') {
    const center = a.chief === true ? rt.commandCenter : undefined
    const catalog = iosShareCatalog(rt.releaseProjectPacks(), center)
    if (action === 'iosShareCatalog') return catalog
    const { pack, thread, member, key, text, files } = parseIOSShare(a.input, uid(a.device))
    const target = catalog.find(r => r.pack === pack && r.thread === thread && r.member === member)
    if (!target) throw Error('This conversation is no longer available for sharing.')
    if (files.length) return rt.handleCommand('attachFiles', { pack, thread, key, caption: text, files, send: true })
    if (ownerIntent(undefined,text) || isReleaseGoalCommand(text) || /^\s*\/goal\b/i.test(text))
      throw Error('Open the conversation in Wolfpack to run this command.')
    if (target.chief) return rt.handleCommand('chiefMessage', { pack, thread, key, text, incomingShare: true })
    return rt.handleCommand('message', {
      pack, thread, key, text, client: 'ios', desktopConnected: a.desktopConnected === true, incomingShare: true,
    })
  }
  if (action === 'pullListenTargets') {
    const lists = [...rt.packs].map((p) => listenTargets(p, a.repositories))
    // One from each Pack in turn, so that a busy Pack does not take every place.
    const longest = Math.max(0, ...lists.map((urls) => urls.length))
    return [...new Set(Array.from({ length: longest }, (_, i) => lists.flatMap((urls) => urls[i] ?? [])).flat())]
  }
  if (action === 'pullChanged') {
    for (const p of rt.packs) wakeFromEvent(p, rt.str(a.url, 300), rt.str(a.event, 200))
    return true
  }
  if (action === 'chiefIntakeStatus' || action === 'chiefIntakeCancel')
    return chiefIntakeRecovery(rt.commandCenter,a,action === 'chiefIntakeCancel')
  if (action === 'handOffAssignment') {
    if (!rt.workshop) throw Error('Workshop is unavailable.')
    const attempt = z.object({
      request: z.uuid(), epoch: z.number().int().nonnegative(), state: z.enum(['waiting_for_input', 'blocked', 'failed', 'interrupted']),
      question: z.object({ id: z.uuid(), version: z.number().int().nonnegative() }).nullable(),
    }).optional().parse(a.attempt)
    return ownerHandoff(rt.workshop, rt.packs, {
      pack: uid(a.pack), task: uid(a.task), note: a.note === undefined ? undefined : rt.str(a.note, 1200), attempt,
    })
  }
  if (action === 'chiefIntakeOptions' || action === 'chiefIntakeSend' || action === 'chiefIntakeSource') {
    const sources = [...rt.packs].filter(project => project.id !== commandCenterPack)
    if (action === 'chiefIntakeSource') return chiefIntakeSource(rt.commandCenter, sources, a)
    const project = sources.find(project => project.id === a.pack)
    if (!project) throw Error('The source Pack is unavailable.')
    return action === 'chiefIntakeOptions' ? chiefIntakeOptions(project, rt.commandCenter, a) : chiefIntake(project, rt.commandCenter, a)
  }
  if (action === 'externalConversations') return externalConversations(dirname(rt.base),rt.releaseProjectPacks(),a)
  if (action === 'externalForwardOptions') return externalForwardOptions(dirname(rt.base),rt.commandCenter,rt.releaseProjectPacks(),a)
  if (action === 'externalForwardSend') return externalForwardSend(dirname(rt.base),rt.commandCenter,rt.releaseProjectPacks(),a)
  if (action === 'peopleFactReview') return reviewFact(dirname(rt.base), a)
  if (action === 'peopleInvite') {
    const root = dirname(rt.base)
    let person = typeof a.person === 'string' ? uid(a.person) : undefined
    if (!person) {
      const target = [...rt.packs].find(p => p !== rt.workshop && p.id !== commandCenterPack && p.id === a.pack)
      if (!target) throw Error('Choose the Pack this teammate works with.')
      person = rememberPerson(root, target.id, { person: a.name, email: a.email ?? '', github: a.github ?? '' },
        { source: 'owner', label: 'You, in People' }).person.id
    }
    const invite = createPersonInvite(root, person)
    return { url: `${publicBase()}/invite/${invite.token}`, expires: invite.expires, name: invite.name }
  }
  if (action === 'peopleDirectory' || action === 'peopleReview') {
    const choices = [...rt.packs].filter(p=>p!==rt.workshop && p.id!==commandCenterPack)
      .map(p=>({id:p.id,name:p.one('select name from pack').name as string}))
      .sort((a,b)=>a.name.localeCompare(b.name))
    return action === 'peopleDirectory' ? peopleDirectory(dirname(rt.base), choices) : reviewPerson(dirname(rt.base),a,choices)
  }
  if (action.startsWith('hostPermissions')) return hostPermissionCommand(action, a)
  if ((action==='packs' || action==='commandCenter') && a.navigationOnly===true) {
    const chief = action === 'commandCenter' ? chiefChat(rt.commandCenter) : undefined
    const workshop = action === 'commandCenter' ? rt.workshop : undefined
    const projects = rt.releaseProjectPacks()
    if (a.activeChatsOnly === true) {
      const activeChats = mobileChatActivity(workshop ? [...projects, workshop] : projects)
      if (chief && rt.commandCenter) {
        activeChats.push(...mobileChatActivity([rt.commandCenter]).filter(({ thread }) => thread === chief.thread))
      }
      return { activeChats }
    }
    return {
      ...mobileNavigation(projects, workshop ?? undefined, a.conversationInbox === true),
      ...(chief && { chief: { pack: commandCenterPack, thread: chief.thread } }),
    }
  }
  if (action==='commandCenterCostEvidence') {
    if (!rt.workshop) throw Error('Workshop is unavailable.')
    return recordModelEvaluation(rt.workshop,uid(a.task),a.evaluation,z.string().regex(/^[0-9a-f]{48}$/).parse(a.report))
  }
  if (action==='dailyHowlArchive') return rt.commandCenter ? dailyHowlArchive(rt.commandCenter) : []
  if (action==='dailyHowlAct') {
    if (a.connectedOwner!==true) throw Error('Only the owner can do this.')
    if (!rt.commandCenter) throw Error('Set up Chief in Command Center.')
    const deck = await commandCenterDeck([...rt.packs].filter(p=>p.id!==commandCenterPack))
    return howlAct(rt.commandCenter,a.act,uid(a.key),deck.items,howlMoney(rt),rt.handleCommand,Date.now(),rt.packs)
  }
  if (action==='commandCenterCost') return rt.commandCenterCosts.read(dirname(rt.base), rt.workshop)
  if (action==='commandCenterHome' || action==='commandCenter' && a.home===true) {
    const projects = [...rt.packs].filter(p=>p!==rt.workshop && p.id!==commandCenterPack)
    const summaries = a.workSummaries===true
    const workFeed = a.activityFeed===true && a.workFeed===true
    const home = await commandCenterHome(projects,!summaries,a.recentChats===true,workFeed)
    const active = summaries && !workFeed ? rt.commandCenterWork.read(projects,home.work,!rt.draining()) : undefined
    if (active?.refresh) {
      rt.foreground++
      void active.refresh.finally(()=>{ rt.foreground-- })
    }
    const rows = summaries && a.activityFeed!==true ? [] : routineOutcomes(projects)
    const center = commandCenterState(action==='commandCenter' ? rt.commandCenter : undefined,rows)
    return {
      ...center,
      ...home,
      ...(a.activityFeed===true && {
        outcomes:center.outcomes.map(outcome=>{
          const source=rows.find(row=>row.id===outcome.id && row.pack===outcome.pack)
          return {...outcome,name:outcome.name==='Scheduled routine' ? source?.name ?? outcome.name : outcome.name}
        }),
        verifiedOutcomes:mobileActivityOutcomes(projects),
        ...(action==='commandCenter' && a.recentReports===true && {recentReports:mobileReports(rt.packs,a.workLibrary===true)}),
        ...(a.workFeed===true && {mobileWork:mobileWork(projects,home.deck.items)}),
      }),
      ...(a.howl===true && action==='commandCenter' && rt.commandCenter && chiefChat(rt.commandCenter) && {
        howl:dailyHowlView(rt.commandCenter,rt.packs,
          [...home.deck.items,...(rt.workshop ? (await commandCenterDeck([rt.workshop])).items : [])],howlMoney(rt)),
      }),
      work:active?.work ?? home.work,
      ...(action==='commandCenter' && {externalConversations:true,peoplePending: peoplePending(dirname(rt.base),projects.map(p=>p.id)) }),
    }
  }
  if (action === 'chiefNotificationTarget') {
    const chief = chiefChat(rt.commandCenter)
    return chief ? { pack: commandCenterPack, thread: chief.thread } : null
  }
  if (action === 'commandCenter' || action === 'commandCenterBrief') {
    const outcomes = routineOutcomes(rt.packs)
    if (action === 'commandCenter') return commandCenterState(rt.commandCenter,outcomes)
    if (!rt.commandCenter || !chiefChat(rt.commandCenter)) throw Error('Set up Chief before requesting a brief.')
    await refreshCommandCenterBrief(rt.commandCenter,outcomes)
    return commandCenterState(rt.commandCenter,outcomes).highlights
  }
  if (action==='chiefConnectorMessage' || action==='chiefConnectorReplies' || action==='chiefTelegramAnswer') {
    if (!rt.commandCenter) throw Error('Set up Chief first.')
    const source = z.string().regex(/^(?:slack:T[A-Z0-9]+:[UW][A-Z0-9]+|telegram:[1-9]\d{0,15}:[1-9]\d{0,15})$/).parse(a.source)
    if (action==='chiefTelegramAnswer') {
      if (!source.startsWith('telegram:')) throw Error('Answer this question in Chief’s Telegram chat.')
      return chiefTelegramAnswer(rt.commandCenter,source,z.array(z.uuid()).max(64).parse(a.origins),uid(a.key),
        z.string().regex(/^[0-9a-f]{8}-[1-9]\d*$/).parse(a.reference),rt.str(a.answer,4000))
    }
    if (action==='chiefConnectorReplies')
      return chiefConnectorReplies(rt.commandCenter,source,z.array(z.uuid()).max(64).parse(a.origins))
    const image = source.startsWith('telegram:') ? connectorImageInput.optional().parse(a.image) : undefined
    const images = source.startsWith('slack:') ? slackImageInputs.parse(a.images) : image && [image]
    const forwards = source.startsWith('slack:') ? slackForwardsInput.parse(a.forwards) : undefined
    const files = source.startsWith('slack:') ? slackDMFilesInput.parse(a.files) : undefined
    const upload = source.startsWith('telegram:') ? telegramUploadInput.optional().parse(a.telegramUpload) : undefined
    return chiefConnectorMessage(rt.commandCenter,source,uid(a.key),rt.str(a.text),a.replyTo ? uid(a.replyTo) : undefined,images,forwards,files,upload)
  }
  if (action === 'commandCenterSetup') {
    rt.commandCenter = setupCommandCenter(rt.base,rt.packs)
    connectWorkshop(rt.packs)
    rt.chiefFeed.watch(rt.commandCenter)
    rt.reportFeed.watch(rt.commandCenter)
    rt.answerFeed.watch(rt.commandCenter)
    return {pack:commandCenterPack,thread:chiefChat(rt.commandCenter)!.thread}
  }
  if (action === 'chiefForwardOptions') return chiefForwardOptions(rt.commandCenter,rt.releaseProjectPacks(),a)
  if (action === 'chiefForwardReply') return chiefForwardReply(rt.commandCenter,rt.releaseProjectPacks(),a)
  if (action === 'chiefMessage') {
    if (!rt.commandCenter) throw Error('Set up Chief in Command Center.')
    const center = rt.commandCenter
    const thread = uid(a.thread)
    const text = rt.str(a.text)
    if (isChiefTaskAmendment(text)) {
      return chiefTaskAmendment(center,rt.packs,{
        pack:uid(a.pack),thread,key:uid(a.key),text,authenticatedOwner:a.connectedOwner===true,
        directComposer:!a.replyTo && !a.copiedQuote && !a.linkedMessage && !a.incomingShare &&
          !a.draft && !a.recipient && !a.groupRecipient && !a.appSelection,
      })
    }
    if (isReleaseGoalCommand(text)) {
      if (a.connectedOwner !== true || a.draft || a.recipient || a.groupRecipient || a.appSelection)
        throw Error('Only the authenticated owner can manage a release goal from Chief’s personal chat.')
      if (uid(a.pack) !== center.id) throw Error('Open Chief’s chat from Command Center.')
      return chiefReleaseGoalCommand(center,rt.releaseProjectPacks,thread,uid(a.key),text)
    }
    if (isSideCommand(text) && !center.rows('select 1 from commands where id=?',uid(a.key)).length) {
      if (a.composerSendReceipt !== true) throw new SideRefused(sideNotChief)
      return { composerSend: 'rejected-before-acceptance', message: sideNotChief, explained: true }
    }
    // Only the synchronous, read-only settings validation can attest that this
    // attempt never reached acceptance. Do not infer this from an RPC error.
    const settings = () => ({
      replyTo: a.replyTo ? uid(a.replyTo) : undefined,
      selected: messageAppSelection(center,thread,a.appSelection),
    })
    let validated: ReturnType<typeof settings>
    try {
      validated = settings()
    } catch (error) {
      if (a.composerSendReceipt !== true) throw error
      return { composerSend: 'rejected-before-acceptance', message: commandError(error) }
    }
    const { replyTo, selected } = validated
    return center.tx(()=>sendWithMentions(center,'message',a,()=>{
      const task = chiefMessage(center,thread,uid(a.key),text,{
        replyTo,fresh:a.fresh===true,ownerComposer:a.incomingShare !== true && !selected && !a.copiedQuote && !a.linkedMessage && !a.draft,
        reportAuthorized:a.connectedOwner === true,
        authenticatedDirectOwner:a.connectedOwner === true && a.pack === center.id &&
          !replyTo && !a.copiedQuote && !a.linkedMessage && !a.incomingShare &&
          !a.draft && !a.recipient && !a.groupRecipient && !selected,
      })
      if (selected) saveMessageSelection(center,thread,task,selected)
      return task
    }))
  }
  if (action === 'packSetupView') return setupRoomView(rt.workshop,a.setupBase)
  if (action === 'packSetup' || action === 'hostedSetupAgent') {
    if (!rt.workshop) await rt.handleCommand('workshopAlpha',{})
    const workshop = rt.workshop!
    const mason = (member: string,system: string,prompt: string) => answerSetupRoom(workshop,rt.broker,member,system,prompt)
    // hostedSetupAgent is deliberately absent from runtimeCommands. Only the verified TAP route calls it.
    return action === 'packSetup' ? setupRoomCommand(workshop,a.operation,mason,a.setupBase)
      : setupRoomAgent(workshop,a.room,a.identity,a.operation,mason)
  }
  if (action === 'workshopInfo') return {
    id:rt.workshop?.id,thread:rt.workshop && workshopIdentity(rt.workshop)?.thread,
    checkout:sourceCheckout(developmentCheckout) ? developmentCheckout : '',
    ...(a.includeUnread === true && rt.workshop && {unread:countWorkshopUpdates(rt.workshop)}),
  }
  if (action === 'workshopLatestBuild') return rt.workshop ? latestWorkshopBuild(rt.workshop) : null
  if (action === 'workshopAlpha' || action === 'workshopNewPack') {
    if (!rt.workshop) {
      rt.workshop = createWorkshop(rt.base,rt.packs)
      rt.desktopFeed.watch(rt.workshop)
      rt.reportFeed.watch(rt.workshop)
      rt.answerFeed.watch(rt.workshop)
      installSkillTables(rt.workshop)
      installReviews(rt.workshop)
      installHomebaseAuditor(rt.workshop)
      installPermissionsResident(rt.workshop)
      installModelAdvisor(rt.workshop)
      installSteward(rt.workshop)
      rt.teamAudits.sync(rt.workshop)
      await syncHomebase(rt.workshop)
    }
    if (action === 'workshopNewPack') return {pack:rt.workshop.id,since:Date.now(),...masonNewPackPrompt(rt.workshop)}
    return {pack:rt.workshop.id,...workshopAlpha(rt.workshop)}
  }
  if (action === 'workshopCreate') {
    const source = a.homebase ? rt.str(a.homebase,4096) : undefined
    if (source && !remotePathAllowed(existsSync(source) ? realpathSync(source) : source)) throw Error('This location is outside the folders this server lets browsers and phones use.')
    rt.workshop = createWorkshop(rt.base,rt.packs,source,a.adopt ? uid(a.adopt) : undefined)
    rt.desktopFeed.watch(rt.workshop)
    rt.reportFeed.watch(rt.workshop)
    rt.answerFeed.watch(rt.workshop)
    installSkillTables(rt.workshop)
    installReviews(rt.workshop)
    installHomebaseAuditor(rt.workshop)
    installPermissionsResident(rt.workshop)
    installModelAdvisor(rt.workshop)
    installSteward(rt.workshop)
    rt.teamAudits.sync(rt.workshop)
    await syncHomebase(rt.workshop)
    return rt.workshop.id
  }
  if (action === 'packNotificationCounts') {
    const projects = rt.releaseProjectPacks()
    const counts = Object.fromEntries(projects.map(p => [p.id, rt.notificationCount(p)]))
    if (a.includeDirectory !== true) return counts
    const w = rt.workshop
    const proposals = w?.rows("select 1 from sqlite_master where name='improvement_proposals'").length
      ? w.one("select count(*) n from improvement_proposals where status='pending'").n : 0
    return { counts, packs: rt.packDirectory(projects), ...(w && { workshopAttention: rt.notificationCount(w) + proposals }) }
  }
  if (action === 'agentMailSettings') {
    const p = rt.findPack(uid(a.pack))
    if (a.action === 'assign' && a.inbox !== null)
      p.one('select 1 from active_agents where id=?', uid(a.member))
    return rt.broker('agentMailAdmin', {...a,pack:p.id})
  }
  if (action === 'version') return buildInfo()
  if (action === 'packs') {
    const projects = rt.releaseProjectPacks()
    return rt.packDirectory(a.ownerChatDirectory && rt.workshop ? [...projects, rt.workshop] : projects)
  }
  if (action === 'modelCostPacks') return rt.packDirectory([...rt.packs])
  if (action === 'discovery') {
    const installed = (rt.discovery ??= rt.assistantPaths())
    return a.pack
      ? [
          ...installed,
          ...rt.findPack(uid(a.pack)).rows(
            "select name,path,'Registered only' as tier from registrations",
          ),
        ]
      : installed
  }
  if (action === 'firstRun')
    return (await import('../first-run.ts')).firstRunState([...rt.packs].filter(p => p !== rt.workshop).map(p => p.id), undefined, id => {
      try { return (rt.findPack(id).rows("select s.thread from group_settings s join active_threads t on t.id=s.thread where s.format='build' order by s.at desc limit 1")[0] as { thread?: string } | undefined)?.thread }
      catch { return undefined }
    })
  if (action === 'firstRunChecklist') {
    const existing = a.pack ? rt.findPack(uid(a.pack)) : undefined
    let homebase = false
    if (existing) homebase = !!storedWorkspace(existing).homebase
    else if (a.homebase) {
      try { homebase = !!resolveWorkspace({ homebase: a.homebase }, rt.base).settings.homebase }
      catch {}
    }
    return (await import('../first-run.ts')).firstRunChecklist(homebase)
  }
  if (action === 'previewPackWorkspace') {
    const existing = a.pack && rt.findPack(uid(a.pack))
    const { settings, text } = existing ? workspaceForPack(existing, a) : resolveWorkspace(a, rt.base)
    return {
      homebase: settings.homebase,
      file: settings.instructionFile,
      preview: text.slice(0, 1200),
    }
  }
  if (action === 'createPack') {
    const name = rt.str(a.name, 80), request = a.request === undefined ? undefined : uid(a.request).toLowerCase()
    const id = request ?? uuid()
    if (id===commandCenterPack) throw Error('Open Command Center to set up its workspace.')
    const requested = a.workspace ?? {}
    const fingerprint = digest(JSON.stringify([name, a.starters === true, requested.repositoryUrl,
      requested.homebase, requested.instructionMode, requested.instructionText, requested.instructionFile]))
    if (request) {
      const active = rt.packCreations.get(id)
      const saved = [...rt.packs].find(pack => pack.id === id)
      if (active || saved) {
        const prior = active?.fingerprint ?? saved?.rows("select result from commands where id='pack:creation'")[0]?.result
        if (prior !== fingerprint) throw Error('This request already belongs to a different Pack setup.')
        return active?.result ?? id
      }
      if (existsSync(join(rt.base, id))) throw Error('This Pack could not be opened. Check the server before retrying setup.')
    }
    const create = async () => {
      const clone = requested.repositoryUrl ? await provisionServerWorkspace(rt.base, id, requested) : undefined
      const { settings } = clone ?? resolveWorkspace(requested, rt.base)
      let p: Pack | undefined
      try {
        p = new Pack(rt.base, id, name)
        saveWorkspace(p, name, settings, request ? fingerprint : undefined)
      } catch (error) {
        p?.db.close()
        await clone?.discard()
        await rm(join(rt.base, id), { recursive: true, force: true })
        throw error
      }
      rt.packs.add(p)
      rt.desktopFeed.watch(p)
      rt.reportFeed.watch(p)
      rt.answerFeed.watch(p)
      connectWorkshop(rt.packs)
      provisionPackResident(p)
      await syncHomebase(p)
      rt.teamAudits.sync(p)
      return p.id
    }
    if (!request) return create()
    const result = create()
    rt.packCreations.set(id, { fingerprint, result })
    try { return await result }
    finally { rt.packCreations.delete(id) }
  }
  if (action.startsWith('extension'))
    return extensionServiceCommand(action,a,{root:join(rt.base,'..'),packs:()=>rt.packs,findPack: rt.findPack})
  return unhandled
}
