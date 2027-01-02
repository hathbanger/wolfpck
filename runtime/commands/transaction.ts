import { recordAlwaysAllowTool } from '../mcp-connections.ts'
import { checkMember, setCheckMember } from '../side-checks.ts'
import { noteInstructed } from '../taught-stops.ts'
import { byOwner, recordStop } from '../watch-stops.ts'
import { setSideSessions, sideOfThread, sideSessionsOn } from '../side-sessions.ts'
import { ownerToSide } from '../side-work.ts'
import { SideRefused, isSideCommand, ownerEndsSide, ownerStartsSide, sideAlone, sideOnlyMessage } from '../side-owner.ts'
import { ownerRetriesUnknownWrites } from '../unknown-writes.ts'
import { answerable } from '../answerable.ts'
import { pickedProposal } from '../taught-lessons.ts'
import { setRecoveryPolicy } from '../subscription-recovery.ts'
import { rootId } from '../deck.ts'
import { setModelPlacementPolicy } from '../model-placement.ts'
import { swarmCriteria, swarmStatus } from '../swarm-state.ts'
import { slackDMFilesInput } from '../slack-attachments.ts'
import { saveSlackForwards, slackForwardsInput } from '../slack-forwarding.ts'
import { commandCenterPack } from '../command-center-id.ts'
import { chiefChat } from '../command-center.ts'
import { answerSlackQuestion, slackConversation } from '../slack-dm.ts'
import { isPersonalAgentChat, setConversationMode } from '../conversation-profile.ts'
import { audienceRule } from '../page-access.ts'
import { announceAccessRequest, grantPageAccess, listPages, packPageAccess, publishOwnerPage, revokePage, setPackPageAccess, setPageAccess } from '../pages.ts'
import { pricingSchema, setLightModel, spendReport, usageReport } from '../model-usage.ts'
import { taskFeedActivity, taskFeedHistory, taskFeedHistoryOutcomes, taskFeedRefreshLimit, taskTrace } from '../task-trace.ts'
import { visibleTask } from '../task-visibility.ts'
import {runLiveMessageAction} from '../live-messages.ts'
import {askLeadToRecoverIssue} from '../issue-batches.ts'
import {packResidentState} from '../pack-resident.ts'
import { intakeMessage } from '../intake-links.ts'
import { copiedChatQuote } from '../issue-chat-context.ts'
import {acceptConversationMessage, applyDirectTaskControl, fastConversationEnabled, retryConversationTurn, setConversationModel, usesAntigravity} from '../fast-conversation.ts'
import {cancelFailedAssignment, requestConversationCancellation, steerConversationWork, trackConversationWork} from '../conversation-work.ts'
import { workshopIdentity } from '../workshop/workspace.ts'
import { messageAppSelection, saveMessageSelection } from '../apps/runtime.ts'
import { continueOwnerGoal, namedOwnerGoal, registerOwnerGoal } from '../durable-goals.ts'
import { accessApproval, openAccess } from '../access-proposals.ts'
import { acceptDen, addressDen, bindDenMessage, denAnswer, denApproval } from '../dens.ts'
import { isReleaseGoalCommand, releaseGoalCommand } from '../release-goals.ts'
import { wateringRecall } from '../watering-recall.ts'
import { acceptSlackReportRequest } from '../slack-report-ingress.ts'
import { markOperatorSend } from '../operator-lane.ts'
import { sendWithMentions } from '../agent-mentions.ts'
import { formats as groupFormats, createGroupThread } from '../group-room.ts'
import { finishWithReplies } from '../parallel-consultations.ts'
import { patchAgentProfile, saveTeammateProfile } from '../teammate-profile.ts'
import {
  selectInstructions
} from '../agent-instructions.ts'
import { saveMemory } from '../private-memory.ts'
import { attachConnectorImages, slackImageInputs } from '../chat-uploads.ts'
import { isCouncil } from '../council.ts'
import { agentColors, agentGlasses, agentPatterns } from '../agent-colors.ts'
import { randomUUID as uuid } from 'node:crypto'
import { resumeBehaviorDecision, suspendCare } from '../apps/watch-care.ts'
import { z } from 'zod'
import { Pack, bindingSchema, uid, digest } from '../store.ts'
import { secretRequest, gallery, noteOp, scopes } from '../interactions.ts'
import { commandError } from '../host.ts'
import { ownerIntent, startOwnerIntent } from '../extensions/registry.ts'
import { type RuntimeContext } from './context.ts'

export async function transactionCommands(rt: RuntimeContext, p: Pack, action: string, a: Record<string, any>): Promise<any> {
  try {
    return await commitCommand(rt, p, action, a)
  } catch (error) {
    if (!(error instanceof SideRefused) || a.composerSendReceipt !== true) throw error
    return { composerSend: 'rejected-before-acceptance', message: error.message, explained: true }
  }
}

async function commitCommand(rt: RuntimeContext, p: Pack, action: string, a: Record<string, any>): Promise<any> {
  return p.tx(() => sendWithMentions(p, action, a, mentions => markOperatorSend(p, action, a, () => {
    switch (action) {
      case 'register': {
        const path = rt.registrationPath(a.path)
        p.run(
          'insert or replace into registrations values(?,?)',
          path,
          rt.str(a.name, 60),
        )
        return
      }
      case 'finishWithReplies':
        return finishWithReplies(p, uid(a.id), uid(a.thread))
      case 'finishConsultation':
        return p.followUp(uid(a.id), uid(a.thread))
      case 'recoverRelay':
        return p.recoverRelay(uid(a.thread), uid(a.id), uid(a.audience))
      case 'unshareRelay': {
        const event = p.one(
          "select id,thread from events where id=? and thread=? and author='owner'",
          uid(a.id),
          uid(a.thread),
        )
        if (
          p.run('delete from teammate_preferences where source=?', event.id)
            .changes
        )
          p.event(event.thread, null, 'system', 'outcome', {
            text: 'Stopped using this instruction in teammate replies.',
          })
        if (p.run('delete from profile_facts where source=?', event.id).changes)
          p.event(event.thread, null, 'system', 'outcome', {
            text: 'Removed the profile details saved from this message.',
          })
        if (p.run('delete from owner_relays where source=?', event.id).changes)
          p.event(event.thread, null, 'system', 'outcome', {
            text: 'Stopped sharing this saved reply.',
          })
        return
      }
      case 'group': {
        const members = [
          ...new Set(z.array(z.uuid()).min(2).max(8).parse(a.members)),
        ]
        if (members.length < 2)
          throw Error('Select at least two distinct members')
        const key = a.request === undefined ? undefined : 'group:' + uid(a.request).toLowerCase()
        const roster = JSON.stringify(members)
        const title = rt.groupTitle.parse(a.title ?? '')
        const format = a.format === undefined ? undefined : z.enum(groupFormats).parse(a.format)
        const prior = key && p.rows('select result from commands where id=?', key)[0]?.result
        if (prior) {
          const saved = p.one(`select g.members,coalesce(n.initial_title,'') title from groups g
            left join group_titles n on n.thread=g.id where g.id=? and g.id in (select id from active_threads)`, prior)
          if (saved.members !== roster || saved.title !== title)
            throw Error('This request already belongs to a different group.')
          return prior
        }
        const id = createGroupThread(p,members,title,format)
        if (key) p.run('insert into commands values(?,?)', key, id)
        return id
      }
      case 'renameGroup': {
        const thread = uid(a.thread), title = rt.groupTitle.parse(a.title), previous = rt.groupTitle.parse(a.previous)
        const current = p.one(`select coalesce(n.title,'') title from groups g
          left join group_titles n on n.thread=g.id
          where g.id=? and g.id in (select id from active_threads)
          and not exists(select 1 from councils c where c.id=g.id)`, thread).title
        if (current === title) return title
        if (current !== previous) throw Error('This group name changed. Reopen it and try again.')
        p.run(`insert into group_titles(thread,title) values(?,?)
          on conflict(thread) do update set title=excluded.title`, thread, title)
        return title
      }
      case 'memberInstructions': {
        const member = uid(a.member)
        p.one('select id from active_agents where id=?', member)
        selectInstructions(p, member, a.files)
        noteInstructed(p, member)
        return true
      }
      case 'agent': {
        const name = rt.str(a.name, 60), role = rt.str(a.role, 4000), avatar = rt.str(a.avatar, 8)
        const binding = bindingSchema.parse(a.binding)
        const key = a.request === undefined ? undefined : 'agent:' + uid(a.request).toLowerCase()
        const fingerprint = key && digest(JSON.stringify([name, role, avatar, binding,
          a.specialties, a.ownership, a.description, a.dayToDay, a.excludedTools, a.desktopVerification, a.instructionFiles]))
        const result = key && p.rows('select result from commands where id=?', key)[0]?.result
        if (result) {
          const prior = JSON.parse(result)
          if (prior.fingerprint !== fingerprint) throw Error('This request already belongs to a different agent setup.')
          p.one('select id from active_threads where id=?', prior.thread)
          return prior.thread
        }
        const thread = p.agent(name, role, avatar, binding)
        const member = p.one('select owner from threads where id=?', thread).owner
        if (a.specialties || a.ownership || a.description || a.dayToDay)
          saveTeammateProfile(p, member, a.specialties, a.ownership, a)
        rt.saveInitialToolAccess(p, member, a.excludedTools, a.desktopVerification)
        if (a.instructionFiles?.length)
          selectInstructions(
            p,
            p.one('select owner from threads where id=?', thread).owner,
            a.instructionFiles,
          )
        if (key) p.run('insert into commands values(?,?)', key, JSON.stringify({ fingerprint, thread }))
        return thread
      }
      case 'messageVisibility':
        return p.showMessage(
          uid(a.thread),
          uid(a.id),
          z.boolean().parse(a.visible),
        )
      case 'agentGlasses':
        p.one('select id from active_agents where id=?', uid(a.id))
        return p.run(
          'update agents set glasses=? where id=?',
          z.enum(agentGlasses).parse(a.glasses),
          uid(a.id),
        )
      case 'agentPattern':
        p.one('select id from active_agents where id=?', uid(a.id))
        return p.run(
          'update agents set pattern=? where id=?',
          z.enum(agentPatterns).parse(a.pattern),
          uid(a.id),
        )
      case 'agentOrder': {
        const order = z.array(z.uuid()).max(512).parse(a.order)
        const active = new Set(p.rows('select id from active_agents').map(row => row.id))
        if (new Set(order).size !== active.size || order.length !== active.size || order.some(id => !active.has(id)))
          throw Error('The Pack roster changed. Refresh it and reorder again.')
        p.run("insert into owner_inputs(key,value) values('sidebar-agent-order',?) on conflict(key) do update set value=excluded.value",JSON.stringify(order))
        return true
      }
      case 'sideEnd':
        return ownerEndsSide(p, uid(a.id), z.enum(['bring_back', 'stop']).parse(a.how))
      case 'sideSessions':
        setSideSessions(p, z.boolean().parse(a.on))
        if (a.checkMember !== undefined) setCheckMember(p, z.uuid().nullable().parse(a.checkMember))
        if (!a.on) setCheckMember(p, null)
        return { on: sideSessionsOn(p), checkMember: checkMember(p) }
      case 'agentColor':
        p.one('select id from active_agents where id=?', uid(a.id))
        return p.run(
          'update agents set color=? where id=?',
          z.enum(agentColors).parse(a.color),
          uid(a.id),
        )
      case 'agentProfileEdit':
        return patchAgentProfile(p, uid(a.id), a.changes)
      case 'profile': {
        const current = p.one(
          'select * from active_agents where id=?',
          uid(a.id),
        )
        const name = rt.str(a.name, 60)
        if (a.memory !== undefined && a.memory !== current.memory) {
          saveMemory(p, current.id, a.memoryBase, a.memory)
          noteInstructed(p, current.id)
        }
        if (current.name !== name) p.checkAgentName(name, current.id)
        if (['specialties','ownership','description','dayToDay'].some(field => a[field] !== undefined))
          saveTeammateProfile(p, current.id, a.specialties, a.ownership, a)
        return p.run(
          'update agents set name=?,role=?,avatar=? where id=? and id in (select id from active_agents)',
          name,
          rt.str(a.role, 4000),
          a.avatar === current.avatar &&
            current.avatar === current.name[0]?.toUpperCase()
            ? name[0].toUpperCase()
            : rt.str(a.avatar, 8),
          uid(a.id),
        )
      }
      case 'slackDMAnswer': {
        const answered = answerSlackQuestion(p,uid(a.thread),rt.slackWorkspace.parse(a.team),
          z.array(z.uuid()).max(64).parse(a.origins),uid(a.key),
          z.string().regex(/^[a-f0-9]{8}-[1-9]\d{0,8}$/).optional().parse(a.reference),rt.str(a.answer,2000),
          z.array(z.uuid()).max(64).parse(a.deliveredQuestions ?? []))
        if (answered === true) queueMicrotask(() => rt.conversation.tick())
        return answered
      }
      case 'message':
      case 'slackDMMessage': {
        const slack = action === 'slackDMMessage'
        if (a.den!==undefined && (slack || a.thread!==undefined || p===rt.workshop || p.id===commandCenterPack))
          throw Error('Choose a Den or a chat, not both.')
        const den = a.den===undefined ? undefined : addressDen(p,rt.str(a.den,60))
        const home = den?.thread ?? uid(a.thread)
        if (p.id===commandCenterPack && chiefChat(p)?.thread===home)
          throw Error('Send the request from Chief’s chat in Command Center.')
        const thread = slack ? slackConversation(p, rt.slackWorkspace.parse(a.team), home) : home
        const side = slack ? undefined : sideOfThread(p, thread)
        if (side) {
          if (a.den !== undefined || a.draft || a.recipient || a.groupRecipient || a.appSelection || a.incomingShare || a.linkedMessage)
            throw new SideRefused(sideOnlyMessage)
          const quote = a.replyTo === undefined ? copiedChatQuote.optional().parse(a.copiedQuote) : p.quoted(thread, uid(a.replyTo))
          return ownerToSide(p, side, uid(a.key), rt.str(a.text), {
            peopleOwner: a.peopleOwner === true, connectedOwner: a.connectedOwner === true, quote})
        }
        if (!slack) p.one('select id from app_threads where id=?', thread)
        const key = uid(a.key)
        const text=rt.str(a.text)
        bindDenMessage(p,key,thread,text,den?.id)
        if (!slack && isSideCommand(text)) {
          if (a.den !== undefined || a.draft || a.recipient || a.groupRecipient || a.appSelection || a.replyTo ||
              a.copiedQuote || a.incomingShare || a.linkedMessage)
            throw new SideRefused(sideAlone)
          return ownerStartsSide(p, thread, key, text, {peopleOwner: a.peopleOwner === true, connectedOwner: a.connectedOwner === true},
            a.reportEvent === undefined ? undefined : uid(a.reportEvent))
        }
        const approval = denApproval.exec(text)
        const access = accessApproval.exec(text)
        if (approval || access) {
          if (slack || p===rt.workshop || p.id===commandCenterPack || a.connectedOwner!==true || a.den!==undefined ||
              a.draft || a.recipient || a.groupRecipient || a.appSelection || a.replyTo || a.copiedQuote || a.incomingShare || a.linkedMessage)
            throw Error('Approve this proposal directly in the Alpha’s personal owner chat.')
          if (approval) return acceptDen(p,thread,key,text,approval[1])
        } else if (!slack && p!==rt.workshop && p.id!==commandCenterPack && a.connectedOwner===true && a.peopleOwner===true &&
            a.operator===undefined && a.den===undefined && !a.draft && !a.recipient && !a.groupRecipient && !a.appSelection &&
            !a.copiedQuote && !a.incomingShare && !a.linkedMessage && !p.rows('select 1 from commands where id=?',key).length) {
          const code = denAnswer(p,thread,text,a.replyTo===undefined ? undefined : uid(a.replyTo))
          if (code) return acceptDen(p,thread,key,text,code)
        }
        if (isReleaseGoalCommand(text)) {
          if (slack || a.connectedOwner !== true || a.draft || a.recipient || a.groupRecipient || a.appSelection)
            throw Error('Only the authenticated owner can manage a release goal from a personal chat.')
          return releaseGoalCommand(p,thread,key,text)
        }
        const prior = p.rows('select result from commands where id=?', key)[0]
        const swarmCommand = /^\s*\/goal\s+swarm\s*:/i.test(text)
        const swarmControl = /^\s*\/goal\s+swarm\s+(status|stop)(?:\s+(\S+))?\s*$/i.exec(text)
        if (swarmCommand || swarmControl) {
          if (slack || a.connectedOwner!==true || a.draft || a.recipient || a.groupRecipient || a.appSelection ||
              a.replyTo || a.incomingShare || !isPersonalAgentChat(p,thread) || isCouncil(p,thread))
            throw Error('Open the authenticated owner’s personal agent chat to use a Pack swarm.')
          if (prior) return prior.result
          if (swarmControl) {
            const task = swarmControl[2] ? uid(swarmControl[2]) :
              p.rows('select s.lead from swarm_sessions s join tasks t on t.id=s.lead where t.thread=? order by t.rowid desc limit 1',thread)[0]?.lead
            if (!task || !swarmStatus(p,thread,task)) throw Error('There is no matching swarm in this chat.')
            if (swarmControl[1].toLowerCase()==='stop') {
              const root = requestConversationCancellation(p,thread,task)
              if (root) queueMicrotask(()=>rt.engine.stop(p,root))
            }
            const result = swarmStatus(p,thread,task)
            const event = p.event(thread,null,'owner','text',{text,requestKey:key},key)
            p.event(thread,null,'system','text',{text:result})
            p.run('insert into commands values(?,?)',key,event)
            return event
          }
          if (!swarmCriteria(text)) throw Error('Use /goal swarm: <objective and finish criteria>.')
        }
        const goalEvidence = /^\s*\/goal\s+evidence\s+(\S+)\s+([\s\S]+)$/i.exec(text)
        if (goalEvidence) {
          if (slack || a.connectedOwner !== true || a.draft || a.recipient || a.groupRecipient || a.appSelection)
            throw Error('Only the authenticated owner can resume a goal from its personal chat.')
          const task = continueOwnerGoal(p,thread,uid(goalEvidence[1]),key,rt.str(goalEvidence[2],8000))
          queueMicrotask(()=>rt.conversation.tick())
          return task
        }
        const namedGoal = !slack && a.connectedOwner===true && !a.draft && !a.recipient && !a.groupRecipient && !a.appSelection &&
          !prior ? namedOwnerGoal(p,thread,text) : undefined
        if (namedGoal) {
          const task = continueOwnerGoal(p,thread,namedGoal,key,rt.str(text,8000))
          p.event(thread,task,'system','text',{text:'Got it. I attached your evidence to the goal and resumed it. You don’t need to do anything else.'})
          queueMicrotask(()=>rt.conversation.tick())
          return task
        }
        const slackOrigin = () => p.one(`select id from events where thread in (?,?) and author='owner' and kind='text'
          and (id=? or json_extract(body,'$.requestKey')=?)`, thread, home, key, key).id
        if (prior) return slack ? slackOrigin() : prior.result
        const opened = access ? openAccess(p,thread,access[1]) : undefined
        if (a.draft) {
          const source = p.one(
            "select e.body,t.root,th.root active_root from events e join tasks t on t.id=e.task join threads th on th.id=e.thread where e.id=? and e.thread=? and e.kind='text'",
            key,
            uid(a.thread),
          )
          if (
            !JSON.parse(source.body).draft ||
            source.root !== source.active_root ||
            a.fresh === true
          )
            throw Error(
              'This draft belongs to an earlier task. Start a new teammate question.',
            )
        }
        if (!a.draft && !a.recipient && ownerIntent(p,text)) {
          const started = startOwnerIntent(p,{thread,key,text,surface:'chat'})!
          p.run('insert into commands values(?,?)',key,started.task)
          return slack ? started.origin : started.task
        }
        const images = slack ? slackImageInputs.parse(a.images) : undefined
        const forwards = slack ? slackForwardsInput.parse(a.forwards) : undefined
        const files = slack ? slackDMFilesInput.parse(a.files) : undefined
        const connectedReply = slack && z.string().max(3500).optional().parse(a.connectedReply)
        const receipt = a.composerSendReceipt === true && !slack && !a.draft && !a.recipient &&
          !a.groupRecipient && isPersonalAgentChat(p,thread) && !isCouncil(p,thread)
        const settings = () => {
          const selected = messageAppSelection(p,thread,a.appSelection)
          const replyTo = a.replyTo === undefined ? undefined : uid(a.replyTo)
          // Match Store.message's reply lookup before handing off to acceptance.
          if (receipt && replyTo && !p.rows("select 1 from events where thread=? and id=? and kind='text'",thread,replyTo).length)
            throw Error('The reply is no longer available in this conversation')
          return { selected, replyTo }
        }
        let validated: ReturnType<typeof settings>
        try {
          validated = settings()
        } catch (error) {
          if (!receipt) throw error
          return { composerSend: 'rejected-before-acceptance', message: commandError(error) }
        }
        const { selected, replyTo } = validated
        if (!slack && a.connectedOwner === true && !selected && !a.draft && !a.recipient &&
            !a.groupRecipient && !replyTo && !a.incomingShare && !a.linkedMessage && !a.copiedQuote &&
            !isCouncil(p,thread) && !workshopIdentity(p)) {
          const recalled = a.operator === undefined && !a.fresh && a.peopleOwner === true && wateringRecall(p, thread, text)
          if (recalled) {
            const id = p.event(thread, null, 'owner', 'text', { text, peopleOwner: 1, requestKey: key }, key)
            p.event(thread, null, recalled.member, 'text', { text: recalled.text, conversationTurn: id, wateringRecall: true })
            p.run('insert into commands values(?,?)', key, id)
            return id
          }
          const task = acceptSlackReportRequest(p,thread,key,text)
          if (task) return task
        }
        const accepted = acceptConversationMessage(p,thread,key,text,{
          fresh:swarmCommand || a.fresh===true,
          recipient:a.recipient===undefined ? undefined : uid(a.recipient),
          groupRecipient:a.groupRecipient===undefined ? undefined : uid(a.groupRecipient),
          ...(mentions.length && {mentions}),
          draft:!!a.draft,
          teamMessages:a.incomingShare !== true && !slack && !selected && !a.draft,
          connectedOwner:(slack || a.connectedOwner===true) && !selected && !a.draft,
          peopleOwner:!slack && a.peopleOwner===true && !selected && !a.draft,
          mobile: a.client === 'ios' && typeof a.desktopConnected === 'boolean'
            ? { desktopConnected: a.desktopConnected } : undefined,
          replyTo: slack && replyTo && !p.rows("select 1 from events where id=? and thread=? and author='owner' and kind='text'",replyTo,thread).length
            ? undefined
            : replyTo,
          copiedQuote: intakeMessage(p,a.linkedMessage) ?? copiedChatQuote.optional().parse(a.copiedQuote),
        },!!selected || !!images?.length || !!forwards?.length || !!files?.length || !!connectedReply || !!access)
        if (opened) p.event(thread,null,'system','text',{text:opened})
        if (slack && a.slackOwnerDM === true)
          p.run("update events set body=json_set(body,'$.slackOwnerDM',1) where id=?",slackOrigin())
        if (forwards?.length || files?.length) saveSlackForwards(p,slackOrigin(),forwards,files)
        if (connectedReply) p.run("update events set body=json_set(body,'$.connectedReply',?) where id=?",connectedReply,slackOrigin())
        if (images?.length) attachConnectorImages(p,thread,accepted.id,slackOrigin(),images)
        if (accepted.worker) {
          if (!slack && a.connectedOwner === true && !selected && !a.draft && !a.recipient &&
              !a.groupRecipient && !replyTo && isPersonalAgentChat(p,thread) && !isCouncil(p,thread))
            registerOwnerGoal(p,accepted.id,text)
          saveMessageSelection(p,thread,accepted.id,selected)
          if (swarmCommand || slack || fastConversationEnabled() || usesAntigravity(p,thread))
            trackConversationWork(p,thread,accepted.id,text)
        }
        p.run('insert into commands values(?,?)',key,accepted.id)
        const control = !accepted.worker && applyDirectTaskControl(p,thread,accepted.id,text)
        // Start after this transaction has committed.
        queueMicrotask(()=>{
          if (control && control.root) rt.engine.stop(p,control.root)
          if (control && control.attempts?.length) rt.engine.stopTaskAttempts(p,control.attempts)
          rt.conversation.tick()
        })
        return slack ? slackOrigin() : accepted.id
      }
      case 'packResidentReviewSkills': {
        const resident=packResidentState(p)
        if (!resident) throw Error('This Pack’s resident is unavailable.')
        return p.message(resident.thread,
          '/goal Review public skills using skills.discover_public. Use a few keywords for this Pack’s work. Compare the results with the effective skills and give the best one or two recommendations with links and a concrete test. Keep it brief. Ask how to evaluate an option if its benefit is unclear.',true)
      }
      case 'liveMessageAction':
        return runLiveMessageAction(p,uid(a.id),z.number().int().positive().parse(a.revision),rt.str(a.actionId,48))
      case 'issueBatchRecover':
        return askLeadToRecoverIssue(p,uid(a.batch),rt.str(a.issue,1000))
      case 'conversationSteer':
        steerConversationWork(p,uid(a.thread),uid(a.id),rt.str(a.text,16000))
        return true
      case 'conversationCancel': {
        const thread = uid(a.thread), id = uid(a.id)
        const attempt = z.number().int().nonnegative().optional().parse(a.attempt)
        if (a.expectedState !== undefined) {
          const state = z.string().parse(a.expectedState)
          if (attempt === undefined) return false
          if (state === 'blocked' || state === 'interrupted')
            return cancelFailedAssignment(p, thread, id, attempt, state, a.confirmed === true)
          if (!p.rows(`select 1 from tasks t join conversation_work w on w.task=t.id and w.thread=t.thread
            where t.id=? and t.parent is null and t.state=?`, id, state).length) return false
        }
        if (attempt !== undefined && !p.rows(`select 1 from tasks t join roots r on r.id=t.root
          where t.id=? and t.thread=? and t.epoch=? and r.cancelled=0
          and t.state in ('queued','running','waiting_for_teammate','waiting_for_input','waiting_for_approval','review_pending')`,
          id, thread, attempt).length) return false
        const root = requestConversationCancellation(p,thread,id)
        if (root) queueMicrotask(()=>rt.engine.stop(p,root))
        return true
      }
      case 'conversationStop': {
        const id=uid(a.id), attempt = z.number().int().nonnegative().optional().parse(a.attempt)
        if (!p.run(`update conversation_turns set state='stopped',finished=?
          where id=? and thread=? and state in ('queued','running') and (? is null or queued=?)`,
          Date.now(),id,uid(a.thread),attempt ?? null,attempt ?? null).changes)
          return false
        queueMicrotask(()=>rt.conversation.stop({ pack: p, id }))
        return true
      }
      case 'conversationRetry': {
        const attempt = z.number().int().nonnegative().optional().parse(a.attempt)
        if (!retryConversationTurn(p,uid(a.id),uid(a.thread),attempt))
          return false
        queueMicrotask(()=>rt.conversation.tick())
        return true
      }
      case 'pages':
        return listPages(p, undefined, 100)
      case 'publishOwnerPage':
        return publishOwnerPage(p, uid(a.member), a.page)
      case 'revokePage':
        return revokePage(p, z.string().regex(/^[a-f0-9]{48}$/).parse(a.token))
      case 'setPageAccess':
        return setPageAccess(p, z.string().regex(/^[a-f0-9]{48}$/).parse(a.token), a.access ?? null)
      case 'grantPageAccess':
        return grantPageAccess(p, z.string().regex(/^[a-f0-9]{48}$/).parse(a.token), audienceRule.parse(a.rule))
      case 'pageAccessRequested':
        return announceAccessRequest(p, z.string().regex(/^[a-f0-9]{48}$/).parse(a.token), rt.str(a.who, 320), a.name === undefined ? undefined : rt.str(a.name, 200))
      case 'packPageAccess':
        return { access: 'access' in a ? setPackPageAccess(p, a.access ?? null) : packPageAccess(p) ?? null }
      case 'taskFeedActivity': {
        const task = uid(a.task)
        if (!visibleTask(p, task)) throw Error('No such task')
        if (a.history === undefined) return taskFeedActivity(p, task)
        const history = z.union([
          z.object({ refresh: z.array(z.string().min(1).max(128)).max(taskFeedRefreshLimit) }).strict(),
          z.object({ after: z.object({ updateSeq: z.number().int().nonnegative(), toolSeq: z.number().int().nonnegative() }).optional() }).strict(),
        ]).parse(a.history)
        return 'refresh' in history ? taskFeedHistoryOutcomes(p, task, history.refresh) : taskFeedHistory(p, task, history.after)
      }
      case 'taskTrace': {
        const task = uid(a.task)
        if (!visibleTask(p, task)) throw Error('No such task')
        return taskTrace(p, task)
      }
      case 'modelUsage':
        return usageReport(p, z.number().int().min(0).parse(a.since), a.until === undefined ? undefined : z.number().int().min(0).parse(a.until), pricingSchema.parse(a.pricing))
      case 'modelSpend':
        return spendReport(p, z.record(z.string().max(40), z.number().int().min(0)).parse(a.windows), z.number().int().min(0).parse(a.until), pricingSchema.parse(a.pricing))
      case 'subscriptionRecoverySet':
        return setRecoveryPolicy(p,uid(a.member),a.policy)
      case 'modelPlacementSet':
        return setModelPlacementPolicy(p,uid(a.member),a.policy)
      case 'setLightModel':
        setLightModel(p, bindingSchema.shape.provider.parse(a.provider), a.model === null || a.model === '' ? null : z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/).parse(a.model))
        return true
      case 'conversationMode':
        setConversationMode(p,uid(a.member),a.mode)
        return true
      case 'conversationModel':
        setConversationModel(p,a.member===undefined ? undefined : uid(a.member),a.model)
        return true
      case 'taskPause': {
        const paused = z.boolean().parse(a.paused)
        const id = uid(a.id)
        const attempts = p.setTaskPaused(id, paused)
        if (attempts.length) queueMicrotask(() => rt.engine.stopTaskAttempts(p, attempts))
        return { id, paused }
      }
      case 'taskWaitForEvent':
        return { token: p.waitForTaskEvent(uid(a.id), uid(a.token)) }
      case 'taskContinueFromEvent':
        return { event: p.continueTaskFromEvent(uid(a.id), uid(a.token), rt.str(a.text, 8000)) }
      case 'pause':
        p.run('update pack set paused=?', a.paused === true ? 1 : 0)
        if (a.paused) rt.engine.stop(p)
        return
      case 'cancel': {
        const root = rootId.parse(a.root)
        const task = p.rows('select w.task,w.thread from conversation_work w join tasks t on t.id=w.task where t.root=?',root)[0]
        const cancelled = task ? requestConversationCancellation(p,task.thread,task.task) : (p.cancel(root),root)
        if (cancelled) queueMicrotask(()=>rt.engine.stop(p,cancelled))
        return
      }
      case 'retry': {
        const id = uid(a.id)
        const retry = () => {
          ownerRetriesUnknownWrites(p, id)
          return p.retry(id, true)
        }
        if (a.attempt === undefined) return retry()
        const thread = uid(a.thread), attempt = z.number().int().nonnegative().parse(a.attempt)
        if (!p.rows(`select 1 from tasks t join roots r on r.id=t.root
          where t.id=? and t.thread=? and t.epoch=? and t.state in ('interrupted','blocked') and r.cancelled=0`,
          id, thread, attempt).length) return false
        retry()
        return true
      }
      case 'cancelSwitch': {
        const thread = uid(a.thread)
        if (a.expected !== undefined)
          return !!p.run('delete from switches where thread=? and binding=?',
            thread, JSON.stringify(bindingSchema.parse(a.expected))).changes
        p.run('delete from switches where thread=?', thread)
        return
      }
      case 'review': {
        const report = p.one(
          "select r.*,t.root,t.thread from reports r join tasks t on t.id=r.task join roots j on j.id=t.root where r.id=? and r.version=? and j.cancelled=0 and r.status='proposed' and t.state='review_pending'",
          uid(a.id),
          rt.str(a.version, 64),
        )
        if (digest(report.content) !== report.version)
          throw Error('Report version changed')
        const decision = z.enum(['accepted', 'revision']).parse(a.decision)
        if (
          decision === 'revision' &&
          p.one(
            "select count(*) n from reports r join tasks t on t.id=r.task where t.root=? and r.status='revision'",
            report.root,
          ).n >= 2
        )
          throw Error('Two revision cycles have been used')
        p.run('update reports set status=? where id=?', decision, report.id)
        p.event(report.thread, report.task, 'owner', 'outcome', {
          text:
            decision === 'accepted'
              ? 'Contribution accepted'
              : 'Revision requested',
          ...(decision === 'revision' && a.feedback && { feedback: rt.str(a.feedback, 1000) }),
          artifact: { id: report.id, version: report.version },
        })
        if (decision === 'accepted')
          p.run("update tasks set state='completed' where id=?", report.task)
        else
          p.run(
            "update tasks set state='queued',input=? where id=?",
            'Revise the previous contribution: ' + rt.str(a.feedback, 1000),
            report.task,
          )
        return
      }
      case 'answerInput': {
        if (p.repeatsAnswer(uid(a.id), 'input', z.number().int().parse(a.version), rt.str(a.answer, 2000))) return
        const c = p.one(
          "select c.*,t.thread from cards c join tasks t on c.task=t.id join roots r on t.root=r.id where c.id=? and c.kind='input' and (c.state='pending' and "+answerable+" or c.state='screened') and c.version=? and r.cancelled=0",
          uid(a.id),
          z.number().int().parse(a.version),
        )
        const answer = rt.str(a.answer, 2000)
        const scope = JSON.parse(c.scope)
        if (scope.assignmentQuestion) {
          const signedIn = a.signedInOwner === true && a.operator === undefined
          p.answerAssignmentQuestion(c,answer,a.typed===true,{signedIn})
          if (signedIn) {
            recordAlwaysAllowTool(p, scope, answer, a.typed === true)
            pickedProposal(p,c,answer)
          }
          return
        }
        const behaviorDecision = JSON.parse(c.scope).behaviorDecision === true
        const input = behaviorDecision ? resumeBehaviorDecision(p,c,answer) : 'Continue with this clarification: ' + answer
        p.run(
          "update cards set state='submitted',answer=? where id=?",
          JSON.stringify({ answer }),
          c.id,
        )
        p.event(c.thread, c.task, 'owner', 'text', {
          text: answer,
          request: c.id,
        })
        p.run(
          "update tasks set state='queued',input=? where id=?",
          input,
          c.task,
        )
        return
      }
      case 'choice':
        return p.choice(
          uid(a.id),
          z.number().int().parse(a.version),
          rt.str(a.answer, 4000),
          a.custom === true,
        )
      case 'cancelCard': {
        const version = z.number().int().optional().parse(a.version)
        const c = p.one(
          "select task,scope from cards where id=? and state='pending' and (? is null or version=?)",
          uid(a.id), version ?? null, version ?? null,
        )
        if (JSON.parse(c.scope).behaviorDecision) {
          const {watch} = p.one('select watch from watch_care where task=?',c.task)
          suspendCare(p,watch)
          p.run("update github_watches set status='paused',generation=generation+1 where id=?",watch)
          recordStop(p,watch,byOwner)
        }
        p.run("update cards set state='cancelled' where id=? or task=? and state='queued'", a.id, c.task)
        p.run("update tasks set state='cancelled' where id=?", c.task)
        return
      }
      case 'revoke': {
        p.run('update grants set enabled=0 where ref=?', uid(a.id))
        p.run(
          "update operations set state='revoked' where state='pending' and kind='grant.use' and json_extract(args,'$.ref')=?",
          a.id,
        )
        return
      }
      case 'form': {
        const ch = p.one('select * from threads where id=?', uid(a.thread)),
          root = ch.root ?? uuid()
        if (!ch.root) {
          p.run(
            'insert into roots(id,objective) values(?,?)',
            root,
            'Studio workspace',
          )
          p.run('update threads set root=? where id=?', root, ch.id)
        }
        const task = p.task(
          root,
          ch.owner,
          ch.id,
          'Review requested input',
          'waiting_for_input',
        )
        const t = p.one('select * from tasks where id=?', task)
        if (a.kind === 'choice')
          return gallery(p, t, '', 'Select a saved studio variant.')
        if (a.kind === 'secret')
          return secretRequest(
            p,
            t,
            z.enum(scopes).parse(a.scope),
            a.scope === 'connector.verify'
              ? 'Authenticate one local challenge.'
              : a.scope === 'toolkit.context7' ? 'Authenticate public Context7 documentation requests for this Pack.' : a.scope === 'toolkit.sentry'
                ? 'Read issues from the Sentry project selected by the Pack owner.'
                : a.scope === 'account.x.password' ? 'Keep the X account password in this Pack’s Secure Vault for the owner.'
                : a.scope === 'account.x.chat-pin' ? 'Keep the X Chat recovery PIN in this Pack’s Secure Vault for the owner.'
                : 'Configure this member’s provider connection.',
          )
        if (a.kind === 'note') {
          p.run(
            "update tasks set state='waiting_for_approval' where id=?",
            task,
          )
          return noteOp(p, t, rt.str(a.title, 80), rt.str(a.text))
        }
        throw Error('Unsupported interaction')
      }
      default:
        throw Error('Unknown action')
    }
  })))
}
