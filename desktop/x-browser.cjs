const { createHash, randomUUID } = require('node:crypto')
const { mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { attachXTab } = require('./playwright-tab.cjs')

const origin = 'https://x.com'
const handlePattern = /^[a-zA-Z0-9_]{1,15}$/
const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const refPattern = /^[a-f0-9]{64}$/
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const controls = 'a[href],button,[role="button"],[role="tab"],[role="menuitem"],[role="option"],[contenteditable="true"],textarea,input[type="text"],input[type="search"],input:not([type])'
const safeButtons = /^(new message|quote|messages|chat|search|for you|following|top|latest|people|media|lists|back|close|cancel|conversation info|more|show more|show replies|bookmarks|next|previous)$/i
const submitLabels = /^(?:send(?: message)?|post|reply)$/i
const privateLabel = /(?:^(?:unencrypted|encrypted)?\s*message$|start a new message|write a message|type a message)/i
const blocked = /^\/(?:i\/(?:jf|flow|verified-choose|premium_sign_up|oauth2|api|payments)|account|settings|login|logout|signup|oauth|payments|billing|premium|account_access)(?:\/|$)/i
const conversationPath = /^\/i\/chat\/[a-zA-Z0-9_-]{1,160}\/?$/
const loginPath = '/i/flow/login'
const onboardingLogin = '/i/jf/onboarding/web'
const pinPrompt = /^enter (?:your |the |existing )?(?:4-digit )?(?:(?:X )?Chat )?(?:passcode|PIN)[.!]?$/i

const stop = (outcome, message) => ({ outcome, message })
const normalize = text => text.replace(/\s+/g, ' ').trim()
const exactDraft = text => text.replace(/\r\n/g, '\n').replace(/\n$/, '')

function xUrl(value) {
  try {
    const url = new URL(value, origin)
    if (url.origin === origin && !url.username && !url.password && !blocked.test(url.pathname)) return url
  } catch {}
  return null
}

function exactPage(page, pathname) {
  try {
    const url = new URL(page.url())
    return url.origin===origin && url.pathname===pathname && !url.username && !url.password
  } catch { return false }
}

function exactLoginPage(page) {
  if (exactPage(page,loginPath)) return true
  if (!exactPage(page,onboardingLogin)) return false
  const modes = new URL(page.url()).searchParams.getAll('mode')
  return modes.length===1 && modes[0]==='login'
}

const identifierLabel = /^(email or username|phone, email, or username)$/i
async function loginIdentifier(page) {
  const named = await oneVisible(page.locator('input[autocomplete="username"]')
    .or(page.getByRole('textbox',{name:identifierLabel})).or(page.getByPlaceholder(identifierLabel)))
  if (named || !exactPage(page,onboardingLogin) || !await oneVisible(page.getByText(identifierLabel))) return named
  return oneVisible(page.locator('input[type="text"],input[type="email"],input:not([type])'))
}
async function loginButton(page, name) {
  return await oneVisible(page.getByRole('button',{name})) ?? await oneVisible(page.getByText(name))
}
const passwordFields = 'input[type="password"],input[autocomplete="one-time-code"]'

async function visibleControls(locator) {
  const visible = []
  for (const control of await locator.all()) if (await control.isVisible()) visible.push(control)
  return visible
}

async function oneVisible(locator) {
  const matches = await visibleControls(locator)
  return matches.length===1 ? matches[0] : null
}

async function chatPinPrompt(page) {
  return exactPage(page,'/i/chat') && !!await oneVisible(page.getByText(pinPrompt,{exact:true}))
}

const chatSearch = page => page.getByRole('textbox',{name:'Search',exact:true})
  .or(page.getByRole('searchbox',{name:'Search',exact:true})).or(page.getByPlaceholder('Search',{exact:true}))

async function launchProfile(dir) {
  const { chromium } = require('playwright-core')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return chromium.launchPersistentContext(dir, {
    channel: 'chrome', headless: false, chromiumSandbox: true, acceptDownloads: false,
    permissions: [], viewport: null,
  })
}

async function describe(node, includeEmpty = false) {
  return node.evaluate((element, keepEmpty) => {
    if (!element.isConnected) return null
    const box = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    if (!box.width || !box.height || box.bottom <= 0 || box.right <= 0 ||
        box.top >= innerHeight || box.left >= innerWidth ||
        style.visibility === 'hidden' || style.display === 'none' ||
        element.closest('[aria-hidden="true"],[inert]')) return null
    if (element.matches('input[type="password"],input[autocomplete*="password"],input[autocomplete="one-time-code"]')) return null
    const testId = element.getAttribute('data-testid') ??
      (element.isContentEditable && element.closest('[data-testid="tweetTextarea_0"]') ? 'tweetTextarea_0' : '')
    const editor = element.matches('textarea,input,[contenteditable="true"]')
    const name = element.getAttribute('aria-label') || element.getAttribute('placeholder') ||
      element.getAttribute('data-placeholder') || element.querySelector('[data-placeholder]')?.getAttribute('data-placeholder') ||
      element.getAttribute('title') || (editor ? '' : element.innerText || element.querySelector('img')?.alt || '')
    if (!keepEmpty && !name.trim() && !editor && !testId) return null
    const anchor = element instanceof HTMLAnchorElement ? element : null
    const container = 'article,[role="article"],[role="option"]'
    const card = element.closest(container)
    const permalink = card && [...card.querySelectorAll('a[href]')].find(link =>
      link.closest(container) === card && link.origin === location.origin && /^\/[a-zA-Z0-9_]{1,15}\/status\/\d+$/.test(link.pathname))
    return {
      role: editor ? 'textbox' : anchor ? 'link' : element.getAttribute('role') || 'button',
      label: name.trim().replace(/\s+/g,' ').slice(0, 330),
      testId: testId.slice(0, 100),
      href: anchor?.href || '',
      context: permalink?.pathname || '',
      editor,
      disabled: element.getAttribute('aria-disabled') === 'true' || 'disabled' in element && element.disabled,
    }
  }, includeEmpty, { timeout: 1800 }).catch(() => null)
}

function composer(info, pathname) {
  if (info.testId === 'tweetTextarea_0' && info.editor) return 'post'
  if (pathname.startsWith('/i/chat/') && info.editor && privateLabel.test(info.label)) return 'dm'
  return null
}

async function accountOnPage(page, account) {
  if (!xUrl(page.url())) return false
  const profiles = await page.getByRole('link',{name:'Profile',exact:true}).evaluateAll(nodes =>
    nodes.filter(n => n.getBoundingClientRect().width > 0).map(n => n.href))
  return profiles.length === 1 && xUrl(profiles[0])?.pathname.toLowerCase() === '/' + account &&
    await page.getByRole('button',{name:'Account menu',exact:true}).first().isVisible()
}

async function recipientOnPage(page, target) {
  const names = await page.locator('a[href]').evaluateAll(nodes => nodes.flatMap(node => {
    if (!node.getBoundingClientRect().width || node.closest('[aria-label="Conversations"],[aria-label="Messages"],nav')) return []
    const label = node.getAttribute('aria-label') || node.querySelector('img')?.alt || ''
    const heading = node.closest('header,[role="heading"],[data-testid*="onversationHeader"],[data-testid*="hatHeader"]')
    return /^Avatar\s/i.test(label) || heading ? [node.href] : []
  }))
  const handles = new Set(names.map(url => xUrl(url)?.pathname.toLowerCase())
    .filter(path => path && handlePattern.test(path.slice(1))))
  return handles.size === 1 && handles.has('/' + target.toLowerCase())
}

async function waitForX(read, signal, ms = 7500) {
  const deadline = Date.now() + ms
  for (;;) {
    signal.throwIfAborted()
    let result
    try { result = await read() }
    catch (error) {
      if (!/Execution context was destroyed|Cannot find context with specified id|frame was detached/i.test(error?.message ?? '')) throw error
    }
    if (result || Date.now() >= deadline) return result
    await delay(150, undefined, {signal})
  }
}

async function exactConversationLink(page, target) {
  const links = await page.locator('a[href]').evaluateAll((nodes, handle) => nodes.flatMap(node => {
    const box = node.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0 || box.bottom <= 0 || box.right <= 0 ||
        box.top >= innerHeight || box.left >= innerWidth || node.closest('nav,[aria-hidden="true"],[inert]') ||
        getComputedStyle(node).visibility !== 'visible') return []
    const text = [node.getAttribute('aria-label'), node.innerText].filter(Boolean).join(' ')
    return (text.match(/@[a-zA-Z0-9_]+/g) ?? []).some(word => word.toLowerCase() === handle) ? [node.href] : []
  }), target)
  const exact = new Set(links.map(xUrl).filter(url => url && conversationPath.test(url.pathname))
    .map(url => url.pathname.replace(/\/$/, '')))
  return exact.size === 1 ? [...exact][0] : null
}

function destinationFor(url, account, target, type) {
  if (type === 'dm' && url.pathname.startsWith('/i/chat/') && handlePattern.test(target.slice(1)) && target.startsWith('@'))
    return { type, target: target.toLowerCase(), label: 'DM from @' + account + ' to ' + target }
  if (type === 'post' && target === 'post' && ['/home','/compose/post'].includes(url.pathname))
    return { type:'post', target, label: 'Public post from @' + account }
  if (type === 'post' && /^\/[a-zA-Z0-9_]{1,15}\/status\/\d+$/.test(target) && url.pathname === target)
    return { type:'reply', target, label: 'Reply from @' + account + ' to ' + origin + target }
  return null
}

async function textOf(box) {
  return box.evaluate(node => typeof node.value === 'string' ? node.value : node.innerText).catch(() => null)
}

async function messageCount(page, destination, text, account) {
  const locator = destination.type === 'dm'
    ? page.locator('[aria-label="Messages"],[role="log"]')
    : page.locator('article')
  return locator.evaluateAll((nodes, [expected, dm, author]) => {
    const normalizeText = s => s.replace(/\s+/g,' ').trim()
    if (dm) return nodes.flatMap(node => [...node.querySelectorAll('div,span,p')]).filter(node =>
      normalizeText(node.innerText || '') === expected &&
      ![...node.children].some(child => normalizeText(child.innerText || '') === expected)).length
    return nodes.filter(node =>
      [...node.querySelectorAll('a[href]')].some(link => link.pathname.toLowerCase() === '/' + author) &&
      [...node.querySelectorAll('[data-testid="tweetText"]')].some(body => normalizeText(body.innerText || '') === expected)).length
  }, [normalize(text), destination.type === 'dm', account]).catch(() => 0)
}

function xBrowser({ profile, launch = launchProfile, attach = attachXTab, windowFor, confirm, remember, remembered, reviewPublication, reserve }) {
  const sessions = new Map()
  let activeAction = null
  const keyFor = args => args.browser === 'existing'
    ? digest([args.pack,args.thread,args.account,'existing'])
    : digest([args.pack,args.thread,args.account])
  const scopeFor = args => digest([keyFor(args), args.run])
  const scoped = args => [...sessions.values()].filter(session=>session.pack===args.pack && session.thread===args.thread && !session.page.isClosed())
  const heldByOwner = args => scoped(args).some(session=>session.ownerControl)
  const live = (args, signal, window) => !signal.aborted && !heldByOwner(args) && windowFor(args) === window

  async function ensure(args, signal, window) {
    const key = keyFor(args)
    const permission = { ...args, app:'x-browser:' + args.account + (args.browser==='existing' ? ':existing' : '') }
    let session = sessions.get(key)
    if (!session?.temporary && !remembered(permission)) {
      const accepted = await confirm(window, {
        message:'Open a browser for this X account?',
        detail:(args.delegation
          ? args.delegation.sender + ' assigned ' + args.delegation.recipient + ' to use X as @'
          : args.browser === 'existing'
            ? 'Chrome will let you select the X tab to share with this chat for @'
            : 'This personal chat can use the dedicated Chrome profile for @') + args.account +
          '. Wolfpack verifies the destination before sending DMs. Public posts and account changes require review.',
        action:'Open for this request', rememberAction:args.delegation ? 'Allow these handoffs' : 'Allow this chat', signal,
      })
      if (!accepted || !live(args, signal, window)) return null
      if (accepted === 'remember') remember(permission)
      else if (session) session.temporary = args.run
      if (!session) session = { temporary: accepted === 'remember' ? undefined : args.run }
    }
    if (session?.temporary && session.temporary !== args.run && !remembered(permission)) {
      session.temporary = undefined
      return ensure(args, signal, window)
    }
    if (!session?.context) {
      const existing = args.browser === 'existing'
      const connection = existing ? await attach(signal) : null
      const context = connection?.context ?? await launch(join(profile,'x-browser',key))
      const close = connection?.close ?? (() => context.close())
      if (!live(args,signal,window)) { await close(); return null }
      const page = connection?.page ?? context.pages()[0] ?? await context.newPage()
      page.setDefaultTimeout(4500)
      page.setDefaultNavigationTimeout(12000)
      session = { ...session, id:randomUUID(), pack:args.pack, thread:args.thread, account:args.account,
        existing, context, page, close, refs:new Map() }
      sessions.set(key,session)
      const forget = () => {
        if (sessions.get(key) === session) sessions.delete(key)
        void clearObservation(session)
      }
      context.once('close',forget)
      if (existing) page.once('close',() => { forget(); void Promise.resolve(close()).catch(() => {}) })
      else await page.goto(origin + '/home', {waitUntil:'domcontentloaded'}).catch(() => {})
    }
    return session
  }

  async function check(session,args) {
    const url = xUrl(session.page.url())
    if (!url || !await accountOnPage(session.page,args.account))
      return args.browser === 'existing'
        ? stop('setup_required','Share the existing X tab signed in as @' + args.account + '. If the selected tab shows a sign-in or different account, disconnect that tab in the Playwright extension and try again.')
        : stop('setup_required','The dedicated profile did not verify @' + args.account + '. Use sign_in with browser=dedicated and the saved X password.')
    if (await chatPinPrompt(session.page))
      return stop('setup_required','X Chat is locked. Use unlock_chat in the dedicated browser with the saved PIN.')
    return url
  }

  async function clearObservation(session) {
    const previous = session.refs
    session.refs = new Map()
    await Promise.allSettled([...previous.values()].map(({node}) => node.dispose()))
  }

  async function observe(session,args,url) {
    await clearObservation(session)
    const candidates = session.page.locator(controls)
    const visible = await candidates.evaluateAll(nodes => nodes.flatMap((e,i) => {
      const b=e.getBoundingClientRect()
      return b.width && b.height && b.bottom > 0 && b.right > 0 && b.top < innerHeight && b.left < innerWidth ? [i] : []
    })).catch(() => [])
    const ordered = visible.slice(0,75)
    const observation = randomUUID()
    const targets = await Promise.all(ordered.map(async (index) => {
      const node = await candidates.nth(index).elementHandle({timeout:1800}).catch(() => null)
      if (!node) return null
      const info = await describe(node,true)
      const type = info && composer(info,url.pathname)
      const label = info?.label || (type === 'post' ? 'Post composer' : type === 'dm' ? 'Message composer' : '')
      if (!info || info.disabled || !label || info.href && !xUrl(info.href)) {
        await node.dispose().catch(() => {})
        return null
      }
      const ref = digest([observation,index,info])
      session.refs.set(ref,{node,info,type})
      return {role:info.role,label: info.context ? label+' · '+info.context : label,ref,...(type ? {composer:true} : {})}
    }))
    const items = targets.filter(Boolean)
    session.scope = scopeFor(args)
    session.url = url.href
    session.expires = Date.now()+120000
    const visibleText = await session.page.locator('main h1,main h2,main [role="heading"],main [data-testid="tweetText"],main [role="log"],main [aria-label="Messages"]').evaluateAll(nodes =>
      nodes.filter(node => {
        const rect = node.getBoundingClientRect()
        return rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight
      }).slice(0,30).map(node => node.innerText?.trim().slice(0,390)).filter(Boolean)).catch(() => [])
    for (const label of visibleText) items.push({role:'text',label})
    return { outcome:'ok', snapshot:{window:('X · @'+args.account+' · '+url.pathname).slice(0,190),elements:items,truncated:visible.length>ordered.length} }
  }

  async function select(session,args,url) {
    if (session.scope !== scopeFor(args) || session.url !== url.href || Date.now() >= session.expires) return null
    const prior = session.refs.get(args.ref)
    if (!prior) return null
    const current = await describe(prior.node,true)
    if (!current || digest(current) !== digest(prior.info)) return null
    return prior
  }

  async function snapshotAfter(session,args, extra) {
    const url = await check(session,args)
    return url instanceof URL ? { ...await observe(session,args,url), ...extra } : {outcome:'ok',...extra}
  }

  async function credentialAction(session,args,signal,window,takeCredential) {
    if (session.existing || args.delegation || !takeCredential)
      return stop('setup_required','Use saved X credentials in the dedicated browser from the local personal chat.')
    const {page} = session
    await clearObservation(session)
    const signingIn = args.action==='sign_in'
    const account = '@'+args.account
    const sessionReady = () => live(args,signal,window)
    const accountVerified = () => accountOnPage(page,args.account)
    let fields, submit, stillReady
    if (signingIn) {
      if (await accountVerified()) return snapshotAfter(session,args,{})
      if (xUrl(page.url()) && await page.getByRole('button',{name:'Account menu',exact:true}).first().isVisible())
        return stop('denied','The dedicated profile is signed into a different X account.')
      if (!exactLoginPage(page) || !await loginIdentifier(page))
        await page.goto(origin+loginPath,{waitUntil:'domcontentloaded'}).catch(error=>{
          if (!/net::ERR_ABORTED/i.test(error?.message ?? '')) throw error
        })
      const loginReady = () => sessionReady() && exactLoginPage(page)
      const username = await waitForX(async () => loginReady() && await loginIdentifier(page),signal)
      if (!loginReady()) return stop('setup_required','X did not stay on an approved sign-in route in the dedicated browser.')
      if (!username) return stop('setup_required','X did not expose a unique username field. Use observe_login to inspect the initial sign-in view when available.')
      const next = await loginButton(page,/^(next|continue)$/i)
      if (!next) return stop('setup_required','X did not expose a unique Continue control next to the username field.')
      if (exactPage(page,onboardingLogin)) {
        await username.fill('')
        await username.pressSequentially(args.loginEmail ?? account)
      } else await username.fill(args.loginEmail ?? args.account)
      if (!loginReady()) return stop('stale','The X sign-in page changed before continuing.')
      await next.click()
      const password = await waitForX(async () => loginReady() && await oneVisible(page.locator('input[type="password"]')),signal)
      submit = password ? await loginButton(page,/^(log in|sign in|continue)$/i) : null
      if (!password && loginReady() && await loginIdentifier(page))
        return stop('setup_required',args.loginEmail
          ? 'X stayed on the identifier step after submitting the linked email. The password was not used.'
          : 'X stayed on the username step after submitting '+account+'. For an email login, use sign_in with the owner’s linked loginEmail.')
      if (!password || !submit || !loginReady())
        return stop('setup_required','X asked for a different sign-in step before the password. Inspect the dedicated browser for an account challenge.')
      fields = [password]
      stillReady = loginReady
    } else {
      if (!await accountVerified()) return stop('setup_required','Sign in as '+account+' before unlocking X Chat.')
      if (!exactPage(page,'/i/chat')) await page.goto(origin+'/i/chat',{waitUntil:'domcontentloaded'})
      const challenge = () => chatPinPrompt(page)
      const pinReady = async () => sessionReady() && await accountVerified() && await challenge()
      const needsPin = await waitForX(async () => await pinReady() ||
        exactPage(page,'/i/chat') && await oneVisible(chatSearch(page)) && 'ready',signal)
      if (needsPin==='ready') return snapshotAfter(session,args,{})
      if (!needsPin) return stop('setup_required','X did not show a recognized Chat unlock screen.')
      fields = await visibleControls(page.locator('input[inputmode="numeric"],input[autocomplete="one-time-code"],input[type="password"],input[aria-label*="passcode" i],input[aria-label*="pin" i]'))
      if (fields.length!==1 && (fields.length!==4 ||
          !(await Promise.all(fields.map(field=>field.getAttribute('maxlength')))).every(value=>value==='1')))
        return stop('setup_required','X Chat’s passcode field could not be verified.')
      submit = await oneVisible(page.getByRole('button',{name:/^(unlock|continue|submit|verify)$/i}))
      stillReady = pinReady
    }
    const frozen = await Promise.all(fields.map(field=>field.elementHandle({timeout:1500})))
    const submitHandle = submit ? await submit.elementHandle({timeout:1500}) : undefined
    try {
      const approved = await confirm(window,{
        message: signingIn ? 'Use the saved X password?' : 'Use the saved X Chat PIN?',
        detail: account+' · x.com · This dedicated browser, for this request.'+
          (args.loginEmail ? '\nSign in using the linked email '+args.loginEmail+'.' : ''),
        action: signingIn ? 'Sign in once' : 'Unlock once',signal,
      })
      if (approved!==true) return stop('cancelled','The owner cancelled saved credential use.')
      if (!await stillReady() || !(await Promise.all(frozen.map(field=>field.isVisible()))).every(Boolean))
        return stop('stale','The approved X credential destination changed.')
      const value = await takeCredential()
      if (signingIn ? value.length>1024 || /[\0\r\n]/.test(value) : !/^\d{4}$/.test(value))
        return stop('setup_required','The saved credential does not match the selected X step.')
      if (!await stillReady()) return stop('stale','The approved X credential destination changed.')
      const receipt = digest(['vault-use',args.pack,args.thread,args.origin,args.account,args.action])
      if (!reserve(receipt)) return stop('conflict','This request already attempted that X sign-in step. Inspect the dedicated browser before retrying.')
      for (let index=0;index<frozen.length;index++) {
        if (!await stillReady()) return stop('stale','The approved X credential destination changed.')
        await frozen[index].fill(frozen.length===1 ? value : value[index])
      }
      if (submitHandle && await stillReady() && await submitHandle.isVisible() && await submitHandle.isEnabled())
        await submitHandle.click()
      else if (!signingIn && frozen.length===1 && await stillReady()) await frozen[0].press('Enter')
      const verified = await waitForX(async () => sessionReady() && await accountVerified() &&
        (signingIn || exactPage(page,'/i/chat') && !await chatPinPrompt(page) && await oneVisible(chatSearch(page))),signal,9000)
      if (!verified) return stop('setup_required',signingIn
        ? 'X did not confirm the expected account after password submission. Inspect the dedicated browser for an additional challenge.'
        : 'X Chat did not confirm the unlock. Inspect the dedicated browser before retrying.')
      return snapshotAfter(session,args,{})
    } finally { await Promise.allSettled([...frozen,submitHandle].filter(Boolean).map(node=>node.dispose())) }
  }

  async function observeLogin(session,args,signal,window) {
    const {page} = session
    const safe = async () => live(args,signal,window) && exactLoginPage(page) &&
      (!!await loginIdentifier(page) || !!await oneVisible(page.getByText(/^(see what['’]s happening|sign in to x|log in to x)$/i))) &&
      !(await visibleControls(page.locator(passwordFields))).length
    if (!await waitForX(safe,signal)) return stop('setup_required','The dedicated X browser is outside the initial sign-in view.')
    const location = page.url()
    const approved = await confirm(window,{
      message:'Share the X sign-in view?',detail:'@'+args.account+' · x.com · Form fields are covered.',
      action:'Share sign-in view',signal,
    })
    if (approved!==true) return stop('cancelled','The owner cancelled the sign-in view.')
    if (location!==page.url() || !await safe()) return stop('stale','The sign-in view changed before capture.')
    const pixels = await page.screenshot({type:'jpeg',quality:45,scale:'css',timeout:4500,
      mask:[page.locator('input,textarea,[contenteditable],iframe,canvas,[aria-label*="QR" i]')]})
    if (pixels.length>1_500_000 || location!==page.url() || !await safe())
      return stop('stale','The sign-in view changed during capture.')
    return {outcome:'ok',image:pixels.toString('base64')}
  }

  async function openConversation(session,args,signal,window,url) {
    const {page} = session
    const handle = args.target.toLowerCase()
    const currentConversation = async () => {
      if (!live(args,signal,window)) return null
      const current = await check(session,args)
      return current instanceof URL && conversationPath.test(current.pathname) &&
        await recipientOnPage(page,handle.slice(1)) ? current : null
    }
    if (await currentConversation()) return snapshotAfter(session,args,{})
    if (url.pathname !== '/i/chat') await page.goto(origin+'/i/chat',{waitUntil:'domcontentloaded'})
    if (await chatPinPrompt(page)) return stop('setup_required','X Chat is locked. Use unlock_chat in the dedicated browser with the saved PIN.')
    const search = chatSearch(page)
    const ready = await waitForX(async () => live(args,signal,window) &&
      xUrl(page.url())?.pathname === '/i/chat' && await accountOnPage(page,args.account) &&
      await search.count() === 1 && await search.isVisible(),signal)
    if (!ready) return await chatPinPrompt(page)
      ? stop('setup_required','X Chat is locked. Use unlock_chat in the dedicated browser with the saved PIN.')
      : stop('setup_required','X Chat did not show an available search field for @'+args.account+'.')
    await search.fill(args.target,{timeout:3500})
    if (!live(args,signal,window) || xUrl(page.url())?.pathname !== '/i/chat' ||
        !await accountOnPage(page,args.account)) return stop('stale','X Chat or the signed-in account changed during search.')
    await search.press('Enter',{timeout:3500})
    const path = await waitForX(async () => live(args,signal,window) &&
      xUrl(page.url())?.pathname === '/i/chat' && await accountOnPage(page,args.account) &&
      await exactConversationLink(page,handle),signal)
    if (!path) return stop('failed','X Chat did not return one verified conversation link for '+args.target+'.')
    if (!live(args,signal,window) || xUrl(page.url())?.pathname !== '/i/chat' ||
        !await accountOnPage(page,args.account) || await exactConversationLink(page,handle)!==path)
      return stop('stale','The exact X Chat search result changed. Start a fresh search.')
    await page.goto(origin+path,{waitUntil:'domcontentloaded'})
    const confirmed = await waitForX(currentConversation,signal)
    if (!confirmed) return stop('stale','The opened X conversation did not verify '+args.target+'.')
    const result = await observe(session,args,confirmed)
    return result.snapshot.elements.some(element=>element.composer)
      ? result : stop('setup_required','The verified conversation does not show an available message composer.')
  }

  async function handle(args,signal,window,takeCredential) {
    const session = await ensure(args,signal,window)
    if (!session) return stop('cancelled','X access was left unchanged.')
    if (args.action==='sign_in' || args.action==='unlock_chat') return credentialAction(session,args,signal,window,takeCredential)
    if (args.action==='observe_login') return observeLogin(session,args,signal,window)
    const page = session.page
    const url = await check(session,args)
    if (!(url instanceof URL)) return url
    if (args.action === 'observe') {
      const seen = await observe(session,args,url)
      return live(args,signal,window) ? seen : stop('cancelled','The desktop chat stopped sharing X.')
    }
    if (!live(args,signal,window)) return stop('cancelled','The desktop chat stopped sharing X.')
    if (args.action === 'open_dm') return openConversation(session,args,signal,window,url)
    if (args.action === 'navigate') {
      const target = xUrl(args.target)
      if (!target || !args.target.startsWith('/') || args.target.startsWith('//'))
        return stop('denied','Choose a relative path on X.')
      await page.goto(target.href,{waitUntil:'domcontentloaded'})
      const next = await check(session,args)
      return next instanceof URL ? observe(session,args,next) : next
    }
    if (args.action === 'scroll') {
      const viewport = await page.locator('main').first().boundingBox({timeout:1800}).catch(() => null)
      if (viewport) await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2)
      await page.mouse.wheel(0,args.target === 'up' ? -650 : 650)
      return snapshotAfter(session,args,{})
    }
    const selected = await select(session,args,url)
    if (!selected) return stop('stale','Observe X again. The page or control changed.')
    if (args.action === 'press') {
      if (selected.info.editor || selected.info.role !== 'link' &&
          (submitLabels.test(selected.info.label) && selected.info.testId !== 'reply' ||
           /^(?:tweetButton|dmComposerSendButton)/i.test(selected.info.testId)))
        return stop('denied','Use fill or send with the observed X editor.')
      if (selected.info.role !== 'link' && selected.info.testId !== 'reply' && !safeButtons.test(selected.info.label)) {
        const approved = await confirm(window,{ message:'Use this control on X?', detail:'@'+args.account+' · '+selected.info.label+(selected.info.context ? ' · '+selected.info.context : ''),
          action:'Press control',signal })
        if (!approved || !live(args,signal,window)) return stop('cancelled','The X control was left alone.')
      }
      if (!live(args,signal,window) || digest(await describe(selected.node,true)) !== digest(selected.info) ||
          page.url() !== url.href || !await accountOnPage(page,args.account)) return stop('stale','The X control or account changed.')
      await selected.node.click({timeout:4500})
      return snapshotAfter(session,args,{pressed:true})
    }

    if (!selected.info.editor) return stop('denied','Choose an observed X editor.')
    const destination = selected.type && args.target ? destinationFor(url,args.account,args.target,selected.type) : null
    if (args.action === 'send' && (!destination || destination.type === 'dm' && !await recipientOnPage(page,destination.target.slice(1))))
      return stop('denied','The visible composer did not verify that destination.')
    const initial = await textOf(selected.node)
    if (initial === null || initial.trim() && exactDraft(initial) !== args.text)
      return stop('conflict','The X editor already has a different draft.')
    if (args.action === 'send' && destination.type !== 'dm') {
      const approved = await reviewPublication(window,{recipient:destination.label,text:args.text,signal})
      if (!approved || !live(args,signal,window)) return stop('cancelled','The X publication was left alone.')
    }
    if (!await accountOnPage(page,args.account) || digest(await describe(selected.node,true)) !== digest(selected.info) ||
        await textOf(selected.node) !== initial || !live(args,signal,window) || page.url() !== url.href)
      return stop('stale','The X page or draft changed before writing.')
    if (exactDraft(initial) !== args.text) await selected.node.fill(args.text,{timeout:4500})
    const staged = await textOf(selected.node)
    if (staged === null || exactDraft(staged) !== args.text)
      return stop('unknown','X did not return the exact draft. Observe the editor before retrying.')
    if (args.action === 'fill') {
      if (!selected.type && /search/i.test(selected.info.label)) await selected.node.press('Enter',{timeout:4500})
      return snapshotAfter(session,args,{drafted:true})
    }
    return await submit(session,args,signal,window,url,destination,selected.node)
  }

  async function submit(session,args,signal,window,url,destination,field) {
    const page = session.page
    const dm = destination.type === 'dm'
    const selector = dm
      ? 'button[aria-label="Send"],[role="button"][aria-label="Send"],button[aria-label="Send message"],[data-testid="dmComposerSendButton"]'
      : '[data-testid="tweetButton"],[data-testid="tweetButtonInline"]'
    const candidates = await page.locator(selector).elementHandles()
    const visible = []
    try {
      for (const node of candidates) if (await node.isVisible() && await node.isEnabled()) visible.push(node)
      if (visible.length !== 1) return stop('stale','The draft is in X. The matching Send or Post control could not be verified.')
      const prior = await messageCount(page,destination,args.text,args.account)
      const receipt = digest([args.pack,args.thread,args.origin,args.account,destination.target,args.text])
      const recheck = await textOf(field)
      if (recheck === null || exactDraft(recheck) !== args.text || !await accountOnPage(page,args.account) ||
          (dm && !await recipientOnPage(page,destination.target.slice(1))) || !live(args,signal,window) || page.url() !== url.href)
        return stop('stale','The destination or draft changed before sending.')
      if (!reserve(receipt)) return stop('conflict','X already received a send attempt from this request. Check the conversation or timeline.')
      try {
        await visible[0].click({timeout:4500})
      } catch {
        return stop('unknown','X did not confirm the click. Inspect the conversation or timeline before trying again.')
      }
      for (let attempt=0;attempt<14;attempt++) {
        const current = xUrl(page.url())
        if (!current) break
        const seen = await messageCount(page,destination,args.text,args.account)
        const remaining = await textOf(field)
        const cleared = remaining === null || !remaining.trim()
        if (cleared && seen > prior && (!dm || current.pathname===url.pathname))
          return snapshotAfter(session,args,{submitted:true})
        if (!dm && cleared && await page.getByText('Your post was sent',{exact:false}).first().isVisible())
          return snapshotAfter(session,args,{submitted:true})
        await delay(350)
      }
      return stop('unknown','X received the click. Check the conversation or timeline before trying again.')
    } finally { await Promise.all(candidates.map(node => node.dispose())) }
  }

  function valid(args) {
    if (typeof args.account !== 'string' || !handlePattern.test(args.account) ||
        (args.browser !== undefined && !['existing','dedicated'].includes(args.browser))) return false
    const action = args.action
    if (!['observe','observe_login','sign_in','unlock_chat','navigate','open_dm','scroll','press','fill','send'].includes(action)) return false
    if (args.loginEmail!==undefined && (action!=='sign_in' || typeof args.loginEmail!=='string' ||
        args.loginEmail.length>254 || !emailPattern.test(args.loginEmail))) return false
    if (['observe_login','sign_in','unlock_chat'].includes(action) && (args.browser!=='dedicated' || args.delegation)) return false
    const usesRef = ['press','fill','send'].includes(action)
    const usesText = ['fill','send'].includes(action)
    if (usesRef ? !refPattern.test(args.ref || '') : args.ref !== undefined) return false
    if (usesText ? typeof args.text !== 'string' || !args.text.trim() || args.text.length>8000 : args.text!==undefined) return false
    if (action === 'scroll') return args.target === 'up' || args.target === 'down'
    if (action === 'open_dm') return typeof args.target==='string' && args.target.startsWith('@') && handlePattern.test(args.target.slice(1))
    return ['send','navigate'].includes(action) ? typeof args.target === 'string' && args.target.length<=512 : args.target===undefined
  }

  const describeSession = ({id,account,existing,ownerControl}) => ({id,account,existing,ownerControl:!!ownerControl})
  const privateFields = 'input[type="password"],input[autocomplete="one-time-code"],input[aria-label*="passcode" i]'
  async function canPreview(session) {
    return !session.ownerControl && xUrl(session.page.url()) &&
      await accountOnPage(session.page,session.account) &&
      !await chatPinPrompt(session.page) &&
      !await session.page.locator(privateFields).first().isVisible()
  }

  return {
    async use(args,signal,takeCredential) {
      if (!valid(args)) return stop('denied','Supply the expected account and a supported X browser action.')
      const window = windowFor(args)
      if (!window) return stop('setup_required',args.delegation
        ? 'Open Wolfpack on your Mac to approve X browser access for this handoff.'
        : 'Ask from the open personal chat on the Wolfpack Mac.')
      if (heldByOwner(args)) return stop('limited','The owner is controlling this browser. Wait for them to hand it back, then observe again.')
      if (activeAction) return stop('limited','An X browser request is already in progress.')
      const current = Promise.withResolvers()
      activeAction = current.promise
      try {
        return await handle({...args,browser:args.browser ?? 'existing',account:args.account.toLowerCase()},signal,window,takeCredential)
      } catch (error) {
        if (error?.code === 'X_TAB_SETUP') return stop('setup_required',error.message)
        return stop(['send','press','fill','sign_in','unlock_chat'].includes(args.action) ? 'unknown' : 'failed','The X browser did not confirm the action. Observe it before trying again.')
      } finally { activeAction = null; current.resolve() }
    },
    ownerSessions(args) {
      return scoped(args).map(describeSession)
    },
    async ownerFrame(args) {
      const session = scoped(args).find(item=>item.id===args.id)
      if (!session) return null
      const url = session.page.url()
      let frame
      try {
        if (await canPreview(session)) {
          const bytes = await session.page.screenshot({type:'jpeg',quality:45,scale:'css',timeout:1500})
          if (bytes.length <= 1_500_000 && url===session.page.url() && scoped(args).includes(session) && await canPreview(session))
            frame = bytes.toString('base64')
        }
      } catch { /* Navigation and private pages can temporarily pause the preview. */ }
      return {...describeSession(session),frame}
    },
    async ownerControl(args, take) {
      const session = scoped(args).find(item=>item.id===args.id)
      if (!session) return null
      if (session.transfer) return describeSession(session)
      session.transfer = true
      try {
        if (take) session.ownerControl = true
        await activeAction
        if (!scoped(args).includes(session)) return null
        await clearObservation(session)
        if (take) await session.page.bringToFront()
        else session.ownerControl = false
        return describeSession(session)
      } finally {
        session.transfer = false
      }
    },
    async close() {
      const current = [...sessions.values()]
      sessions.clear()
      await Promise.allSettled(current.map(async session => { await clearObservation(session); await session.close() }))
    },
  }
}

module.exports = { xBrowser }
