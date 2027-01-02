import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { connect, createServer, type ServerHttp2Stream } from 'node:http2'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { iosPush, pushPayload, pushRegistrations } from '../server/apns.ts'
import { devices } from '../server/devices.ts'
import { startServer } from '../server/daemon.ts'
import { answerNotifications, directAnswer } from '../runtime/answer-notifications.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { Pack } from '../runtime/store.ts'

test('APNs gets private alerts and opaque links tied to the chat', () => {
  const notice = { pack: 'pack-a', thread: 'thread-b', event: 'event-c', body: 'Private reply', title: 'Private agent' }
  const { group, body } = pushPayload(notice)
  assert.equal(group.length, 64)
  assert.equal(pushPayload({ ...notice, event: 'different' }).group, group)
  assert.notEqual(pushPayload({ ...notice, thread: 'another' }).group, group)
  assert.ok(!body.includes('Private'))
  assert.deepEqual(JSON.parse(body).wolfpack, { pack: 'pack-a', thread: 'thread-b', event: 'event-c' })
})

test('ordinary owner alerts carry only a bounded local sender portrait and preserve the original route and text', () => {
  const destination = { pack: 'pack-a', thread: 'thread-a', event: 'event-a' }
  const neutral = JSON.parse(pushPayload(destination).body)
  const gauge = { member: 'member-gauge', name: 'Private Gauge', portrait_index: 5, color: 'jade', pattern: 'freckles', glasses: 'round', avatar: 'https://example.invalid/avatar.png' }
  const rivet = { member: 'member-rivet', portrait_index: 2, color: 'coral', pattern: 'chevrons', glasses: 'none' }
  const payload = (sender: unknown, owner = true) => JSON.parse(pushPayload({...destination, sender},owner).body)
  const first = payload(gauge)
  const second = payload(rivet)
  assert.deepEqual(first.aps, {...neutral.aps, 'mutable-content':1})
  assert.deepEqual(first.wolfpack, neutral.wolfpack)
  assert.match(first.wolfpackSender.id,/^[a-f0-9]{64}$/)
  assert.notEqual(first.wolfpackSender.id,second.wolfpackSender.id)
  assert.deepEqual(first.wolfpackSender,{id:first.wolfpackSender.id,portrait:1,color:'jade',pattern:'freckles',glasses:'round'})
  assert.deepEqual(second.wolfpackSender,{id:second.wolfpackSender.id,portrait:2,color:'coral',pattern:'chevrons',glasses:'none'})
  assert.equal(payload({...gauge, name:'Renamed'}).wolfpackSender.id,first.wolfpackSender.id)
  assert.notEqual(JSON.parse(pushPayload({...destination,pack:'pack-b',sender:gauge},true).body).wolfpackSender.id,first.wolfpackSender.id)
  assert.deepEqual(payload(gauge,false),neutral)
  for (const sender of [undefined, {...gauge, member:undefined}, {...gauge, glasses:'unknown'}, {...gauge, portrait_index:-1}]) {
    assert.deepEqual(payload(sender),neutral)
  }
  const attention = { ...destination, attention:true }
  const neutralAttention = JSON.parse(pushPayload(attention,true).body)
  const knownAttention = JSON.parse(pushPayload({...attention,sender:gauge},true).body)
  assert.equal(neutralAttention.aps.alert.body,'A decision needs your attention.')
  assert.deepEqual(knownAttention.aps,{...neutralAttention.aps,'mutable-content':1})
  assert.deepEqual(knownAttention.wolfpack,neutralAttention.wolfpack)
  assert.deepEqual(knownAttention.wolfpackSender,first.wolfpackSender)
  assert.deepEqual(pushPayload({...attention,sender:gauge},false),pushPayload(attention,false))
  for (const extras of [{report:'r'}, {answerPreview:{title:'Answer',body:'Authorized preview'}}]) {
    const attributed = pushPayload({...destination,...extras,sender:gauge},true)
    const generic = pushPayload({...destination,...extras})
    const {aps,wolfpackSender,wolfpack} = JSON.parse(attributed.body)
    assert.deepEqual(wolfpackSender,first.wolfpackSender)
    assert.deepEqual(aps,{...JSON.parse(generic.body).aps,'mutable-content':1})
    assert.deepEqual(wolfpack,JSON.parse(generic.body).wolfpack)
    assert.equal(attributed.collapse,generic.collapse)
    assert.deepEqual(pushPayload({...destination,...extras,sender:gauge},false),generic)
  }
})

test('APNs registrations survive restarts, move on re-pair, and expire or revoke', () => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-push-'))
  const file = join(root, 'server.sqlite')
  let now = Date.now()
  const d = devices(file, () => now)
  let registrations = pushRegistrations(file, () => now)
  try {
    const first = d.add('Phone')
    const second = d.add('Phone re-paired')
    registrations.register(first.id, 'aa', 'development')
    registrations.close()
    registrations = pushRegistrations(file, () => now)
    assert.deepEqual(registrations.active().map(row => ({ ...row })), [{ device: first.id, token: 'aa', environment: 'development' }])
    registrations.register(second.id, 'aa', 'development')
    registrations.forget({ device: second.id, token: 'old', environment: 'development' })
    assert.deepEqual(registrations.active().map(r => r.device), [second.id])
    d.revoke(second.id)
    assert.deepEqual(registrations.active(), [])
    registrations.register(first.id, 'bb', 'production')
    now += 31 * 86_400_000
    assert.deepEqual(registrations.active(), [])
  } finally {
    registrations.close()
    d.close()
    rmSync(root, { force: true, recursive: true })
  }
})

test('wolfpackd only accepts push enrollment on the authenticated device and removes it on sign-out or revoke', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-push-api-'))
  const dir = join(root, 'server')
  mkdirSync(dir)
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  writeFileSync(join(dir, 'apns-key.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  writeFileSync(join(dir, 'apns.json'), JSON.stringify({ teamId: 'DEMO123456', keyId: 'DEMO654321' }))
  // This disposable server must not read the developer's credential file.
  const previousCredentialFile = process.env.WOLFPACK_ANTHROPIC_ENV
  process.env.WOLFPACK_ANTHROPIC_ENV = join(root,'no-agent-credentials')
  const daemon = await startServer({ root, port: 0, publicPort: 0, runtime: false }).finally(()=>{
    if (previousCredentialFile === undefined) delete process.env.WOLFPACK_ANTHROPIC_ENV
    else process.env.WOLFPACK_ANTHROPIC_ENV = previousCredentialFile
  })
  const d = devices(join(dir, 'server.sqlite'))
  const registrations = pushRegistrations(join(dir, 'server.sqlite'))
  t.after(async () => { registrations.close(); d.close(); await daemon.close(); rmSync(root, { force: true, recursive: true }) })
  d.configure({ remote: true })
  const code = d.pairingCode('operator')
  const phone = d.pair(code.code, 'Phone')!
  const token = 'ab'.repeat(32)
  const enrollment = { token, environment: 'development' }
  const call = (path: string, method: string, access?: string, body?: object, port = daemon.port) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { ...(access ? { authorization: 'Bearer ' + access } : {}), 'content-type': 'application/json' },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(4_000),
    })
  for (const action of ['reportNotificationAuthorRead','answerNotificationRead']) {
    assert.equal((await call('/v1/command','POST',phone.access,{action,args:{}})).status,403)
  }
  const route = '/v1/device/push'
  assert.equal((await call(route, 'PUT', undefined, enrollment)).status, 401)
  assert.equal((await call(route, 'PUT', phone.access, enrollment, daemon.publicPort)).status, 404)
  assert.deepEqual(await (await call(route, 'GET', phone.access)).json(), { configured: true })
  assert.equal((await call(route, 'PUT', phone.access, { ...enrollment, token: 'invalid' })).status, 400)
  assert.equal((await call(route, 'PUT', phone.access, { ...enrollment, device: 'another-device',answerPreviews:true })).status, 200)
  assert.deepEqual(registrations.active().map(row => ({ ...row })), [{ device: phone.id, ...enrollment }])
  assert.equal(registrations.answerPreviews(phone.id),false)
  const owner=d.pair(d.pairingCode('admin').code,'Owner phone')!
  assert.equal((await call(route,'PUT',owner.access,{token:'cd'.repeat(32),environment:'development',answerPreviews:true})).status,200)
  assert.deepEqual(await (await call(route,'GET',owner.access)).json(),{configured:true,answerPreviews:true})
  assert.equal((await call(route,'PUT',owner.access,{token:'cd'.repeat(32),environment:'development'})).status,200)
  assert.equal(registrations.answerPreviews(owner.id),true)
  assert.equal((await call(route,'DELETE',owner.access)).status,200)
  assert.equal((await call(route, 'DELETE', phone.access)).status, 200)
  assert.deepEqual(registrations.active(), [])
  assert.equal((await call(route, 'PUT', phone.access, enrollment)).status, 200)
  assert.equal((await call('/v1/devices/' + phone.id, 'DELETE', daemon.token)).status, 200)
  assert.deepEqual(registrations.active(), [])
  assert.equal((await call(route, 'PUT', phone.access, enrollment)).status, 401)
})


test('APNs provider delivers a signed and private alert for eligible live events', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-push-http2-'))
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  writeFileSync(join(root, 'apns-key.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  writeFileSync(join(root, 'apns.json'), JSON.stringify({ teamId: 'DEMO123456', keyId: 'DEMO654321' }))
  const http = createServer()
  const listening = once(http, 'listening')
  http.listen(0, '127.0.0.1')
  await listening
  const port = (http.address() as { port: number }).port
  const d = devices(join(root, 'server.sqlite'))
  const errors: string[] = []
  let authority = ''
  const push = iosPush(root, d, (event) => errors.push(event), target => {
    authority = target
    return connect('http://127.0.0.1:' + port)
  })
  t.after(() => { push.close(); d.close(); http.close(); rmSync(root, { force: true, recursive: true }) })
  const phone = d.add('Phone','admin')
  const token = 'ab'.repeat(32)
  push.register(phone.id, token, 'development')
  const destination = { pack: 'pack-a', thread: 'thread-a', event: 'event-a', title: 'Private agent', body: 'Private message',
    iosPushContext: {kind:'blocked',topic:'Build the iPhone app'},
    sender: { member:'gauge', portrait_index:1, color:'jade', pattern:'freckles', glasses:'round' } }
  push.notify(destination) // Remote access is off.
  d.configure({ remote: true, lockdown: true })
  push.notify(destination)
  d.configure({ lockdown: false })
  push.notify({ ...destination, push: false })
  assert.equal(authority, '')
  const received = once(http, 'stream', { signal: AbortSignal.timeout(2000) })
  push.notify(destination)
  const [stream, headers] = await received
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk)
  stream.respond({ ':status': 200 })
  stream.end()
  assert.equal(authority, 'https://api.sandbox.push.apple.com')
  assert.equal(headers[':path'], '/3/device/' + token)
  assert.equal(headers['apns-topic'], 'dev.wolfpck.app')
  const [head, claims, signature] = headers.authorization.slice(7).split('.')
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', kid: 'DEMO654321' })
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url').toString()).iss, 'DEMO123456')
  assert.ok(verify('sha256', Buffer.from(head + '.' + claims), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')))
  assert.equal(Buffer.concat(chunks).toString(), pushPayload(destination,true).body)
  const payload = JSON.parse(Buffer.concat(chunks).toString())
  assert.deepEqual(payload.aps.alert,{title:'Task: Build the iPhone app',body:'Blocked. Open the chat to see what’s needed.'})
  assert.equal(payload.aps['mutable-content'],1)
  await delay(15)
  assert.deepEqual(errors, [])
})

test('report alerts are distinct, owner-only, and retry a transient failure across restart without resending accepted reports', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-report-push-'))
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  writeFileSync(join(root, 'apns-key.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  writeFileSync(join(root, 'apns.json'), JSON.stringify({ teamId: 'DEMO123456', keyId: 'DEMO654321' }))
  const http = createServer()
  const listening = once(http, 'listening')
  http.listen(0, '127.0.0.1')
  await listening
  const port = (http.address() as { port: number }).port
  const d = devices(join(root, 'server.sqlite'))
  const errors: string[] = []
  const start = () => iosPush(root,d,event=>errors.push(event),()=>connect('http://127.0.0.1:'+port))
  let push = start()
  t.after(()=>{push.close();d.close();http.close();rmSync(root,{recursive:true,force:true})})
  const admin = d.add('Owner phone','admin'), other = d.add('Operator phone','operator')
  d.configure({remote:true})
  push.register(admin.id,'ab'.repeat(32),'development')
  push.register(other.id,'cd'.repeat(32),'development')
  const first = {pack:'pack',thread:'thread',event:'first',report:'a'.repeat(64),title:'Private report',body:'Private contents'}
  const second = {...first,event:'second',report:'b'.repeat(64)}
  const seen: {event:string;collapse:string;path:string;body:string;expiration:number}[] = []
  http.on('stream',async(stream:ServerHttp2Stream,headers)=>{
    const chunks:Buffer[]=[]
    for await(const chunk of stream)chunks.push(chunk)
    const body=Buffer.concat(chunks).toString()
    const event=JSON.parse(body).wolfpack.event
    seen.push({event,collapse:String(headers['apns-collapse-id']),path:String(headers[':path']),body,
      expiration:Number(headers['apns-expiration'])})
    const fail=event==='second' && seen.filter(row=>row.event==='second').length===1
    stream.respond({':status':fail?503:200});stream.end()
  })
  const until=async(predicate:()=>boolean,timeout=9000)=>{
    const deadline=Date.now()+timeout
    while(!predicate()&&Date.now()<deadline)await delay(25)
    assert.ok(predicate(),'Expected a report delivery receipt')
  }
  const sender = {member:'publisher',portrait_index:1,color:'jade',pattern:'solid',glasses:'none'}
  const lookups: unknown[] = []
  let authorized = true
  const resolveAuthor = async ({pack,thread,event,report}: Pick<typeof first,'pack'|'thread'|'event'|'report'>) => {
    lookups.push({pack,thread,event,report})
    return authorized ? {sender,title:'Friday release report'} : undefined
  }
  push.setReportAuthorResolver(resolveAuthor)
  push.notify(first);push.notify(second);push.notify(first)
  await until(()=>seen.length===2 && errors.length===1)
  push.close()
  push=start()
  authorized = false
  push.setReportAuthorResolver(resolveAuthor)
  // Replaying the same source pages after a restart must preserve the receipts.
  push.notify(first);push.notify(second)
  await until(()=>seen.length===3)
  await delay(50)
  assert.deepEqual(seen.map(r=>r.event),['first','second','second'])
  assert.notEqual(seen[0].collapse,seen[1].collapse)
  assert.equal(seen[1].collapse,seen[2].collapse)
  assert.ok(seen.every(r=>r.path==='/3/device/'+'ab'.repeat(32)))
  assert.ok(seen.every(r=>r.expiration-Math.floor(Date.now()/1000)>86_380))
  const body=JSON.parse(seen[0].body)
  assert.deepEqual(body.aps.alert,{title:'Friday release report',body:'Your report is ready to open.'})
  assert.equal(body.wolfpackSender.color,'jade')
  assert.equal(JSON.parse(seen[1].body).wolfpackSender.id,body.wolfpackSender.id)
  assert.equal(JSON.parse(seen[2].body).wolfpackSender,undefined)
  assert.deepEqual(JSON.parse(seen[2].body).wolfpack,JSON.parse(seen[1].body).wolfpack)
  assert.deepEqual(lookups,[first,second,second].map(({pack,thread,event,report})=>({pack,thread,event,report})))
  assert.deepEqual(body.wolfpack,{pack:'pack',thread:'thread',event:'first',kind:'report'})
  assert.ok(!seen[0].body.includes('Private'))
  push.notify(first);push.notify(second)
  await delay(100)
  assert.equal(seen.length,3)

  push.setReportAuthorResolver(async ()=>{throw Error('Runtime temporarily disconnected')})
  push.notify({...first,event:'resolver-failed',report:'c'.repeat(64)})
  await until(()=>seen.length===4)
  await delay(30)
  push.close()
  push=start()
  push.notify({...first,event:'no-resolver',report:'d'.repeat(64)})
  await until(()=>seen.length===5)
  for (const row of seen.slice(3)) {
    const neutral = JSON.parse(row.body)
    assert.equal(neutral.wolfpackSender,undefined)
    assert.equal(neutral.aps.alert.body,'A report is ready.')
    assert.deepEqual(neutral.wolfpack,{pack:'pack',thread:'thread',event:row.event,kind:'report'})
  }

  push.remove(other.id)
  const stalled = {...first,event:'resolver-stalled',report:'e'.repeat(64)}
  let stalledLookups = 0
  push.setReportAuthorResolver(() => {
    stalledLookups++
    return new Promise(() => {})
  })
  push.notify(stalled)
  push.notify(stalled)
  push.notify({pack:'pack',thread:'thread',event:'ordinary-after-stall'})
  await until(()=>seen.length>=7,2000)
  assert.deepEqual(seen.slice(5).map(row=>row.event),['resolver-stalled','ordinary-after-stall'])
  assert.equal(stalledLookups,1)
  const neutral = JSON.parse(seen[5].body)
  assert.equal(neutral.wolfpackSender,undefined)
  assert.equal(neutral.aps['mutable-content'],undefined)
  assert.deepEqual(neutral.aps.alert,{title:'Wolfpack',body:'A report is ready.'})
  assert.deepEqual(neutral.wolfpack,{pack:'pack',thread:'thread',event:'resolver-stalled',kind:'report'})
  const ordinary = JSON.parse(seen[6].body)
  assert.equal(ordinary.aps.alert.body,'You have a new message.')
  assert.deepEqual(ordinary.wolfpack,{pack:'pack',thread:'thread',event:'ordinary-after-stall'})
  assert.deepEqual(errors,['push.delivery_failed'])
})

test('answer previews reach only authorized owner phones, reuse a durable receipt and preserve generic alerts', async t=>{
  const root=mkdtempSync(join(tmpdir(),'wolfpack-direct-answer-push-'))
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  writeFileSync(join(root,'apns-key.p8'),privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600})
  writeFileSync(join(root,'apns.json'),JSON.stringify({teamId:'DEMO123456',keyId:'DEMO654321'}))
  const http=createServer();const listening=once(http,'listening');http.listen(0,'127.0.0.1');await listening
  const port=(http.address() as {port:number}).port
  const devicesStore=devices(join(root,'server.sqlite'))
  const owner=devicesStore.add('Owner','admin'), otherOwner=devicesStore.add('Other owner','admin'), member=devicesStore.add('Member','operator')
  const errors:string[]=[],received:{token:string;body:any}[]=[]
  http.on('stream',(stream,headers)=>{
    const chunks:Buffer[]=[]
    stream.on('data',chunk=>chunks.push(Buffer.from(chunk)))
    stream.on('end',()=>{received.push({token:String(headers[':path']).split('/').at(-1)!,body:JSON.parse(Buffer.concat(chunks).toString())});(stream as ServerHttp2Stream).respond({':status':200});stream.end()})
  })
  const start=()=>iosPush(root,devicesStore,event=>errors.push(event),()=>connect('http://127.0.0.1:'+port))
  let push=start();t.after(()=>{push.close();devicesStore.close();http.close();rmSync(root,{recursive:true,force:true})})
  const ownerToken='ab'.repeat(32),otherToken='cd'.repeat(32),memberToken='ef'.repeat(32)
  push.register(owner.id,ownerToken,'development',true);push.register(otherOwner.id,otherToken,'development',false);push.register(member.id,memberToken,'development',true)
  devicesStore.configure({remote:true})
  let revoked=false
  const sender = {member:'kestrel',portrait_index:1,color:'jade',pattern:'solid',glasses:'none'}
  const resolve=async()=>revoked?null:{title:'Kestrel',body:'Use chat for ordinary follow-ups.',sender}
  push.setAnswerResolver(resolve)
  const first={pack:'pack',thread:'thread',event:'answer-a',answer:'a'.repeat(64),answerMode:'automatic',pushOnly:true}
  push.notify(first);push.notify({...first,pushOnly:false,title:'Untrusted model name',body:'Untrusted content'})
  for(let i=0;i<100&&received.length<3;i++)await delay(20)
  assert.equal(received.length,3)
  const selected=received.find(r=>r.token===ownerToken)!.body
  assert.deepEqual(selected.aps.alert,{title:'Kestrel',body:'Use chat for ordinary follow-ups.'})
  assert.deepEqual(selected.wolfpack,{pack:'pack',thread:'thread',event:'answer-a',kind:'answer'})
  assert.deepEqual(selected.wolfpackSender,JSON.parse(pushPayload({pack:'pack',thread:'thread',event:'answer-a',sender},true).body).wolfpackSender)
  assert.equal(selected.aps['mutable-content'],1)
  assert.equal(received.filter(r=>r.token!==ownerToken).every(r=>r.body.aps.alert.body==='You have a new message.' && !r.body.wolfpackSender),true)
  await delay(30);push.close();push=start();push.setAnswerResolver(resolve);push.notify(first)
  await delay(60);assert.equal(received.length,3)
  const selectedAnswer={...first,event:'answer-b',answer:'b'.repeat(64),answerMode:'manual'}
  push.notify(selectedAnswer)
  for(let i=0;i<100&&received.length<5;i++)await delay(20)
  assert.equal(received.length,5);assert.deepEqual(received.slice(3).map(r=>r.token).sort(),[ownerToken,otherToken].sort())
  revoked=true;push.notify({...selectedAnswer,event:'answer-c',answer:'c'.repeat(64)})
  await delay(80);assert.equal(received.length,5);assert.deepEqual(errors,[])

  revoked=false
  const started=Promise.withResolvers<void>(), finish=Promise.withResolvers<void>()
  push.setAnswerResolver(async ()=>{started.resolve();await finish.promise;return resolve()})
  const racing={...first,event:'answer-opt-out-during-resolution',answer:'e'.repeat(64),pushOnly:false}
  push.notify(racing)
  await Promise.race([started.promise,delay(2000,undefined,{ref:false}).then(()=>{throw Error('Answer resolver did not run')})])
  push.register(owner.id,ownerToken,'development',false)
  finish.resolve()
  for(let i=0;i<100&&received.length<8;i++)await delay(20)
  assert.equal(received.length,8)
  assert.ok(received.slice(5).some(r=>r.token===ownerToken))
  assert.ok(received.slice(5).every(r=>r.body.wolfpack.event===racing.event && !r.body.wolfpack.kind &&
    !r.body.wolfpackSender && r.body.aps.alert.body==='You have a new message.'))
  push.register(owner.id,ownerToken,'development',true)

  const pack = new Pack(join(root,'packs'),randomUUID(),'Privacy fixture')
  try {
    const thread = pack.agent('Kestrel','Engineer','K',{provider:'ollama',model:'fixture'})
    const author = pack.one('select owner from threads where id=?',thread).owner
    const answers = answerNotifications(), messages = desktopMessages()
    answers.watch(pack); messages.watch(pack)
    push.setAnswerResolver(async (destination, mode)=>{
      const saved = directAnswer(pack,destination.thread,destination.event,mode==='manual')
      return saved?.answerMode===mode ? {title:saved.title,body:saved.body} : null
    })
    for (const request of ['Notify me, but do not include the answer.', 'Notify me with the answer hidden.',
      'What’s the answer? Notify me, but keep the answer out of the notification.']) {
      const before: number = received.length
      const task = pack.message(thread,request,true,undefined,false,undefined,undefined,undefined,{peopleOwner:true})
      const claim = pack.claim()!; assert.equal(claim.id,task)
      const event = pack.event(thread,task,author,'text',{text:'Private result must stay inside Wolfpack.'})
      pack.tx(()=>pack.finish(claim,'completed'))
      for (const {notice} of answers.collect(pack)) push.notify(notice)
      for (const notice of messages.collect(pack)) push.notify(notice)
      for (let i=0;i<100&&received.length<before+3;i++) await delay(20)
      const notifications = received.slice(before)
      assert.equal(notifications.length,3)
      assert.ok(notifications.every(r=>r.body.wolfpack.event===event))
    for (const row of notifications) assert.deepEqual(row.body.aps.alert,{title:'Wolfpack',body:'You have a new message.'})
      assert.ok(notifications.some(r=>r.token===otherToken))
      push.notify({pack:pack.id,thread,event,answer:'d'.repeat(64),answerMode:'explicit',pushOnly:true})
      await delay(80)
      assert.equal(received.length,before+3)
    }
    assert.deepEqual(errors,[])
  } finally { pack.db.close() }
})
