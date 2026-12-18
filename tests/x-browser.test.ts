import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

const require = createRequire(import.meta.url)
const { xBrowser } = require('../desktop/x-browser.cjs')
const { openProfilePreferences } = require('../desktop/profile-preferences.cjs')

test('X browser reviews public posts and replies and sends private messages without review', { timeout: 45000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(),'wolfpack-x-browser-'))
  const prefs = openProfilePreferences(profile)
  const focusHelper = process.env.WOLFPACK_X_TEST_FOCUS_HELPER
  const frontmost = () => focusHelper ? Number(execFileSync(focusHelper,['front'],{encoding:'utf8'})) : 0
  const priorApp = frontmost()
  const chrome = await chromium.launch({channel:'chrome',chromiumSandbox:true,headless:!focusHelper})
  const cdp = focusHelper ? await chrome.newBrowserCDPSession() : undefined
  const browserPid = cdp ? (await cdp.send('SystemInfo.getProcessInfo')).processInfo.find(process => process.type === 'browser')?.id : undefined
  if (focusHelper) assert(browserPid, 'expected a fixture Chrome process')
  await cdp?.detach()
  const keepForeground = () => {
    if (browserPid) assert.notEqual(frontmost(),browserPid,'X browser action must leave the fixture Chrome window in the background')
  }
  const context = await chrome.newContext()
  let signedIn = true
  const responses: string[] = []
  await context.exposeBinding('recordPublication', (_, action, value) => responses.push(action + ': ' + value))
  await context.route('https://x.com/**', route => {
    const url = new URL(route.request().url())
    const chat = url.pathname.startsWith('/i/chat/')
    const account = signedIn ? 'widgets' : 'different'
    const author = url.pathname.split('/')[1]
    const profileLink = '<nav><a href="/' + account + '">Profile</a><button aria-label="Account menu">Account</button></nav>'
    const content = chat
      ? '<header><a aria-label="Avatar Tagga Unencrypted" href="/taggaOyl">Tagga</a></header><div role="log" aria-label="Messages"></div><textarea aria-label="Unencrypted message"></textarea><button aria-label="Send">Send</button>'
      : '<h1>' + (author === 'somebody' ? 'Post' : 'Home') + '</h1><div contenteditable="true" role="textbox" data-testid="tweetTextarea_0"></div><button data-testid="tweetButton">Post</button><a href="/i/chat/1-2">Tagga chat</a><section id="timeline"></section>'
    return route.fulfill({ contentType:'text/html', body:'<!doctype html>' + profileLink + '<main>' + content + '</main>' + `<script>
      const editor=document.querySelector('textarea,[contenteditable]');
      document.querySelector('button[aria-label="Send"],[data-testid="tweetButton"]').onclick=()=>{
        const value=editor.value ?? editor.innerText;
        const text=document.createElement('p');
        text.textContent=value;
        if(editor.tagName==='TEXTAREA'){
          document.querySelector('[role="log"]').append(text);
          editor.value='';
          recordPublication('dm',value);
        } else {
          const article=document.createElement('article');
          const author=document.createElement('a');
          author.href='/widgets';
          author.textContent='Widgets';
          text.dataset.testid='tweetText';
          article.append(author,text);
          document.querySelector('#timeline').append(article);
          editor.innerText='';
          recordPublication(location.pathname.includes('/status/')?'reply':'post',value);
        }
      };
    </script>` })
  })
  let ownerOpen = true
  let approved = false
  let reviewCount = 0
  let browseApprovals = 0
  const window = {}
  const browser = xBrowser({
    profile, launch: async () => context,
    windowFor: ({thread,delegation}: {thread:string,delegation?:object}) =>
      ownerOpen && (thread==='vox-chat' || delegation) ? window : null,
    confirm: async (_window: object, request: {detail:string,rememberAction?:string}) => {
      browseApprovals++
      if (request.detail.includes('Nova assigned Vox')) {
        assert.equal(request.rememberAction, 'Allow these handoffs')
        return true
      }
      return 'remember'
    },
    remembered: (request: object) => prefs.desktopAccess(request),
    remember: (request: object) => prefs.rememberDesktopAccess(request),
    reviewPublication: async (_window: object, details: {recipient:string,text:string}) => {
      assert.match(details.recipient, /@widgets/)
      assert(details.text)
      reviewCount++
      return approved
    },
    reserve: (receipt: string) => prefs.reserveXSubmission(receipt),
  })
  t.after(async () => {
    await browser.close()
    await chrome.close()
    prefs.close()
    rmSync(profile,{force:true,recursive:true})
  })
  const scope = { pack:'widgets-pack',thread:'vox-chat',run:'run',origin:'owner-request',account:'widgets',browser:'dedicated' }
  const signal = AbortSignal.timeout(35000)
  const use = (action: string, extra: Record<string,unknown> = {}) => browser.use({...scope,action,...extra},signal)
  const sent = async (target: string, ref: string, text: string) => {
    const result = await use('send',{ref,target,text})
    assert.equal(result.outcome,'ok',result.message)
    assert.equal(result.submitted,true)
    keepForeground()
  }
  const editor = (result: any) => {
    assert.equal(result.outcome,'ok',result.message)
    const field = result.snapshot.elements.find((item: any) => item.composer)
    assert(field,'expected a visible composer')
    return field.ref
  }
  assert.equal((await use('observe',{thread:'connector-chat'})).outcome,'setup_required')
  const home = await use('observe')
  const postRef = editor(home)
  if (focusHelper && priorApp && frontmost()===browserPid) {
    execFileSync(focusHelper,['activate',String(priorApp)])
    for (let attempt=0;attempt<30 && frontmost()===browserPid;attempt++) await delay(50)
  }
  keepForeground()
  assert.equal(browseApprovals,1)
  const postButton = home.snapshot.elements.find((item: any) => item.label==='Post')
  assert.equal((await use('press',{ref:postButton.ref})).outcome,'denied')
  assert.equal((await use('send',{ref:postRef,target:'post',text:'Local preview post'})).outcome,'cancelled')
  assert.deepEqual(responses,[])
  approved = true
  await sent('post',postRef,'Local preview post')
  const replyPage = await use('navigate',{target:'/somebody/status/42'})
  await sent('/somebody/status/42',editor(replyPage),'Local preview reply')

  const chat = await use('navigate',{target:'/i/chat/1-2'})
  const dmRef = editor(chat)
  assert.equal((await use('send',{ref:postRef,target:'@taggaOyl',text:'A DM'})).outcome,'stale')
  assert.equal((await use('send',{ref:dmRef,target:'@other',text:'A DM'})).outcome,'denied')
  approved = false
  await sent('@taggaOyl',dmRef,'A DM')
  assert.deepEqual(responses,['post: Local preview post','reply: Local preview reply','dm: A DM'])
  if (focusHelper) t.diagnostic('A separate Mac app stayed in front while Chrome posted, replied, and sent a DM.')
  assert.equal(reviewCount,3)
  assert.equal(browseApprovals,1)

  const after = await use('observe')
  assert.equal((await use('send',{ref:editor(after),target:'@taggaOyl',text:'A DM'})).outcome,'conflict')
  assert.equal((await use('navigate',{target:'/settings/password'})).outcome,'denied')
  const delegated = {
    thread: 'nova-vox-handoff', run:'delegated-run', origin:'owner-phone-request',
    delegation:{ origin:'owner-phone-request', sender:'Nova', recipient:'Vox' },
  }
  const delegatedChat = await use('navigate', { ...delegated, target:'/i/chat/1-2' })
  const postFromHandoff = { ...delegated, ref:editor(delegatedChat), target:'@taggaOyl', text:'Local delegated DM' }
  const delivered = await use('send', postFromHandoff)
  assert.equal(delivered.submitted,true,delivered.message)
  assert.equal(responses.filter(value=>value==='dm: Local delegated DM').length,1)
  assert.equal(browseApprovals,2)
  assert.equal((await use('observe', {...delegated, run:'another-handoff'})).outcome,'ok')
  assert.equal(browseApprovals,3)
  signedIn = false
  await context.pages()[0].reload()
  assert.equal((await use('observe')).outcome,'setup_required')
  ownerOpen = false
  assert.equal((await use('observe')).outcome,'setup_required')
})

test('X Chat opens the exact recipient link without depending on a pointer click', {timeout:30000}, async t=>{
  const chrome=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  const context=await chrome.newContext()
  t.after(()=>chrome.close())
  const profile='<nav><a href="/widgets">Profile</a><button aria-label="Account menu">Account</button></nav>'
  let wrongRecipient=false
  await context.route('https://x.com/**',route=>{
    const path=new URL(route.request().url()).pathname
    const body=path==='/i/chat' ? `<main><input type="search" aria-label="Search">
      <div id="results"></div>
      <script>document.querySelector('input').addEventListener('keydown', event=>{
        if (event.key !== 'Enter') return;
        const results=document.querySelector('#results');
        results.innerHTML='<a href="/i/chat/1-3">Similar @taggaOyl1</a>';
        if (event.target.value.toLowerCase()==='@taggaoyl') results.innerHTML+=
          '<a href="/i/chat/1-2" style="pointer-events:none">Tagga @taggaOyl</a>';
      });</script></main>` : `<main><header><a href="${wrongRecipient ? '/other' : '/taggaOyl'}">Contact</a></header>
        <div role="log" aria-label="Messages"></div><textarea aria-label="Message"></textarea>
        <button aria-label="Send message" onclick="document.querySelector('[role=log]').append(Object.assign(document.createElement('span'),{innerText:document.querySelector('textarea').value}));document.querySelector('textarea').value=''">Send</button></main>`
    return route.fulfill({contentType:'text/html',body:profile+body})
  })
  const page=await context.newPage()
  await page.goto('https://x.com/i/chat')
  const window={}
  const broker=xBrowser({profile:'fixture',windowFor:()=>window,attach:async()=>({page,context,close:async()=>{}}),
    remembered:()=>true,reserve:()=>true,reviewPublication:async()=>assert.fail('Private messages should never open a publication review')})
  t.after(()=>broker.close())
  const scope={pack:'widgets-pack',thread:'vox-chat',run:'run',origin:'owner-request',account:'widgets'}
  const use=(action:string,data:Record<string,unknown>)=>broker.use({...scope,action,...data},AbortSignal.timeout(17000))
  assert.equal((await use('open_dm',{target:'https://example.test/'})).outcome,'denied')
  const opened=await use('open_dm',{target:'@taggaOyl'})
  assert.equal(opened.outcome,'ok',opened.message)
  assert.equal(page.url(),'https://x.com/i/chat/1-2')
  const ref=opened.snapshot.elements.find((item:any)=>item.composer).ref
  assert.equal((await use('send',{target:'@taggaOyl1',ref,text:'Fixture message'})).outcome,'denied')
  const sent=await use('send',{target:'@taggaOyl',ref,text:'Fixture message'})
  assert.equal(sent.submitted,true,sent.message)
  wrongRecipient=true
  await page.goto('https://x.com/i/chat')
  assert.equal((await use('open_dm',{target:'@taggaOyl'})).outcome,'stale')
})

test('the default uses the selected Chrome X page without navigating or closing the owner’s Chrome tabs', {timeout:30000}, async t => {
  const chrome = await chromium.launch({channel:'chrome',chromiumSandbox:true})
  const context = await chrome.newContext()
  t.after(() => chrome.close())
  let xLoads = 0
  await context.route('https://x.com/**',route => {
    xLoads++
    return route.fulfill({ contentType:'text/html', body:
      '<nav><a href="/widgets">Profile</a><button aria-label="Account menu">Account</button></nav>' +
      '<main><h1>Widgets inbox</h1><a href="/i/chat/1-2">Tagga chat</a></main>' })
  })
  await context.route('https://example.test/',route => route.fulfill({body:'Other owner tab'}))
  const selected = await context.newPage()
  const unrelated = await context.newPage()
  await selected.goto('https://x.com/i/chat')
  await unrelated.goto('https://example.test/')
  let attached = 0
  let released = 0
  const window = {}
  const broker = xBrowser({
    profile: 'fixture',
    launch: async () => { throw Error('A separate Chrome profile was not requested') },
    attach: async () => {
      attached++
      return {page:selected,context,close:async () => { released++ }}
    },
    windowFor: ({thread}: {thread:string}) => thread==='vox-chat' ? window : null,
    confirm: async () => { throw Error('This chat already has account permission') },
    remembered: ({app}: {app:string}) => app==='x-browser:widgets:existing',
    remember: () => { throw Error('No new permission expected') },
    reserve: () => true,
  })
  t.after(() => broker.close())
  const scope = { pack:'widgets-pack',thread:'vox-chat',run:'run',origin:'owner-request',account:'widgets' }
  const signal = AbortSignal.timeout(20000)
  const first = await broker.use({...scope,action:'observe'},signal)
  assert.equal(first.outcome,'ok',first.message)
  const [session] = broker.ownerSessions(scope)
  const owner = {...scope,id:session.id}
  assert.equal(await broker.ownerFrame({...owner,thread:'other-chat'}),null)
  const frame = await broker.ownerFrame(owner)
  assert.equal(Buffer.from(frame.frame,'base64').subarray(0,2).toString('hex'),'ffd8')
  assert.equal((await broker.ownerControl(owner,true)).ownerControl,true)
  assert.equal((await broker.use({...scope,action:'observe'},signal)).outcome,'limited')
  assert.equal((await broker.ownerFrame(owner)).frame,undefined)
  await selected.locator('main').evaluate(main=>main.insertAdjacentHTML('beforeend','<input type="password" id="unlock">'))
  assert.equal((await broker.ownerControl(owner,false)).ownerControl,false)
  assert.equal((await broker.ownerFrame(owner)).frame,undefined)
  await selected.locator('#unlock').evaluate(element=>element.remove())
  assert.equal(xLoads,1)
  assert.match(first.snapshot.window,/\/i\/chat$/)
  const link = first.snapshot.elements.find((item:any) => item.label==='Tagga chat')
  assert.equal((await broker.use({...scope,action:'press',ref:link.ref},signal)).outcome,'stale')
  const afterHandBack = await broker.use({...scope,action:'observe'},signal)
  const freshLink = afterHandBack.snapshot.elements.find((item:any) => item.label==='Tagga chat')
  const result = await broker.use({...scope,action:'press',ref:freshLink.ref},signal)
  assert.equal(result.outcome,'ok',result.message)
  assert.equal(attached,1)
  await selected.waitForURL('https://x.com/i/chat/1-2')

  await selected.locator('main').evaluate(main => {
    main.insertAdjacentHTML('beforeend',
      '<article id="first"><a href="/first/status/101">First post</a><button>More</button></article>' +
      '<article id="second"><a href="/second/status/202">Second post</a><button>More</button></article>')
    main.addEventListener('click', event => {
      if (!(event.target instanceof HTMLButtonElement)) return
      main.setAttribute('data-opened',event.target.closest('article')?.id ?? '')
    })
  })
  const menu = (result:any,path:string) =>
    result.snapshot.elements.find((item:any) => item.label==='More · '+path)
  const before = await broker.use({...scope,action:'observe'},signal)
  const firstMenu = menu(before,'/first/status/101')
  assert(firstMenu)
  await selected.locator('#first').evaluate(first => first.parentElement!.append(first))
  const moved = await broker.use({...scope,action:'press',ref:firstMenu.ref},signal)
  assert.equal(moved.pressed,true,moved.message)
  assert.equal(await selected.locator('main').getAttribute('data-opened'),'first')

  const secondMenu = menu(moved,'/second/status/202')
  assert(secondMenu)
  await selected.locator('#second').evaluate(second => second.replaceWith(second.cloneNode(true)))
  assert.equal((await broker.use({...scope,action:'press',ref:secondMenu.ref},signal)).outcome,'stale')
  assert.equal(await selected.locator('main').getAttribute('data-opened'),'first')

  const refreshed = await broker.use({...scope,action:'observe'},signal)
  const reusedMenu = menu(refreshed,'/second/status/202')
  assert(reusedMenu)
  await selected.locator('#second a').evaluate(link => link.setAttribute('href','/third/status/303'))
  assert.equal((await broker.use({...scope,action:'press',ref:reusedMenu.ref},signal)).outcome,'stale')
  const newCard = menu(await broker.use({...scope,action:'observe'},signal),'/third/status/303')
  assert(newCard)
  assert.equal((await broker.use({...scope,action:'press',ref:newCard.ref},signal)).pressed,true)
  assert.equal(await selected.locator('main').getAttribute('data-opened'),'second')

  await broker.close()
  assert.equal(released,1)
  assert.equal(selected.isClosed(),false)
  assert.equal(unrelated.isClosed(),false)
  assert.equal(unrelated.url(),'https://example.test/')
})

test('reviewed saved sign-in and Chat unlock let the agent send to the verified X recipient', {timeout:30000}, async t=>{
  const profile=mkdtempSync(join(tmpdir(),'wolfpack-x-sign-in-'))
  const chrome=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true})
  const context=await chrome.newContext()
  await context.newPage()
  const onboarding='/i/jf/onboarding/web?mode=login'
  const loginEmail='widgets-login@example.test'
  const password='fixture-password-value'
  const pin='4728'
  let signedIn=false,unlocked=false,allow=false,changePage=false,newForm=false,retrievals=0
  const received:string[]=[]
  await context.exposeBinding('fixtureSignIn',(_,name,pass)=>{signedIn=name===(newForm?loginEmail:'widgets') && pass===password})
  await context.exposeBinding('fixtureUnlock',(_,code)=>{unlocked=code===pin})
  await context.exposeBinding('fixtureSend',(_,text)=>{received.push(text)})
  await context.route('https://x.com/**',route=>{
    const path=new URL(route.request().url()).pathname
    if (path==='/i/flow/login' && newForm) return route.fulfill({contentType:'text/html',body:
      '<script>location.replace('+JSON.stringify(onboarding)+')</script>'})
    const nav='<nav><a href="/widgets">Profile</a><button aria-label="Account menu">Account</button></nav>'
    let body=''
    if (path==='/i/flow/login' || path==='/i/jf/onboarding/web') body=`${newForm
      ? '<span>Email or username</span><input type="text"><div class="next">Continue</div>' : '<input autocomplete="username"><button>Next</button>'}<script>
      document.querySelector('button,.next').onclick=()=>{
        const name=document.querySelector('input').value;
        document.body.innerHTML='<input type="password"><button>${newForm ? 'Continue' : 'Log in'}</button>';
        document.querySelector('button').onclick=async()=>{
          await fixtureSignIn(name,document.querySelector('input').value);
          location.href='/home';
        };
      };
    </script>`
    else if (!signedIn) body='<a href="/i/flow/login">Log in</a>'
    else if (path==='/i/chat' && !unlocked) body=nav+`<main><h1>Enter your passcode</h1><input inputmode="numeric" aria-label="Chat passcode"><button>Unlock</button></main><script>
      document.querySelector('main button').onclick=async()=>{await fixtureUnlock(document.querySelector('input').value);location.reload()};
    </script>`
    else if (path==='/i/chat') body=nav+`<main><input aria-label="Search"><section></section></main><script>
      document.querySelector('input').onkeydown=event=>{
        if(event.key==='Enter' && event.target.value.toLowerCase()==='@taggaoyl')
          document.querySelector('section').innerHTML='<a href="/i/chat/1-2">Tagga @taggaOyl</a>';
      };
    </script>`
    else if (path==='/i/chat/1-2') body=nav+`<main><header><a aria-label="Avatar Tagga" href="/taggaOyl">Tagga</a></header>
      <div role="log" aria-label="Messages"></div><textarea aria-label="Unencrypted message"></textarea><button aria-label="Send">Send</button></main><script>
      document.querySelector('main button').onclick=async()=>{
        const field=document.querySelector('textarea');
        const text=document.createElement('p');text.textContent=field.value;
        document.querySelector('[role=log]').append(text);
        await fixtureSend(field.value);field.value='';
      };
    </script>`
    else body=nav+'<main><h1>Home</h1></main>'
    return route.fulfill({contentType:'text/html',body:'<!doctype html>'+body})
  })
  const receipts=new Set<string>()
  const window={}
  const browser=xBrowser({profile,launch:async()=>context,windowFor:()=>window,remembered:()=>true,
    confirm:async (_window:object,request:{action:string;detail:string})=>{
      assert.match(request.detail,/@widgets · x\.com/)
      assert.ok(['Sign in once','Unlock once','Share sign-in view'].includes(request.action))
      if (newForm && request.action==='Sign in once') assert.ok(request.detail.includes(loginEmail))
      if (changePage) await context.pages()[0].goto('about:blank')
      return allow
    },reviewPublication:async()=>assert.fail('A DM requires no additional review'),reserve:(id:string)=>{if(receipts.has(id))return false;receipts.add(id);return true},
  })
  t.after(async()=>{await browser.close();await chrome.close();rmSync(profile,{recursive:true,force:true})})
  const scope={pack:'pack',thread:'vox',run:'run',origin:'owner-request',account:'widgets',browser:'dedicated'}
  const signal=AbortSignal.timeout(24000)
  const signIn={...scope,action:'sign_in'}
  const takePassword=async()=>{retrievals++;return password}
  assert.equal((await browser.use({...signIn,browser:'existing'},signal,takePassword)).outcome,'denied')
  assert.equal((await browser.use({...signIn,loginEmail:'widgets'},signal,takePassword)).outcome,'denied')
  assert.equal((await browser.use({...scope,action:'observe',loginEmail},signal,takePassword)).outcome,'denied')
  assert.equal((await browser.use(signIn,signal,takePassword)).outcome,'cancelled')
  assert.equal(retrievals,0)
  allow=true
  changePage=true
  assert.equal((await browser.use(signIn,signal,takePassword)).outcome,'stale')
  assert.equal(retrievals,0)
  changePage=false
  newForm=true
  await context.pages()[0].goto('https://x.com'+onboarding)
  const initialView=await browser.use({...scope,action:'observe_login'},signal)
  assert.equal(initialView.outcome,'ok',initialView.message)
  assert.match(initialView.image,/^\/9j\//)
  await context.pages()[0].goto('https://x.com/home')
  const signed=await browser.use({...signIn,loginEmail},signal,takePassword)
  assert.equal(signed.outcome,'ok',signed.message)
  assert.equal(retrievals,1)
  assert.doesNotMatch(JSON.stringify(signed),new RegExp(password))
  assert.ok(!JSON.stringify(signed).includes(loginEmail))
  const opened={...scope,action:'open_dm',target:'@taggaOyl'}
  assert.match((await browser.use(opened,signal)).message,/unlock_chat/)
  const unlock=await browser.use({...scope,action:'unlock_chat'},signal,async()=>pin)
  assert.equal(unlock.outcome,'ok',unlock.message)
  assert.doesNotMatch(JSON.stringify(unlock),new RegExp(pin))
  const chat=await browser.use(opened,signal)
  assert.equal(chat.outcome,'ok',chat.message)
  const composer=chat.snapshot.elements.find((node:{composer?:boolean})=>node.composer)
  assert.ok(composer)
  const sent=await browser.use({...scope,action:'send',ref:composer.ref,target:'@taggaOyl',text:'Fixture DM'},signal)
  assert.equal(sent.submitted,true,sent.message)
  assert.deepEqual(received,['Fixture DM'])
})
