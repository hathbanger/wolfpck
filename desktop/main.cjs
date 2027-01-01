// The packaged Electron executable starts this entry point rather than default_app.
if (process.env.WOLFPACK_PROFILE_IMPORT) {
  require('../profile-fence/main.cjs')
  return
}
const {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  MenuItem,
  dialog,
  ipcMain,
  clipboard,
  shell,
  safeStorage,
  systemPreferences,
  nativeTheme,
  protocol,
  session,
} = require('electron')
const path = require('node:path'),
  fs = require('node:fs'),
  crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { execFile, execFileSync } = require('node:child_process')
const execHost = require('node:util').promisify(execFile)
process.umask(0o077)
const { captureDesktop,showDesktopPreview,confirmDesktopPreview,closeDesktopPreview,abandonUnconfirmedDesktopPreviews } = require('./desktop-proof.cjs')
const { desktopNotifications, chiefRoute } = require('./notifications.cjs')
const { copyChromeConnection, installExtension, updateExtension } = require('./chrome-extension.cjs')
const { zoomSizes, applyZoom, zoomMenu } = require('./zoom.cjs')
const { pairedProfile, deviceConnection } = require('./pairing.cjs')
const { readProviderEnvFile } = require('../runtime/provider-env-file.cjs')
const selectedEnvFiles = new WeakMap()
protocol.registerSchemesAsPrivileged([{scheme:'wolfpack-proof', privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true}}, { scheme: 'wolfpack-app', privileges: { standard: true, secure: true } }])
const explicitProfile = process.env.WOLFPACK_PROFILE
// The locally assembled Mac bundle keeps Electron's executable name, so it can
// report isPackaged=false even when loading its bundled Resources/app.
const bundledApp = app.isPackaged || path.resolve(app.getAppPath()) === path.resolve(process.resourcesPath, 'app')
const profilePreference = 'WolfpackProfilePath'
const useMacProfilePreference = !explicitProfile && bundledApp && process.platform === 'darwin'
const currentSavedProfile = useMacProfilePreference
  ? systemPreferences.getUserDefault(profilePreference, 'string')
  : ''
function readMacPlistString(file, key) {
  try {
    return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-expect', 'string', '-n', '-o', '-', '--', file], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024,
    })
  } catch { return '' }
}
// Only the canonical bundle inherits the old local bundle's explicit choice.
// A missing preference is not a request to search for other profiles.
const legacyProfile = useMacProfilePreference && !currentSavedProfile &&
  readMacPlistString(path.resolve(process.resourcesPath, '../Info.plist'), 'CFBundleIdentifier') === 'app.wolfpck.wolfpack'
  ? readMacPlistString(path.join(app.getPath('home'), 'Library/Preferences/local.wolfpack.desktop.plist'), profilePreference)
  : ''
const savedProfile = currentSavedProfile || legacyProfile
let savedProfileAvailable = !savedProfile
if (savedProfile && path.isAbsolute(savedProfile)) {
  try { savedProfileAvailable = fs.statSync(savedProfile).isDirectory() } catch {}
}
if (!savedProfileAvailable) {
  dialog.showErrorBox('Wolfpack could not open your profile', 'The configured profile folder is unavailable. Reconnect its storage or update WolfpackProfilePath, then reopen Wolfpack.')
  app.exit(1)
  return
}
if (explicitProfile || savedProfile)
  app.setPath('userData', path.resolve(explicitProfile || savedProfile))
const profile = app.getPath('userData'),
  developmentRenderer = !bundledApp && process.env.WOLFPACK_DEV_RENDERER,
  renderer = developmentRenderer ? path.resolve(developmentRenderer) : path.join(__dirname, '../dist'),
  entry = path.join(renderer, 'index.html')
app.setName('Wolfpack')
app.setPath('userData', profile)
const uiUrl = pathToFileURL(entry).href
const bundledVault = path.resolve(process.resourcesPath, '../Helpers/Wolfpack Secrets.app')
const vaults = require('./vault.cjs').vaultWindows(profile, path.join(
  fs.existsSync(bundledVault) ? bundledVault : path.resolve(__dirname, '../.build/native/Wolfpack Secrets.app'),
  'Contents/MacOS/WolfpackSecrets',
))
// Resource URLs are disposable locators. They never carry the service's bridge credential.
const appFrames = new Map()
let frameGeneration=0
function closeAppFrames() {
  frameGeneration++
  for (const frame of appFrames.values()) {
    if (!quitting && server?.connected) void rpc('appsClose',{pack:frame.pack,token:frame.token}).catch(()=>{})
  }
  appFrames.clear()
}
function pruneFrames(predicate) {
  for (const [id, frame] of appFrames) {
    if (Date.now() >= frame.expires || predicate?.(frame)) appFrames.delete(id)
  }
}
function resolveAppFrame(url) {
  pruneFrames()
  const match = /^wolfpack-app:\/\/view\/([a-f0-9-]{36})\/(frame\.js|bundle\.js)?$/.exec(url)
  if (!match || !appFrames.has(match[1])) return null
  return { root: 'wolfpack-app://view/' + match[1] + '/', resource: match[2], frame: appFrames.get(match[1]) }
}
async function serveAppFrame(request) {
  const match = request.method === 'GET' && resolveAppFrame(request.url)
  if (!match) return new Response(null, { status: 404 })
  const {root,resource,frame} = match
  const headers = { 'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-DNS-Prefetch-Control':'off' }
  if (resource) {
    const script = resource === 'frame.js' ? await fs.promises.readFile(path.join(renderer, 'agent-frame.js')) : frame.bundle
    return new Response(script, {headers:{...headers,'Content-Type':'text/javascript; charset=utf-8'}})
  }
  const policy = "default-src 'none'; script-src " + root + "frame.js " + root + "bundle.js; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts"
  const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script src="' + root + 'frame.js"></script><script src="' + root + 'bundle.js"></script></body></html>'
  return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy}})
}
if (!app.requestSingleInstanceLock()) {
  app.exit()
  return
}
if (legacyProfile) systemPreferences.setUserDefault(profilePreference, 'string', legacyProfile)
let tray,
  server,
  win,
  quitting = false
let visibleChat, pendingChat, activePack
const preferences = require('./profile-preferences.cjs').openProfilePreferences(profile)
app.once('will-quit', () => {
  preferences.close()
  if (process.platform === 'darwin' && stopped && server && !managed && !server.managed && !selection) {
    try { require('../profile-fence/support.cjs').recordImportSupport(profile) }
    catch (error) { console.warn('Could not record desktop profile import support:', error.message) }
  }
})
async function allowedChiefTarget(target) {
  if (!target || selection || switching || quitting) return false
  const generation = frameGeneration
  try {
    const current = await backend()
    const chief = await current.request('/v1/chief-notification-target', undefined, 'GET')
    if (current !== server || generation !== frameGeneration || selection || switching || quitting || !chief) return false
    const matches = target.chiefRoute ? chiefRoute(chief) === target.chiefRoute
      : chief.pack === target.pack && chief.thread === target.thread
    return matches ? chief : false
  } catch { return false }
}
const notices = desktopNotifications(profile, preferences, async (target) => {
  if (target?.chiefRoute) {
    const current = await allowedChiefTarget(target)
    if (!current) return
    pendingChat = { ...current, chiefRoute: target.chiefRoute }
  } else {
    pendingChat = target
  }
  if (!win) window()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  if (target && win.webContents.getURL() === uiUrl)
    win.webContents.send('wolfpack:open-conversation')
}, target => win?.isFocused() && win.isVisible() && !win.isMinimized() &&
  visibleChat?.pack === target.pack && visibleChat?.thread === target.thread, renderer)
const deliverNotices = process.env.WOLFPACK_TEST_WINDOW !== 'hidden' || process.env.WOLFPACK_TEST_NOTIFICATIONS === '1'
let restoredNotices = Promise.resolve()
const uuid = (s) =>
  typeof s === 'string' &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s)
function discoveryPath() {
  const home = app.getPath('home'),
    nvm = path.join(home, '.nvm', 'versions', 'node')
  const candidates = [
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  if (fs.existsSync(nvm))
    for (const version of fs
      .readdirSync(nvm)
      .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true })))
      candidates.push(path.join(nvm, version, 'bin'))
  return [...new Set(candidates.filter((p) => path.isAbsolute(p)))].join(
    path.delimiter,
  )
}
const isolatedCodexHome = path.join(profile, 'server', 'codex-account')
const legacyCodexHome = path.join(app.getPath('home'), '.codex')
const desktopCodexHome = path.resolve(process.env.CODEX_HOME || (
  fs.existsSync(isolatedCodexHome) || !fs.existsSync(path.join(legacyCodexHome, 'auth.json'))
    ? isolatedCodexHome : legacyCodexHome
))
function shellArg(value) { return "'" + value.replaceAll("'", "'\"'\"'") + "'" }
async function firstRunTerminal(args, env = {}) {
  if (process.platform !== 'darwin') throw Error('Run setup in a Terminal on the Wolfpack host.')
  const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'wolfpack-first-run-'))
  const file = path.join(dir, 'Wolfpack Setup.command')
  const command = ['/usr/bin/env', ...Object.entries(env).map(([key, value]) => key + '=' + value), ...args]
  try {
    await fs.promises.writeFile(file, '#!/bin/sh\n/bin/rm -f -- ' + shellArg(file) + '\n/bin/rmdir -- ' + shellArg(dir) + '\nexec ' + command.map(shellArg).join(' ') + '\n', { mode: 0o700, flag: 'wx' })
    await execHost('/usr/bin/open', ['-a', 'Terminal', file])
  } catch {
    await fs.promises.rm(dir, { recursive: true, force: true })
    throw Error('Wolfpack could not open Terminal for setup.')
  }
}

const { desktopRequestStatus } = require('./desktop-request.cjs')
const desktopMessages = new Map()
let desktopAccessEpoch = 0
const desktopRequest = args => desktopRequestStatus(desktopMessages, args, desktopAccessEpoch)
function recordDesktopRequest(id, pack, thread, text, chiefOnly = false, composer = false) {
  if (desktopMessages.has(id)) return // A repeated local command key is not a new authorization.
  for (const [key, request] of desktopMessages) if (request.expires <= Date.now()) desktopMessages.delete(key)
  const inbox = typeof text === 'string'
    ? /^Share X Chat inbox @([a-zA-Z0-9_]{1,15}) with this chat once\.(?:\s|$)/.exec(text)?.[1]?.toLowerCase()
    : undefined
  desktopMessages.set(id, { pack, thread, inbox, chiefOnly, composer, textHash:composer && typeof text==='string' ? crypto.createHash('sha256').update(text.trim()).digest('hex') : undefined, desktopAccessEpoch, expires: Date.now() + 600_000 })
}
const desktopHelper = path.resolve(__dirname, '../.build/native/desktop-app')
const { accessibilityGate, desktopAccessStatus } = require('./accessibility.cjs')
const ensureAccessibility = accessibilityGate(desktopHelper)
function showDesktop() {
  if (!win) window()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  app.focus({ steal: true })
}
const accessPane = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
async function desktopAccess(window = win) {
  const { allowed } = await desktopAccessStatus(desktopHelper)
  const forget = 'Forget all desktop app access'
  const reveal = 'Show This Wolfpack in Finder'
  const open = 'Open Accessibility'
  const buttons = allowed ? ['Done', forget] : [open, reveal, 'Cancel', forget]
  const { response } = await dialog.showMessageBox(window, {
    type: 'info',
    message: allowed ? 'Computer access is ready' : 'Set up Mac computer access',
    detail: allowed
      ? 'Choose Use a Mac window in a personal chat, then bring the app forward. Review window access and inputs on this Mac. To share the item under your pointer, press ⌘⌥Space for Point & Chat.'
      : 'This copy of Wolfpack needs an Accessibility grant from macOS. If Wolfpack already appears in Settings, use Show This Wolfpack in Finder to locate the exact copy to authorize.',
    buttons,
    cancelId: allowed ? 0 : 2,
  })
  if (buttons[response] === open) await shell.openExternal(accessPane)
  if (buttons[response] === reveal) shell.showItemInFolder(path.resolve(process.execPath, '../../..'))
  if (buttons[response] === forget) {
    desktopAccessEpoch++
    useNativeX.clear()
    preferences.clearDesktopAccess()
    for (const request of desktopMessages.values()) request.chromeRevoked = true
    useChrome.clear()
    useWindowPilot.clear()
    await useXBrowser.close()
  }
}
const point = require('./point-chat.cjs').pointChat({
  helper: desktopHelper,
  show: showDesktop,
  deliver: result => {
    if (win && !win.isDestroyed() && !quitting && !switching)
      win.webContents.send('wolfpack:point-result', { ...result, id: crypto.randomUUID() })
  },
  notice: async (message, setup) => {
    showDesktop()
    if (setup) return desktopAccess()
    await dialog.showMessageBox(win, { type: 'info', message })
  },
})
const interactiveDesktopWindow = () =>
  !switching && !quitting && win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? win : null
const desktopWindowFor = (request) =>
  desktopRequest(request) === 'allowed' && visibleChat?.pack === request.pack && visibleChat?.thread === request.thread
    ? interactiveDesktopWindow() : null
const xBrowserWindowFor = (request) => request.delegation ? interactiveDesktopWindow() : desktopWindowFor(request)
const nativeXTextHash = text => typeof text === 'string' && crypto.createHash('sha256').update(text).digest('hex')
const sameNativeXBinding = (a,b) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b)
const activeNativeXRequest = request => request && request.expires > Date.now() && request.desktopAccessEpoch === desktopAccessEpoch
const attestChiefNativeX = ({binding},signal) => {
  const request = desktopMessages.get(binding?.requestKey)
  if (signal.aborted || !activeNativeXRequest(request) || !request.chiefOnly || !request.composer ||
      request.pack !== binding.sourcePack || request.thread !== binding.leadThread || request.pack === binding.pack ||
      request.textHash !== nativeXTextHash(binding.instruction) || visibleChat?.pack !== request.pack ||
      visibleChat?.thread !== request.thread || !interactiveDesktopWindow() ||
      request.nativeXBinding && !sameNativeXBinding(request.nativeXBinding,binding)) return {outcome:'denied'}
  request.nativeXBinding = binding
  return {outcome:'ok'}
}
const nativeXOrigin = ({ origin, pack, thread, root, delegation, nativeHandoff }) => {
  // Resuming an earlier turn cannot reauthorize native X after a reset.
  const request = desktopMessages.get(origin)
  if (!activeNativeXRequest(request)) return false
  const chief = nativeHandoff?.chief
  if (chief) return request.chiefOnly && sameNativeXBinding(request.nativeXBinding,chief) &&
    chief.requestKey === origin && chief.pack === pack && chief.thread === thread && chief.root === root &&
    chief.task === nativeHandoff.task && chief.member === nativeHandoff.member && chief.account === nativeHandoff.account &&
    chief.target === nativeHandoff.target && chief.contact === nativeHandoff.contact && chief.sender === delegation?.recipient &&
    chief.origin === delegation?.origin && chief.instruction === nativeHandoff.instruction
  return request.pack === pack && request.thread === (nativeHandoff?.leadThread ?? thread) && !request.chiefOnly &&
    (!nativeHandoff || request.composer && nativeHandoff.leadThread !== thread &&
      request.textHash === nativeXTextHash(nativeHandoff.instruction))
}
const nativeXWindowFor = (request) =>
  nativeXOrigin(request) && !switching && !quitting && win && !win.isDestroyed() ? win : null
const confirmDesktopAction = async (window, { message, detail, action, rememberAction, signal }) => {
  if (!window.isFocused()) window.focus()
  const choice = await dialog.showMessageBox(window, {
    type: 'question', message, detail, buttons: rememberAction ? ['Cancel', action, rememberAction] : ['Cancel', action],
    defaultId: 0, cancelId: 0, signal,
  })
  return choice.response === 2 ? 'remember' : choice.response === 1
}
const { reviewXPublication } = require('./x-publish-review.cjs')
const useDesktopApp = require('./native-app.cjs').nativeApp({
  executable: desktopHelper,
  ensureAccessibility,
  windowFor: desktopWindowFor,
  allowInbox: ({ origin, pack, thread, account }) => {
    const request = desktopMessages.get(origin)
    if (!request || request.expires <= Date.now() || request.pack !== pack ||
        request.thread !== thread || request.inbox !== account.toLowerCase()) return false
    request.inbox = undefined
    return true
  },
  remembered: (request) => preferences.desktopAccess(request),
  remember: (request) => preferences.rememberDesktopAccess(request),
  confirm: confirmDesktopAction,
})
const useXBrowser = require('./x-browser.cjs').xBrowser({
  profile,
  windowFor: xBrowserWindowFor,
  confirm: confirmDesktopAction,
  reviewPublication: reviewXPublication,
  remembered: (request) => preferences.desktopAccess(request),
  remember: (request) => preferences.rememberDesktopAccess(request),
  reserve: (receipt) => preferences.reserveXSubmission(receipt),
})
const useNativeX = require('./native-x-dm.cjs').nativeXDirectMessage({
  executable:desktopHelper, ensureAccessibility, windowFor:nativeXWindowFor,
  confirm: (window, request) => {
    if (!request.signal?.aborted) app.focus({steal:true})
    return confirmDesktopAction(window,request)
  },
  windowDenial: request => !nativeXOrigin(request)
    ? request.nativeHandoff?.chief ? 'Start a new request directly in Chief’s Mac chat. The original composer is no longer authorized.'
      : 'This turn is not tied to a recent message sent from this Mac chat. Start a new message directly in the agent’s personal chat in the Mac app, rather than continuing this run.'
    : 'Open Wolfpack on this Mac and keep it open while the request runs.',
  reserve:(receipt) => preferences.reserveXSubmission(receipt),
})
const useChrome = require('./chrome-control.cjs').chromeControl({
  executable:desktopHelper, ensureAccessibility, windowFor:desktopWindowFor, confirm:confirmDesktopAction, image:require('electron').nativeImage,
  revokeRequest: ({ origin, resume, pack, thread }) => {
    for (const id of [origin,resume]) {
      const request = desktopMessages.get(id)
      if (request?.pack === pack && request.thread === thread) request.chromeRevoked = true
    }
  },
})
const useWindowPilot = require('./window-pilot.cjs').windowPilot({
  executable:desktopHelper, ensureAccessibility, windowFor:desktopWindowFor, image:require('electron').nativeImage,
  windowDenial: request => desktopRequest(request) === 'forgotten'
    ? 'Computer access was reset. Send a new message in this Mac chat to share a window again.'
    : undefined,
  fixture:process.env.WOLFPACK_TEST_WINDOW === 'hidden' && process.env.WOLFPACK_WINDOW_FIXTURE === '1',
})
const desktopOps = {
  desktopCapture: (args, signal) => captureDesktop(args, signal),
  desktopPreviewShow: (args,signal) => showDesktopPreview(args,signal),
  desktopPreviewConfirm: (args,signal) => confirmDesktopPreview(args,signal),
  desktopPreviewClose: (args) => closeDesktopPreview(args),
  desktopApp: (args, signal, takeCredential) => args.action === 'attestChiefNativeX' ? attestChiefNativeX(args,signal)
    : args.app === 'chrome' ? useChrome.use(args, signal)
    : args.app === 'window-pilot' ? useWindowPilot.use(args, signal)
    : args.app === 'x-browser' && args.browser === 'native' ? useNativeX(args, signal)
    : args.app === 'x-browser' ? useXBrowser.use(args, signal, takeCredential) : useDesktopApp(args, signal),
}
async function migrateLegacySecrets() {
  const from = path.join(profile, 'secure')
  if (process.platform !== 'darwin' || !fs.existsSync(from) || !safeStorage.isEncryptionAvailable()) return
  const [custody, keys] = await Promise.all([import('../runtime/key-custody.ts'), import('../runtime/master-key.ts')])
  const moved = custody.migrateLegacySecrets(from, path.join(profile, 'sealed'), () => keys.masterKey(), {
    decrypt: (sealed) => safeStorage.decryptString(sealed),
  })
  if (moved.skipped.length) console.warn('Secret migration skipped', moved.skipped.length, 'entries')
}
const managed = !!process.env.WOLFPACK_SERVER_URL
const pairing = pairedProfile(profile, safeStorage)
const sessionLifetime = new AbortController()
let selection = null, switching = false, changing = false, serverReady
function startSelected() {
  serverReady = start().catch(() => {
    console.error('Wolfpack runtime could not start.')
    throw Error('Wolfpack runtime could not start. Quit and reopen Wolfpack.')
  })
  void serverReady.catch(() => {})
  return serverReady
}
function snapshotChanged(change) {
  if (!quitting && win && !win.isDestroyed()) win.webContents.send('wolfpack:changed', change)
}
async function start() {
  if (selection) {
    const saved = selection
    return server = deviceConnection(saved, () => {
      if (selection !== saved || switching || quitting) return
      selection = { url: saved.url }
      appFrames.clear()
      try { pairing.invalidated(saved.url) }
      catch { console.warn('Could not clear the revoked desktop credential.') }
    }, snapshotChanged, {
      cursor: pairing.noticeCursor(saved),
      refreshPending: pairing.refreshPending,
      finishRefresh: pairing.finishRefresh,
      async deliver(notice) {
        await restoredNotices
        if (selection === saved && !switching && !quitting && deliverNotices) await notices.deliver(notice)
      },
    })
  }
  const bundled = path.join(process.resourcesPath, 'wolfpack-node')
  const node = fs.existsSync(bundled)
    ? bundled
    : process.env.WOLFPACK_NODE || process.env.npm_node_execpath
  const remote = process.env.WOLFPACK_SERVER_URL
    ? { url: process.env.WOLFPACK_SERVER_URL.replace(/\/$/, ''), token: process.env.WOLFPACK_SERVER_TOKEN ?? '' }
    : undefined
  const localManaged = !remote && (await import('../profile-fence/supervisor.mts')).isLaunchAgentRoot(profile)
  if (!remote && !localManaged) await migrateLegacySecrets()
  if (quitting) return
  return server = require('./wolfpackd.cjs').wolfpackd({
    root: profile,
    remote,
    localManaged,
    noticeCursor: remote && pairing.noticeCursor(remote, true),
    execPath: node || process.execPath,
    stderr: !!developmentRenderer,
    env: () => ({
      HOME: profile,
      WOLFPACK_FAST_CONVERSATION: process.env.WOLFPACK_FAST_CONVERSATION ?? '',
      WOLFPACK_CONVERSATION_MODEL: process.env.WOLFPACK_CONVERSATION_MODEL ?? '',
      ...(process.env.WOLFPACK_OLLAMA_URL ? { WOLFPACK_OLLAMA_URL: process.env.WOLFPACK_OLLAMA_URL } : {}),
      ...(process.env.WOLFPACK_OWNER_PROJECTS ? { WOLFPACK_OWNER_PROJECTS: process.env.WOLFPACK_OWNER_PROJECTS } : {}),
      WOLFPACK_DESKTOP_EXECUTABLE: process.execPath,
      WOLFPACK_DESKTOP_APP: app.getAppPath(),
      WOLFPACK_CODEX_ACCOUNT_HOME: desktopCodexHome,
      PATH: discoveryPath(),
      ...(process.env.WOLFPACK_MASTER_KEY ? { WOLFPACK_MASTER_KEY: process.env.WOLFPACK_MASTER_KEY } : {}),
      ...(!node ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    }),
    onChanged: snapshotChanged,
    async onNotice(notice) {
      await restoredNotices
      if (!quitting && deliverNotices) await notices.deliver(notice)
    },
    async onChiefNotice(target) {
      if (!deliverNotices || process.platform !== 'darwin' ||
          !uuid(target?.event) || !uuid(target?.pack) || !uuid(target?.thread)) return
      await restoredNotices
      if (!await allowedChiefTarget(target)) return
      const action = target.action
      if (typeof action?.title === 'string' && typeof action?.body === 'string') {
        await notices.deliver({ event: target.event, page: 'Command Center',
          title: action.title.slice(0, 200), body: action.body.slice(0, 700) })
        return
      }
      await notices.deliver({ pack: target.pack, thread: target.thread, event: target.event,
        privateReply: true, title: 'Wolfpack', body: 'A reply is ready.' })
    },
    desktopOp: (op, args, signal, takeCredential) => {
      if (!Object.hasOwn(desktopOps, op)) throw Error('Unsupported broker request')
      return desktopOps[op](args, signal, takeCredential)
    },
    onBrokerDeliveryFailure: (op,args,reply) => {
      if (op==='desktopPreviewShow' || op==='desktopPreviewConfirm') closeDesktopPreview(args)
      if (op==='desktopCapture' && reply?.result?.pendingPreview) closeDesktopPreview({id:reply.result.pendingPreview})
    },
    onDisconnect: abandonUnconfirmedDesktopPreviews,
    onExit: () => { appFrames.clear(); abandonUnconfirmedDesktopPreviews() },
  })
}
async function backend() {
  if (switching || quitting) throw Error('The desktop connection is changing.')
  const current = await serverReady
  if (switching || quitting || current !== server || !current) throw Error('The desktop connection is changing.')
  return current
}
const rpc = async (action, args) => (await backend()).command(action, args)
function requireControl() {
  if (selection || switching) throw Error('This operation is not available with a paired server.')
}
const localControlActions = new Set([
  'workshopReveal', 'toolkitReveal', 'pickHomebase', 'pickPackInstructions', 'toolkitPick', 'toolkitMoveSource', 'pickExtension',
  'saveAttachment', 'exportMemory', 'councilExport', 'copyMessage', 'captureIntakeScreenshot', 'firstRunAction',
])
const commandSurface = import('../runtime/command-surface.ts')
function trusted(event) {
  if (
    !win || event.sender !== win.webContents ||
    event.senderFrame !== event.sender.mainFrame ||
    event.senderFrame.url !== uiUrl
  )
    throw Error('Untrusted frame')
}
function handle(channel, operation) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { ok: true, value: await operation(event, ...args) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Desktop request failed.' }
    }
  })
}
function recoveryScope() {
  if (switching) throw Error('Wait for the server connection before saving recovery state.')
  return selection ? JSON.stringify(['paired', selection.url, selection.id ?? ''])
    : managed ? JSON.stringify(['managed', process.env.WOLFPACK_SERVER_URL]) : 'embedded'
}
function issueRecoveryWorkspace({ pack, home, remote, repository } = {}) {
  return uuid(pack) && typeof home === 'string' && home.length <= 4096 && path.isAbsolute(home) &&
    typeof remote === 'string' && remote.length > 0 && remote.length <= 1024 &&
    typeof repository === 'string' && repository.length <= 140 && /^[\w.-]+\/[\w.-]+$/.test(repository)
}
function issueRecoveryDraft(draft) {
  if (draft === null) return null
  const { editor, title, body, comment, instruction, thread, revision } = draft ?? {}
  const bounded = (value, limit) => typeof value === 'string' && value.length <= limit
  if (!['view', 'edit', 'send', 'organize'].includes(editor) ||
      !bounded(title, 256) || !bounded(body, 65000) || !bounded(comment, 65000) ||
      !bounded(instruction, 15000) || !(thread === '' || uuid(thread)) || !bounded(revision, 64))
    throw Error('Invalid issue draft.')
  return { editor, title, body, comment, instruction, thread, revision }
}
function issueRecovery(scope, action, args) {
  if (!issueRecoveryWorkspace(args)) throw Error('Invalid issue recovery destination.')
  if (selection) {
    // A re-pair or role change must never expose an earlier authorization's draft.
    const role = server?.role
    const device = selection.id ?? (selection.token && crypto.createHash('sha256').update(selection.token).digest('hex'))
    if (!server?.connected || !device || !['admin', 'operator', 'member', 'viewer'].includes(role))
      throw Error('Wait for the paired server before restoring an issue.')
    scope = JSON.stringify(['paired-issue', selection.url, device, role])
  }
  if (action === 'readIssueLocation') return preferences.readIssueLocation(scope, args)
  if (args.number !== 'new' && !(Number.isSafeInteger(args.number) && args.number > 0))
    throw Error('Invalid issue number.')
  if (action === 'readIssueDraft') return preferences.readIssueDraft(scope, args)
  if (action === 'reserveIssueRequest' || action === 'finishIssueRequest') {
    if (!uuid(args.key) || typeof args.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(args.fingerprint))
      throw Error('Invalid issue request identity.')
    const { pack, home, remote, repository, number, key, fingerprint } = args
    const slot = crypto.createHash('sha256').update(JSON.stringify(['issue', scope, pack, home, remote, repository, number, fingerprint])).digest('hex')
    return action === 'reserveIssueRequest'
      ? preferences.reserveComposerSend({ slot, envelope: fingerprint, key })
      : preferences.finishComposerSend({ slot, key })
  }
  if (!uuid(args.edit)) throw Error('Invalid issue draft version.')
  if (action === 'clearIssueLocation') return preferences.clearIssueLocation(scope, args)
  return preferences.saveIssueRecovery(scope, { ...args, draft: issueRecoveryDraft(args.draft) })
}
// A synchronous local checkpoint; never sends a daemon command.
ipcMain.on('wolfpack:maintenance-storage', (e, action, args) => {
  try {
    trusted(e)
    const scope = recoveryScope()
    let value
    if (action === 'readNavigation') value = preferences.readNavigation(scope)
    else if (action === 'readPackNavigation' && uuid(args?.pack)) value = preferences.readPackNavigation(scope, args.pack)
    else if (action === 'saveNavigation' && (args?.page === 'Command Center'
      ? args.pack === '' && args.thread === '' && !args.rememberPack
      : uuid(args?.pack) && (args.thread === '' || uuid(args.thread))) &&
      ['Chats', 'Dashboard', 'Pack notifications', 'Command Center', 'Issues'].includes(args.page) && typeof args.maintenance === 'boolean' &&
      (args.rememberPack === undefined || typeof args.rememberPack === 'boolean'))
      preferences.saveNavigation(scope, args)
    else if (['readIssueLocation', 'readIssueDraft', 'saveIssueRecovery', 'clearIssueLocation',
      'reserveIssueRequest', 'finishIssueRequest'].includes(action))
      value = issueRecovery(scope, action, args)
    else if (action === 'readDrafts' && uuid(args?.pack)) value = preferences.readPendingDrafts(scope, args.pack)
    else if ((action === 'saveDraft' || action === 'finishDraft') && uuid(args?.pack) && uuid(args.thread) && uuid(args.edit) &&
      (action === 'finishDraft' || args.value === null || typeof args.value === 'string')) {
      if (action === 'saveDraft') preferences.savePendingDraft(scope, args)
      else preferences.finishPendingDraft(scope, args)
    } else throw Error('Invalid Desktop recovery state.')
    e.returnValue = { ok: true, value }
  } catch (error) {
    e.returnValue = { ok: false, message: error.message }
  }
})
handle('wolfpack:connection-status', async (e, refreshRole) => {
  trusted(e)
  if (refreshRole === true && selection && !switching && server?.connected) await server.refreshRole()
  if (managed || server?.managed) return { state: 'managed' }
  if (switching) return { state: 'connecting', url: selection?.url }
  return selection ? { state: server?.state ?? 'connecting', url: selection.url, ...(server?.role && { role: server.role }) } : { state: 'embedded' }
})
async function changeConnection(e, action) {
  trusted(e)
  if (managed || server?.managed) throw Error('The server is managed by the launch environment.')
  if (changing || quitting) throw Error('The desktop connection is already changing.')
  changing = true
  try { await action() } finally { changing = false }
}
async function activateConnection(next) {
  switching = true
  frameGeneration++
  appFrames.clear()
  vaults.close()
  useChrome.clear()
  useWindowPilot.clear()
  visibleChat = pendingChat = null
  activePack = undefined
  point.stop()
  try {
    await serverReady?.catch(() => {})
    await server?.stop()
    if (quitting) return
    server = undefined
    selection = next
    await startSelected()
  } finally {
    switching = false
    if (!quitting) win?.webContents.reload()
  }
}
handle('wolfpack:pair-server', (e, url, code) => changeConnection(e, async () => {
  const saved = await pairing.pair(url, code, sessionLifetime.signal)
  await activateConnection(saved)
}))
handle('wolfpack:relaunch', e => {
  trusted(e)
  app.relaunch()
  setImmediate(() => app.quit())
})
handle('wolfpack:use-embedded', e => changeConnection(e, async () => {
  if (!selection) return
  pairing.clear()
  await activateConnection(null)
}))
handle('wolfpack:open-vault', async (e, scope, pack) => {
  trusted(e)
  requireControl()
  if (scope === 'global') return vaults.open('global', 'Global secrets')
  if (scope !== 'pack' || !uuid(pack)) throw Error('Select a Pack to open its vault.')
  const packs = await rpc('packs', {})
  const name = packs.find(p => p.id === pack)?.name ??
    ((await rpc('workshopInfo', {})).id === pack ? 'Workshop' : null)
  if (!name) throw Error('This Pack is unavailable.')
  trusted(e)
  return vaults.open(pack, name + ' secrets')
})
handle('wolfpack:command', async (e, action, args) => {
  trusted(e)
  if (action === 'chiefHandoffDraft') {
    const connection = recoveryScope()
    const paired = selection
    const role = server?.role
    if (!uuid(args?.pack) || !['read','stage','finish'].includes(args?.action) ||
        (args.action !== 'read' && !uuid(args.key)) || (paired && (!server?.connected || role !== 'admin')))
      throw Error('Chief handoff recovery requires the current admin connection.')
    let request
    if (args.action === 'stage') {
      const { validateChiefIntakeDraft } = await import('../runtime/chief-intake-wire.ts')
      request = validateChiefIntakeDraft(args.request)
      if (request.pack !== args.pack || request.key !== args.key) throw Error('The saved Chief handoff did not match the send.')
    }
    const device = paired?.id ?? (paired?.token && crypto.createHash('sha256').update(paired.token).digest('hex'))
    if (paired && !device) throw Error('The paired connection is unavailable.')
    const scope = JSON.stringify([connection,device,paired ? role : 'local'])
    if (paired && args.action !== 'finish' && preferences.chiefHandoff(scope,{pack:args.pack,action:'read'})) await server.refreshRole()
    if (recoveryScope() !== connection || selection !== paired || (paired && (!server?.connected || server?.role !== role)))
      throw Error('The desktop connection is changing.')
    return preferences.chiefHandoff(scope,{...args,request})
  }
  if (action === 'composerFileDraft') {
    const connection = recoveryScope()
    const { uploadLimits, attachmentType } = await import('../runtime/upload-types.ts')
    const { commandCenterPack } = await commandSurface
    if (connection !== recoveryScope() || !uuid(args?.pack) || !uuid(args?.thread) ||
      (args.pack === commandCenterPack && selection && server?.role !== 'admin') ||
      !['read', 'stage', 'begin', 'markRejected', 'reject', 'finish'].includes(args.action) ||
      (args.action !== 'read' && !(uuid(args.key) || args.action === 'stage' && args.key === null)))
      throw Error('Invalid attachment draft destination or request.')
    if (args.action === 'stage') {
      let total = 0
      if (!Array.isArray(args.files) || args.files.length > uploadLimits.count) throw Error('Choose up to eight files.')
      args.files = args.files.map(({ name, bytes }) => {
        if (typeof name !== 'string' || typeof bytes !== 'string' || bytes.length > Math.ceil(uploadLimits.each / 3) * 4)
          throw Error('Choose up to 5 MB per file and 12 MB per batch.')
        attachmentType(name)
        const raw = Buffer.from(bytes, 'base64')
        total += raw.length
        if (raw.length > uploadLimits.each || total > uploadLimits.total || raw.toString('base64') !== bytes)
          throw Error('Choose up to 5 MB per file and 12 MB per batch.')
        return { name, bytes }
      })
    }
    if (args.action === 'begin') {
      const { caption, fresh, selection: item, mentions = [] } = args.pending ?? {}
      if (typeof caption !== 'string' || caption.trim().length > 16000 || caption.length > 64000 || typeof fresh !== 'boolean' ||
        (item !== null && (!Array.isArray(item) || item.length !== 4 || item.some(value => typeof value !== 'string' || value.length > 500))))
        throw Error('Invalid attachment caption or selected item.')
      if (!Array.isArray(mentions) || mentions.length > 20 || mentions.some(tag => typeof tag?.member !== 'string' || tag.member.length > 36 ||
        typeof tag.name !== 'string' || tag.name.length > 200 || !Number.isInteger(tag.start)))
        throw Error('Invalid agent tags.')
      args.pending = { caption, fresh, selection: item,
        ...(args.pending.suppressLinkPreview === true && { suppressLinkPreview: true }),
        ...(mentions.length && { mentions: mentions.map(({ member, name, start }) => ({ member, name, start })) }) }
    }
    return preferences.fileDraft(connection, args)
  }
  if (action === 'reserveComposerSend' || action === 'finishComposerSend') {
    const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
    if (!digest(args?.slot) || !uuid(args?.key) || action === 'reserveComposerSend' && !digest(args?.envelope))
      throw Error('Invalid composer request identity.')
    // Commit the identity before the renderer can dispatch. Renderer localStorage may
    // lose recent writes if Desktop exits before Chromium flushes them.
    if (action === 'reserveComposerSend') return preferences.reserveComposerSend(args)
    preferences.finishComposerSend(args)
    return true
  }

  if (selection && (action === 'saveAttachment' || action === 'exportMemory')) return (await backend()).download(action, args)
  if (localControlActions.has(action) || (selection && (await commandSurface).shellCommands.has(action))) requireControl()
  if (action === 'agentMailSettings') {
    requireControl()
    return rpc(action,args)
  }
  if (action === 'desktopNotifications') return notices.preference(args?.enabled)
  if (action === 'testDesktopNotification') return notices.test()
  if (action === 'captureIntakeScreenshot') {
    const { uploadLimits } = await import('../runtime/upload-types.ts')
    const image = await e.sender.capturePage()
    if (image.isEmpty()) throw Error('This Wolfpack window is unavailable for capture.')
    let capture = image
    let bytes = capture.toPNG()
    while (bytes.length > uploadLimits.each && capture.getSize().width > 320) {
      capture = capture.resize({width:Math.floor(capture.getSize().width*0.8)})
      bytes = capture.toPNG()
    }
    if (bytes.length > uploadLimits.each) throw Error('The screenshot is too large to attach.')
    return {name:'Wolfpack screenshot.png',bytes:bytes.toString('base64')}
  }
  if (action === 'pointChat' || action === 'selectScreenRegion' || action === 'pointAccess') {
    if (process.platform !== 'darwin') throw Error('Point & Chat is available on macOS.')
    if (action === 'pointAccess') return desktopAccess()
    if (!activePack) throw Error('Open a Pack before starting Point & Chat.')
    if (args?.pack && args.pack !== activePack) throw Error('The Point & Chat Pack changed. Reopen the picker.')
    const origin = { pack: activePack, thread: uuid(args?.thread) ? args.thread : undefined }
    return point.pick(origin, action === 'pointChat' ? 'point' : 'region')
  }
  if (action === 'visibleChat') {
    if (visibleChat?.pack !== args?.pack || visibleChat?.thread !== args?.thread) { useChrome.clear(); useWindowPilot.clear() }
    if (uuid(args?.pack)) activePack = args.pack
    visibleChat = uuid(args?.pack) && uuid(args?.thread) ? { pack: args.pack, thread: args.thread } : null
    return
  }
  if (['browserSessions','browserFrame','browserTakeover','browserHandBack','browserRevoke'].includes(action)) {
    const isCurrentChat = () => visibleChat?.pack === args?.pack && visibleChat?.thread === args?.thread
    if (!uuid(args?.pack) || !uuid(args?.thread) || !isCurrentChat())
      return action === 'browserSessions' ? [] : null
    if (action === 'browserSessions') return [...useChrome.ownerSessions(args),...useXBrowser.ownerSessions(args)]
    if (!uuid(args.id)) return null
    if (action === 'browserRevoke') return useChrome.ownerRevoke(args)
    if (args.native === true) {
      const session = action === 'browserFrame' ? useChrome.ownerFrame(args)
        : await useChrome.ownerControl(args,action === 'browserTakeover')
      return isCurrentChat() ? session : null
    }
    if (action === 'browserFrame') {
      const frame = await useXBrowser.ownerFrame(args)
      return isCurrentChat() ? frame : null
    }
    const take = action === 'browserTakeover'
    const session = await useXBrowser.ownerControl(args,take)
    if (session && take && isCurrentChat() && process.platform === 'darwin') {
      const {execFile} = require('node:child_process')
      execFile('/usr/bin/open',['-a','Google Chrome'],()=>{})
    }
    return session
  }
  if (action === 'takeNotificationTarget') {
    const target = pendingChat
    pendingChat = null
    if (target?.chiefRoute) return await allowedChiefTarget(target) || null
    return target
  }
  if (action === 'appsOpen' || action === 'appsInstall') {
    const generation=frameGeneration
    const {bundle,...view} = await rpc(action,args)
    if (view.retired) return view
    if (generation!==frameGeneration || typeof bundle !== 'string' || Buffer.byteLength(bundle) > 768000) {
      await rpc('appsClose',{pack:args.pack,token:view.token})
      throw Error(generation!==frameGeneration?'App window closed.':'App bundle exceeds the supported size.')
    }
    pruneFrames()
    const id = crypto.randomUUID()
    appFrames.set(id,{token:view.token,pack:args.pack,thread:args.thread,app:view.app,bundle,expires:Date.now()+24*3600000})
    return {...view,src:'wolfpack-app://view/'+id+'/'}
  }
  if (action === 'appsClose') {
    pruneFrames(f=>f.token===args.token && f.pack===args.pack)
    return rpc(action,args)
  }
  if (action === 'appsManage') {
    const result = await rpc(action,args)
    if (['activate','rollback','disable','enable','unpin'].includes(args.action))
      pruneFrames(f=>f.pack===args.pack && f.app===args.app && (args.action!=='unpin' || f.thread===args.thread))
    return result
  }
  if (['appsList','appsCall','appsAction','appsItemDetail'].includes(action)) return rpc(action,args)
  if (action === 'appearance') {
    if (args?.theme !== undefined) {
      if (!['light', 'dark', 'system'].includes(args.theme)) throw Error('Unknown appearance')
      preferences.theme = args.theme
      nativeTheme.themeSource = args.theme
    }
    return nativeTheme.themeSource
  }
  if (action === 'zoom') {
    if (args?.size !== undefined) {
      if (!Object.hasOwn(zoomSizes, args.size)) throw Error('Unknown zoom size')
      setZoom(args.size)
    }
    return preferences.zoom
  }
  if (action === 'chromeExtension') {
    if (args?.action === 'show') {
      shell.showItemInFolder(installExtension(profile, renderer))
      return true
    }
    if (args?.action === 'connect') {
      const current = await backend()
      return copyChromeConnection(current, clipboard, () => {
        if (switching || quitting || current !== server) throw Error('The desktop connection is changing.')
        trusted(e)
      })
    }
    throw Error('Unknown Chrome extension action')
  }
  if (action === 'openDocumentLink') {
    const url = new URL(args.url)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Invalid document link.')
    return shell.openExternal(url.href)
  }
  if (action === 'openEvidenceLink') {
    const {externalEvidenceUrl}=await import('../runtime/toolkit/evidence-url.ts')
    if(!externalEvidenceUrl(args.url) && !(typeof args.url === 'string' && args.url.startsWith('https://') && await rpc('extensionLinkAllowed',{url:args.url})===true)) throw Error('Invalid evidence link.')
    return shell.openExternal(args.url)
  }
  if (action === 'openRepositoryLink') {
    if (typeof args.url !== 'string' || !/^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}(?:\/issues(?:\/[1-9]\d*)?|\/pull\/[1-9]\d*)?\/?$/i.test(args.url)) throw Error('Invalid GitHub link.')
    const target = new URL(args.url)
    if (target.href !== args.url) throw Error('Invalid GitHub link.')
    await shell.openExternal(target.href)
    return true
  }
  if (action === 'workshopReveal') {
    const file = await rpc('workshopPackage',args)
    shell.showItemInFolder(file)
    return true
  }
  if (action === 'toolkitReveal') {
    const file = await rpc('toolkitResolve', args)
    shell.showItemInFolder(file)
    return true
  }
  if (action === 'firstRun' || action === 'firstRunChecklist') return rpc(action, args)
  if (action === 'firstRunAction') {
    if (process.env.WOLFPACK_SERVER_URL) throw Error('Run setup on the Wolfpack host.')
    if (args.action === 'codexLogin') {
      if ((await import('../profile-fence/supervisor.mts')).isLaunchAgentRoot(profile))
        throw Error('Start device sign-in in Terminal on the Wolfpack host using its configured Codex account home.')
      const bundled = path.join(process.resourcesPath, 'wolfpack-node')
      const node = fs.existsSync(bundled) ? bundled : process.env.WOLFPACK_NODE || process.execPath
      await firstRunTerminal([node, path.resolve(__dirname, '../server/codex-device-login.ts'), profile, desktopCodexHome],
        { PATH: discoveryPath(), ...(node === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}) })
      return 'Finish signing in in Terminal, then return here.'
    }
    if (args.action === 'githubInstall') return shell.openExternal('https://cli.github.com/')
    if (args.action === 'githubLogin') {
      await firstRunTerminal(['gh', 'auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https'], { HOME: app.getPath('home'), PATH: discoveryPath() })
      return 'Finish GitHub sign-in in Terminal, then return here.'
    }
    if (args.action === 'ollamaStart') {
      try { await execHost('/usr/bin/open', ['-a', 'Ollama']) }
      catch { await shell.openExternal('https://ollama.com/download') }
      return 'Start Ollama, then return here to check that it is reachable.'
    }
    throw Error('Unknown setup action.')
  }
  if (action === 'pickHomebase' || action === 'pickPackInstructions') {
    const folder = action === 'pickHomebase'
    const picked = await dialog.showOpenDialog(win, {
      title: folder ? 'Choose Pack homebase' : 'Link Pack instructions',
      properties: [folder ? 'openDirectory' : 'openFile'],
      ...(folder ? {} : { filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }] }),
    })
    return picked.canceled ? null : picked.filePaths[0]
  }
  if (action === 'pickExtension') {
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose an extension folder or .tgz',
      buttonLabel: 'Review',
      properties: ['openFile', 'openDirectory'],
      filters: [{ name: 'Extensions', extensions: ['tgz', 'gz'] }],
    })
    return picked.canceled || picked.filePaths.length !== 1 ? null : picked.filePaths[0]
  }
  if (action === 'toolkitPick') {
    const picked = await dialog.showOpenDialog(win, {
      title: 'Allow this Pack to index a source',
      buttonLabel: 'Add to Pack',
      properties: ['openFile', 'openDirectory'],
    })
    if (picked.canceled || picked.filePaths.length !== 1) return null
    return rpc('toolkitMount', { pack: args.pack, path: picked.filePaths[0] })
  }
  if (action === 'toolkitMoveSource') {
    const request = { pack: args.pack, id: args.id }
    const picked = await dialog.showOpenDialog(win, {
      title: 'Find the moved Knowledge source',
      buttonLabel: 'Review move',
      properties: ['openFile', 'openDirectory'],
    })
    if (picked.canceled || picked.filePaths.length !== 1) return null
    const move = await rpc('toolkitPreviewSourceRename', { ...request, path: picked.filePaths[0] })
    const choice = await dialog.showMessageBox(win, {
      type: 'question',
      message: `Move Knowledge source “${move.label}”?`,
      detail: `Current source:\n${move.from}\n\nApproved destination:\n${move.to}\n\nThis keeps the source permissions and re-indexes it. It does not change the Pack homebase.`,
      buttons: ['Cancel', 'Move and re-index'],
      defaultId: 0,
      cancelId: 0,
    })
    if (choice.response !== 1) return null
    return rpc('toolkitConfirmSourceRename', { pack: request.pack, token: move.token })
  }
  if (action === 'toolkitPreviewSourceRename' || action === 'toolkitConfirmSourceRename')
    throw Error('Use Move source in Toolkit.')
  if (action === 'saveAttachment') {
    const file = await rpc('readAttachment', args)
    const ext = path.extname(file.name)
    const choice = await dialog.showSaveDialog(win, {title:'Save attachment',defaultPath:file.name,filters:[{name:'Original format',extensions:[ext.slice(1)]}]})
    return writeExport(choice, ext.toLowerCase(), 'Choose a location outside Wolfpack with the original file extension.',
      async () => Buffer.from(file.bytes, 'base64'))
  }
  if (action === 'exportMemory') return exportMemory(args)
  if (action === 'councilExport') return councilExport(args)
  if (action === 'copyText') {
    if (typeof args?.text !== 'string' || !args.text.length || args.text.length > 64_000)
      throw Error('This text could not be copied.')
    clipboard.writeText(args.text)
    return true
  }
  if (action === 'copyMessage') {
    const text = await rpc('messageText', args)
    const sender = encodeURIComponent(args.sender)
    const literal = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    clipboard.write({ text, html: `<blockquote data-wolfpack-sender="${sender}"><pre>${literal}</pre></blockquote>` })
    return true
  }
  if (!(await commandSurface).runtimeCommands.has(action)) throw Error('Unavailable operation')
  if ((action === 'chiefForwardOptions' || action === 'chiefForwardReply') &&
      (visibleChat?.pack !== args?.pack || visibleChat?.thread !== args?.thread))
    throw Error('Return to the selected reply in Chief’s chat and reopen Send to agent.')
  const visibleChiefMessage = action === 'chiefMessage' && visibleChat?.pack === args?.pack && visibleChat?.thread === args?.thread
  if ((action === 'message' || visibleChiefMessage || action === 'attachFiles' && args?.send === true) &&
      uuid(args?.key) && args.pack === activePack && uuid(args.thread)) {
    recordDesktopRequest(args.key, args.pack, args.thread, args.text, visibleChiefMessage,
      visibleChiefMessage || action === 'message' && visibleChat?.pack === args.pack && visibleChat?.thread === args.thread)
  }
  if (action === 'answerInput' && uuid(args?.id) && visibleChat && args.pack === visibleChat.pack) {
    recordDesktopRequest(args.id, args.pack, visibleChat.thread)
  }
  return rpc(action, args)
})
async function councilExport(a) {
  const pdf = a.format === 'pdf'
  const extension = pdf ? '.pdf' : '.md'
  if (pdf && (typeof a.html !== 'string' || !a.html || a.html.length > 400000))
    throw Error('This report cannot be saved as a PDF.')
  const name = String(a.name ?? '').replace(/[^\w .()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  const choice = await dialog.showSaveDialog(win, {
    title: 'Save Council report',
    defaultPath: (name || 'Council report') + extension,
    filters: [pdf ? { name: 'PDF', extensions: ['pdf'] } : { name: 'Markdown', extensions: ['md'] }],
  })
  return writeExport(choice, extension, 'Choose a ' + (pdf ? 'PDF' : 'Markdown') + ' file outside Wolfpack’s data folder.', async () => {
    const text = await rpc('councilReportText', { pack: a.pack, id: a.id })
    return pdf ? councilPdf(a.html) : text
  })
}
async function councilPdf(html) {
  const page = new BrowserWindow({
    show: false,
    width: 816,
    height: 1056,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  page.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    await page.loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent(
          '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
            '<style>body{font:11pt/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;color:#141414;margin:0}' +
            'h1{font-size:19pt;line-height:1.2;margin:0 0 8pt}h2{font-size:12.5pt;margin:14pt 0 4pt}h3{font-size:11pt;margin:10pt 0 3pt}' +
            'p,ul,ol{margin:0 0 6pt}ul,ol{padding-left:16pt}li{margin:0 0 2pt}em{color:#555}' +
            'table{border-collapse:collapse;width:100%;margin:0 0 8pt}th,td{border:1px solid #ccc;padding:3pt 5pt;text-align:left;vertical-align:top}' +
            'code{font:9.5pt ui-monospace,Menlo,monospace}a{color:inherit}h2,h3{break-after:avoid}</style>' +
            html,
        ),
    )
    return await page.webContents.printToPDF({
      pageSize: 'Letter',
      printBackground: false,
      margins: { top: 0.7, bottom: 0.7, left: 0.8, right: 0.8 },
    })
  } finally {
    page.destroy()
  }
}
async function exportMemory(a) {
  const choice = await dialog.showSaveDialog(win, {
    title: a.working === true ? 'Export working note' : 'Export private note',
    defaultPath: a.working === true ? 'Working note.md' : 'Private note.md',
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })
  return writeExport(choice, '.md', 'Choose a Markdown file outside Wolfpack’s data folder.', async () => {
    const version = await rpc('readMemory', { pack: a.pack, id: a.id, version: a.version, working: a.working === true })
    if (version.stale) throw Error('A source changed. Review and save the current working note before exporting.')
    return version.text
  })
}
async function writeExport(choice, extension, refusal, content) {
  if (choice.canceled || !choice.filePath) return false
  const exports = await import('../runtime/exports.ts')
  return exports.writeExport(choice.filePath, { extension, dataFolder: profile, refusal, content })
}
handle('wolfpack:env', async (e, action, a) => {
  trusted(e)
  const connected = await backend()
  let files = selectedEnvFiles.get(connected)
  if (!files) selectedEnvFiles.set(connected, files = new Map())
  const send = body => connected.envKeys(body)
  const { pack, id, ids, candidate } = a
  const request = { pack, id }
  const selection = pack + '/' + id
  if (action === 'choose') {
    await send({ ...request, action: 'validate' })
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose a project .env file',
      properties: ['openFile', 'showHiddenFiles'],
    })
    if (picked.canceled) return null
    if (await backend() !== connected) throw Error('The desktop connection changed. Choose the file again.')
    const file = picked.filePaths[0]
    const result = await send({ ...request, action: 'import', values: readProviderEnvFile(file) })
    files.set(selection, file)
    return result
  }
  if (!['scan', 'check', 'save'].includes(action)) throw Error('Unavailable operation')
  const file = action === 'scan' ? undefined : files.get(selection)
  const result = await send({
    ...request, action, ids, candidate, values: file && readProviderEnvFile(file),
  })
  if (action === 'scan' || action === 'save') files.delete(selection)
  return result
})
const serverRequest = async (route, body) => {
  requireControl()
  return (await backend()).request(route, body)
}
handle('wolfpack:verify-key', (e, a, value) => {
  trusted(e)
  return serverRequest('/v1/secrets/verify', { pack: a.pack, id: a.id, value })
})
handle('wolfpack:check-saved-key', (e, a) => {
  trusted(e)
  return serverRequest('/v1/secrets/check', { pack: a.pack, id: a.id })
})
handle('wolfpack:secret', (e, a, value) => {
  trusted(e)
  return serverRequest('/v1/secrets', { pack: a.pack, id: a.id, value })
})
function setZoom(size) {
  preferences.zoom = size
  if (win) applyZoom(win, size)
}
function window() {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 420,
    minHeight: 440,
    title: developmentRenderer ? 'Wolfpack Dev' : 'Wolfpack',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 15 },
    show: process.env.WOLFPACK_TEST_WINDOW !== 'hidden',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1b' : '#fcfcfb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      devTools: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('did-start-navigation', e=>{if(e.isMainFrame){visibleChat=null;useChrome.clear();useWindowPilot.clear();closeAppFrames()}})
  win.webContents.on('render-process-gone', closeAppFrames)
  applyZoom(win, preferences.zoom)
  // Chromium keeps zoom per page address, so set it again once the page commits.
  win.webContents.on('did-navigate', () => applyZoom(win, preferences.zoom))
  win.webContents.on('will-frame-navigate', e => {
    if (e.isMainFrame) return
    const target = resolveAppFrame(e.url)
    if (!target || target.resource || e.frame?.parent !== win.webContents.mainFrame ||
        (e.initiator && e.initiator !== win.webContents.mainFrame)) e.preventDefault()
  })
  win.on('closed', () => {
    point.stop()
    vaults.close()
    useChrome.clear()
    useWindowPilot.clear()
    visibleChat = null
    closeAppFrames()
    win = null
  })
  win.loadFile(entry)
}
if (developmentRenderer) process.on('SIGUSR2', () => win?.webContents.reload())
app.whenReady().then(() => {
  // Publish native controls before the first window renders, without forcing the
  // full Chromium AX tree or changing macOS consent / client-detected AX modes.
  if (process.platform === 'darwin') {
    app.setAccessibilitySupportFeatures(['nativeAPIs', 'webContents', 'extendedProperties'])
  }
  if (deliverNotices) restoredNotices = notices.restore().catch(error => console.warn('Notification history unavailable:', error.message))
  protocol.handle('wolfpack-app',serveAppFrame)
  nativeTheme.themeSource = preferences.theme
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  selection = managed ? null : pairing.load()
  void startSelected()
  try { updateExtension(profile, renderer) } catch (error) { console.error('Could not update the Chrome extension:', error) }
  Menu.setApplicationMenu(zoomMenu(Menu.getApplicationMenu(), { Menu, MenuItem }, next => setZoom(next(preferences.zoom))))
  window()
  if (process.env.WOLFPACK_TEST_WINDOW !== 'hidden' && !require('./tray.cjs').serverMenuInstalled())
    tray = require('./tray.cjs').wolfpackTray({
      title: developmentRenderer ? 'Wolfpack Dev' : 'Wolfpack',
      profile,
      local: () => !selection,
      connected: () => !!server?.connected,
      point: process.platform === 'darwin' ? () => { if (activePack) void point.pick({ pack: activePack }, 'point').catch(() => {}); else showDesktop() } : undefined,
      show: () => {
        if (!win) window()
        win.show()
        win.focus()
        app.focus({ steal: true })
      },
    })
  if (process.platform === 'darwin' && process.env.WOLFPACK_TEST_WINDOW !== 'hidden') {
    const startPoint = (mode) => {
      if (activePack) void point.pick({ pack: activePack }, mode).catch(() => {})
      else showDesktop()
    }
    const shortcut = 'CommandOrControl+Alt+Space'
    const registered = globalShortcut.register(shortcut, () => startPoint('point'))
    const menu = Menu.getApplicationMenu() ?? new Menu()
    menu.append(new MenuItem({ label: 'Computer', submenu: [
      { label: 'Point & Chat', accelerator: registered ? shortcut : undefined, registerAccelerator: false, click: () => startPoint('point') },
      { label: 'Select Screen Region…', click: () => startPoint('region') },
      { type: 'separator' },
      { label: 'Screen Recording Settings…', click: () => void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture') },
      { label: 'Computer Access…', click: () => { showDesktop(); void desktopAccess().catch(() => {}) } },
    ] }))
    Menu.setApplicationMenu(menu)
  }
  app.on('activate', () => {
    if (!win) window()
  })
})
app.on('second-instance', () => {
  if (!quitting) void app.whenReady().then(() => { if (!quitting) showDesktop() })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
let stopped = false
app.on('before-quit', (event) => {
  if (stopped) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  sessionLifetime.abort()
  point.stop()
  globalShortcut.unregisterAll()
  vaults.close()
  useWindowPilot.clear()
  Promise.allSettled([useXBrowser.close(), server?.stop()]).then(() => {
    // Let Electron finish cancelling the first quit before starting the next one.
    setImmediate(() => {
      stopped = true
      app.quit()
    })
  })
})
