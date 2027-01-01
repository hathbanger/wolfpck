import { unreadBeforeCheck } from '../../side-news.ts'
import { sideOfThread } from '../../side-sessions.ts'
import { turnOf } from '../side-tool.ts'
import { takeTurn } from '../../side-turns.ts'
import type { ToolHandler } from './index.ts'
import { fullAccessRun } from '../../full-access.ts'
import { listCommands } from '../computer.ts'
import { recordConversationDelivery } from '../../conversation-work.ts'
import { verifyDesktop } from '../desktop-proof.ts'
import { homeSource } from '../coding/local.ts'
import { checkProjectDirectoryScope, inspectRepository } from '../github-repository.ts'
import { ownWorktree } from '../../own-worktree.ts'
import { forgetWorktree,giveWorktree,hasOwnWorktree,otherHolders } from '../../worktree-jobs.ts'
import { watchInnerRepositories } from '../inner-repositories.ts'
import { finishedElsewhere,gitDirectories,runCommand,type CommandWorkspace } from '../computer.ts'
import { remoteCheck } from '../../extensions/registry.ts'
import { isCheck,projectFiles,recordCheck } from '../check-receipts.ts'
import { commandPermissionHint,worktreeHint } from '../command-permission-hint.ts'
import { webkitBlocker } from '../webkit-check.ts'
import { commandLogKind,type CommandLog } from '../command-output.ts'
import { runTerminal,type TerminalInput } from '../terminal.ts'
import { lookupPeopleBindings } from '../../people.ts'
import { chromeObservation as chromeObservationSchema,nativeWindowImage,nativeWindowObservation } from '../contracts.ts'
import { basename,join,relative } from 'node:path'
import { storedWorkspace } from '../../pack-config.ts'
import { stat,realpath,readFile as fsReadFile } from 'node:fs/promises'
import { alignUnifiedDiff,applyPatchToUnifiedDiff,isApplyPatch,PatchFormatError } from '../apply-patch.ts'
import { createHash,randomUUID } from 'node:crypto'
import { buildOutput } from '../../issue-builder-view.ts'
import {
toolId,
scrub,
deny,
KitError,
readOnlyEffects,
type Row
} from '../contracts.ts'
import {
allowedSources,
getSource,
checkIndexedFile,
checkSourcePath,
deniedSourcePaths,
sourceUnavailable,
mountedRoot,
readFile
} from '../sources.ts'
import { commandHeld } from '../../unknown-writes.ts'
import { access,running,broker,ownerCommand,ownerRequest,chromeOwnerRequestHint, windowOwnerRequestHint,requireDesktopProof,scrubWindowView,usableChromeImage,desktopProofDirectory,checkVisibleDesktopPreview,checkCommandSource,canEditWorkspace,type InvokeState } from '../host.ts'

export function githubSignInHint(command: string, output: string, exitCode?: number, args: readonly string[] = []) {
  if (command === 'git' && exitCode === 128 && !output.trim() && (args[0] === 'ls-remote' || args[0] === 'fetch'))
    return '. The remote check failed without a diagnostic. Check the remote and ref before retrying. For GitHub, use github.repository if available to verify the remote commit. This does not update the checkout.'
  const signedOut = command === 'gh' && (exitCode === 4 || /gh auth login|GH_TOKEN|not logged in/i.test(output)) ||
    command === 'git' && /could not read (?:Username|Password)|Authentication failed|Permission denied \(publickey|Could not resolve host|unable to access/i.test(output)
  return signedOut ? '. This command could not reach GitHub or sign in. If granted, use github.repository for files, commits, CI runs (run) and job logs (job), or github.pull_request and github.issues for PRs and issues.' : ''
}

export async function computerTerminalTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "computer.terminal" | import("../contracts.ts").ExtensionToolId
      ownerCommand(inv.p,inv.c,'Ask for the command in your personal chat with this agent.')
      const reply = await runTerminal({...(inv.a as TerminalInput), cwd:(inv.a as TerminalInput).cwd ?? storedWorkspace(inv.p).homebase ?? undefined}, inv.signal, undefined, {pack:inv.p.id, root:inv.c.root})
      inv.signal.throwIfAborted()
      access(inv.p,inv.c,t)
      if (reply.outcome !== 'ok') throw new KitError(reply.outcome, scrub(reply.message).slice(0,600))
      const noMatches = basename(inv.a.command) === 'rg' && reply.exitCode === 1
      inv.result.data = {stdout:reply.stdout,stderr:reply.stderr,exitCode:reply.exitCode,truncated:reply.truncated,
        ...(noMatches && {noMatches:true}),...inv.saveCommandLog(reply.log)}
      if (reply.exitCode !== 0 && !noMatches) inv.result.outcome = 'failed'
      inv.result.summary = noMatches ? 'rg found no matches' : 'Command exited with code ' + reply.exitCode
    }

export async function computerWindowTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "computer.window" | import("../contracts.ts").ExtensionToolId
      if (!broker) throw new KitError('setup_required','Open this personal chat in Wolfpack on your Mac to share an app window.')
      const observing = inv.a.action === 'observe'
      const waiting = inv.a.action === 'wait_for'
      const clicking = inv.a.action === 'click'
      const inputAction = ['press','type','key','scroll','click'].includes(inv.a.action)
      const targeting = ['point','press','type'].includes(inv.a.action)
      const targets = Number(inv.a.label!==undefined)+Number(inv.a.control!==undefined)
      if (waiting && (inv.a.app || inv.a.observation || !inv.a.label))
        throw new KitError('failed','For wait_for, supply the exact label and optionally waitMs. Omit app and observation.')
      if (inv.a.waitMs !== undefined && !waiting && !(inputAction && inv.a.expect))
        throw new KitError('failed','Set waitMs on wait_for or on an input with expect.')
      if (!observing && inv.a.app) throw new KitError('failed','Set app only on observe. Omit it on subsequent calls in the same window.')
      if (!(observing || waiting) && !inv.a.observation)
        throw new KitError('failed','Use data.observation from the latest window read, or data.after.observation from readback.')
      if (targeting && targets!==1) throw new KitError('failed','Supply one exact label or one control number from the current window read.')
      if ((observing || waiting) && inv.a.observation ||
          (inv.a.action==='scroll' ? targets>1 : targets !== Number(targeting || waiting)) ||
          waiting && !inv.a.label || inv.a.label && scrub(inv.a.label)!==inv.a.label ||
          inv.a.expect && (!inputAction || scrub(inv.a.expect)!==inv.a.expect) ||
          clicking !== (inv.a.imageRef!==undefined) || clicking !== (inv.a.x!==undefined) || clicking !== (inv.a.y!==undefined) ||
          (inv.a.action==='type') !== (inv.a.text!==undefined) || inv.a.text && (scrub(inv.a.text)!==inv.a.text || inv.a.text.includes('\0')) ||
          (inv.a.action==='key') !== (inv.a.key!==undefined) || (inv.a.action==='scroll') !== (inv.a.delta!==undefined) || inv.a.delta===0)
        throw new KitError('failed','Observe first. Use a number or exact label for point, press or type. Capture first for click, then supply imageRef, x and y.')
      const request = ownerRequest(inv.p,inv.c,windowOwnerRequestHint)
      let observedTarget: string | undefined
      if (!observing && !waiting) {
        const observed = inv.p.rows(`select receipt.target from kit_window_receipts receipt
          join kit_activity call on call.id=receipt.invocation
          where receipt.kind='observation' and receipt.ref=? and call.outcome='ok'
            and call.member=? and call.session=? and call.root=? and call.run=?`,inv.a.observation,inv.c.member,inv.c.session,inv.c.root,inv.c.run)[0]
        if (!observed || inv.p.rows("select 1 from kit_window_receipts where kind='action' and ref=?",inv.a.observation).length)
          throw new KitError('stale','Observe the shared Mac window again and use its data.observation UUID.')
        observedTarget = observed.target
        if (inputAction) {
          inv.signal.throwIfAborted()
          requireDesktopProof(inv.p,inv.c,'kit_window_receipts')
          inv.p.run("insert into kit_window_receipts values(?,'action',?,?)",inv.key,inv.a.observation,observed.target)
          inv.windowInput = true
        }
      }
      const reply = await broker('desktopApp', {...inv.a,...request,app:'window-pilot',nativeApp:inv.a.app},inv.signal).catch(() => {
        throw new KitError(inv.windowInput ? 'unknown' : 'setup_required', inv.windowInput ?
          'The app did not confirm dispatch. Observe the window before repeating the input.' : 'Mac window access is unavailable.')
      })
      inv.signal.throwIfAborted()
      try { access(inv.p,inv.c,t) }
      catch (error) {
        if (inv.windowInput) throw new KitError('unknown','Mac window access changed during the action. Observe the destination before trying again.')
        throw error
      }
      if (inv.a.action==='scroll' && targets===0 && inv.windowInput && reply?.outcome==='scroll_target_required' && typeof reply.message==='string') {
        // Native targeting declined before review or dispatch. Only this confirmed
        // pre-dispatch result releases the reservation for a corrected scroll.
        inv.p.run("delete from kit_window_receipts where invocation=? and kind='action' and ref=?",inv.key,inv.a.observation)
        throw new KitError('denied',scrub(reply.message).slice(0,600))
      }
      const missed = waiting && reply?.outcome==='not_found'
      if (!missed && reply?.outcome !== 'ok' && reply?.outcome !== 'dispatched') {
        if (['setup_required','denied','failed','stale','cancelled','review_expired','limited','unknown'].includes(reply?.outcome) && typeof reply.message==='string')
          throw new KitError(reply.outcome,scrub(reply.message).slice(0,600))
        throw new KitError('failed','The Mac app did not return a window result.')
      }
      if (observing || waiting) {
        const view = nativeWindowObservation.safeParse(reply)
        const verified = view.success && typeof reply.target === 'string' && /^[\da-f-]{36}$/i.test(reply.target)
        const fresh = verified && !inv.p.rows("select 1 from kit_window_receipts where kind='observation' and ref=?",view.data.observation).length
        if (missed) {
          inv.result.outcome = 'failed'
          inv.result.summary = 'The expected control or text did not appear in the approved window.'
          const knownTarget = fresh && inv.p.rows(`select 1 from kit_window_receipts receipt
            join kit_activity call on call.id=receipt.invocation
            where receipt.kind='observation' and receipt.target=? and call.outcome='ok'
              and call.member=? and call.session=? and call.root=? and call.run=?`,
            reply.target,inv.c.member,inv.c.session,inv.c.root,inv.c.run).length
          if (fresh && knownTarget) {
            const id = randomUUID()
            inv.desktopReadback = {id,ref:view.data.observation,target:reply.target,table:'kit_window_receipts'}
            inv.result.data = {readback:'expected_missing',after:{id,...scrubWindowView(view.data)}}
            inv.result.summary += ' Inspect the returned window before taking another action.'
          } else inv.result.summary += ' Observe the same window and check its current labels before continuing.'
        } else {
          if (!verified) throw new KitError('failed','The Mac app did not return a verified window observation.')
          if (!fresh) throw new KitError('stale','Observe again to get a new window observation.')
          inv.windowObservation = {ref:view.data.observation,target:reply.target}
          inv.result.data = scrubWindowView(view.data)
          inv.result.summary = 'Read the shared Mac window'
        }
      } else if (inv.windowInput && reply.outcome==='dispatched') {
        const after = nativeWindowObservation.safeParse(reply.after)
        const missing = reply.readback==='expected_missing' && inv.a.expect
        // Dispatch is known, but a missed expectation leaves its effect unconfirmed.
        if (missing) inv.result.outcome = 'unknown'
        if (reply.readback!=='focus_changed' && observedTarget && reply.after?.target===observedTarget && after.success &&
            (!inv.a.expect || missing || after.data.text.includes(inv.a.expect) ||
              after.data.controls?.filter(control=>control.label===inv.a.expect).length===1) &&
            !inv.p.rows("select 1 from kit_window_receipts where kind='observation' and ref=?",after.data.observation).length) {
          const id = randomUUID()
          inv.desktopReadback = {id,ref:after.data.observation,target:observedTarget,table:'kit_window_receipts'}
          inv.result.data = {dispatched:true,after:{id,...scrubWindowView(after.data)},...(missing && {readback:'expected_missing'})}
          inv.result.summary = missing
            ? 'Dispatched the reviewed input. The expected text did not appear. Inspect the returned window before continuing.'
            : 'Dispatched the reviewed input and read the shared window afterwards.'
        } else {
          const focusChanged = reply.readback==='focus_changed'
          const readback = missing ? 'expected_missing' : focusChanged ? 'focus_changed' : 'unavailable'
          inv.result.data = {dispatched:true,readback}
          inv.result.summary = focusChanged
            ? 'Dispatched the reviewed input. Bring the same approved Mac window to the front and check the result before sending more input.'
            : missing
              ? 'Dispatched the reviewed input. The expected text did not appear. Inspect the window before continuing.'
              : 'Dispatched the reviewed input. Observe the window again to verify the result.'
        }
      } else if (inv.a.action==='point' && reply.frame || inv.a.action==='show_controls' && reply.outcome==='ok') {
        inv.result.data = {pointed:true}
        inv.result.summary = 'Highlighted the control in the shared Mac window'
      } else if (inv.a.action==='capture' && reply.outcome==='ok' && usableChromeImage(reply.image)) {
        const metadata = nativeWindowImage.safeParse(reply.frame)
        if (!metadata.success || !observedTarget) throw new KitError('failed','The Mac app did not return a usable image reference.')
        if (inv.p.rows("select 1 from kit_window_receipts where kind='observation' and ref=?",metadata.data.ref).length)
          throw new KitError('stale','Capture a fresh image before using it as evidence.')
        inv.windowObservation = {ref:metadata.data.ref,target:observedTarget}
        inv.visualImage = reply.image
        inv.result.data = {image:metadata.data}
        inv.result.summary = 'Captured the approved Mac window'
      } else throw new KitError(inv.windowInput ? 'unknown' : 'failed','The Mac app did not confirm the requested action.')
    }

export async function computerChromeTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "computer.chrome" | import("../contracts.ts").ExtensionToolId
      if (!broker) throw new KitError('setup_required','Open this personal chat in Wolfpack on your Mac to use Chrome.')
      const observing = inv.a.action === 'observe'
      const point = ['click','move','scroll'].includes(inv.a.action)
      if (observing === Boolean(inv.a.ref) || point !== (inv.a.x !== undefined) || point !== (inv.a.y !== undefined) ||
          (inv.a.action === 'scroll') !== (inv.a.delta !== undefined) || inv.a.delta === 0 ||
          (inv.a.action === 'type') !== (inv.a.text !== undefined) || (inv.a.action === 'key') !== (inv.a.key !== undefined) ||
          (inv.a.text && (scrub(inv.a.text) !== inv.a.text || inv.a.text.includes('\0'))))
        throw new KitError('denied','Supply only the reference and input that match the Chrome action.')
      const request = ownerRequest(inv.p,inv.c,chromeOwnerRequestHint)
      let target: string | undefined
      if (!observing) {
        const observed = inv.p.rows(`select receipt.target from kit_chrome_receipts receipt
          join kit_activity call on call.id=receipt.invocation
          where receipt.kind='observation' and receipt.ref=? and call.outcome='ok'
            and call.member=? and call.session=? and call.root=? and call.run=?`,inv.a.ref,inv.c.member,inv.c.session,inv.c.root,inv.c.run)[0]
        if (!observed || inv.p.rows("select 1 from kit_chrome_receipts where kind='action' and ref=?",inv.a.ref).length)
          throw new KitError('stale','Observe Chrome again before sending another mouse or keyboard action.')
        target = observed.target
        inv.signal.throwIfAborted()
        requireDesktopProof(inv.p,inv.c,'kit_chrome_receipts')
        inv.p.run("insert into kit_chrome_receipts values(?,'action',?,?)",inv.key,inv.a.ref,target ?? null)
        inv.chromeAction = true
      }
      let reply
      try {
        reply = await broker('desktopApp', {...inv.a, ...request, app:'chrome', ...(target && {target})}, inv.signal)
      } catch {
        throw new KitError(observing ? 'setup_required' : 'unknown', observing
          ? 'Open the personal chat in Wolfpack on your Mac and observe again.'
          : 'Chrome did not confirm the action. Observe it before trying again.')
      }
      inv.signal.throwIfAborted()
      try { access(inv.p,inv.c,t) }
      catch (error) {
        if (inv.chromeAction) throw new KitError('unknown','Chrome access changed during the action. Inspect the destination before trying again.')
        throw error
      }
      const keyboard = inv.a.action === 'type' || inv.a.action === 'key'
      const partialKeyboard = keyboard && reply?.outcome === 'unknown' && reply.keyboardDelivery === 'possibly_partial'
      if (reply?.outcome !== 'ok' && !partialKeyboard) {
        if (['setup_required','denied','failed','stale','cancelled','limited','unknown'].includes(reply?.outcome) && typeof reply.message==='string')
          throw new KitError(reply.outcome,scrub(reply.message).slice(0,600))
        throw new KitError(observing ? 'failed' : 'unknown','Chrome did not return a result.')
      }
      if (observing) {
        const snapshot = chromeObservationSchema.safeParse(reply.observation)
        if (!snapshot.success || !usableChromeImage(reply.image))
          throw new KitError('failed','Chrome did not return a usable screenshot.')
        if (inv.p.rows("select 1 from kit_chrome_receipts where kind='observation' and ref=?",snapshot.data.ref).length)
          throw new KitError('stale','Chrome returned an already recorded observation. Observe the page again.')
        const observedTarget = typeof reply.target === 'string' && /^[a-f0-9]{64}$/.test(reply.target) ? reply.target : null
        inv.chromeObservation = {ref:snapshot.data.ref,target:observedTarget}
        inv.visualImage = reply.image
        inv.result.data = {observation:{...snapshot.data,proofEligible:!!observedTarget}}
        inv.result.summary = 'Observed the selected Chrome page'
      } else {
        if (!partialKeyboard && reply.performed !== true) throw new KitError('unknown','Chrome did not confirm the action. Observe before trying again.')
        if (partialKeyboard) inv.result.outcome = 'unknown'
        const dispatch = partialKeyboard ? {keyboardDelivery:'possibly_partial'} :
          {performed:true,...(keyboard && {keyboardDelivery:'unverified'})}
        inv.result.data = dispatch
        inv.result.summary = partialKeyboard ? 'Chrome keyboard input may be partial. Check the destination before trying again.' :
          keyboard ? 'Posted keyboard events to Chrome. Delivery is unverified; check the destination before repeating.' :
          'Used native input in Chrome'
        if (target && reply.target === target && usableChromeImage(reply.image)) {
          if (!partialKeyboard) inv.visualImage = reply.image
          const after = chromeObservationSchema.safeParse(reply.after)
          if (after.success && after.data.width <= 1500 && after.data.height <= 1500 &&
              !inv.p.rows('select 1 from kit_chrome_receipts where ref=?',after.data.ref).length) {
            const id = randomUUID()
            inv.desktopReadback = {id,ref:after.data.ref,target,table:'kit_chrome_receipts'}
            inv.visualImage = reply.image
            inv.result.data = {...dispatch,after:{...after.data,id,proofEligible:true}}
            inv.result.summary = keyboard ? (partialKeyboard
              ? 'Observed the same Chrome page after possibly partial keyboard input. Check the screenshot and destination before retrying.'
              : 'Posted keyboard events and observed the same Chrome page. Check what it received before repeating.')
              : 'Used native input in Chrome and observed the same page afterwards'
          }
        }
      }
    }

export async function desktopAppTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "desktop.app" | import("../contracts.ts").ExtensionToolId
      if (!broker) throw new KitError('setup_required','Open this chat in Wolfpack on your Mac to use the desktop tool.')
      const inbox = inv.a.app === 'x-chat'
      const xBrowser = inv.a.app === 'x-browser'
      const loginView = inv.a.action === 'observe_login'
      const credentialScope = inv.a.action === 'sign_in' ? 'account.x.password' : inv.a.action === 'unlock_chat' ? 'account.x.chat-pin' : undefined
      if (inv.c.explicitNativeX && (inv.a.app!=='x-browser' || inv.a.browser!=='native' || inv.c.nativeXLead || inv.c.chiefStaff))
        throw new KitError('denied','This Native X request cannot switch transports or send from the lead chat. Use the named sender in the owning Pack.')
      if (inv.a.browser === 'native' && (!xBrowser || !['observe','open_dm','send'].includes(inv.a.action) || inv.c.xBrowserHandoff && !inv.c.nativeXHandoff))
        throw new KitError('denied','Native X supports DMs from a personal Mac request or an authorized Native X handoff.')
      const nativeHandoff = inv.c.nativeXHandoff
      const currentContact = nativeHandoff && lookupPeopleBindings(join(inv.p.dir,'..','..'),inv.p.id,nativeHandoff.query)
      if (nativeHandoff && (!currentContact || currentContact.length!==1 || currentContact[0].name!==nativeHandoff.contact ||
          nativeHandoff.chief && (currentContact[0].id!==nativeHandoff.chief.contactId || currentContact[0].version!==nativeHandoff.chief.contactVersion) ||
          '@'+currentContact[0].x?.toLowerCase()!==nativeHandoff.target || inv.a.account?.toLowerCase()!==nativeHandoff.account ||
          inv.a.action!=='observe' && inv.a.target?.toLowerCase()!==nativeHandoff.target ||
          inv.a.action==='send' && nativeHandoff.literal!==undefined && inv.a.text!==nativeHandoff.literal))
        throw new KitError('denied','Use the approved acting account, exact X contact and any exact text specified by the owner.')
      if (inv.a.loginEmail && (inv.a.action!=='sign_in' || !xBrowser || inv.a.browser!=='dedicated'))
        throw new KitError('failed','Use loginEmail only for sign_in in the dedicated X browser.')
      if (inv.c.xBrowserHandoff && !xBrowser)
        throw new KitError('denied','This handoff can use X in Chrome. Other desktop apps require a personal owner request.')
      if ((inbox && (inv.a.action !== 'observe' || !inv.a.account)) || (xBrowser && !inv.a.account) ||
          (!xBrowser && inv.a.browser) || (!inbox && !xBrowser && (inv.a.account || inv.a.target || ['navigate','open_dm','scroll'].includes(inv.a.action))))
        throw new KitError('denied','Choose a supported desktop action and supply the expected X account for browser requests.')
      const changingWindow = inv.a.action !== 'observe' && !loginView
      if (loginView && (!xBrowser || inv.a.browser!=='dedicated' || inv.c.xBrowserHandoff))
        throw new KitError('denied','Use the dedicated X browser in a personal chat to share the sign-in view.')
      if ((changingWindow && readOnlyEffects(inv.c)) || (['press','fill','send'].includes(inv.a.action) && !inv.a.ref))
        throw new KitError('denied','This action requires permission to interact and a current reference for an observed control.')
      if (!changingWindow && (inv.a.ref || inv.a.text || inv.a.target))
        throw new KitError('failed','Observe takes no control reference, message text, or target.')
      if ((inv.a.action === 'fill' || inv.a.action === 'send') && (!inv.a.text?.trim() || scrub(inv.a.text) !== inv.a.text))
        throw new KitError('denied','Supply message text without protected credential material.')
      let sealedCredential: {ref:string;member:string} | undefined
      if (credentialScope) {
        if (!xBrowser || inv.a.browser !== 'dedicated' || inv.c.actor!=='agent' || inv.c.xBrowserHandoff || inv.a.ref || inv.a.text || inv.a.target)
          throw new KitError('denied','Use a dedicated X browser from the agent’s personal chat for saved credential use.')
        const matches = inv.p.rows('select ref from grants where member=? and scope=? limit 2',inv.c.member,credentialScope)
        if (matches.length!==1) throw new KitError('setup_required',matches.length
          ? 'This member has more than one saved credential of this kind. Keep one matching the requested X account before continuing.'
          : 'Save this member’s X credential using a Secure Vault request before continuing.')
        sealedCredential = {ref:matches[0].ref,member:inv.c.member}
      }
      const request = nativeHandoff
        ? {origin:nativeHandoff.requestKey, delegation:inv.c.xBrowserHandoff, nativeHandoff:{
            leadThread:nativeHandoff.leadThread, task:nativeHandoff.task, member:nativeHandoff.member,...(nativeHandoff.chief && {chief:nativeHandoff.chief}),
            account:nativeHandoff.account, target:nativeHandoff.target, contact:nativeHandoff.contact, instruction:nativeHandoff.instruction,
          }, root:inv.c.root, pack:inv.p.id, thread:inv.c.session, run:inv.c.run}
        : inv.c.xBrowserHandoff
        ? { origin: inv.c.xBrowserHandoff.origin, delegation: inv.c.xBrowserHandoff, root: inv.c.root, pack: inv.p.id, thread: inv.c.session, run: inv.c.run }
        : ownerRequest(inv.p,inv.c)
      let nativeDeliveryTask: string | undefined
      if (xBrowser && inv.a.browser==='native' && (inv.a.action==='send' || inv.a.action==='observe')) {
        const ownerTask = inv.p.rows(`select t.id from segments s join tasks t on t.id=s.task and t.thread=s.thread
          where s.id=? and t.root=? and t.owner=?`,inv.c.run,inv.c.root,inv.c.member)[0]?.id
        const samePackLead = nativeHandoff && !nativeHandoff.chief && inv.p.rows(`select lead.id from tasks child join tasks lead on lead.id=child.parent
          where child.id=? and lead.root=child.root and lead.thread=?`,ownerTask ?? '',nativeHandoff.leadThread)[0]?.id
        nativeDeliveryTask = samePackLead || ownerTask
        if (nativeDeliveryTask && inv.a.action==='send') {
          const delivery = {task:nativeDeliveryTask,operation:'x-dm/'+createHash('sha256')
            .update(JSON.stringify([inv.a.account.toLowerCase(),inv.a.target?.toLowerCase(),inv.a.text])).digest('hex')}
          inv.p.tx(() => {
            if (inv.p.rows(`select 1 from conversation_deliveries where task=? and operation like 'x-dm/%'
              and state in ('waiting','unverified') limit 1`,delivery.task).length)
              throw new KitError('conflict','A previous X DM still needs confirmation. Observe the original conversation before sending again.')
            if (inv.p.rows("select 1 from conversation_deliveries where task=? and operation=? and state='verified'",
              delivery.task,delivery.operation).length)
              throw new KitError('conflict','Wolfpack already verified this X DM in the destination. Do not send it again.')
            recordConversationDelivery(inv.p,delivery.task,delivery.operation,'waiting','Waiting for X conversation readback.')
          })
          inv.nativeDelivery = delivery
        }
      }
      let reply
      try {
        reply = await broker('desktopApp', {...inv.a, ...request, ...(sealedCredential && {sealedCredential}),
          ...(inv.nativeDelivery && {deliveryKey:inv.nativeDelivery.operation})}, inv.signal)
      } catch {
        if (changingWindow)
          throw new KitError('unknown','The desktop did not confirm the action. Observe it before trying again.')
        throw new KitError('setup_required','Open this chat in an up-to-date Wolfpack desktop window and retry.')
      }
      inv.signal.throwIfAborted()
      access(inv.p,inv.c,t)
      if (reply?.outcome !== 'ok') {
        const outcome = reply?.outcome
        if (['setup_required','denied','failed','stale','cancelled','limited','unknown','conflict'].includes(outcome) && typeof reply.message === 'string')
          throw new KitError(outcome, scrub(reply.message).slice(0,600))
        throw new KitError('failed','The desktop did not return a result.')
      }
      if (nativeDeliveryTask && inv.a.action==='observe' && reply.submitted===true &&
          typeof reply.recoveredDelivery === 'string' && /^x-dm\/[a-f0-9]{64}$/.test(reply.recoveredDelivery)
          && inv.p.rows("select 1 from conversation_deliveries where task=? and operation=? and state in ('waiting','unverified')",
            nativeDeliveryTask,reply.recoveredDelivery).length)
        inv.nativeDelivery = {task:nativeDeliveryTask,operation:reply.recoveredDelivery,recovered:true}
      if (loginView) {
        if (!usableChromeImage(reply.image)) throw new KitError('failed','The Mac did not return a usable sign-in image.')
        inv.visualImage = reply.image
        inv.result.data = {app:inv.a.app}
        inv.result.summary = 'Read the initial X sign-in view with form fields covered'
      } else if (inbox) {
        if (reply.inbox?.account !== inv.a.account.toLowerCase() || !Array.isArray(reply.inbox?.conversations))
          throw new KitError('failed','X Chat did not return a verified inbox.')
        for (const row of reply.inbox.conversations) {
          row.name = scrub(row.name)
          if (row.latest) row.latest = scrub(row.latest)
        }
        inv.result.data = {app:inv.a.app, inbox:reply.inbox}
        inv.result.summary = 'Read the visible conversation list in X Chat'
      } else {
        if (reply.snapshot) {
          reply.snapshot.window = scrub(reply.snapshot.window)
          for (const element of reply.snapshot.elements) element.label = scrub(element.label)
        }
        const submitted = inv.a.action==='observe' ? inv.nativeDelivery?.recovered : reply.submitted
        inv.result.data = {app:inv.a.app, snapshot:reply.snapshot, pressed:reply.pressed, drafted:reply.drafted, submitted}
        const appName = xBrowser ? 'X in Chrome' : 'Grok Bot'
        inv.result.summary = inv.nativeDelivery?.recovered ? 'Verified the earlier X DM in the conversation'
          : submitted ? 'Verified submission in ' + appName
          : reply.drafted ? 'Used the editor in ' + appName
          : reply.pressed ? 'Pressed a control in ' + appName : 'Read the visible page in ' + appName
      }
    }

export async function desktopVerifyTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "desktop.verify" | import("../contracts.ts").ExtensionToolId
      if (!broker || process.platform !== 'darwin') throw new KitError('setup_required','Open Wolfpack on a Mac to verify the desktop.')
      const {source,root,directory}=await desktopProofDirectory(inv.p,inv.c,inv.a,inv.projectResources)
      const guard = () => {
        inv.signal.throwIfAborted()
        access(inv.p,inv.c,t)
        access(inv.p,inv.c,'source.read')
        checkVisibleDesktopPreview(inv.p,inv.c,inv.a)
        if (homeSource(inv.p,inv.c).id !== source.id || checkProjectDirectoryScope(inv.p,inv.c,{directory},inv.projectResources)!==root) deny()
      }
      running.get(inv.key)!.source = source.id
      inv.projectResources.add('source.read')
      inv.projectResources.add(source.id)
      const proof = await verifyDesktop(inv.p,inv.c,root,source.id,inv.key,inv.a.baseline,inv.a.flow,inv.a.scene,broker,inv.signal,guard,directory,inv.a.showPreview===true)
      inv.result.data = proof.report
      inv.result.artifacts = proof.artifacts
      inv.result.provenance = ['Wolfpack renderer build '+proof.report.build]
      inv.result.summary = proof.report.preview ? 'Opened the interactive Wolfpack preview on the owner’s Mac.' : inv.a.baseline ? 'Compared two native desktop captures.' : 'Captured the native desktop baseline.'
      const checks=Object.values(proof.report.checks)
      if (!checks.length || checks.some(check=>check!==true)) {
        inv.result.outcome='failed'
        const failed=Object.entries(proof.report.checks).filter(([,check])=>check!==true).map(([name])=>name)
        inv.result.summary='The native desktop check failed'+(failed.length ? ' at '+failed.join(', ') : '')+'. Open the screenshot to see what the window showed.'
        if (proof.report.flow && failed.some(name => name === 'buttonsClicked' || name === 'headingVisible'))
          inv.result.summary += ' The verifier ran; this is not a permission denial. Check the button labels and expected heading against the screenshot. If the flow needs an approval card or other state the sample does not contain, use a disposable test that sets up that state. This button flow cannot resize the window or send Tab.'
      }
    }

export async function computerOutputTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const row = inv.p.rows(`select e.bytes,k.tool from kit_evidence e join kit_activity k on k.id=e.invocation
        join segments old on old.id=k.run and old.thread=k.session
        join segments current on current.id=? and current.thread=k.session and current.task=old.task
        where e.id=? and e.kind=? and e.member=? and e.session=? and k.root=? and e.expires>?
          and k.tool in ('computer.run','computer.terminal') and k.outcome in ('ok','failed')
          and not (context_expired(k.id) or context_expired(k.run))`,
        inv.c.run,inv.a.id,commandLogKind,inv.c.member,inv.c.session,inv.c.root,Date.now())[0]
      if (!row) throw new KitError('denied','Use a current outputEvidence ID from a command in this task.','context')
      access(inv.p,inv.c,toolId(row.tool))
      const log = JSON.parse(Buffer.from(row.bytes).toString('utf8')) as CommandLog
      const stream = inv.a.stream === 'stdout' ? log.stdout : log.stderr
      const end = (inv.a.offset ?? 0) + 6000
      inv.result.data = {text:stream.slice(inv.a.offset ?? 0,end),capped:log.capped}
      inv.result.next = end < stream.length ? end : null
      inv.result.summary = 'Read saved command '+inv.a.stream
    }

export async function computerRunTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "workspace.edit" | "computer.run" | import("../contracts.ts").ExtensionToolId
      const patch = t === 'workspace.edit'
      if (patch) inv.projectResources.add('computer.run')
      if (patch && (!inv.a.patch === !inv.a.worktree || (inv.a.from && inv.a.worktree !== 'add')))
        throw new KitError('failed','Send either patch or worktree. from only goes with worktree=add.')
      const {useWorkspace,source} = checkCommandSource(inv.p,inv.c,t,inv.a)
      const files: {path:string;body:string}[] = []
      let workspace: CommandWorkspace | undefined
      let reading: string | undefined
      if (source) {
        running.get(inv.key)!.source = source.id
        inv.projectResources.add('source.read')
        inv.projectResources.add(source.id)
        if (useWorkspace) {
          const root = await mountedRoot(inv.p,source)
          if (!(await stat(root)).isDirectory()) throw new KitError('setup_required','Choose a project directory as the Pack homebase.')
          const grants = new Set(allowedSources(inv.p,inv.c).map(s => s.id))
          const excluded: string[] = []
          for (const s of inv.p.rows("select id,location from kit_sources where kind='disk'")) {
            if (!s.location.startsWith(root + '/')) continue
            if (grants.has(s.id)) inv.projectResources.add(s.id)
            else excluded.push(s.location)
          }
          const held = !patch && commandHeld(inv.p,inv.c.root)
          const mayWrite = !held && canEditWorkspace(inv.p,inv.c)
          if (patch && !mayWrite) deny()
          // While another chat of this agent has the homebase, a side session's command can read it and not write.
          reading = !patch && (mayWrite || inv.c.sideCheckRequest) ? await takeTurn(turnOf(inv,'homebase',true),'homebase') : undefined
          if (reading && inv.c.sideCheckRequest)
            throw new KitError('stale','Another chat holds the checkout. Wait for the homebase before checking it.')
          access(inv.p,inv.c,t)
          const writable = mayWrite && !reading
          // Path limits on this agent cannot be enforced without the sandbox, so they keep it on.
          const full = !inv.c.sideCheckRequest && !patch && writable && !excluded.length && fullAccessRun(inv.p,inv.c)
          workspace = {root,excluded,readOnly:!writable,...(writable && {gitDirs:await gitDirectories(root)}),...(full && {full})}
        } else {
          for (const file of inv.a.files) {
            const indexed = await readFile(inv.p,inv.c,source,file.path,file.hash,inv.projectResources)
            files.push({path:indexed.path,body:indexed.body})
          }
        }
      }
      if (patch && inv.a.worktree) {
        // A second checkout would hold the files this agent may not see.
        if (workspace!.excluded.length) deny()
        const member = {id:inv.c.member,name:inv.p.one('select name from agents where id=?',inv.c.member).name}
        const action = inv.a.worktree as 'add' | 'remove'
        const at = {member:inv.c.member,root:inv.c.root,session:inv.c.session,homebase:workspace!.root}
        const said = await ownWorktree({root:at.homebase,member,action,from:inv.a.from},inv.signal,{
          others: () => otherHolders(inv.p,at),
          done: () => action === 'add' ? giveWorktree(inv.p,at,inv.key) : forgetWorktree(inv.p,at),
        })
        inv.result.data = {command:'git',stdout:said,stderr:'',exitCode:0,truncated:false,location:'workspace',writable:true}
        inv.result.summary = said.split('\n')[0]
        inv.result.provenance = [source!.id]
        return
      }
      // Status can use the existing GitHub account read without handing its credentials to a process.
      if (t === 'computer.run' && !workspace?.full && !inv.a.source && !inv.a.stdin &&
          inv.a.command === 'gh' && inv.a.args?.length === 2 &&
          inv.a.args[0] === 'auth' && inv.a.args[1] === 'status') {
        const account = { action: 'account' }
        access(inv.p, inv.c, 'github.repository', account)
        inv.projectResources.add('github.repository')
        inv.githubAccountRead = true
        const data = await inspectRepository(inv.p, inv.c, account, inv.signal, inv.projectResources, inv.repositoryProvider)
        access(inv.p, inv.c, 'computer.run', inv.a)
        access(inv.p, inv.c, 'github.repository', account)
        if (checkCommandSource(inv.p, inv.c, t, inv.a).source?.id !== source?.id) deny()
        inv.signal.throwIfAborted()
        inv.result.data = {
          command: 'gh', exitCode: 0, truncated: false, stderr: '',
          stdout: `Wolfpack's GitHub connection is signed in to github.com as ${data.items[0].login}. Commands in the sandbox do not receive that login; use the granted GitHub tools for authenticated operations.`,
        }
        inv.result.summary = 'Verified the GitHub connection for this sandboxed run'
        inv.result.provenance = [data.url]
        return
      }
      let miss: PatchFormatError | undefined
      const diff = patch ? await (isApplyPatch(inv.a.patch) ? applyPatchToUnifiedDiff : alignUnifiedDiff)(inv.a.patch, async path => {
        try {
          const file = await realpath(join(workspace!.root, path))
          if (!file.startsWith(await realpath(workspace!.root) + '/')) throw new PatchFormatError(path + ' is outside the homebase.')
          access(inv.p,inv.c,'source.read')
          checkSourcePath(inv.p,inv.c,source!,relative(workspace!.root,file))
          const content = await fsReadFile(file, 'utf8')
          access(inv.p,inv.c,'source.read')
          checkSourcePath(inv.p,inv.c,source!,relative(workspace!.root,file))
          return content
        } catch (error) {
          if (error instanceof PatchFormatError || error instanceof KitError) throw error
          return null
        }
      }).catch(error => {
        if (!(error instanceof PatchFormatError)) throw error
        if (!error.hint) throw new KitError('failed', error.message)
        miss = error
        return ''
      }) : ''
      const check = !patch && !commandHeld(inv.p,inv.c.root) && inv.c.actor === 'agent' && workspace && isCheck(inv.a.command,inv.a.args ?? []) ? workspace : undefined
      const before = check && await projectFiles(check,inv.signal)
      const elsewhere = check && !inv.c.sideCheckRequest && !inv.a.stdin && !workspace?.full
        ? await remoteCheck(inv.p,{root:check.root,command:inv.a.command,args:inv.a.args ?? [],excluded:check.excluded.length>0},inv.signal)
        : undefined
      // Keep the homebase turn through command exit. Recheck synchronously after async setup, right at spawn.
      const beforeSpawn = inv.c.sideCheckRequest ? () => {
        inv.signal.throwIfAborted()
        access(inv.p,inv.c,'computer.run')
        const side = sideOfThread(inv.p,inv.c.session)
        if (!workspace || hasOwnWorktree(inv.p,inv.c.member,workspace.root))
          throw new KitError('stale','The checkout changed before launch. Inspect the intended worktree first.')
        if (!side || side.stage !== 'open' || unreadBeforeCheck(inv.p,side))
          throw new KitError('stale','The quest changed before launch. Read the new instructions first.')
      } : undefined
      const inner = workspace && !workspace.readOnly && !workspace.full && !elsewhere && !miss
        ? await watchInnerRepositories(workspace.root,workspace.gitDirs) : undefined
      if (inner) workspace!.inner = inner.found
      let innerNote = ''
      const data = await (async () => elsewhere ? finishedElsewhere(inv.a.command,elsewhere) : miss
        ? {command:'git',stdout:'',stderr:scrub(miss.hint!),exitCode:1,truncated:false,log:undefined}
        : patch
        ? await runCommand('git',['apply','--recount','--whitespace=nowarn','-'],diff,inv.signal,[],workspace)
        : await runCommand(inv.a.command,inv.a.args ?? [],inv.a.stdin ?? '',inv.signal,files,workspace,buildOutput(inv.p,inv.c.run),beforeSpawn))().finally(async () => { innerNote = await inner?.finish() ?? '' })
      if (source) {
        access(inv.p,inv.c,'source.read')
        getSource(inv.p,inv.c,source.id,true)
        if (workspace) {
          if (homeSource(inv.p,inv.c).id !== source.id) deny()
          if (deniedSourcePaths(inv.p,inv.c,source).some(path=>!workspace!.excluded.includes(join(workspace!.root,path))))
            sourceUnavailable()
        } else {
          for (const file of inv.a.files) checkIndexedFile(inv.p,inv.c,source,file.path,file.hash,inv.projectResources)
        }
      }
      // The saved log keeps more than the preview, which can cut the launch error out.
      const output = (data.log?.stdout ?? data.stdout)+'\n'+(data.log?.stderr ?? data.stderr)
      const webkit = patch ? undefined : webkitBlocker(inv.a.command,output)
      if (check) recordCheck(inv.p,inv.key,{root:check.root,command:inv.a.command,args:inv.a.args ?? [],exitCode:data.exitCode,
        output,before,after:before && await projectFiles(check,inv.signal)})
      const {log,...preview} = data
      const noMatches = !patch && inv.a.command === 'rg' && data.exitCode === 1
      inv.result.data = {...preview, location: workspace ? 'workspace' : 'inputs', writable: !workspace?.readOnly,
        ...(noMatches && {noMatches:true}),...(!patch ? inv.saveCommandLog(log) : {}),
        ...(webkit && {unverified:{step:webkit.step,reason:webkit.reason,note:webkit.note}})}
      if (webkit || data.exitCode !== 0 && !noMatches) inv.result.outcome = 'failed'
      inv.result.summary = (webkit ? webkit.summary+' ' : '')+(miss ? miss.message : (patch ? (data.exitCode === 0 ? 'Applied the patch' : 'Patch failed')
        : noMatches ? 'rg found no matches' : inv.a.command+' exited with code '+data.exitCode)
        +(workspace?' in '+basename(workspace.root):'')+(workspace?.full?' with full access':'')+(elsewhere?' on '+elsewhere.where:'')+(data.truncated?' · output truncated':''))
        +(workspace && data.exitCode!==0 ? githubSignInHint(inv.a.command,output,data.exitCode,inv.a.args) : '')
        +(patch || webkit || elsewhere || workspace?.full || noMatches ? '' : worktreeHint(output)
          || (data.exitCode!==0 ? commandPermissionHint(data.log?.stderr ?? data.stderr) : ''))
      if (inv.c.sideCheckRequest && inv.result.outcome==='ok' &&
        !inv.p.rows("select 1 from check_receipts where invocation=? and result='passed'",inv.key).length) {
        inv.result.outcome='partial'
        inv.result.summary += '. Check unverified. Confirm tests ran and the same project files were present before and after.'
      }
      inv.result.summary += innerNote
      if (reading) inv.result.summary += `. ${reading} is using the homebase checkout, so this could not write there. To write, wait for {"on":"turn","what":"homebase"} with work.side.`
      inv.result.provenance = workspace && source ? [source.id] : inv.a.files?.map((f:Row)=>inv.a.source+'/'+f.path+'#'+f.hash) ??
        [process.platform === 'linux' ? 'Linux system PATH' : 'Desktop PATH']
    }

async function computerToolsTool(inv: InvokeState) {
  const { a, signal, result } = inv
      const data = await listCommands(a.query ?? '',a.offset ?? 0,signal)
      result.data = data
      result.next = data.next
      result.summary = data.total+' installed commands matched'
}

export const computerHandlers = {
  'workspace.edit': computerRunTool,
  'computer.tools': computerToolsTool,
  'computer.output': computerOutputTool,
  'computer.run': computerRunTool,
  'desktop.app': desktopAppTool,
  'computer.chrome': computerChromeTool,
  'computer.window': computerWindowTool,
  'computer.terminal': computerTerminalTool,
  'desktop.verify': desktopVerifyTool,
} satisfies Record<string, ToolHandler>
