const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')

const execute = promisify(execFile)
const refPattern = /^[a-f0-9]{64}$/
const navigationLabels = new Set(['View conversation details', 'Toggle compact sidebar'])
const scopeFor = ({ pack, thread, run }) => JSON.stringify([pack, thread, run])

function nativeApp({ executable, ensureAccessibility, windowFor, confirm, remembered = () => false, remember = () => {}, allowInbox = () => false }) {
  let observation
  let busy = false
  const submissions = new Map()
  const stop = (outcome, message) => ({ outcome, message })
  async function snapshot(args, signal, stdin) {
    try {
      const call = execute(executable, args, { signal, timeout: 15000, maxBuffer: 512_000 })
      if (stdin) {
        call.child.stdin.on('error', () => {})
        call.child.stdin.end(JSON.stringify(stdin))
      }
      const { stdout } = await call
      return JSON.parse(stdout)
    } catch {
      if (args[0] === 'x-chat') return stop('setup_required', 'The macOS helper could not read X Chat.')
      return args.length
        ? stop('unknown', 'Grok Bot did not confirm the action. Observe it before trying again.')
        : stop('setup_required', 'The macOS desktop helper did not respond. Open an up-to-date Wolfpack desktop and retry.')
    }
  }

  return async (args, signal) => {
    if (args.app === 'x-chat') {
      if (args.action !== 'observe' || typeof args.account !== 'string' || !/^[a-zA-Z0-9_]{1,15}$/.test(args.account) ||
          args.ref !== undefined || args.text !== undefined)
        return stop('denied', 'X Chat supports a read-only inbox list for the specified account.')
      if (busy) return stop('limited', 'A desktop request is already in progress.')
      const window = windowFor(args)
      if (!window) return stop('setup_required', 'Send the request from this personal chat in the Wolfpack desktop window.')
      signal.throwIfAborted()
      if (!allowInbox(args))
        return stop('denied', 'The owner can share an inbox by starting their desktop message with “Share X Chat inbox @handle with this chat once.”')
      busy = true
      try {
        const permission = await ensureAccessibility(() => windowFor(args) === window, signal)
        if (permission) return permission
        const inbox = await snapshot(['x-chat', args.account.toLowerCase()], signal)
        if (!inbox.conversations) return inbox
        if (windowFor(args) !== window || signal.aborted)
          return stop('cancelled', 'The desktop request ended before the inbox was shared.')
        return { outcome: 'ok', inbox }
      } finally {
        busy = false
      }
    }
    const writing = args.action === 'fill' || args.action === 'send'
    const observing = args.action === 'observe'
    if (args.app !== 'grok-bot' || !['observe', 'press', 'fill', 'send'].includes(args.action) ||
        (observing ? args.ref !== undefined : typeof args.ref !== 'string' || !refPattern.test(args.ref)) ||
        (writing ? typeof args.text !== 'string' || !args.text.trim() || args.text.length > 8000 : args.text !== undefined))
      return stop('denied', 'Choose Grok Bot and a supported desktop action.')
    if (busy) return stop('limited', 'A desktop request is already in progress.')
    const window = windowFor(args)
    if (!window) return stop('setup_required', 'Open this personal chat in the Wolfpack desktop window.')
    signal.throwIfAborted()
    const scope = scopeFor(args)
    const previous = observation?.scope === scope && Date.now() < observation.expires ? observation : null
    if (!observing && !previous?.refs.has(args.ref))
      return stop('stale', 'Observe Grok Bot in this turn first and use a control from that observation.')
    busy = true
    try {
      if (!observing) {
        observation = undefined
        const current = await snapshot([], signal)
        if (!current.elements) return current
        const target = current.elements.find(element => element.ref === args.ref)
        if (!target) return stop('stale', 'The Grok Bot control moved or changed. Observe the window again.')
        if (writing && !target.composer)
          return stop('denied', 'Fill and send require the observed Grok Bot message composer.')
        if (!writing && (target.composer || ['Send', 'Send message'].includes(target.label)))
          return stop('denied', 'Use fill or send with the observed message composer.')
        if (windowFor(args) !== window || signal.aborted)
          return stop('cancelled', 'The desktop request ended before the action.')
        if (writing) {
          const send = args.action === 'send'
          const receipt = createHash('sha256').update(JSON.stringify([args.pack, args.thread, args.root ?? args.origin, target.label, args.text])).digest('hex')
          for (const [id, expires] of submissions) if (expires <= Date.now()) submissions.delete(id)
          if (send && submissions.has(receipt))
            return stop('conflict', 'This message already had a send attempt. Inspect the Grok Bot conversation before asking to resend.')
          if (send) submissions.set(receipt, Date.now() + 600_000)
          const result = await snapshot(['compose'], signal, { action:args.action, ref:args.ref, text:args.text })
          if (result.outcome !== 'ok') {
            if (send && result.outcome !== 'unknown') submissions.delete(receipt)
            return result
          }
          const after = await snapshot([], signal)
          const evidence = send ? { submitted:true } : { drafted:true }
          if (after.elements && windowFor(args) === window && !signal.aborted) {
            keepObservation(scope, after)
            return { outcome:'ok', ...evidence, snapshot:after }
          }
          return { outcome:'ok', ...evidence }
        }
        const rememberedNavigation = target.role === 'AXButton' && navigationLabels.has(target.label) && remembered(args)
        const accepted = rememberedNavigation || await confirm(window, {
          message: 'Press this control in Grok Bot?',
          detail: target.label,
          action: 'Press control',
          signal,
        })
        if (!accepted || windowFor(args) !== window || signal.aborted)
          return stop('cancelled', 'The Grok Bot control was left alone.')
        const result = await snapshot([args.ref], signal)
        if (result.outcome !== 'ok') return result
        // AXPress confirms dispatch. Electron may still be updating its accessible tree.
        await delay(650, undefined, { signal })
        const after = await snapshot([], signal)
        if (after.elements && windowFor(args) === window && !signal.aborted) {
          keepObservation(scope, after)
          return { outcome: 'ok', pressed: true, snapshot: after }
        }
        return { outcome: 'ok', pressed: true }
      }

      const permission = await ensureAccessibility(() => windowFor(args) === window, signal)
      if (permission) return permission
      if (!previous && !remembered(args)) {
        observation = undefined
        const accepted = await confirm(window, {
          message: 'Share the Grok Bot window with this chat?',
          detail: 'Share visible text once or remember access for this chat. Remembering also allows the sidebar and conversation details controls. Other controls still require confirmation.',
          action: 'Share once',
          rememberAction: 'Remember for this chat',
          signal,
        })
        if (!accepted || windowFor(args) !== window || signal.aborted)
          return stop('cancelled', 'The Grok Bot window was left private.')
        if (accepted === 'remember') remember(args)
      }
      const result = await snapshot([], signal)
      if (!result.elements) return result
      if (windowFor(args) !== window || signal.aborted)
        return stop('cancelled', 'The desktop request ended before the window was shared.')
      keepObservation(scope, result)
      return { outcome: 'ok', snapshot: result }
    } finally {
      busy = false
    }
  }

  function keepObservation(scope, { elements }) {
    observation = {
      scope,
      refs: new Set(elements.flatMap(element => element.ref ? [element.ref] : [])),
      expires: Date.now() + 120_000,
    }
  }
}

module.exports = { nativeApp }
