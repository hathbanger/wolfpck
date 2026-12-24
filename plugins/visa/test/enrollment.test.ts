import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Pack } from '../../../runtime/store.ts'
import { slackConversation, slackDMReplies } from '../../../runtime/slack-dm.ts'
import { telegramOwnerMessage, telegramOwnerReplies } from '../../../runtime/telegram-owner.ts'
import { enabledExtensions } from '../../../runtime/extensions/registry.ts'
import { activate, importExtension, registerExtensionResolver } from '../../../runtime/extensions/registry.ts'
import { visaEnrollmentRequest } from '../lib/intent.ts'

registerExtensionResolver()
activate(await importExtension(join(import.meta.dirname, '..'), { settings: {}, allPacks: true }))
const { enrolledVisaAgent, requestVisaEnrollment, visaEnrollmentWorker, visaMemberHome } = await import('../lib/enrollment.ts')
const { visaEnrollmentCli } = await import('../lib/cli.ts')

const origin = 'https://auth.visacli.sh'

test('private chat enrollment resumes across restart and queues a second Pack at capacity',async () => {
  const root = mkdtempSync(join(tmpdir(),'wolfpack-visa-test-'))
  const make = (name: string) => {
    const p = new Pack(join(root,'packs'),randomUUID(),name)
    enabledExtensions(p)
    const thread = p.agent(name,'Research','R',{provider:'ollama',model:'fixture'})
    const member = p.one('select owner from threads where id=?',thread).owner
    return {p,thread,member}
  }
  const first = make('Porter')
  const second = make('Vox')
  const packs = new Set([first.p,second.p])
  const ids = {setupId:randomUUID(),agentId:randomUUID(),installationId:randomUUID()}
  const url = `https://app.visacli.sh/protected-agent?setupId=${ids.setupId}`
  const secondId = randomUUID()
  let claims = 0
  let free = false
  const invoke: Parameters<typeof visaEnrollmentWorker>[1] = async options => {
    if (options.home===visaMemberHome(second.p,second.member)) {
      if (options.setupId===secondId) return {state:'connected',agentId:ids.agentId,installationId:ids.installationId,origin}
      return free
        ? {state:'approval',url:`https://app.visacli.sh/protected-agent?setupId=${secondId}`,setupId:secondId,expiresAt:new Date(Date.now()+60_000).toISOString(),origin}
        : {state:'capacity'}
    }
    assert.equal(options.home,visaMemberHome(first.p,first.member))
    if (options.setupId) {
      assert.equal(options.setupId,ids.setupId)
      assert.equal(options.origin,origin)
      claims++
      return {state:'connected',agentId:ids.agentId,installationId:ids.installationId,origin}
    }
    return {state:'approval',url,setupId:ids.setupId,expiresAt:new Date(Date.now()+60_000).toISOString(),origin}
  }
  let worker = visaEnrollmentWorker(packs,invoke)
  const ask = (agent: typeof first) => agent.p.tx(() =>
    requestVisaEnrollment(agent.p,agent.thread,randomUUID(),'Connect yourself to Visa.'))!
  try {
    assert(visaEnrollmentRequest('Can you please enroll yourself with my Visa CLI account?'))
    assert(!visaEnrollmentRequest('Explain how to connect to Visa'))
    const initial = ask(first)
    first.p.run('update visa_enrollments set next=0')
    ask(second)
    await worker.tick()
    await worker.tick()
    assert.equal(second.p.one('select state from visa_enrollments').state,'capacity')
    assert.match(first.p.one("select body from events where task=? and author=? order by rowid desc limit 1",initial.task,first.member).body,/Approve in Visa/)
    const retried = ask(first)
    assert.notEqual(retried.task,initial.task)
    assert.equal(first.p.one('select setup_id from visa_enrollments').setup_id,ids.setupId)
    worker.close()
    worker = visaEnrollmentWorker(packs,invoke)
    await worker.tick()
    assert.equal(claims,1)
    assert.equal(enrolledVisaAgent(first.p,first.member)?.agent,ids.agentId)
    assert.equal(enrolledVisaAgent(second.p,second.member),undefined)
    free = true
    second.p.run('update visa_enrollments set next=0')
    await worker.tick()
    assert.equal(second.p.one('select state from visa_enrollments').state,'approval')
    second.p.run('update visa_enrollments set next=0')
    await worker.tick()
    assert.equal(second.p.one('select state from visa_enrollments').state,'identity_in_use')
    assert.equal(enrolledVisaAgent(second.p,second.member),undefined)
    assert.equal(enrolledVisaAgent(first.p,first.member)?.agent,ids.agentId)
  } finally {
    worker.close()
    for (const p of packs) p.db.close()
    rmSync(root,{recursive:true,force:true})
  }
})

test('Visa approval links return to the authenticated Slack and Telegram request',async () => {
  const root = mkdtempSync(join(tmpdir(),'wolfpack-visa-connectors-'))
  const p = new Pack(join(root,'packs'),randomUUID(),'Test Pack')
  enabledExtensions(p)
  const home = p.agent('Nova','Research','N',{provider:'ollama',model:'fixture'})
  const member = p.one('select owner from threads where id=?',home).owner
  const team = 'TUNITTEST'
  const scope = {source:'telegram:17:42',member,repository:'test/project'}
  const setupId = randomUUID()
  const url = `https://app.visacli.sh/protected-agent?setupId=${setupId}`
  const worker = visaEnrollmentWorker(new Set([p]),async () =>
    ({state:'approval',url,setupId,expiresAt:new Date(Date.now()+60_000).toISOString(),origin}))
  try {
    const thread = slackConversation(p,team,home)
    const slack = p.tx(()=>requestVisaEnrollment(p,thread,randomUUID(),'Connect to Visa'))!
    await worker.tick()
    assert.match(slackDMReplies(p,home,[slack.origin],team).at(-1)?.text ?? '',/Approve in Visa/)
    const telegram = telegramOwnerMessage(p,scope,randomUUID(),'/visa enroll')
    assert.match(telegramOwnerReplies(p,scope,[telegram]).at(-1)?.text ?? '',/Approve in Visa/)
    assert.equal(p.one('select setup_id from visa_enrollments').setup_id,setupId)
    assert.equal(telegramOwnerReplies(p,{...scope,level:'work'},[telegram]).length,0)
  } finally {
    worker.close()
    p.db.close()
    rmSync(root,{recursive:true,force:true})
  }
})

test('enrollment starts with the installed Visa tool and checks the same saved setup without starting again',async () => {
  const root = mkdtempSync(join(tmpdir(),'wolfpack-visa-tool-'))
  const original = process.env.WOLFPACK_VISA_BIN_DIR
  const originalHome = process.env.HOME
  process.env.WOLFPACK_VISA_BIN_DIR = root
  process.env.HOME = root
  const home = join(root,'member')
  const setupId = randomUUID(), agentId = randomUUID(), installationId = randomUUID()
  const url = `https://app.visacli.sh/protected-agent?setupId=${setupId}`
  const expiresAt = new Date(Date.now()+60_000).toISOString()
  try {
    writeFileSync(join(root,'visa-tool'),`#!${process.execPath}
const {existsSync,appendFileSync}=require('node:fs')
const [action,args]=process.argv.slice(2)
if (process.env.HOME!==${JSON.stringify(userInfo().homedir)} || process.env.VISA_CLI_HOME!==${JSON.stringify(home)} || process.env.VISA_V4_HOME!==${JSON.stringify(join(home,'wallet'))}) process.exit(2)
appendFileSync(${JSON.stringify(join(root,'calls'))},action+'\\n')
const pending={state:'waiting_for_owner',owner_url:${JSON.stringify(url)},expires_at:${JSON.stringify(expiresAt)}}
const connected={connected:true,agent:{id:${JSON.stringify(agentId)}},installation_id:${JSON.stringify(installationId)}}
const compact={connected:true,agent:{name:'Demo agent'}}
const answer=action==='connect'?{...pending,state:'asking',setup_id:${JSON.stringify(setupId)}}:action==='status'?(existsSync(${JSON.stringify(join(root,'ready'))})?(JSON.parse(args).full?connected:compact):{connected:false,setup:pending}):null
if (!answer) process.exit(2)
console.log(JSON.stringify({ok:true,...answer}))
`,{mode:0o700})
    const approval = {state:'approval',url,setupId,expiresAt,origin}
    assert.deepEqual(await visaEnrollmentCli({home,origin}),approval)
    assert.deepEqual(await visaEnrollmentCli({home,origin,setupId}),approval)
    assert.deepEqual(await visaEnrollmentCli({home,origin,setupId:randomUUID()}),{state:'unverified'})
    writeFileSync(join(root,'ready'),'ready')
    assert.deepEqual(await visaEnrollmentCli({home,origin,setupId}),{state:'connected',agentId,installationId,origin})
    assert.equal(readFileSync(join(root,'calls'),'utf8'),'connect\nstatus\nstatus\nstatus\n')
  } finally {
    if (original===undefined) delete process.env.WOLFPACK_VISA_BIN_DIR
    else process.env.WOLFPACK_VISA_BIN_DIR = original
    if (originalHome===undefined) delete process.env.HOME
    else process.env.HOME = originalHome
    rmSync(root,{recursive:true,force:true})
  }
})
