// The Pack supplies built renderer assets. This window has only a fixture data bridge.
const { BrowserWindow, session } = require('electron')
const { randomUUID } = require('node:crypto')
const { extname } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const origin = 'wolfpack-proof://fixture'
const width = 1000,
  height = 720
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}

const previewTitle = 'Wolfpack Preview — sample data'
let pendingPreview, activePreview

function closePreview(preview) {
  if (!preview) return
  clearTimeout(preview.timer)
  if (!preview.window.isDestroyed()) preview.window.destroy()
}

exports.showDesktopPreview = function showDesktopPreview({id}, signal) {
  signal.throwIfAborted()
  if (activePreview?.id===id && !activePreview.window.isDestroyed())
    return {id,title:previewTitle,visible:activePreview.window.isVisible()}
  if (!pendingPreview || pendingPreview.id!==id || pendingPreview.window.isDestroyed())
    return {id,visible:false}
  const preview=pendingPreview
  pendingPreview=undefined
  clearTimeout(preview.timer)
  closePreview(activePreview)
  activePreview=preview
  // A lost reveal reply must not leave a window on the owner's desktop.
  preview.timer=setTimeout(()=>closePreview(preview),15000)
  preview.timer.unref()
  try {
    preview.window.show()
    preview.window.focus()
    return {id,title:previewTitle,visible:preview.window.isVisible()}
  } catch (error) {
    closePreview(preview)
    throw error
  }
}

exports.confirmDesktopPreview = function confirmDesktopPreview({id}, signal) {
  signal.throwIfAborted()
  const preview=activePreview
  if (!preview || preview.id!==id || preview.window.isDestroyed() || !preview.window.isVisible())
    return {id,visible:false}
  clearTimeout(preview.timer)
  preview.confirmed=true
  return {id,visible:true}
}

exports.abandonUnconfirmedDesktopPreviews = function abandonUnconfirmedDesktopPreviews() {
  closePreview(pendingPreview)
  if (activePreview && !activePreview.confirmed) closePreview(activePreview)
}

exports.closeDesktopPreview = function closeDesktopPreview({id}) {
  const preview=[pendingPreview,activePreview].find(candidate=>candidate?.id===id)
  closePreview(preview)
  return {id,closed:!!preview}
}

function fixtureBridge(fixture) {
  localStorage.setItem('pack', fixture.packs[0].id)
  const ownerInputs = {}
  const refused = new Set()
  window.fixtureRefused = refused
  const start = { pack: fixture.packs[0].id, page: 'Chats' }
  window.wolfpack = Object.freeze({
    maintenanceStorage: (op) => (op === 'readNavigation' ? start : undefined),
    command: async (op, args) => {
      if (op === 'ownerInputState') return {values: ownerInputs}
      if (op === 'saveOwnerInput') {
        if (args.entry.value === null) delete ownerInputs[args.entry.key]
        else ownerInputs[args.entry.key] = args.entry.value
        return
      }
      if (op === 'packs') return fixture.packs
      if (op === 'packNotificationCounts') return args?.includeDirectory ? { packs: fixture.packs, counts: {} } : {}
      if (op === 'firstRun') return { stage: 'done' }
      if (op === 'appearance') return 'light'
      if (op === 'workshopInfo' || op === 'chiefHandoffDraft') return null
      if (op === 'browserSessions') return []
      if (op==='composerFileDraft' && args?.action==='read' && args.pack===fixture.packs[0].id && fixture.snapshot.threads.some(thread=>thread.id===args.thread)) return null
      if (op === 'snapshot' && args?.pack === fixture.packs[0].id)
        return fixture.snapshot
      if (op === 'readAttachment' && args?.pack === fixture.packs[0].id && fixture.uploads &&
          args.thread === fixture.uploads.thread && args.event === fixture.uploads.event) {
        const file = fixture.uploads.files.find(f => f.hash === args.hash)
        if (file) return file
      }
      if (op==='taskFeedActivity' && args?.pack===fixture.packs[0].id && args.task===fixture.activity?.task) {
        if (!args.history) return fixture.activity.items
        if (args.history.refresh) return fixture.activity.history.items.filter(item => args.history.refresh.includes(item.id.slice('tool:'.length)) && item.kind === 'tool')
        if (args.history.after) return {items:[], cursor:args.history.after, hasMore:false}
        return fixture.activity.history
      }
      if (op === 'toolkitState') return fixture.kit
      if (
        op === 'discovery' ||
        op === 'githubLinkStates' ||
        op === 'toolkitProfiles'
      )
        return []
      refused.add(op)
      throw Error('This control is outside the desktop proof fixture.')
    },
  })
}

// Executed in an isolated renderer world. All observations and mouse coordinates come from the rendered control.
function inspectAttachments() {
  const files = document.querySelector('.attachments')
  const bubble = files?.closest('article')
  if (!bubble || !bubble.textContent.includes('notes.txt')) return null
  const img = files.querySelector('img')
  const box = img?.getBoundingClientRect()
  const area = (files.closest('.markdown') || bubble).getBoundingClientRect()
  const file = [...files.querySelectorAll('button')].find(b => b.textContent.includes('notes.txt'))
  return {
    measurements: {imageWidth: box?.width ?? 0, imageHeight: box?.height ?? 0},
    checks: {
      inlineImage: !!img?.complete && img.naturalWidth === 160 && img.naturalHeight === 80 && box.width > 0 && box.height > 0,
      fitsMessage: !!box && box.left >= area.left - 1 && box.right <= area.right + 1 && Math.abs(box.width - 2 * box.height) <= 2,
      captionVisible: bubble.innerText.includes('Review the attached pattern.'),
      fileAvailable: !!file && !file.disabled,
    },
  }
}

function inspectTaskActivity(title, labels, task) {
  const card = [...document.querySelectorAll('.conversation-task')].find(el =>
    ['Task: '+title, 'Reply activity'].includes(el.getAttribute('aria-label')))
  const current = card?.querySelector('.task-activity-current')
  if (!card || !current) return null
  const list = card.querySelector('[aria-label="Activity history"]')
  const links = [...card.querySelectorAll('.reply-public-activity .task-view')]
  const expanded = current.getAttribute('aria-expanded') === 'true'
  const rows = [...(list?.querySelectorAll('li') ?? [])]
  const point = el => {
    if (!el) return null
    el.scrollIntoView({block:'nearest',behavior:'instant'})
    const r=el.getBoundingClientRect()
    return {x:r.x+r.width/2,y:r.y+r.height/2}
  }
  return {
    expanded,
    ready: expanded && rows.length === labels.length,
    trigger: point(expanded ? links[0] : card.querySelector('.task-crumbs:not([hidden]) button') ?? current),
    checks: expanded ? {
      exactOrder: JSON.stringify(rows.map(el=>el.innerText.trim())) === JSON.stringify(labels),
      allActionsWithIcons: rows.filter(el=>el.hasAttribute('data-outcome')).every(el=>el.querySelectorAll('svg').length===2),
      twoExactTaskLinks: links.length===2 && links.every(el=>el.getAttribute('href')==='#task-'+task) &&
        !!(links[0].compareDocumentPosition(list)&Node.DOCUMENT_POSITION_FOLLOWING) && !!(list.compareDocumentPosition(links[1])&Node.DOCUMENT_POSITION_FOLLOWING),
      privateExcluded: !card.innerText.includes('Private fixture thought'),
    } : {
      inlineTrigger: !!current && links.length===0 && !card.innerText.includes('Show activity'),
      collapsedOlderExcluded: !card.innerText.includes('Older update outside') && !card.innerText.includes('Private fixture thought'),
      reducedMotion: getComputedStyle(card.querySelector('.task-dots') ?? current).animationName === 'none',
    },
    measurements: {activityRows:rows.length},
  }
}

function inspectSidebar() {
  const button = document.querySelector(
    '.rail button[aria-label="Chat with Rivet"]',
  )
  const image = button?.querySelector('.wolf-still')
  if (
    !image?.complete ||
    !image.naturalWidth ||
    document.fonts.status !== 'loaded'
  )
    return null
  const wolf = image.getBoundingClientRect(),
    row = button.getBoundingClientRect()
  const rail = button.closest('.rail').getBoundingClientRect()
  const round = (n) => Math.round(n * 100) / 100
  const x = row.x + row.width / 2,
    y = row.y + row.height / 2
  return {
    x,
    y,
    selected: button.classList.contains('selected'),
    chat: !!document.querySelector(
      'h1[aria-label="Chat with Rivet"],h2[aria-label="Chat with Rivet"]',
    ),
    hit: button.contains(document.elementFromPoint(x, y)),
    fits:
      wolf.width > 0 &&
      wolf.height > 0 &&
      wolf.left >= row.left - 0.5 &&
      wolf.right <= row.right + 0.5 &&
      wolf.top >= row.top - 0.5 &&
      wolf.bottom <= row.bottom + 0.5 &&
      row.left >= rail.left - 0.5 &&
      row.right <= rail.right + 0.5,
    measurements: {
      wolfWidth: round(wolf.width),
      wolfHeight: round(wolf.height),
      buttonWidth: round(row.width),
      buttonHeight: round(row.height),
    },
    viewport: { width: innerWidth, height: innerHeight, zoom: 1 },
  }
}

// Resolve exact visible labels without exposing selectors, script execution or the owner's desktop.
function locateControl(role, name) {
  const selector =
    role === 'button'
      ? 'button,[role="button"]'
      : 'h1,h2,h3,h4,h5,h6,[role="heading"]'
  const matches = [...document.querySelectorAll(selector)].filter((el) => {
    if (
      !el.checkVisibility({ visibilityProperty: true }) ||
      el.closest('[inert],[aria-hidden="true"]')
    )
      return false
    const ids = (el.getAttribute('aria-labelledby') || '')
      .split(/\s+/)
      .filter(Boolean)
    const label =
      ids.map((id) => document.getElementById(id)?.textContent).join(' ') ||
      el.getAttribute('aria-label') ||
      el.textContent ||
      el.title
    return label?.trim().replace(/\s+/g, ' ') === name
  })
  if (matches.length !== 1) return null
  const el = matches[0]
  if (role === 'heading') return true
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') return null
  el.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: 'instant',
  })
  const r = el.getBoundingClientRect(),
    x = r.x + r.width / 2,
    y = r.y + r.height / 2
  return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null
}

exports.captureDesktop = async function captureDesktop(build, signal) {
  const ses = session.fromPartition('desktop-proof-' + randomUUID(), {
    cache: false,
  })
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/' +
    build.css +
    '"><script src="/fixture.js"></script><script type="module" src="/assets/' +
    build.js +
    '"></script></head><body><div id="root"></div></body></html>'
  const bridge =
    '(' + fixtureBridge.toString() + ')(' + JSON.stringify(build.fixture) + ')'
  ses.protocol.handle('wolfpack-proof', (request) => {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.host !== 'fixture')
      return new Response(null, { status: 403 })
    const path = url.pathname.slice(1)
    const headers = {
      'Content-Security-Policy': policy,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    }
    if (!path)
      return new Response(html, {
        headers: { ...headers, 'Content-Type': 'text/html' },
      })
    if (path === 'fixture.js')
      return new Response(bridge, {
        headers: { ...headers, 'Content-Type': 'text/javascript' },
      })
    if (!Object.hasOwn(build.files, path))
      return new Response(null, { status: 404 })
    return new Response(Buffer.from(build.files[path], 'base64'), {
      headers: { ...headers, 'Content-Type': types[extname(path)] },
    })
  })
  ses.setPermissionRequestHandler((_wc, _perm, reply) => reply(false))
  ses.setPermissionCheckHandler(() => false)
  ses.on('will-download', (event) => event.preventDefault())
  ses.webRequest.onBeforeRequest((details, reply) =>
    reply({
      cancel:
        !details.url.startsWith(origin + '/') &&
        !details.url.startsWith('data:image/'),
    }),
  )
  const win = new BrowserWindow({
    width,
    height,
    useContentSize: true,
    show: false,
    frame: build.showPreview === true,
    ...(build.showPreview && {title:previewTitle}),
    paintWhenInitiallyHidden: true,
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      backgroundThrottling: false,
      offscreen: build.showPreview !== true,
      disableDialogs: true,
      devTools: false,
    },
  })
  const wc = win.webContents
  if (build.showPreview) win.on('page-title-updated',event=>event.preventDefault())
  let retained=false, cleaned
  const cleanSession=()=> cleaned ??= Promise.resolve().then(async()=>{
    ses.protocol.unhandle('wolfpack-proof')
    await ses.clearStorageData()
  })
  win.once('closed',()=>{
    for (const preview of [pendingPreview,activePreview])
      if (preview?.window===win) clearTimeout(preview.timer)
    if (pendingPreview?.window===win) pendingPreview=undefined
    if (activePreview?.window===win) activePreview=undefined
    void cleanSession().catch(()=>{})
  })
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.on('will-frame-navigate', (e) => e.preventDefault())
  const close = () => {
    if (!win.isDestroyed()) win.destroy()
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  deadline.addEventListener('abort', close, { once: true })
  let stage = 'open the disposable window'
  try {
    deadline.throwIfAborted()
    stage = 'load the isolated renderer'
    await win.loadURL(origin + '/')
    stage = 'attach the window input driver'
    wc.debugger.attach()
    stage = 'set the window appearance'
    await wc.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-reduced-motion', value: 'reduce' },
        { name: 'prefers-color-scheme', value: 'light' },
      ],
    })
    wc.setZoomFactor(1)
    const inspect = () =>
      wc.executeJavaScriptInIsolatedWorld(1001, [
        { code: '(' + inspectSidebar.toString() + ')()' },
      ])
    const waitFor = async (condition, probe = inspect, wait = 5000) => {
      const until = Date.now() + wait
      do {
        deadline.throwIfAborted()
        const state = await probe()
        if (state && condition(state)) return state
        await delay(50, undefined, { signal: deadline })
      } while (Date.now() < until)
    }
    stage = 'find Rivet’s sidebar wolf'
    const start = await waitFor(() => true)
    if (!start) {
      const seen = await wc.executeJavaScript(
        '({text: document.body.innerText.replace(/\\s+/g, " ").trim().slice(0, 300), refused: [...(window.fixtureRefused ?? [])].slice(0, 12)})',
      )
      return {
        problem:
          'The built renderer did not show Rivet’s sidebar wolf in the disposable Pack. ' +
          (seen.text ? 'The window showed: “' + seen.text + '”.' : 'The window was blank.') +
          (seen.refused.length ? ' The sample data has no answer for: ' + seen.refused.join(', ') + '.' : ''),
      }
    }
    // Start on Scout even when the database returns Rivet’s thread first.
    const click = async (x, y) => {
      for (const type of ['mousePressed', 'mouseReleased'])
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
          type,
          x,
          y,
          button: 'left',
          clickCount: 1,
        })
    }
    if (start.selected) {
      const scout = await wc.executeJavaScriptInIsolatedWorld(1001, [
        {
          code: `(() => {
        const r=document.querySelector('.rail button[aria-label="Chat with Scout"]')?.getBoundingClientRect()
        return r && [r.x+r.width/2,r.y+r.height/2]
      })()`,
        },
      ])
      if (!scout)
        return {
          problem: 'The disposable Pack did not show its starting teammate.',
        }
      await click(...scout)
      if (!(await waitFor((s) => !s.selected)))
        return { problem: 'The starting teammate could not be selected.' }
    }
    let checks,
      measurements = {}
    const locate = (role,name) => wc.executeJavaScriptInIsolatedWorld(1001,[{
      code:'('+locateControl.toString()+')('+JSON.stringify(role)+','+JSON.stringify(name)+')',
    }])
    if (build.scene === 'task-activity') {
      stage = 'inspect the recent task activity'
      await click(start.x,start.y)
      const {title,labels,task}=build.fixture.activity
      const activity=()=>wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+inspectTaskActivity.toString()+')('+JSON.stringify(title)+','+JSON.stringify(labels)+','+JSON.stringify(task)+')'}])
      const collapsed=await waitFor(s=>!s.expanded && s.trigger,activity)
      if (!collapsed) return {problem:'The fixture did not display the clickable activity.'}
      await click(collapsed.trigger.x,collapsed.trigger.y)
      const state=await waitFor(s=>s.ready,activity)
      if (!state) return {problem:'The fixture did not expand the recorded activity history.'}
      // The page can still be moving when a control is measured. Measure and click again until the page responds.
      const press = async (find, arrived) => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const point = await waitFor(Boolean, find, 2000)
          if (point) await click(point.x, point.y)
          const result = await waitFor(Boolean, arrived, 2000)
          if (result) return result
        }
      }
      const expanded=async()=>{const s=await activity();return s?.expanded ? s.trigger : null}
      const collapsedAgain=async()=>{const s=await activity();return s && !s.expanded ? s.trigger : null}
      const navigated=!!(await press(expanded,()=>locate('heading',title)))
      const back=navigated && await press(()=>locate('button','Open chat'),collapsedAgain)
      const returned=!!back && !!(await press(collapsedAgain,async()=>{const s=await activity();return s?.ready && s.checks.exactOrder}))
      checks={...collapsed.checks,...state.checks,viewTaskNavigatesToOriginal:navigated,activityVisibleAfterReturn:returned}
      measurements=state.measurements
    } else if (build.scene === 'sent-attachments') {
      stage = 'inspect the sent attachments'
      await click(start.x,start.y)
      const inspect = () => wc.executeJavaScriptInIsolatedWorld(1001,[{code:'(' + inspectAttachments.toString() + ')()'}])
      const state = await waitFor(s => s.checks.inlineImage, inspect) || await inspect()
      if (!state) return {problem:'The fixture did not display its sent message.'}
      checks = state.checks
      measurements = state.measurements
    } else if (build.flow) {
      stage = 'exercise the requested controls'
      let count = 0
      for (const button of build.flow.buttons) {
        const point = await waitFor(Boolean, () => locate('button', button))
        if (!point) break
        await click(point.x, point.y)
        count++
      }
      const reached =
        count === build.flow.buttons.length &&
        !!(await waitFor(Boolean, () => locate('heading', build.flow.heading)))
      checks = {
        buttonsClicked: count === build.flow.buttons.length,
        headingVisible: reached,
      }
      measurements = { buttonsClicked: count }
    } else {
      stage = 'test the sidebar control'
      await click(start.x, start.y)
      const selected = await waitFor((s) => s.selected && s.chat)
      const state = selected || (await inspect()) || start
      checks = {
        opensRivetChat: !!selected,
        wolfFitsButton: state.fits,
        buttonHitTarget: state.hit,
      }
      measurements = state.measurements
    }
    const native = await wc.capturePage(undefined, { stayHidden: true })
    const png = native.resize({ width, height, quality: 'best' }).toPNG()
    if (native.isEmpty() || png.length > 2_000_000)
      return { problem: 'Electron could not capture the disposable window.' }
    let previewId
    if (build.showPreview) {
      deadline.throwIfAborted()
      wc.debugger.detach()
      closePreview(pendingPreview)
      previewId=randomUUID()
      const preview={id:previewId,window:win}
      preview.timer=setTimeout(()=>closePreview(preview),30000)
      preview.timer.unref()
      pendingPreview=preview
      retained=true
    }
    return {
      ...(previewId && {pendingPreview:previewId}),
      png: png.toString('base64'),
      viewport: start.viewport,
      measurements,
      checks,
      electron: process.versions.electron,
    }
  } catch {
    if (signal.aborted) throw signal.reason
    return {
      problem:
        'The desktop proof could not ' +
        stage +
        '. Check the homebase renderer build and retry.',
    }
  } finally {
    deadline.removeEventListener('abort', close)
    if (!retained) {
      close()
      await cleanSession()
    }
  }
}
