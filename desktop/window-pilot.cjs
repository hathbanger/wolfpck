const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { desktopAccessStatus } = require('./accessibility.cjs')
const { captureWindowImage } = require('./chrome-control.cjs')
const bundles = new Map([['calculator','com.apple.calculator'],['textedit','com.apple.TextEdit'],['frontmost','frontmost']])

const stop = (outcome, message) => ({ outcome, message })
const freshImage = 'Observe the shared window again, then capture a fresh image.'
const imageProblems = {
  image_geometry_changed: 'The shared window moved or changed size.',
  image_focus_changed: 'Bring the approved window to the front.',
  image_dimensions_changed: 'The new screenshot has different pixel dimensions.',
  image_pixels_changed: 'The highlighted spot changed.',
}
function imageStale(action, reason) {
  const result = action === 'click' ? 'No click was sent.' : 'No screenshot was shared.'
  const problem = imageProblems[reason] ?? 'The Mac could not verify the original window or image.'
  return stop('stale', `${result} ${problem} ${freshImage}`)
}

const errors = {
  stale: 'Bring the approved window to the front and get a fresh observation before using its controls.',
  cancelled: 'The owner cancelled the native window review.',
  review_expired: 'The native window review expired without a response.',
  limited: 'The window has too many accessible items.',
  denied: 'Choose a supported control or editor in the approved window.',
  not_found: 'The expected control or text did not appear in the approved window.',
  screen_permission: 'Allow Screen Recording for Wolfpack in macOS Privacy & Security to share a window image.',
  unknown: 'The app did not confirm dispatch. Observe the window before repeating the input.',
}

async function windowImage(id, signal, image) {
  const frame = await captureWindowImage(id,signal,image)
  const {width,height} = frame.getSize()
  if (Math.max(width,height)<=1500) return frame
  return frame.resize(width>=height ? {width:1500} : {height:1500})
}

function windowPilot({ executable, ensureAccessibility, windowFor, windowDenial, fixture, image }) {
  let session
  let busy = false
  let accessEpoch = 0
  function clear() {
    accessEpoch++
    if (!session) return
    clearTimeout(session.timer)
    session.child.kill()
    session = undefined
  }

  async function use(args, signal) {
    if (process.platform !== 'darwin')
      return stop('setup_required', 'Open Wolfpack on your Mac to share an app window.')
    const window = windowFor(args)
    if (!window) return stop('denied', windowDenial?.(args) ?? 'Send the request from the visible personal chat on the Wolfpack Mac.')
    if (args.action === 'preflight') {
      try {
        const {allowed,screenRecording} = await desktopAccessStatus(executable, signal)
        return {outcome:'ok',accessibility:allowed,screenRecording}
      } catch { return stop('setup_required','The Mac could not report Accessibility permissions.') }
    }
    if (busy) return stop('limited', 'A native window review is in progress.')
    const scope = JSON.stringify([args.pack, args.thread, args.run, args.origin])
    const observing = args.action === 'observe'
    if (session?.scope !== scope || (args.nativeApp && args.nativeApp !== session?.app)) {
      if (!observing) return stop('stale', errors.stale)
      clear()
    }
    busy = true
    const epoch = accessEpoch
    const ownerStillPresent = () => epoch === accessEpoch && windowFor(args) === window
    let active
    try {
      signal.throwIfAborted()
      if (!session) {
        const app = args.nativeApp ?? 'frontmost'
        if (!bundles.has(app)) return stop('denied', 'Choose a supported Mac window.')
        const permission = await ensureAccessibility(ownerStillPresent, signal)
        if (permission) return permission
        const bundle = fixture && app !== 'frontmost' ? 'app.wolfpack.window-pilot-fixture' : bundles.get(app)
        const child = spawn(executable, ['window-pilot'], { stdio: ['pipe', 'pipe', 'ignore'],
          env: { WOLFPACK_WINDOW_PILOT_BUNDLE: bundle } })
        child.on('error', () => {})
        child.stdin.on('error', () => {})
        child.unref()
        const lines = createInterface({ input: child.stdout })
        session = { scope, app, child, replies: lines[Symbol.asyncIterator](), timer: setTimeout(clear, 180_000).unref() }
      }
      active = session
      const poll = setInterval(() => { if (!ownerStillPresent()) clear() }, 100)
      signal.addEventListener('abort', clear, { once: true })
      const ask = async request => {
        active.child.stdin.write(JSON.stringify(request) + '\n')
        const line = await active.replies.next()
        if (active !== session || !ownerStillPresent() || signal.aborted || line.done)
          throw Error('Native window request ended')
        return JSON.parse(line.value)
      }
      let reply
      try {
        const view = active.visual
        if (args.action === 'validate_image' && view?.ref !== args.imageRef)
          return stop('stale','The approved Mac window image is no longer current.')
        if (['click','capture','observe','wait_for','press','type','scroll','key'].includes(args.action)) active.visual = undefined
        if (args.action==='click' && (!view || view.ref !== args.imageRef))
          return stop('stale','No click was sent. ' + freshImage)
        reply = await ask({action:args.action, observation:args.observation, label:args.label, control:args.control,
          text:args.text, key:args.key, delta:args.delta,imageRef:args.imageRef,x:args.x,y:args.y,waitMs:args.waitMs})
        if (args.action === 'capture' && reply.outcome === 'ok') {
          if (!Number.isSafeInteger(reply.windowNumber) || reply.windowNumber <= 0)
            return stop('stale','The Mac could not identify the approved window for capture.')
          const frame = await windowImage(reply.windowNumber,signal,image)
          const {width,height} = frame.getSize()
          const checked = await ask({action:'check_capture',observation:args.observation,windowNumber:reply.windowNumber,
            width,height})
          if (checked.outcome!=='ok') return imageStale('capture',checked.outcome)
          active.visual = {ref:checked.imageRef,frame,window:reply.windowNumber}
          return {outcome:'ok',frame:{ref:checked.imageRef,width,height},image:frame.toJPEG(72).toString('base64')}
        }
        if (args.action === 'click' && reply.outcome === 'ok') {
          if (reply.windowNumber !== view.window) return imageStale('click','stale')
          const fresh = await windowImage(view.window,signal,image)
          const {width,height} = view.frame.getSize()
          const current = fresh.getSize()
          const x = Math.max(0,args.x-12), y = Math.max(0,args.y-12)
          const region = {x,y,width:Math.min(25,width-x),height:Math.min(25,height-y)}
          if (width!==current.width || height!==current.height) return imageStale('click','image_dimensions_changed')
          if (region.width<=0 || region.height<=0 || !view.frame.crop(region).toBitmap().equals(fresh.crop(region).toBitmap()))
            return imageStale('click','image_pixels_changed')
          reply = await ask({action:'dispatch_click',imageRef:args.imageRef})
        }
        if (reply.outcome === 'dispatched') {
          try {
            const after = await ask(args.expect ? {action:'wait_for',label:args.expect,waitMs:args.waitMs} : {action:'readback'})
            if (after.outcome==='ok') return {...reply,after}
            if (after.outcome==='not_found') return {...reply,readback:'expected_missing',
              after:after.observation ? after : await ask({action:'readback'})}
            return {...reply,readback:after.outcome==='stale' ? 'focus_changed' : 'unavailable'}
          } catch {
            if (session === active) clear()
            return {...reply,readback:'unavailable'}
          }
        }
      } finally {
        clearInterval(poll)
        signal.removeEventListener('abort', clear)
      }
      if (args.action === 'scroll' && reply.outcome === 'scroll_target_required') {
        const panes = (reply.controls ?? []).map(({number,label}) => `#${number} ${label.slice(0,40)}`)
        const numbers = (reply.controls ?? []).map(({number}) => `#${number}`).join(', ')
        const choices = panes.join(', ')
        return stop('scroll_target_required', panes.length
          ? `No scroll was sent. Retry with the same observation and a pane's control number or exact unique label. Scroll areas: ${choices.length <= 440 ? choices : numbers}.`
          : 'No scroll was sent. No pane can be safely selected in this observation. Observe the intended window again or focus the intended pane.')
      }
      if (reply.outcome === 'ok' || reply.outcome === 'dispatched') return reply
      if (args.action === 'wait_for' && reply.outcome === 'not_found')
        return {...reply,message:errors.not_found}
      if (args.action === 'show_controls' && reply.outcome === 'not_found')
        return stop('failed', 'No visible controls could be highlighted. Bring the approved window to the front, expose the controls, and get a fresh observation.')
      if (['click','capture'].includes(args.action) &&
          (reply.outcome==='stale' || Object.hasOwn(imageProblems,reply.outcome))) return imageStale(args.action,reply.outcome)
      if (reply.outcome === 'focus_stale')
        return stop('stale','No keyboard input was sent. Focus in the approved window changed or is gone. Focus the intended control and get a fresh observation.')
      if (reply.outcome === 'focus_denied')
        return stop('denied','No keyboard input was sent. Focus is protected or could not be verified. Focus a supported nonsecret control in the approved window and get a fresh observation.')
      if (reply.outcome === 'review_unavailable') return stop('setup_required', 'The Mac has no display available for the native window review.')
      if (reply.outcome === 'screen_permission') return stop('setup_required',errors.screen_permission)
      if (reply.outcome === 'wheel_unavailable')
        return stop('setup_required', 'The Mac could not prepare wheel input for this window. No wheel was posted. Check macOS Accessibility access for Wolfpack, then observe the window again.')
      if (reply.outcome === 'target_not_ready') {
        const name = active.app === 'calculator' ? 'Calculator' : active.app === 'textedit' ? 'TextEdit' : 'the Mac app you want to share'
        return stop('setup_required',`Open a window in ${name} and bring it to the front, then try observing again.`)
      }
      if (Object.hasOwn(errors, reply.outcome)) return stop(reply.outcome, errors[reply.outcome])
      clear()
      return stop('setup_required', 'Allow Accessibility for the Wolfpack Mac build and bring the configured app to the front.')
    } catch {
      if (session === active) clear()
      return ['press','type','scroll','key','click'].includes(args.action) ? stop('unknown', errors.unknown) :
        stop('cancelled', 'The native window request ended before returning a result.')
    } finally { busy = false }
  }
  return { use, clear }
}

module.exports = { windowPilot }
