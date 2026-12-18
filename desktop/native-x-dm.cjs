const { execFile } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')

const exec = promisify(execFile)
const handle = /^[a-zA-Z0-9_]{1,15}$/
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const stop = (outcome, message) => ({ outcome, message })

function nativeXDirectMessage({ executable, windowFor, windowDenial, ensureAccessibility, reserve, confirm, nativeRequest }) {
  const recoveries = new Map()
  let shared
  let inFlight

  async function native(request, signal) {
    if (nativeRequest) return nativeRequest(request, signal)
    const call = exec(executable, ['x-native-dm'], { signal, timeout:22_000, maxBuffer:4000 })
    call.child.stdin.on('error', () => {})
    call.child.stdin.end(JSON.stringify(request))
    const { stdout } = await call
    return JSON.parse(stdout)
  }

  const use = async (args, signal) => {
    const { action, ref, text } = args
    const account = args.account?.toLowerCase()
    const recipient = args.target?.slice(1).toLowerCase()
    const delegated = args.nativeHandoff
    if (!!args.delegation !== !!delegated || delegated && (!delegated.task || !delegated.member ||
        delegated.account !== account || action !== 'observe' && delegated.target !== '@'+recipient))
      return stop('denied','Native X requires the approved sender and exact destination for this delegated task.')
    if (!handle.test(account ?? '') ||
        !['observe','open_dm','send'].includes(action) ||
        (action === 'observe' ? args.target !== undefined : !args.target?.startsWith('@') || !handle.test(recipient ?? '')) ||
        (action === 'send' ? typeof text !== 'string' || !text.trim() || text.length > 2000 || /[\r\n\0]/.test(text)
          : ref !== undefined || text !== undefined))
      return stop('denied','Native X supports observing X Chat, opening one exact @handle and sending a single-line DM.')

    const window = windowFor(args)
    if (!window) {
      const recovery = windowDenial?.(args) ?? 'Start a new message directly in the agent’s personal chat in the Mac app and keep it open while the request runs.'
      return stop('denied', (action === 'send' ? 'Wolfpack did not start the X DM. ' : 'Native X could not start. ') + recovery)
    }
    if (inFlight) return stop('limited','A native X direct message is already in progress.')
    let staged = false, dispatched = false
    const gone = inFlight = new AbortController()
    const interrupted = () => dispatched
      ? stop('unknown','X DM delivery is unconfirmed: the Send action may have been submitted. Check X Chat before deciding whether to send again.')
      : stop('cancelled',staged
        ? 'The native X request ended before Send. A draft may remain in X Chat.'
        : 'The native X request ended.')
    const current = AbortSignal.any([signal,gone.signal])
    const active = () => !current.aborted && windowFor(args) === window
    const receiptScope = args.root && args.origin && digest([args.pack,args.thread,args.root,args.origin,account,
      delegated?.task,delegated?.member,delegated?.target,delegated?.chief])
    const scope = digest([args.pack,args.thread,args.root,args.run,args.origin,account,delegated?.task,delegated?.member,delegated?.target])
    let recovery = recoveries.get(receiptScope)
    if (recovery && (recovery.expires <= Date.now() || recovery.window !== window)) {
      recoveries.delete(receiptScope)
      recovery = undefined
    }
    const monitor = setInterval(() => {
      if (windowFor(args) !== window && recoveries.get(receiptScope)?.window === window) recoveries.delete(receiptScope)
      if (!active()) gone.abort()
    }, 100)
    try {
      if (action === 'send') {
        if (recovery) return stop('conflict','A Send may already have been submitted. Observe X Chat before deciding whether to send again.')
        const pending = shared?.scope === scope && shared.pending
        if (!pending || pending.ref !== ref || pending.recipient !== recipient || pending.expires <= Date.now())
          return stop('stale','Open the exact X conversation again before sending.')
        shared.pending = undefined
        if (!active()) return stop('cancelled','The local X Chat request ended before sending.')
        const input = { account,recipient,tab:shared.tab,conversation:pending.conversation,text }
        if (delegated) {
          const approved = await confirm(window,{
            message:'Send a delegated Native X DM?',
            detail:`${args.delegation.recipient} will use @${account} to message ${delegated.contact} (@${recipient}) in the selected X Chat tab.

${text}`,
            action:'Send this DM', signal:current,
          })
          if (!active()) return interrupted()
          if (approved !== true) return stop('denied','The owner did not approve this Native X message.')
        }
        staged = true
        const stage = await native({...input,action:'stage'},current)
        if (!active()) return interrupted()
        if (stage?.outcome !== 'ok') return stage
        if (!Number.isSafeInteger(stage.count) || stage.count < 0)
          return stop('unknown','X did not return a verified draft. Check the conversation before retrying.')
        const receipt = digest(delegated ? (delegated.chief ? ['delegated-native-x',delegated.chief.sourcePack,args.origin] : ['delegated-native-x',args.pack,args.origin])
          : [args.pack,args.thread,args.origin,account,'@'+recipient,text])
        if (!reserve(receipt)) return stop('conflict','X already received a send attempt from this request. Check the conversation.')
        if (receiptScope && stage.tab === input.tab && stage.conversation === input.conversation &&
            Number.isSafeInteger(stage.authoredCount) && stage.authoredCount >= 0 && stage.authoredCount <= stage.count) {
          const entry = { input, window, count:stage.count, authoredCount:stage.authoredCount,
            deliveryKey:args.deliveryKey, expires:Date.now()+120_000 }
          if (recoveries.size >= 32) recoveries.delete(recoveries.keys().next().value)
          recoveries.set(receiptScope,entry)
          setTimeout(() => { if (recoveries.get(receiptScope) === entry) recoveries.delete(receiptScope) },120_000).unref()
        }
        dispatched = true
        const submission = await native({...input,action:'send'},current)
        if (!active()) return interrupted()
        if (submission?.outcome !== 'ok') {
          if (submission?.outcome === 'stale') recoveries.delete(receiptScope)
          return submission?.outcome ? submission : interrupted()
        }
        for (let attempt=0; attempt<12 && active(); attempt++) {
          const seen = await native({...input,action:'readback'},current)
          if (!active()) return interrupted()
          if (seen?.outcome !== 'ok') break
          if (seen.empty === true && seen.count > stage.count) {
            recoveries.delete(receiptScope)
            return {outcome:'ok',submitted:true}
          }
          await delay(350,undefined,{signal:current})
        }
        return stop('unknown','X DM delivery is unconfirmed: the Send action was submitted, but Wolfpack could not verify it in the conversation. Check X Chat before deciding whether to send again.')
      }

      const permission = await ensureAccessibility(active,current)
      if (!active()) return interrupted()
      if (permission) return permission
      if (action === 'observe' && recovery && recoveries.get(receiptScope) === recovery) {
        const seen = await native({...recovery.input,action:'readback'},current).catch(() => undefined)
        if (!active() || recoveries.get(receiptScope) !== recovery) return interrupted()
        if (recovery.expires <= Date.now() || seen?.outcome !== 'ok' || seen.tab !== recovery.input.tab ||
            seen.conversation !== recovery.input.conversation || seen.empty !== true ||
            seen.count !== recovery.count+1 || seen.authoredCount !== recovery.authoredCount+1)
          return stop('unknown','X DM delivery is unconfirmed. Keep the original X Chat conversation selected and inspect it before sending again.')
        recoveries.delete(receiptScope)
        return {outcome:'ok',submitted:true,recoveredDelivery:recovery.deliveryKey,
          snapshot:{window:'X Chat · @'+recovery.input.recipient,elements:[],truncated:false}}
      }
      const observed = await native({account,action:'observe'},current)
      if (observed?.outcome !== 'ok') return observed
      if (!active()) return stop('cancelled','The local X Chat request ended.')
      if (!/^[a-f0-9]{64}$/.test(observed.tab ?? '')) return stop('stale','The Mac did not verify the selected X Chat tab.')
      if (shared?.scope !== scope || shared.tab !== observed.tab) shared = {scope,tab:observed.tab}
      if (action === 'observe') return {outcome:'ok',snapshot:{window:'X Chat · @'+account,elements:[],truncated:false}}
      shared.pending = undefined
      const opened = await native({account,recipient,tab:shared.tab,action:'open'},current)
      if (opened?.outcome !== 'ok') return opened
      if (!active() || opened.tab !== shared.tab || !/^[a-f0-9]{64}$/.test(opened.conversation ?? ''))
        return stop('stale','The Mac did not verify that X conversation.')
      const composer = randomBytes(32).toString('hex')
      shared.pending = {ref:composer,recipient,conversation:opened.conversation,expires:Date.now()+120_000}
      return {outcome:'ok',snapshot:{window:'X Chat · @'+recipient,
        elements:[{role:'AXTextArea',label:'Message @'+recipient,ref:composer,composer:true}],truncated:false}}
    } catch {
      return dispatched || !active() ? interrupted()
        : stop('setup_required','The native Mac helper could not read X Chat. Select the signed-in X Chat tab and retry.')
    } finally {
      if (windowFor(args) !== window && recoveries.get(receiptScope)?.window === window) recoveries.delete(receiptScope)
      clearInterval(monitor)
      inFlight = undefined
    }
  }
  use.clear = () => {
    recoveries.clear()
    shared = undefined
    inFlight?.abort()
  }
  return use
}

module.exports = { nativeXDirectMessage }
