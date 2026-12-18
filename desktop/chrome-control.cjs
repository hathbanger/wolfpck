const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { promisify, isDeepStrictEqual } = require('node:util')
const { desktopAccessStatus } = require('./accessibility.cjs')

const run = promisify(execFile)
const stop = (outcome, message) => ({ outcome, message })
const sameTab = (approved, view) => approved.window === view.window &&
  (approved.tab || view.tab ? approved.tab === view.tab :
    approved.target || view.target ? approved.target === view.target : approved.identity === view.identity)
const samePage = (before, after) => before.window === after.window && before.target && before.target === after.target
const captureSurface = ({focus, ...surface}) => surface

async function captureWindowImage(id, signal, image) {
  const dir = await mkdtemp(join(tmpdir(), 'wolfpack-window-'))
  try {
    const file = join(dir, 'window.png')
    await run('/usr/sbin/screencapture', ['-x', '-o', '-l', String(id), file], {signal,timeout:8000})
    const captured = image.createFromPath(file)
    if (captured.isEmpty()) throw Error('Empty screenshot')
    return captured
  } finally { await rm(dir, {recursive:true,force:true}) }
}

function chromeControl({ executable, ensureAccessibility, windowFor, confirm, image, revokeRequest }) {
  let session
  let operation
  let transfer = false
  let accessEpoch = 0
  const scopeFor = args => JSON.stringify([args.pack,args.thread,args.run,args.origin,args.resume])
  const describe = ({ id, ownerControl }) => ({ id, ownerControl, native:true })
  const invalidate = () => { accessEpoch++; operation?.controller.abort() }
  const clear = () => { invalidate(); session = undefined }
  const current = args => session?.args.pack === args.pack && session.args.thread === args.thread &&
    session.expires > Date.now() && windowFor(session.args) ? session : undefined

  async function native(request, signal) {
    const child = run(executable, ['chrome'], { signal, timeout: request.action === 'type' ? 14000 : 8000, maxBuffer: 100_000 })
    // On abort, execFile can reject before the helper actually exits. Never
    // acknowledge takeover/revocation while that helper can still post input.
    const closed = child.child.once && new Promise(resolve => child.child.once('close', resolve))
    child.child.stdin.on('error', () => {})
    child.child.stdin.end(JSON.stringify(request))
    try { return JSON.parse((await child).stdout) }
    finally { await closed }
  }

  async function capture(view, signal) {
    const windowImage = await captureWindowImage(view.window,signal,image)
    const { width, height } = windowImage.getSize()
    const sx = width / view.frame.width, sy = height / view.frame.height
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || Math.abs(sx - sy) > 0.05) throw Error('Unmatched window size')
    const x = Math.ceil((view.page.x - view.frame.x) * sx), y = Math.ceil((view.page.y - view.frame.y) * sy)
    const crop = windowImage.crop({ x, y, width:Math.max(1,Math.floor(view.page.width * sx) - 1), height:Math.max(1,Math.floor(view.page.height * sy) - 1) })
    const size = crop.getSize()
    const max = Math.max(size.width, size.height)
    const page = max > 1500 ? crop.resize(size.width >= size.height ? {width:1500} : {height:1500}) : crop
    const sizeAfterResize = page.getSize()
    const jpeg = page.toJPEG(72)
    if (!(sizeAfterResize.width > 0 && sizeAfterResize.height > 0 && jpeg.length > 3)) throw Error('Empty page screenshot')
    return { ...sizeAfterResize, data:jpeg.toString('base64') }
  }

  async function stableCapture(view, signal, active) {
    if (!active()) return
    const frame = await capture(view,signal)
    if (!active()) return
    const current = await native({action:'readback'},signal)
    if (active() && isDeepStrictEqual(captureSurface(view),captureSurface(current))) {
      // A frame still belongs to this page if only focus changed. Do not bind a
      // keyboard target to a screenshot that may have shown a different editor.
      return {...frame,focus:view.focus === current.focus ? view.focus : undefined}
    }
  }

  function storeObservation(held, view, frame) {
    const { width, height, data } = frame
    const ref = randomUUID()
    held.observation = {view:{...view,focus:frame.focus}, ref, width, height, data, expires:Date.now()+60_000}
    return {ref, width, height}
  }

  async function permissions(signal) {
    const { allowed, screenRecording } = await desktopAccessStatus(executable, signal)
    return {outcome:'ok',accessibility:allowed,screenRecording}
  }

  return {
    clear,
    ownerSessions(args) {
      const held = current(args)
      return held ? [describe(held)] : []
    },
    ownerFrame(args) {
      const held = current(args)
      if (held?.id !== args.id) return null
      return {...describe(held), frame:held.ownerControl ? undefined : held.observation?.data }
    },
    async ownerControl(args, take) {
      const held = current(args)
      if (held?.id !== args.id || transfer) return null
      if (held.ownerControl === take) return describe(held)
      transfer = true
      try {
        if (take) {
          held.ownerControl = true
          held.observation = undefined
          const ending = operation?.finished.promise
          invalidate()
          await ending
        } else {
          const view = await native({action:'observe'}, AbortSignal.timeout(3000)).catch(()=>null)
          if (!view || !sameTab(held.approved,view) || !samePage(held.approved,view))
            throw Error('Select the originally approved Chrome tab and page before handing back.')
          if (current(args) === held) {
            held.ownerControl = false
            held.resumePage = held.approved
          }
        }
        return current(args) === held ? describe(held) : null
      } finally { transfer = false }
    },
    async ownerRevoke(args) {
      const held = current(args)
      if (held?.id !== args.id) return false
      const ending = operation?.finished.promise
      revokeRequest(held.args)
      clear()
      await ending
      return true
    },
    async use(args, callerSignal) {
      let signal = callerSignal
      const scope = scopeFor(args)
      const window = windowFor(args)
      if (!window) {
        if (session?.scope === scope) session.observation = undefined
        return stop('setup_required', 'Open this personal chat in Wolfpack on the Mac to use Chrome.')
      }
      if (args.action === 'preflight') {
        try { return await permissions(signal) }
        catch { return stop('setup_required','The Mac could not report its Chrome permissions.') }
      }
      if (transfer || current(args)?.ownerControl) return stop('limited', 'The owner is controlling Chrome. Wait for handback and observe again.')
      if (operation) return stop('limited', 'A visual Chrome action is in progress.')
      const controller = new AbortController()
      const finished = Promise.withResolvers()
      operation = {controller, finished}
      signal = AbortSignal.any([callerSignal, controller.signal])
      const epoch = accessEpoch
      const active = () => !signal.aborted && epoch === accessEpoch && windowFor(args) === window
      let acted = false
      try {
        if (args.action === 'observe') {
          if (session?.scope === scope) session.observation = undefined
          const permission = await ensureAccessibility(active, signal)
          if (permission) return permission
          const view = await native({action:'observe'}, signal)
          if (view.outcome) return view
          if (!view.tab || !view.target || !view.document)
            return stop('stale','Chrome could not verify the exact selected tab and page. Select the tab and observe again.')
          if (!active()) return stop('cancelled','The Chrome request ended before capture.')
          if (session?.scope === scope && session.resumePage && !samePage(session.resumePage,view))
            return stop('stale','Select the page handed back by the owner and observe again.')
          if (session?.scope !== scope || session.expires <= Date.now() || !sameTab(session.approved,view)) {
            session = undefined
            const accepted = await confirm(window, {
              message:'Let this agent use your Chrome tab?',
              detail:'For this request, Wolfpack will share the selected tab with this agent and move the Mac’s mouse or type on the page.',
              action:'Use Chrome for this request', signal,
            })
            if (!accepted || !active()) return stop('cancelled','Chrome access was cancelled.')
            const started = await native({action:'activate',view}, signal)
            if (!started.ok) return started
            if (!active()) return stop('cancelled','The Chrome request ended before capture.')
            session = {scope, args, approved:view, id:randomUUID(), ownerControl:false, expires:Date.now()+600_000}
          }
          const held = session
          const foreground = await native({action:'readback'},signal)
          if (!active()) return stop('cancelled','The Chrome request ended before capture.')
          if (foreground.outcome) return foreground
          if (!isDeepStrictEqual(captureSurface(view),captureSurface(foreground)))
            return stop('stale','The approved Chrome tab or page changed before capture. Observe it again.')
          const frame = await stableCapture(foreground,signal,() => active() && held.expires > Date.now())
          if (!frame)
            return stop('stale','Chrome changed during capture. Observe the page again.')
          held.resumePage = undefined
          held.approved = view
          const observation = storeObservation(held,view,frame)
          return {outcome:'ok', observation, target:view.target, image:frame.data}
        }
        const held = session
        const approved = () => held?.scope === scope && session === held && held.expires > Date.now() && !held.ownerControl && !transfer
        const observation = approved() && held.observation
        if (!observation || observation.ref !== args.ref || (args.target && observation.view.target !== args.target) || observation.expires <= Date.now())
          return stop('stale',args.action === 'validate_image' ? 'The approved Chrome image is no longer current.' :
            'Observe Chrome again before sending another mouse or keyboard action.')
        const {view,width,height} = observation
        if (args.action === 'validate_image') {
          if (!args.target || !view.tab || !view.document || !active())
            return stop('stale','The approved Chrome image is no longer current.')
          const currentView = await native({action:'validate_image'},signal)
          if (!active() || !approved() || held.observation !== observation || observation.expires <= Date.now() ||
              !sameTab(view,currentView) || !samePage(view,currentView) || view.document !== currentView.document ||
              !isDeepStrictEqual(view.frame,currentView.frame) || !isDeepStrictEqual(view.page,currentView.page))
            return stop('stale','The approved Chrome image is no longer current.')
          return {outcome:'ok'}
        }
        if (args.x !== undefined && (args.x < 0 || args.x >= width || args.y < 0 || args.y >= height))
          return stop('denied','Choose a point inside the screenshot.')
        held.observation = undefined
        if (!active()) return stop('cancelled','The Chrome request ended before the action.')
        const point = args.x === undefined ? {} : {x:view.page.x + args.x * view.page.width / width,y:view.page.y + args.y * view.page.height / height}
        acted = true
        const keyboard = args.action === 'type' || args.action === 'key'
        const result = await native({view,action:args.action,...point,text:args.text,key:args.key,delta:args.delta,
          ...(keyboard && {approvalExpires:held.expires})}, signal)
        const delivery = keyboard ? result.keyboardDelivery : undefined
        if (!result.ok && delivery !== 'unverified' && delivery !== 'possibly_partial') return result
        const performed = delivery === 'possibly_partial'
          ? {...stop('unknown','Chrome keyboard input may be partial. Check the destination before trying again.'),keyboardDelivery:delivery}
          : {outcome:'ok',performed:true,...(keyboard && {keyboardDelivery:'unverified'})}
        const interrupted = () => stop('unknown','Chrome control changed after dispatch. Check the page before trying again.')
        if (!active()) return interrupted()
        if (!approved() || !view.tab || !view.target) return performed
        try {
          const after = await native({action:'readback'},signal)
          if (!active()) return interrupted()
          if (after.outcome || !sameTab(view,after) || !samePage(view,after) ||
              !after.document || view.document !== after.document) return performed
          const frame = await stableCapture(after,signal,() => active() && approved())
          if (!active()) return interrupted()
          if (!frame || !approved()) return performed
          return {...performed,image:frame.data,target:after.target,after:storeObservation(held,after,frame)}
        } catch { return active() ? performed : interrupted() }
      } catch {
        return acted ? stop('unknown',args.action === 'type' || args.action === 'key'
          ? 'Chrome keyboard input may be partial. Check the destination before trying again.'
          : 'Chrome did not confirm the action. Observe the page before trying again.')
          : signal.aborted ? stop('cancelled','The Chrome request ended.')
          : stop('setup_required','Chrome capture was unavailable. Check macOS Screen Recording and Accessibility for Wolfpack, then try again.')
      } finally { operation = undefined; finished.resolve() }
    },
  }
}

module.exports = { chromeControl, captureWindowImage }
