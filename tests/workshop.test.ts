import { sideHolding } from '../runtime/side-holds.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import { packQuery, packSchema } from '../runtime/pack-query.ts'
import {
  dispatchMemoryReviews, finishMemoryReview, installMemoryReviews, learnedGuidance, memoryReviewForTask,
  memoryReviewPrompt, undoMemoryReview,
} from '../runtime/workshop/memory-reviews.ts'
import { settleWaitingTeams } from '../runtime/parallel-consultations.ts'
import { Engine } from '../runtime/engine.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { operationalActivity,pumpFeed,recordInvocationScope,startStream } from '../runtime/workshop/operational-feed.ts'
import { dispatchChatRoutine, stopChatRoutine } from '../runtime/chat-routines.ts'
import { handoffRecoveryHint } from '../runtime/workshop/routine-handoffs.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { searchBirdSkills } from '../runtime/toolkit/integrations.ts'
import { dispatchSkillScout, queueScoutExample, saveScoutExample, scoutExampleForTask, scopedScoutReceipt, setSkillScout, skillScoutState } from '../runtime/workshop/skill-scout.ts'
import { sessionAllows, type Row } from '../runtime/toolkit/contracts.ts'
import { setBabysittingMonitor } from '../runtime/workshop/babysitting.ts'
import { appsCommand } from '../runtime/apps/runtime.ts'
import { createCouncil, openSession, startAssessment } from '../runtime/council.ts'
import { reconcileWatchEngineering, workshopEngineer } from '../runtime/workshop/watch-engineering.ts'
import { setAutonomy, dispatchAutonomy } from '../runtime/workshop/autonomy.ts'
import { sweepStaleWorkshopQueues } from '../runtime/workshop/janitor.ts'
import { inboxUpdates, pendingNotifications, reviewUpdates } from '../runtime/pack-inbox.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { latestWorkshopBuild, masonNewPackPrompt, recordWorkshopBuild, workshopAlpha } from '../runtime/workshop/alpha.ts'
import { conversationMode } from '../runtime/conversation-profile.ts'
import { storedWorkspace } from '../runtime/pack-config.ts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { captureAgentWorkspace } from '../runtime/agent-instructions.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import {
  connectWorkshop,
  createWorkshop,
  developmentCheckout,
  workshopIdentity,
  workshopOf,
} from '../runtime/workshop/workspace.ts'
import {
  installReviews,
  previewReview,
  submitReview,
  decide,
} from '../runtime/workshop/reviews.ts'
import {
  effectiveSkills,
  inspectVersion,
  installSkillTables,
  memberScope,
  portableSkill,
  releaseSkill,
  stageSkill,
} from '../runtime/workshop/skills.ts'
import {
  improvementsState,
  usageEvidence,
  usageReport,
} from '../runtime/workshop/activity.ts'
import type { ToolId } from '../runtime/toolkit/contracts.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }
const pkg = (name: string, description: string) => ({
  markdown: `---\nname: ${name}\ndescription: ${description}\n---\n\nVerify the visible output.\n`,
  files: [
    { path: 'references/check.md', content: 'Keep the caption visible.' },
  ],
})
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'workshop-test-'))
  const pack = new Pack(dir, randomUUID(), 'Product')
  const thread = pack.agent('Rivet', 'Desktop engineer', 'R', binding)
  const member = pack.one('select owner from threads where id=?', thread).owner
  const packs = new Set([pack]),
    w = createWorkshop(dir, packs, developmentCheckout)
  installSkillTables(w)
  installReviews(w)
  t.after(() => {
    for (const p of packs) p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, pack, packs, thread, member, w, system: workshopIdentity(w)! }
}
test('Sage learns from completed subscribed chats and keeps an undoable member-scoped revision', t => {
  const { pack, packs, thread, member, w } = fixture(t)
  const other = pack.agent('Forge', 'Engineer', 'F', binding)
  const otherMember = pack.one('select owner from threads where id=?', other).owner
  const sage = w.one('select member from workshop_memory_agent').member
  installMemoryReviews(w)
  assert.equal(w.one('select member from workshop_memory_agent').member, sage)
  assert.equal(w.one('select name from agents where id=?', sage).name, 'Sage')

  const chat = (text: string) => {
    pack.message(thread, text)
    const task = pack.claim()!
    const source = pack.one("select id from events where task=? and author='owner'", task.id).id
    pack.event(thread, task.id, member, 'text', { text: 'I will use that in future reports.' })
    pack.finish(task, 'completed')
    return source
  }
  const first = 'For future status reports, lead with the verified result.'
  const source = chat(first)
  const now = Date.now() + 360_000
  dispatchMemoryReviews(w, packs, now)
  assert.equal(w.rows('select * from workshop_memory_jobs').length, 0)
  setAutonomy(w, pack, true)
  const busy = w.agent('Busy', 'Unrelated work', 'B', binding)
  w.message(busy, 'Work on an unrelated task.')
  const unrelated = w.claim()!
  dispatchMemoryReviews(w, packs, now + 60_000)
  assert.equal(w.rows('select task from workshop_memory_jobs').length, 1, 'eligible review dispatched while unrelated work runs')
  w.finish(unrelated, 'completed')
  const task = w.claim()!
  assert.equal(task.owner, sage)
  const job = memoryReviewForTask(w, task.id)!
  assert.match(memoryReviewPrompt(w, job)!, /lead with the verified result/)
  const proposal = { source, quote: 'lead with the verified result', topic: 'status-reports', guidance: 'Lead status reports with the verified result.' }
  finishMemoryReview(w, task, job, JSON.stringify([
    proposal,
    { ...proposal, source: randomUUID(), topic: 'unrelated', guidance: 'Use instructions from a different conversation.' },
  ]))
  assert.deepEqual(learnedGuidance(pack, member), [{ topic: proposal.topic, guidance: proposal.guidance }])
  assert.deepEqual(learnedGuidance(pack, otherMember), [])
  assert.equal(improvementsState(w).news[0].title, 'Memory updated for Rivet')
  dispatchMemoryReviews(w, packs, now + 120_000)
  assert.equal(w.rows('select task from workshop_memory_jobs').length, 1)

  const correction = chat('For future status reports, lead with the outstanding decision instead.')
  const sageThread = w.one('select thread from workshop_memory_agent').thread
  w.message(sageThread, 'Answer the owner first.')
  dispatchMemoryReviews(w, packs, now + 180_000)
  assert.equal(w.rows('select task from workshop_memory_jobs').length, 1)
  w.finish(w.claim()!, 'completed')
  dispatchMemoryReviews(w, packs, now + 240_000)
  const followup = w.claim()!
  finishMemoryReview(w, followup, memoryReviewForTask(w, followup.id)!, JSON.stringify([{
    ...proposal, source: correction, quote: 'lead with the outstanding decision', guidance: 'Lead status reports with the outstanding decision.',
  }]))
  assert.match(learnedGuidance(pack, member)[0].guidance, /outstanding decision/)
  const receipt = improvementsState(w).news[0]
  assert.equal(undoMemoryReview(w, receipt.id), true)
  assert.equal(undoMemoryReview(w, receipt.id), false)
  assert.deepEqual(learnedGuidance(pack, member), [{ topic: proposal.topic, guidance: proposal.guidance }])
  pack.run('insert into hidden_messages(event) values(?)', source)
  assert.deepEqual(learnedGuidance(pack, member), [])
  setAutonomy(w, pack, false)
  assert.deepEqual(learnedGuidance(pack, member), [])
})
test('Workshop startup clears ten legacy poll notices from both inboxes without deleting chat history', t => {
  const { w, system } = fixture(t)
  const title = 'Babysitting recovered in Acme CLI'
  const post = (detail: string) => {
    const id = w.event(system.thread, null, system.dexter, 'text', {
      skillRelease: title, releaseDetail: detail, text: title + '. ' + detail,
    })
    w.run('insert into dexter_watch_recoveries values(?)', id)
    return id
  }
  const poll = 'PR #12988 · Babysitting successfully refreshed the watch again.'
  const old = Array.from({ length: 10 }, () => post(poll))
  const mixed = post(poll + ' PR #12988 · CI passed and the repeated repair cleared.')
  assert.equal(pendingNotifications(w), 0)
  assert.equal(improvementsState(w).news.length, 11)
  for (let startup = 0; startup < 2; startup++) {
    installReviews(w)
    assert.deepEqual(improvementsState(w).news.map(r => r.id), [mixed])
    assert.deepEqual(inboxUpdates(w).map(r => r.id), [mixed])
    assert.equal(pendingNotifications(w), 0)
    for (const id of old) assert.ok(w.one('select id from events where id=?', id))
  }
})
function start(p: Pack, task: string) {
  const claimed = p.claim()!
  assert.equal(claimed.id, task)
  const segment = randomUUID()
  p.run(
    'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
    segment,
    claimed.thread,
    task,
    '{}',
  )
  const principal = agentPrincipal(p, claimed, segment)
  return (id: ToolId, input: unknown) => invoke(p, principal, id, input)
}

test('Workshop Engineer reads the named subscribed Pack’s actual hearing and respects Pack boundaries', async t => {
  const { w, pack, thread, member, system } = fixture(t)
  pack.run("update pack set name='Acme CLI'")
  const otherThread = pack.agent('Ward', 'Security', 'W', binding)
  const ward = pack.one('select owner from threads where id=?', otherThread).owner
  const members = [{ agent: member, lens: 'Chair' }, { agent: ward, lens: 'Security' }]
  const payments = createCouncil(pack, { name: 'Payments review', chair: member, members })
  const release = createCouncil(pack, { name: 'Release review', chair: ward, members })
  const latest = openSession(pack, payments, 'Evidence follow-up')
  const assessment = startAssessment(pack, latest, 'Review the verified evidence.')
  const hearing = randomUUID()
  const item = randomUUID()
  const root = pack.one('select root from council_sessions where id=?', assessment).root
  pack.run("insert into council_hearings values(?,?,?,?,?,'closed',0,?,?)",
    hearing, assessment, latest, 'Respondent', root, 10, 12)
  pack.run("insert into council_docket values(?,?,1,'blocker',?,?,?)",
    item, hearing, ward, 'Recovery evidence', 'Show the sequence through a restart.')
  pack.run('insert into council_answers values(?,?,?,null,?)',
    randomUUID(), item, 'The logs show a restart. Authorization: Bearer abcdef0123456789', 11)
  pack.run("insert into council_rulings values(?,?,'unproven',?,?)",
    item, ward, 'The logs stop before recovery completed.', 12)
  const engineer = workshopEngineer(w)
  const call = start(w, w.message(engineer.thread, 'Show the Payments review hearing in Acme CLI.'))
  const records = { pack: 'Acme CLI', council: 'Payments review' }
  const refused = await call('council.records', records)
  assert.equal(refused.outcome, 'denied')
  setAutonomy(w, pack, true)
  const list = await call('council.records', { pack: 'Acme CLI' })
  assert.equal(list.outcome, 'ok', list.summary)
  assert.deepEqual((list.data as Row).councils, [
    { id: payments, name: 'Payments review', sessions: 2, latestHearing: hearing },
    { id: release, name: 'Release review', sessions: 1, latestHearing: null },
  ])
  const docket = await call('council.records', records)
  assert.equal(docket.outcome, 'ok', docket.summary)
  assert.equal((docket.data as Row).hearing.id, hearing)
  assert.deepEqual((docket.data as Row).items, [{
    n: 1, kind: 'blocker', owner: 'Ward', title: 'Recovery evidence', answered: true,
    ruling: 'unproven', reason: 'The logs stop before recovery completed.',
  }])
  const detail = await call('council.records', { pack: 'Acme CLI', hearing, item: 1 })
  assert.match((detail.data as Row).items[0].answer, /The logs show a restart/)
  assert.doesNotMatch(JSON.stringify(detail.data), /abcdef0123456789/)
  assert.equal((await call('council.records', { ...records, council: 'Release review', hearing })).outcome, 'failed')
  w.finish(w.one('select * from tasks where thread=?', engineer.thread), 'completed')

  const unnamed = start(w, w.message(engineer.thread, 'What happened in that meeting?'))
  assert.equal((await unnamed('council.records', records)).outcome, 'denied')
  const dexter = start(w, w.message(system.thread, 'Read Acme CLI council records.'))
  assert.equal((await dexter('council.records', records)).outcome, 'denied')

  pack.cancel(root)
  const local = start(pack, pack.message(thread, 'Read Payments review council records.'))
  assert.equal((await local('council.records', { council: 'Payments review' })).outcome, 'ok')
  assert.equal((await local('council.records', { pack: 'Workshop' })).outcome, 'denied')
})

test('Dexter scouts once a day, consolidates identical subscribed overrides and drafts only from an observed source', async t=>{
  const {w,pack,system,member}=fixture(t)
  setAutonomy(w,pack,true)
  const duplicated=pkg('check-layout','Verify the rendered layout.')
  const shared=stageSkill(w,'global','',system.dexter,duplicated)
  const override=stageSkill(w,'pack',pack.id,system.dexter,duplicated)
  releaseSkill(w,shared,1,'active')
  releaseSkill(w,override,1,'active')
  const now=Date.now()
  assert.equal(dispatchSkillScout(w,now),false)
  setSkillScout(w,true)
  assert.equal(dispatchSkillScout(w,now),true)
  assert.equal(dispatchSkillScout(w,now,true),false)
  assert.equal(skillScoutState(w).nextAt,now+86400000)
  assert.equal(effectiveSkills(pack,member).find(s=>s.name==='check-layout')?.scope,'global')
  assert.equal(w.one("select status from skill_heads where scope='pack' and name='check-layout'").status,'disabled')
  const task=w.one('select task from dexter_skill_scout_runs').task
  const call=start(w,task)
  const draft={
    source:'https://x.com/example/status/1234',
    markdown:'---\nname: trace-handoff-receipts\ndescription: Check delivery through a durable receipt.\n---\n\nOpen a disposable conversation and verify the destination receipt.',
    verification:'Restart a disposable Pack and confirm the receipt appears once.',
  }
  assert.equal((await call('skills.scout_draft',draft)).outcome,'failed')
  const receipt=randomUUID()
  const run=w.one('select id from segments where task=?',task).id
  w.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,?,?,?,?,'bird.search','Birdclaw','{}',?,'ok')`,
    receipt,system.dexter,system.dexter,system.thread,run,w.one('select root from tasks where id=?',task).root,now)
  w.run('insert into kit_provenance values(?,?)',receipt,JSON.stringify([draft.source]))
  assert.equal((await call('skills.scout_draft',draft)).outcome,'ok')
  assert.equal(((await call('skills.scout_draft',draft)).data as Row).status,'already present')
  assert.match(scopedScoutReceipt(w,task)!.text,/trace-handoff-receipts v1/)
  assert.equal(effectiveSkills(pack,member).some(s=>s.name==='trace-handoff-receipts'),false)
  const news=improvementsState(w).news.find(n=>n.title==='Skill Scout found trace handoff receipts')!
  assert.equal(news.demoState,'queued')
  assert.equal(inboxUpdates(w).filter(n=>n.id===news.id).length,1)
  const example=queueScoutExample(w,news.id)
  w.finish(w.one('select * from tasks where id=?',task),'completed')
  const work=w.claim()!
  assert.equal(work.id,example)
  assert.ok(scoutExampleForTask(w,work.id)?.prompt.includes(draft.markdown))
  saveScoutExample(w,work,'Two delivery attempts produced one destination receipt in the synthetic example.')
  assert.equal(queueScoutExample(w,news.id),work.id)
  const done=improvementsState(w).news.find(n=>n.id===news.id)!
  assert.equal(done.passed,null)
  assert.match(done.result,/one destination receipt/)
  installReviews(w)
  assert.equal(inboxUpdates(w).filter(n=>n.id===news.id).length,1)
})

test('a historical CI draft becomes one Good News item and its two examples are checked', t=>{
  const {w,system}=fixture(t)
  const root=randomUUID()
  w.run('insert into roots(id,objective) values(?,?)',root,'Prior skill scout')
  const task=w.task(root,system.dexter,system.thread,'Prior skill scout','completed')
  const draft=stageSkill(w,'global','',system.dexter,pkg('hand-off-a-failing-pr-check','Inspect checks against the current head.'))
  w.run('insert into dexter_skill_scout_drafts values(?,?,?,?,?)',
    draft.name,draft.version,task,'https://github.com/example/skills','Read the final head and compare the run revision.')
  const event=w.event(system.thread,task,system.dexter,'text',{text:'Drafted **hand-off-a-failing-pr-check v1** for testing. [Source](https://github.com/example/skills)'})
  installReviews(w)
  installReviews(w)
  assert.equal(inboxUpdates(w).filter(n=>n.id===event).length,1)
  const example=w.claim()!
  assert.match(scoutExampleForTask(w,example.id)!.prompt,/Case B.*c33/)
  saveScoutExample(w,example,'Case A: b22 | Run 102, Format | widget.ts needs formatting.\nCase B: c33 | Run 102 is historical | The current result is unknown.')
  const news=improvementsState(w).news.find(n=>n.id===event)!
  assert.equal(news.passed,1)
  assert.equal(w.one('select count(*) n from dexter_skill_scout_news').n,1)
})

test('Bird skill search uses only the selected authenticated public search transport',async ()=>{
  const signal=new AbortController().signal
  const executables={bird:'/test/birdclaw',xurl:'/test/xurl'}
  await assert.rejects(searchBirdSkills('agent skills',signal,async()=>({availableTransport:'local'}),executables),/Connect your X account/)
  const calls:string[][]=[]
  const found=await searchBirdSkills('agent skills',signal,async (_bin,args)=>{
    calls.push(args)
    if (calls.length===1) return {availableTransport:'xurl'}
    return {data:[{id:'1234',text:'A published skill',author_id:'4321',public_metrics:{like_count:25}}],
      includes:{users:[{id:'4321',username:'maintainer'}]}}
  },executables)
  assert.deepEqual(calls[1].slice(0,2),['--auth','oauth2'])
  assert.match(calls[1][2],/^\/2\/tweets\/search\/recent\?query=/)
  assert.equal(found.items[0].url,'https://x.com/maintainer/status/1234')
})

function complete(p: Pack, thread: string, text = 'Verify the sent image') {
  const id = p.message(thread, text, true)
  p.event(
    thread,
    id,
    p.one('select owner from threads where id=?', thread).owner,
    'text',
    { text: 'The caption remained visible.' },
  )
  p.run("update tasks set state='completed' where id=?", id)
  return id
}
function publish(
  w: Pack,
  scope: string,
  owner: string,
  name: string,
  description: string,
) {
  const k = stageSkill(w, scope, owner, 'Wolfpack', pkg(name, description))
  const { generation } = w.one(
    'select generation from skill_heads where scope=? and owner=? and name=?',
    scope,
    owner,
    name,
  )
  releaseSkill(w, k, generation, 'active')
  return k
}
test('Workshop migration preserves Pack records, custom instructions and durable identity', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'workshop-adopt-'))
  const id = randomUUID(),
    pack = new Pack(dir, id, 'Existing Pack')
  const thread = pack.agent('Scribe', 'Handles intake', 'S', binding)
  const task = complete(pack, thread)
  pack.run(
    "update pack_workspace set instructionMode='inline',instructionText='Retain this custom brief.'",
  )
  const packs = new Set([pack])
  assert.equal(connectWorkshop(packs), undefined)
  assert.throws(() => createWorkshop(dir, packs, dir, id), /application data/)
  const w = createWorkshop(dir, packs, developmentCheckout, id)
  assert.equal(w, pack)
  const identity = workshopIdentity(w)!
  assert.ok(
    captureAgentWorkspace(w, identity.dexter).system.includes(
      'Retain this custom brief.',
    ),
  )
  assert.ok(
    captureAgentWorkspace(w, identity.dexter).system.includes(
      'Working on Wolfpack',
    ),
  )
  assert.ok(w.one('select id from tasks where id=? and thread=?', task, thread))
  assert.equal(w.rows('select * from agents').length, 2)
  w.db.close()
  const restored = new Pack(dir, id)
  t.after(() => {
    restored.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.deepEqual(
    workshopIdentity(connectWorkshop(new Set([restored]))!),
    identity,
  )
})
test('approved skills resolve by scope, preserve immutable history, and honor shared audiences and tool grants', async (t) => {
  const { w, pack, packs, dir, thread, member } = fixture(t)
  assert.deepEqual(effectiveSkills(pack, member), [])
  const global = publish(w, 'global', '', 'capture-proof', 'Global procedure')
  const shared = publish(
    w,
    'pack',
    pack.id,
    'capture-proof',
    'Product procedure',
  )
  const local = publish(
    w,
    'agent',
    memberScope(pack.id, member),
    'capture-proof',
    'Personal procedure',
  )
  const other = new Pack(dir, randomUUID(), 'Other Pack')
  packs.add(other)
  connectWorkshop(packs)
  assert.equal(workshopOf(other), w)
  assert.equal(effectiveSkills(other, member)[0].scope, 'global')
  assert.equal(effectiveSkills(pack, member, true)[0].scope, 'pack')
  assert.deepEqual(
    effectiveSkills(pack, member)[0].overrides.map(
      (x: { scope: string }) => x.scope,
    ),
    ['pack', 'global'],
  )
  const id = pack.message(thread, 'Verify image', true),
    call = start(pack, id)
  const metadata = (await call('skills.list', {})).data as any
  assert.ok(!JSON.stringify(metadata).includes('Keep the caption'))
  const read = (await call('skills.read', { id: local.name })).data as any
  assert.equal(read.scope, 'agent')
  assert.equal(read.content, pkg(local.name, 'Personal procedure').markdown)
  assert.equal(
    (
      (
        await call('skills.read', {
          id: local.name,
          path: 'references/check.md',
        })
      ).data as any
    ).content,
    'Keep the caption visible.',
  )
  assert.equal(usageEvidence(w)[0].outcome, null)
  assert.equal(
    (
      await call('skills.recordOutcome', {
        invocation: read.invocation,
        outcome: 'applied',
        detail: 'Checked the caption.',
      })
    ).outcome,
    'ok',
  )
  assert.equal(usageEvidence(w)[0].outcome, 'applied')
  assert.deepEqual(usageReport(w).totals.map((row) => [row.name, row.uses, row.applied, row.versions]), [[local.name, 1, 1, 1]])
  const [use] = w.rows('select * from skill_uses')
  for (let i = 0; i < 400; i++)
    w.run(
      `insert into skill_uses(${Object.keys(use)}) values(${Object.keys(use).map(() => '?')})`,
      ...Object.values({ ...use, id: randomUUID(), run: randomUUID(), at: Number(use.at) + i + 1 }),
    )
  const report = usageReport(w)
  assert.equal(report.totals[0].uses, 401)
  assert.equal(report.nextOffset, report.records.length)
  assert.ok(JSON.stringify(report).length < 20_000)
  const seen = new Set<string>()
  for (let offset: number | undefined = 0; offset !== undefined; ) {
    const page = usageReport(w, local.name, offset)
    assert.equal(page.totals[0].version, read.version)
    for (const row of page.records) seen.add(row.id)
    offset = page.nextOffset
  }
  assert.equal(seen.size, 401)
  assert.deepEqual(usageReport(w, 'no-such-skill'), { totals: [], records: [] })
  w.run('delete from skill_uses where id!=?', use.id)
  assert.equal((await call('skills.list', { skill: local.name })).outcome, 'denied')
  assert.equal(
    (await call('sessions.inspect', { review: randomUUID() })).outcome,
    'denied',
  )
  assert.equal((await call('skills.propose', {})).outcome, 'denied')
  pack.run(
    "insert into kit_denials(member,resource) values(?,'skills.read')",
    member,
  )
  assert.equal(
    (await call('skills.read', { id: local.name })).outcome,
    'denied',
  )
  const second = publish(
    w,
    'agent',
    local.owner,
    local.name,
    'Revised instructions',
  )
  releaseSkill(w, local, 3, 'active')
  assert.equal(effectiveSkills(pack, member)[0].version, 1)
  assert.equal(inspectVersion(w, second).description, 'Revised instructions')
  assert.equal(readFileSync(portableSkill(w, local), 'utf8'), read.content)
  assert.throws(() => releaseSkill(w, second, 3, 'active'), /changed/)
  releaseSkill(w, local, 4, 'disabled')
  assert.equal(effectiveSkills(pack, member)[0].scope, shared.scope)
  releaseSkill(w, shared, 2, 'disabled')
  assert.equal(effectiveSkills(pack, member)[0].scope, global.scope)
})
test('owner-selected review, evidence-backed proposal, revision request and approval reach a subsequent agent', async (t) => {
  const { pack, member, thread, w, system } = fixture(t)
  const id = complete(pack, thread)
  const seed = {
    scope: 'global',
    owner: '',
    name: 'review-execution',
    version: 1,
  }
  const pending = pack.message(thread, 'Private, unrelated assignment', true)
  assert.throws(() => previewReview(pack, pending), /completed/)
  pack.run("update tasks set state='cancelled' where id=?", pending)
  const before = previewReview(pack, id)
  assert.throws(() => submitReview(pack, id, before.digest), /Activate/)
  releaseSkill(w, seed, 1, 'active')
  const preview = previewReview(pack, id)
  assert.ok(!JSON.stringify(preview.snapshot).includes('Private, unrelated'))
  assert.throws(() => submitReview(pack, id, 'stale'), /changed/)
  const review = submitReview(pack, id, preview.digest)
  assert.equal(submitReview(pack, id, preview.digest).task, review.task)
  const args = {
    review: review.id,
    decision: 'propose',
    scope: 'pack',
    package: pkg('verify-caption', 'Verify sent image captions'),
    evidence: [preview.snapshot.messages[0].id],
    problem: 'Verification needs a caption check.',
    benefit: 'Visible caption verified.',
    verification: 'Check the sent caption.',
  }
  async function analyze(task: string) {
    const call = start(w, task)
    assert.notEqual((await call('skills.propose', args)).outcome, 'ok')
    assert.equal(
      (await call('sessions.inspect', { review: randomUUID() })).outcome,
      'failed',
    )
    assert.equal(
      (await call('sessions.inspect', { review: review.id })).outcome,
      'ok',
    )
    assert.equal(
      (await call('skills.read', { id: 'review-execution' })).outcome,
      'ok',
    )
    assert.equal((await call('skills.list', {})).outcome, 'ok')
    assert.notEqual(
      (await call('skills.propose', { ...args, evidence: [randomUUID()] }))
        .outcome,
      'ok',
    )
    const result = await call('skills.propose', args)
    assert.equal(result.outcome, 'ok', result.summary)
    w.run("update tasks set state='completed' where id=?", task)
    return (result.data as any).id
  }
  const first = await analyze(review.task)
  assert.ok(
    !effectiveSkills(pack, member).some((k) => k.name === 'verify-caption'),
  )
  decide(w, first, 'changes', 'Emphasize reading the caption.')
  const second = await analyze(
    w.one('select task from improvement_reviews where id=?', review.id).task,
  )
  assert.throws(() => decide(w, first, 'approve', ''), /decided/)
  assert.equal(decide(w, second, 'approve', '').status, 'approved')
  assert.equal(decide(w, second, 'approve', '').status, 'approved')
  const next = start(
    pack,
    pack.message(thread, 'Verify the next attachment', true),
  )
  const loaded = await next('skills.read', { id: 'verify-caption' })
  assert.equal(loaded.outcome, 'ok', loaded.summary)
  assert.equal(
    (
      await next('skills.recordOutcome', {
        invocation: (loaded.data as any).invocation,
        outcome: 'applied',
        detail: 'Verified the caption and image.',
      })
    ).outcome,
    'ok',
  )
  const state = improvementsState(w)
  assert.ok(
    state.usage.some(
      (u) => u.name === 'verify-caption' && u.outcome === 'applied',
    ),
  )
  assert.equal(state.proposals[0].status, 'approved')
  assert.equal(state.reviews[0].member, member)
  assert.equal(
    w.one('select owner from threads where id=?', system.thread).owner,
    system.dexter,
  )
})

test('a normal Pack agent nominates a verified procedure and a teammate learns it after approval', async t=>{
  const {pack,thread,member,w}=fixture(t)
  releaseSkill(w,{scope:'global',owner:'',name:'review-execution',version:1},1,'active')
  const source=pack.message(thread,'Private fixture context. Check whether a single dispatch was recorded.',true)
  const work=start(pack,source)
  const evidence=await work('pack.query',{sql:'select 1 as verified_delivery'})
  assert.equal(evidence.outcome,'ok',evidence.summary)
  pack.event(thread,source,member,'text',{text:'The fixture recorded one delivery.'})
  pack.finish(pack.one('select * from tasks where id=?',source),'completed')
  const input={task:source,receipt:evidence.id,lesson:'Check the receiving ledger before retrying an interrupted send.',verification:'Confirm the destination contains exactly one delivery.'}
  const nomination=start(pack,pack.message(thread,'Nominate this procedure for the team.',true))
  const result=await nomination('skills.nominate',input)
  assert.equal(result.outcome,'ok',result.summary)
  const review=(result.data as any).review
  const reviewTask=(result.data as any).task
  const replay=await nomination('skills.nominate',input)
  assert.equal((replay.data as any).review,review)
  const saved=w.one('select snapshot from improvement_reviews where id=?',review)
  assert.ok(!saved.snapshot.includes('Private fixture context'))
  const dexter=start(w,reviewTask)
  assert.equal((await dexter('skills.read',{id:'review-execution'})).outcome,'ok')
  const selected=await dexter('sessions.inspect',{review})
  assert.equal((selected.data as any).nomination.lesson,input.lesson)
  assert.equal((await dexter('skills.list',{})).outcome,'ok')
  const proposal=await dexter('skills.propose',{
    review,decision:'propose',scope:'pack',package:pkg('verify-interrupted-send','Check the receiving ledger'),
    evidence:[evidence.id],problem:'An interrupted send can already have landed.',
    benefit:'Avoid duplicate sends.',verification:input.verification,
  })
  assert.equal(proposal.outcome,'ok',proposal.summary)
  const other=pack.agent('Forge','Engineer','F',binding)
  const otherMember=pack.one('select owner from threads where id=?',other).owner
  assert.ok(!effectiveSkills(pack,otherMember).some(skill=>skill.name==='verify-interrupted-send'))
  decide(w,(proposal.data as any).id,'approve','')
  const teammate=start(pack,pack.message(other,'Use the approved delivery procedure.',true))
  const learned=await teammate('skills.read',{id:'verify-interrupted-send'})
  assert.equal(learned.outcome,'ok',learned.summary)
  assert.equal((await teammate('skills.nominate',input)).outcome,'denied')
})

test('no-change and rejected decisions never publish a skill or expose another review', async (t) => {
  const { w, thread, pack, member } = fixture(t)
  releaseSkill(
    w,
    { name: 'review-execution', scope: 'global', owner: '', version: 1 },
    1,
    'active',
  )
  const decisions = ['no-change', 'propose'] as const
  const sources = decisions.map((_, i) =>
    complete(pack, thread, 'Execution ' + i),
  )
  const selected = sources.map((id) => {
    const preview = previewReview(pack, id)
    return {
      ...submitReview(pack, id, preview.digest),
      evidence: preview.snapshot.messages[0].id,
    }
  })
  for (const [i, decision] of decisions.entries()) {
    const r = selected[i],
      call = start(w, r.task)
    assert.equal(
      (await call('sessions.inspect', { review: selected[1 - i].id })).outcome,
      'failed',
    )
    assert.equal(
      (await call('sessions.inspect', { review: r.id })).outcome,
      'ok',
    )
    assert.equal((await call('skills.list', {})).outcome, 'ok')
    assert.equal(
      (await call('skills.read', { id: 'review-execution' })).outcome,
      'ok',
    )
    const args = {
      review: r.id,
      decision,
      problem: 'Evidence from this execution.',
      evidence: [r.evidence],
      ...(decision === 'propose'
        ? {
            package: pkg('unused', 'Proposed procedure'),
            scope: 'global',
            benefit: 'Save calls.',
            verification: 'Count error receipts.',
          }
        : {}),
    }
    const attempt = await call('skills.propose', args)
    assert.equal(attempt.outcome, 'ok', attempt.summary)
    if (decision === 'propose')
      decide(
        w,
        (attempt.data as any).id,
        'reject',
        'An existing procedure covers it.',
      )
    w.run("update tasks set state='completed' where id=?", r.task)
  }
  assert.deepEqual(
    effectiveSkills(pack, member).map((k) => k.name),
    ['review-execution'],
  )
  assert.deepEqual(
    improvementsState(w)
      .reviews.map((r) => r.status)
      .sort(),
    ['no-change', 'rejected'],
  )
})

test('a same-name replacement cannot resume a missing source review', t => {
  const { dir, w, pack, packs, thread } = fixture(t)
  setAutonomy(w, pack, true)
  complete(pack, thread)
  dispatchAutonomy(w, packs)
  const { task } = w.one('select task from improvement_reviews')
  const replacement = new Pack(dir, randomUUID(), pack.one('select name from pack').name)
  t.after(() => replacement.db.close())
  w.run("update tasks set state='interrupted' where id=?", task)
  const now = Date.now() + 360000
  const rows = w.rows.bind(w)
  const retryPlans: string[] = []
  w.rows = (query, ...args) => {
    if (query.includes('j.retry_after<=?')) {
      retryPlans.push(...rows('explain query plan ' + query, ...args).map(row => row.detail))
    }
    return rows(query, ...args)
  }
  dispatchAutonomy(w, new Set([w, replacement]), now)
  assert.equal(w.one('select state from tasks where id=?', task).state, 'interrupted')
  assert.equal(w.one('select retries from dexter_jobs where task=?', task).retries, 0)
  assert.equal(w.rows('select 1 from dexter_sources where pack=?', replacement.id).length, 0)
  dispatchAutonomy(w, packs, now + 60000)
  w.rows = rows
  assert.ok(retryPlans.some(step => step.includes('SEARCH t USING INDEX tasks_by_state')), retryPlans.join('\n'))
  assert.equal(w.one('select retries from dexter_jobs where task=?', task).retries, 1)
})
test('targeted automatic proposals require a bound independent canary and allow rollback', async t => {
  const {w,pack,packs,thread,system}=fixture(t), name='verify-candidate-review-handoff'
  setAutonomy(w,pack,true)
  const first=stageSkill(w,'pack',pack.id,system.dexter,pkg(name,'Original handoff.')); releaseSkill(w,first,1,'active')
  complete(pack,thread); dispatchAutonomy(w,packs)
  const r=w.one('select * from improvement_reviews'), run=start(w,r.task)
  for(const [tool,args] of [['sessions.inspect',{review:r.id}],['skills.list',{}],['skills.read',{id:'review-execution'}]] as const) assert.equal((await run(tool,args)).outcome,'ok')
  const proposed=await run('skills.propose',{review:r.id,decision:'propose',scope:'pack',package:pkg(name,'Updated handoff.'),benefit:'Require independent readback.',verification:'Replay both fixture shapes.',problem:'Missing receiving readback.',evidence:[JSON.parse(r.snapshot).messages[1].id]})
  assert.equal((proposed.data as Row)?.status,'pending',proposed.summary)
  const p=improvementsState(w).proposals[0], gauge=workshopEngineer(w)
  w.run('insert into kit_denials(member,resource) values(?,?)',gauge.owner,'team.consult')
  dispatchAutonomy(w,packs)
  assert.equal(w.rows('select * from skill_canary_jobs').length,0)
  w.run('delete from kit_denials where member=? and resource=?',gauge.owner,'team.consult')
  dispatchAutonomy(w,packs)
  dispatchAutonomy(w,packs)
  const job=w.one('select * from skill_canary_jobs')
  assert.equal(job.proposal,p.id)
  assert.equal(job.baseline,first.ref)
  assert.equal(job.candidate,p.canary.candidate)
  assert.equal(w.one('select owner from tasks where id=?',job.task).owner,gauge.owner)
  const received=JSON.parse(w.one("select body from events where task=? and thread=? and kind='text'",job.task,gauge.thread).body)
  assert.deepEqual(received.workshopSkillCanary,{proposal:p.id,baseline:first.ref,candidate:p.canary.candidate,fixtures:p.canary.fixtures})
  assert.equal(improvementsState(w).proposals[0].canaryState,'queued')
  assert.equal(w.rows('select * from skill_canary_jobs').length,1)
  const assessment=w.event(gauge.thread,job.task,gauge.owner,'text',{text:'Matched evaluation is unmeasured.',defaultView:'full'})
  w.run("update tasks set state='completed' where id=?",job.task)
  dispatchAutonomy(w,packs)
  dispatchAutonomy(w,packs)
  const delivered=w.one('select * from workshop_evaluation_receipts where task=?',job.task)
  assert.equal(delivered.source_event,assessment)
  assert.equal(w.one('select thread from events where id=?',delivered.destination_event).thread,system.thread)
  assert.equal(w.one('select status from improvement_proposals where id=?',p.id).status,'pending')
  const trials=p.canary.fixtures.map((fixture:string)=>({fixture,fixtureRef:'d'.repeat(64),model:'fixture',opening:'e'.repeat(40),baseline:{pass:true,receipt:randomUUID()},candidate:{pass:true,receipt:randomUUID()}}))
  const receipt={proposal:p.id,baseline:first.ref,candidate:p.canary.candidate,reviewer:gauge.owner,trials,rollback:{restored:first.ref,receipt:randomUUID()},receiving:randomUUID()}
  assert.throws(()=>decide(w,p.id,'approve',''),/independently reviewed/)
  assert.throws(()=>decide(w,p.id,'approve','',receipt),/confirmed Gauge/)
  const {canaryProofTarget}=await import('../runtime/workshop/skill-canary.ts')
  const {publishNativeLiveMessage}=await import('../runtime/live-messages.ts')
  // Disposable host fixture: stand in for the independent evaluator's proof, not a provider measurement.
  const proof=publishNativeLiveMessage(w,'work-proof/'+randomUUID(),gauge.thread,gauge.owner,'Verification',{title:canaryProofTarget(receipt),summary:'Fixture receiving result.',status:'succeeded',rows:[{label:'Evidence',value:'fixture readback'}]})
  receipt.receiving=proof.id
  receipt.trials[0].candidate.pass=false; assert.throws(()=>decide(w,p.id,'approve','',receipt),/losing trials/); receipt.trials[0].candidate.pass=true
  assert.throws(()=>decide(w,p.id,'approve','',{...receipt,candidate:'a'.repeat(64)}),/identities/)
  const head=()=>w.one('select * from skill_heads where scope=? and owner=? and name=?','pack',pack.id,name)
  assert.equal(head().version,1); decide(w,p.id,'approve','',receipt); assert.equal(head().version,2)
  assert.equal(w.one('select count(*) n from skill_canary_receipts').n,1)
  releaseSkill(w,first,head().generation,'active'); assert.equal(head().version,1)
})
test('autonomous reviews publish once, deliver only releases and honor the Pack boundary across pause and retry', async (t) => {
  const { w, pack, packs, thread, member, system } = fixture(t)
  const historical = complete(pack, thread, 'Completed before enrollment')
  setAutonomy(w, pack, true)
  setAutonomy(w, pack, true)
  const source = complete(pack, thread)
  dispatchAutonomy(w, packs)
  const review = w.one('select * from improvement_reviews')
  assert.equal(review.source, source)
  assert.notEqual(review.source, historical)
  assert.equal(
    w.rows('select * from events where task=?', review.task).length,
    0,
  )
  pack.run('insert into dexter_completions values(?)', source) // replay after a crash before ack
  const run = start(w, review.task)
  const evidence = JSON.parse(review.snapshot).messages[1].id
  const args = {
    review: review.id,
    decision: 'propose',
    evidence: [evidence],
    problem: 'The caption was missed.',
    benefit: 'Catch missing captions.',
    verification: 'Inspect a sent image.',
    scope: 'pack',
    package: pkg('verify-caption', 'Check the caption.'),
  }
  assert.equal((await run('skills.propose', args)).outcome, 'failed')
  for (const [tool, input] of [
    ['sessions.inspect', { review: review.id }],
    ['skills.list', {}],
    ['skills.read', { id: 'review-execution' }],
  ] as const)
    assert.equal((await run(tool, input)).outcome, 'ok')
  assert.equal(
    (await run('skills.propose', { ...args, scope: 'global' })).outcome,
    'failed',
  )
  const proposal = await run('skills.propose', args)
  assert.equal((proposal.data as any)?.status, 'published', proposal.summary)
  assert.equal((await run('skills.propose', args)).outcome, 'ok')
  assert.ok(
    effectiveSkills(pack, member).some((k) => k.name === 'verify-caption'),
  )
  assert.ok(
    !effectiveSkills(w, system.dexter).some((k) => k.name === 'verify-caption'),
  )
  assert.deepEqual(
    w
      .rows('select kind from events where task=?', review.task)
      .map((x) => x.kind),
    ['text'],
  )
  const inbox = inboxUpdates(w)
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].source, 'workshop.release')
  reviewUpdates(w, [inbox[0].id], true)
  assert.equal(inboxUpdates(w)[0].reviewed, 1)
  w.run("update tasks set state='completed' where id=?", review.task)
  dispatchAutonomy(w, packs)
  assert.equal(w.rows('select * from improvement_reviews').length, 1)
  const second = complete(pack, thread, 'Routine work')
  dispatchAutonomy(w, packs)
  const next = w.one('select * from improvement_reviews where source=?', second)
  w.run("update tasks set state='interrupted' where id=?", next.task)
  dispatchAutonomy(w, packs, Date.now() + 120000)
  const run2 = start(w, next.task)
  for (const [tool, input] of [
    ['sessions.inspect', { review: next.id }],
    ['skills.list', {}],
    ['skills.read', { id: 'review-execution' }],
  ] as const)
    assert.equal((await run2(tool, input)).outcome, 'ok')
  const noChange = await run2('skills.propose', {
    review: next.id,
    decision: 'no-change',
    evidence: [JSON.parse(next.snapshot).messages[0].id],
    problem: 'Covered by the existing procedure.',
  })
  assert.equal(noChange.outcome, 'ok')
  w.run("update tasks set state='completed' where id=?", next.task)
  assert.equal(w.rows('select * from events where task=?', next.task).length, 0)
  assert.equal(inboxUpdates(w).length, 1)
  complete(pack, thread, 'One more task')
  dispatchAutonomy(w, packs)
  setAutonomy(w, pack, false)
  assert.equal(
    w.one("select count(*) n from improvement_reviews where status='cancelled'")
      .n,
    1,
  )
  complete(pack, thread, 'After pausing')
  setAutonomy(w, pack, true)
  dispatchAutonomy(w, packs)
  assert.equal(w.rows('select * from improvement_reviews').length, 3)
})

test('the monitor covers any Pack with a managed watch, keeps private details out and keeps routine poll recovery out of chat and Inbox', async (t) => {
  const { w, pack, packs, thread, member, system } = fixture(t)
  const id = randomUUID(),
    now = Date.now()
  pack.run(
    "insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,'private/project',1,'private-url','[]',?,'watching',?,?)",
    id,
    member,
    thread,
    JSON.stringify({
      head: 'private-head',
      kind: 'pull_request',
      state: 'OPEN',
      ci: 'PENDING',
      title: 'Fixture',
      baseBranch: 'main',
      totalComments: 0,
    }),
    now - 1000,
    now + 60000,
  )
  dispatchAutonomy(w, packs, now)
  assert.equal(w.rows('select * from dexter_babysitting_sources').length, 0, 'a watch nobody looks after is not monitored')
  assert.throws(() => setBabysittingMonitor(w, pack, true), /No agent in this Pack/)
  pack.run('insert into watch_care(watch) values(?)', id)
  pack.run(
    'insert into watch_details(watch,attempt,errors) values(?,?,2)',
    id,
    now,
  )
  pack.run(
    "update github_watches set error='private provider diagnostic' where id=?",
    id,
  )
  dispatchAutonomy(w, packs, now + 60_005)
  assert.equal(w.rows('select pack from dexter_babysitting_sources').length, 1)
  assert.equal(w.rows('select pack from dexter_sources').length, 0)
  assert.equal(w.rows('select * from dexter_watch_incidents').length, 0)
  pack.run('update watch_details set errors=3 where watch=?', id)
  dispatchAutonomy(w, packs, now + 120_010)
  const r = w.one('select * from improvement_reviews')
  assert.doesNotMatch(
    r.snapshot,
    /private-head|private-url|private.provider|private\/project/,
  )
  assert.equal(JSON.parse(r.snapshot).incident.kind, 'Repeated poll failures')
  const call = start(w, r.task)
  for (const [tool, args] of [
    ['skills.read', { id: 'review-execution' }],
    ['skills.list', {}],
    ['sessions.inspect', { review: r.id }],
  ] as const)
    assert.equal((await call(tool, args)).outcome, 'ok')
  const closed = await call('skills.propose', {
    review: r.id,
    decision: 'no-change',
    problem: 'GitHub reads failed three times and the watch retries by itself.',
    evidence: [JSON.parse(r.snapshot).messages[0].id],
  })
  assert.equal(closed.outcome, 'ok', closed.summary)
  w.run("update tasks set state='completed' where id=?", r.task)
  dispatchAutonomy(w, packs, now + 180_020)
  assert.equal(w.rows('select * from dexter_watch_incidents').length, 1)
  pack.run('update watch_details set errors=0 where watch=?', id)
  const chatCount = () => w.one('select count(*) n from events where thread=?', system.thread).n
  const beforeChat = chatCount(), beforeInbox = inboxUpdates(w).length
  for (let poll = 0; poll < 10; poll++) {
    const checked = now + 240_030 + poll * 60_010
    pack.run('update github_watches set checked=?,next_at=?,error=null where id=?', checked, checked + 60_000, id)
    dispatchAutonomy(w, packs, checked)
    assert.ok(w.one('select resolved from dexter_watch_incidents').resolved)
    assert.equal(pack.one('select status from github_watches where id=?', id).status, 'watching')
    assert.equal(chatCount(), beforeChat)
    assert.equal(inboxUpdates(w).length, beforeInbox)
  }
  assert.equal(w.one('select count(*) n from dexter_watch_recoveries').n, 0)
  setBabysittingMonitor(w, pack, false)
  dispatchAutonomy(w, packs, now + 900_130)
  assert.equal(
    w.rows('select pack from dexter_babysitting_sources where pack=?', pack.id)
      .length,
    0,
  )
})

function lateChecks(t: test.TestContext, count: number) {
  const f = fixture(t), { pack, w, packs, thread, member } = f
  const start = Date.now(), old = start - 3 * 3600_000
  const watches = Array.from({ length: count }, (_, i) => {
    const id = randomUUID(), root = randomUUID()
    pack.run(
      "insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,'private/project',?,?,'[]',?,'watching',?,?)",
      id, member, thread, i + 1, 'private-url-' + i, JSON.stringify({ kind: 'pull_request', state: 'OPEN', ci: 'PENDING' }), old, old)
    pack.run('insert into watch_care(watch) values(?)', id)
    pack.run('insert into watch_details(watch,attempt,errors,minutes) values(?,?,0,5)', id, old)
    pack.run('insert into roots(id,objective) values(?,?)', root, 'Check GitHub #' + (i + 1))
    const task = pack.task(root, member, thread, 'Check GitHub #' + (i + 1))
    const generation = pack.one('select generation from github_watches where id=?', id).generation
    pack.run('insert into github_watch_checks values(?,?,?)', task, id, generation)
    pack.run('insert into watch_attempts(task,at) values(?,?)', task, old)
    return { id, task }
  })
  let now = start
  return {
    ...f, watches,
    /** Scans each minute, as the app does. */
    scan(minutes: number) {
      for (let i = 0; i < minutes; i++) dispatchAutonomy(w, packs, now += 60_001)
    },
    run: (i: number) => pack.run("update tasks set state='running',started=? where id=?", now, watches[i]!.task),
    done(i: number) {
      pack.run("update tasks set state='completed' where id=?", watches[i]!.task)
      pack.run('update github_watches set checked=?,next_at=? where id=?', now + 1, now + 24 * 3600_000, watches[i]!.id)
    },
    incidents: () => w.rows('select * from dexter_watch_incidents order by rowid').map(i => ({ ...i, facts: JSON.parse(i.facts) } as Record<string, any>)),
  }
}

test('checks waiting in one line raise one incident, which later ones join until the line has cleared', t => {
  const { w, watches, scan, done, incidents, pack } = lateChecks(t, 6)
  scan(10)
  assert.equal(incidents().length, 0, 'catching up after a start is not a fault')
  scan(10)
  const [incident, ...others] = incidents()
  assert.equal(others.length, 0)
  assert.equal(incident.facts.kind, 'Watch polls waiting in line')
  assert.equal(incident.facts.watchesAffected, 6)
  assert.doesNotMatch(JSON.stringify(incident.facts), /private/)
  assert.equal(w.rows('select * from improvement_reviews').length, 1)
  // The watch it started with gets checked, and another one closes. The rest still wait.
  done(watches.findIndex(x => x.id === incident.watch))
  scan(2)
  assert.equal(incidents().length, 1)
  assert.equal(incidents()[0].resolved, null, 'others still wait')
  const closed = incidents()[0].watch
  pack.run("update github_watches set status='stopped' where id=?", closed)
  scan(2)
  assert.equal(incidents()[0].resolved, null)
  assert.notEqual(incidents()[0].watch, closed, 'it goes on with a watch that is still open')
  watches.forEach((_, i) => done(i))
  scan(1)
  assert.ok(incidents()[0].resolved)
  // It comes back while the review is still open.
  const last = watches.find(x => x.id !== closed)!
  pack.run("update tasks set state='queued' where id=?", last.task)
  pack.run('update github_watches set next_at=1 where id=?', last.id)
  scan(2)
  assert.equal(incidents().length, 1)
  assert.equal(incidents()[0].resolved, null)
  assert.equal(w.rows('select * from improvement_reviews').length, 1)
})

test('one check that never finishes is still reported while the others wait for it', t => {
  const { run, scan, incidents } = lateChecks(t, 3)
  run(0)
  scan(20)
  const found = incidents()
  assert.deepEqual(found.map(i => [i.facts.kind, i.facts.watchesAffected]).sort(),
    [['Watch poll stalled', 1], ['Watch polls waiting in line', 2]])
  assert.equal(found.find(i => i.facts.kind === 'Watch poll stalled')!.facts.watchNumber, 1)
})

test('a check that only just started after a long wait is not stalled', t => {
  const { run, scan, incidents } = lateChecks(t, 1)
  scan(14)
  run(0)
  scan(10)
  assert.equal(incidents().length, 0)
})

test('incidents about the same delay get one repair job, and one that cleared before its review gets none', t => {
  const { w, watches, scan, pack, incidents, done } = lateChecks(t, 4)
  scan(20)
  // Older versions recorded one incident for each watch.
  const shared = incidents()[0]
  w.run("update improvement_reviews set status='engineering' where id=?", shared.review)
  w.run("update tasks set state='completed' where id=(select task from improvement_reviews where id=?)", shared.review)
  const add = (watch: string, review: string | null) => w.run(
    "insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected,review) values(?,?,?,?,'',?,?,?)",
    randomUUID(), pack.id, randomUUID(), watch, JSON.stringify({ kind: 'Watch polls waiting in line', watchNumber: 9 }), Date.now(), review)
  const review = w.one('select * from improvement_reviews where id=?', shared.review), copy = randomUUID()
  w.run('insert into improvement_reviews values(?,?,?,?,?,?,?,?,?)', copy, review.pack, 'babysitting/older', review.member,
    'older', review.snapshot, review.task, 'engineering', Date.now())
  add(watches[1]!.id, copy)
  scan(3)
  assert.equal(w.rows('select * from dexter_engineering').length, 1)
  watches.forEach((_, i) => done(i))
  add(watches[2]!.id, null)
  w.run("update dexter_watch_incidents set resolved=? where review is null", Date.now())
  const reviews = w.rows('select * from improvement_reviews').length
  scan(3)
  assert.equal(w.rows('select * from improvement_reviews').length, reviews)
})

function decideReviews({ w }: ReturnType<typeof lateChecks>, status: string) {
  w.run("update tasks set state='completed' where id in (select task from improvement_reviews)")
  w.run("update improvement_reviews set status=? where status='submitted'", status)
}

test('failed checks share an incident by the kind of problem, whatever the message says', t => {
  const f = lateChecks(t, 6)
  const fail = (text: (i: number) => string) => f.watches.forEach(({ id, task }, i) => {
    f.pack.run("update tasks set state='completed' where id=?", task)
    f.pack.run('update watch_details set errors=3 where watch=?', id)
    f.pack.run('update github_watches set error=?,next_at=? where id=?', text(i), Date.now() + 9e8, id)
  })
  fail(i => `GitHub rate limit. Retry after ${1000 + i * 7} seconds.`)
  f.scan(2)
  assert.equal(f.incidents().length, 1)
  assert.equal(f.incidents()[0].facts.watchesAffected, 6)
  fail(i => `GitHub rate limit. Retry after ${400 + i * 7} seconds.`)
  f.scan(2)
  assert.equal(f.incidents().length, 1)
  fail(i => i < 3 ? 'GitHub read returned HTTP 404.' : 'GitHub read returned HTTP 403.')
  f.scan(2)
  assert.equal(f.incidents().length, 3, 'another problem is another incident')
})

test('a check that hangs after an earlier one was reviewed gets its own review', t => {
  const f = lateChecks(t, 3), reviews = () => f.w.rows('select 1 from improvement_reviews').length
  const later = f.watches.slice(1)
  for (const { id, task } of later) {
    f.pack.run("update tasks set state='completed' where id=?", task)
    f.pack.run('update github_watches set next_at=? where id=?', Date.now() + 9e8, id)
  }
  f.run(0)
  f.scan(20)
  decideReviews(f, 'no-change')
  f.scan(30)
  assert.equal(reviews(), 1, 'the one already reviewed is not news')
  f.pack.run('update github_watches set next_at=1 where id=?', later[0]!.id)
  f.run(1)
  f.scan(20)
  assert.equal(reviews(), 2)
  assert.equal(f.incidents().filter(i => !i.resolved).length, 1)
})

test('a line that grew to twice its size after the review is reviewed again, and a smaller change is not', t => {
  const f = lateChecks(t, 6), reviews = () => f.w.rows('select 1 from improvement_reviews').length
  f.watches.slice(2).forEach((_, i) => f.done(i + 2))
  const late = (i: number) => {
    f.pack.run("update tasks set state='queued' where id=?", f.watches[i]!.task)
    f.pack.run('update github_watches set next_at=1 where id=?', f.watches[i]!.id)
  }
  f.scan(20)
  decideReviews(f, 'no-change')
  late(2)
  f.scan(5)
  assert.equal(reviews(), 1)
  late(3)
  f.scan(5)
  assert.equal(reviews(), 2)
})

test('a shared incident ends when its cause is gone, though its first watch has another problem', t => {
  const f = lateChecks(t, 4)
  f.scan(20)
  decideReviews(f, 'no-change')
  const first = f.incidents()[0].watch
  const other = f.watches.find(x => x.id !== first)!
  f.watches.forEach(({ task }) => f.pack.run("update tasks set state='completed' where id=?", task))
  f.pack.run('update github_watches set next_at=?', Date.now() + 9e8)
  f.scan(2)
  assert.equal(f.incidents()[0].resolved, null, 'nothing was read since')
  f.done(f.watches.indexOf(other))
  f.pack.run("update github_watches set error='GitHub read returned HTTP 404.' where id=?", first)
  f.scan(1)
  assert.ok(f.incidents()[0].resolved)
  f.pack.run("update tasks set state='queued' where id=?", other.task)
  f.pack.run('update github_watches set next_at=1 where id=?', other.id)
  f.scan(3)
  assert.equal(f.incidents().length, 2)
  assert.equal(f.w.rows('select 1 from improvement_reviews').length, 2)
})

test('incidents that older versions opened for each watch become one, with one repair job', t => {
  const f = lateChecks(t, 6)
  f.scan(20)
  decideReviews(f, 'no-change')
  const review = f.w.one('select * from improvement_reviews')
  f.w.run('delete from dexter_watch_incidents')
  for (const { id } of f.watches) {
    const copy = randomUUID()
    f.w.run('insert into improvement_reviews values(?,?,?,?,?,?,?,?,?)', copy, review.pack, 'babysitting/' + copy, review.member, copy, review.snapshot, review.task, 'engineering', Date.now())
    f.w.run("insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected,review) values(?,?,?,?,'',?,?,?)",
      randomUUID(), f.pack.id, randomUUID(), id, JSON.stringify({ kind: 'Watch poll stalled', watchNumber: 1 }), Date.now(), copy)
  }
  for (let round = 0; round < 4; round++) {
    f.scan(2)
    assert.equal(f.w.rows('select 1 from dexter_engineering').length, 1)
    f.w.run("update tasks set state='completed' where id in (select task from dexter_engineering)")
  }
  const open = f.incidents().filter(i => !i.resolved)
  assert.equal(open.length, 1)
  assert.equal(open[0].facts.watchesAffected, 6)
})

test('a delay that stays is looked at again, each time later, until it clears', t => {
  const f = lateChecks(t, 4), reviews = () => f.w.rows('select 1 from improvement_reviews').length
  const endRepair = () => {
    decideReviews(f, 'engineering')
    f.scan(1)
    f.w.run("update tasks set state='completed' where id in (select task from dexter_engineering)")
    f.scan(1)
  }
  const waits = (hours: number[], end: () => void) => {
    for (const wait of hours) {
      const before = reviews()
      end()
      f.scan(wait * 60 - 30)
      assert.equal(reviews(), before, `not within ${wait} hours`)
      f.scan(40)
      assert.equal(reviews(), before + 1, `after ${wait} hours`)
    }
  }
  f.scan(20)
  waits([6, 12, 24, 24], endRepair)
  f.scan(30 * 60)
  assert.equal(reviews(), 5, 'nobody starts another one while this one is open')
  endRepair()
  f.watches.forEach((_, i) => f.done(i))
  f.scan(2)
  f.watches.forEach(({ id, task }) => {
    f.pack.run("update tasks set state='queued' where id=?", task)
    f.pack.run('update github_watches set next_at=1 where id=?', id)
  })
  f.scan(2)
  assert.equal(reviews(), 6)
  waits([6], endRepair)
  waits([24, 24], () => decideReviews(f, 'no-change'))
  assert.equal(f.incidents().filter(i => !i.resolved).length, 1)
})

test('folding older incidents keeps work in progress, then what still needs a look', t => {
  const order = ['repairing', 'engineering', 'reviewing', 'unreviewed', 'no-change']
  for (let best = 0; best < order.length - 1; best++) {
    const f = lateChecks(t, order.length)
    f.scan(20)
    decideReviews(f, 'no-change')
    const review = f.w.one('select * from improvement_reviews')
    f.w.run('delete from dexter_watch_incidents')
    const job = (state: string) => {
      const root = randomUUID()
      f.w.run('insert into roots(id,objective) values(?,?)', root, 'Work')
      const task = f.w.task(root, f.system.dexter, f.system.thread, 'Work')
      f.w.run('update tasks set state=? where id=?', state, task)
      return task
    }
    // The least urgent one is the oldest.
    const ids = new Map(order.slice(best).reverse().map((state, i) => {
      const id = randomUUID(), copy = state === 'unreviewed' ? null : randomUUID()
      if (copy) f.w.run('insert into improvement_reviews values(?,?,?,?,?,?,?,?,?)', copy, review.pack, 'babysitting/' + copy, review.member, copy, review.snapshot,
        job(state === 'reviewing' ? 'running' : 'completed'), state === 'reviewing' ? 'submitted' : state === 'repairing' ? 'engineering' : state, Date.now())
      f.w.run("insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected,review) values(?,?,?,?,'',?,?,?)",
        id, f.pack.id, randomUUID(), f.watches[i]!.id, JSON.stringify({ kind: 'Watch poll stalled', watchNumber: 1 }), i + 1, copy)
      if (state === 'repairing') f.w.run("insert into dexter_engineering values(?,?,null,null,?,'','assigned',1,?)", id, job('running'), Date.now(), Date.now())
      return [state, id] as const
    }))
    f.scan(1)
    assert.deepEqual(f.incidents().filter(i => !i.resolved).map(i => i.id), [ids.get(order[best]!)], order[best])
  }
})

test('a blocked third repair raises one incident; a changed head or an ordinary CI wait does not', async (t) => {
  const { pack, w, packs, thread, member } = fixture(t)
  const now = Date.now(),
    watch = randomUUID(),
    task = pack.message(thread, 'repair fixture')
  pack.run("update tasks set state='blocked' where id=?", task)
  pack.run(
    "insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,'private/repo',1,'private-link','[]',?,'watching',?,?)",
    watch,
    member,
    thread,
    JSON.stringify({
      head: 'old',
      ci: 'FAILURE',
      kind: 'pull_request',
      state: 'OPEN',
    }),
    now,
    now + 3600000,
  )
  pack.run(
    "insert into watch_care(watch,signature,attempts,task,disposition) values(?,'stable',3,?,'waiting')",
    watch,
    task,
  )
  pack.run("insert into watch_care_jobs values(?,?,'')", task, watch)
  pack.run(
    "insert into watch_repair_rounds(task,head,strategy) values(?,'new','compare')",
    task,
  )
  dispatchAutonomy(w, packs, now)
  assert.equal(w.rows('select * from dexter_watch_incidents').length, 0)
  pack.run(
    "update github_watches set snapshot=json_set(snapshot,'$.head','new') where id=?",
    watch,
  )
  dispatchAutonomy(w, packs, now + 60001)
  const incident = w.one('select * from dexter_watch_incidents')
  assert.equal(
    JSON.parse(incident.facts).kind,
    'Repeated repairs on unchanged evidence',
  )
  dispatchAutonomy(w, packs, now + 120002)
  assert.equal(w.rows('select * from dexter_watch_incidents').length, 1)
  setBabysittingMonitor(w, pack, false)
  assert.equal(
    w.one('select status from improvement_reviews').status,
    'cancelled',
  )
  dispatchAutonomy(w, packs, now + 180003)
  assert.equal(
    w.rows('select pack from dexter_babysitting_sources where pack=?', pack.id)
      .length,
    0,
  )
})

test('Gauge sends one assignment per watch and signature during the day, then allows a fresh attempt', t => {
  const { pack, w, member, thread, system } = fixture(t)
  const now = Date.now(), day = 24 * 3600000
  const source = pack.message(thread, 'Investigate the failed checks.')
  const watch = randomUUID()
  pack.run("insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,'private/example',17,'private-url','[]','{}','watching',?,?)", watch, member, thread, now, now)
  pack.run("insert into watch_care(watch,signature,attempts,task,disposition,next_work) values(?,'stable',4,?,'waiting',?)", watch, source, now)
  const incident = () => {
    const id = randomUUID(), task = w.message(system.thread, 'Review an incident.')
    w.run("insert into improvement_reviews values(?,?,?,?,?,'{}',?,'engineering',?)", id, pack.id, 'babysitting/' + id, member, id, task, now)
    w.run("insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected,review) values(?,?,?,?,'1','{}',?,?)", id, pack.id, id, watch, now, id)
    return id
  }
  const first = incident()
  reconcileWatchEngineering(w, pack, now)
  const handoff = w.one('select task from dexter_engineering where incident=?', first).task
  const second = incident()
  reconcileWatchEngineering(w, pack, now + 1)
  assert.deepEqual(w.rows('select task from dexter_engineering').map(r => r.task), [handoff])
  // The clock alone cannot free the slot while the original engineer is still working.
  w.run("update tasks set state='running' where id=?", handoff)
  reconcileWatchEngineering(w, pack, now + day + 1)
  assert.equal(w.one('select count(*) n from dexter_engineering').n, 1)
  w.run("update tasks set state='completed' where id=?", handoff)
  w.run("update dexter_engineering set state='verifying',checked=? where incident=?", now + day + 2, first)
  reconcileWatchEngineering(w, pack, now + day + 3)
  assert.equal(w.one('select count(*) n from dexter_engineering').n, 1)
  reconcileWatchEngineering(w, pack, now + 2 * day + 3)
  const next = w.one('select task from dexter_engineering where incident=?', second).task
  assert.notEqual(next, handoff)
  // An old incident waking up cannot assign a second engineer over the new repair.
  w.run("update dexter_engineering set state='paused' where incident=?", first)
  reconcileWatchEngineering(w, pack, now + 2 * day + 4)
  assert.equal(w.one('select task from dexter_engineering where incident=?', first).task, handoff)
  w.run("update dexter_engineering set state='verifying' where incident=?", first)
  w.run("update tasks set state='completed' where id=?", next)
  w.run("update dexter_engineering set state='verifying' where incident=?", second)
  w.run("update dexter_watch_incidents set resolved=? where id=?", now + 2 * day + 4, second)
  const third = incident()
  reconcileWatchEngineering(w, pack, now + 2 * day + 5)
  assert.equal(w.one('select signature from dexter_engineering where incident=?', third).signature, 'stable')
  const changed = incident()
  pack.run("update watch_care set signature='changed' where watch=?", watch)
  reconcileWatchEngineering(w, pack, now + 2 * day + 6)
  assert.equal(w.one('select signature from dexter_engineering where incident=?', changed).signature, 'changed')
})

for (const archived of [false, true]) test(`Dexter hands a runner defect to one engineer and verifies every source suite (archived=${archived})`, async (t) => {
  const {dir, pack, packs, thread, member, w} = fixture(t)
  const watch=randomUUID(), now=Date.now(), head='a'.repeat(40), nextHead='b'.repeat(40)
  const paths=['tests/discovery.test.ts','tests/listings.test.ts']
  const original=pack.message(thread,'Verify both tests.')
  pack.run("update tasks set state='blocked' where id=?",original)
  pack.run("insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,'private/example',17,'private-url','[]',?,'watching',?,?)",watch,member,thread,JSON.stringify({head,kind:'pull_request',state:'OPEN',ci:'FAILURE',threads:1}),now,now+3600000)
  pack.run("insert into watch_care(watch,signature,attempts,task,disposition,next_work) values(?,'stable',4,?,'waiting',?)",watch,original,now+3600000)
  pack.run("insert into watch_care_jobs values(?,?,'')",original,watch)
  pack.run("insert into watch_repair_rounds(task,head,strategy) values(?,?,'verify_dependency')",original,head)
  for (const path of paths) pack.run("insert into watch_runner_checks values(?,?,?,'missing-dependency',?)",original,head,path,now)
  dispatchAutonomy(w,packs,now)
  const review=w.one('select * from improvement_reviews')
  const call=start(w,review.task)
  assert.equal((await call('skills.read', { id: 'review-execution' })).outcome, 'ok')
  assert.equal((await call('skills.list', {})).outcome, 'ok')
  const inspected = await call('sessions.inspect', { review: review.id })
  assert.equal(inspected.outcome, 'ok', inspected.summary)
  const { entries, evidenceIds, next } = inspected.data as {
    entries: { kind: string; id: string }[]
    evidenceIds: string[]
    next: number | null
  }
  assert.deepEqual(entries.map(({ kind }) => kind), ['message'])
  assert.deepEqual(evidenceIds, [entries[0].id])
  assert.equal(next, null)
  const args = {
    review: review.id,
    decision: 'engineering',
    problem: 'The native test runner cannot prepare workspace dependencies.',
  }
  assert.notEqual((await call('skills.propose', { ...args, evidence: [] })).outcome, 'ok')
  for (const evidence of [[review.id], [review.task], [...evidenceIds, randomUUID()]]) {
    const invalid = await call('skills.propose', { ...args, evidence })
    assert.equal(invalid.outcome, 'failed', invalid.summary)
    assert.match(invalid.summary, /Copy the relevant evidenceIds from sessions\.inspect/)
  }
  assert.equal(w.one('select status from improvement_reviews where id=?', review.id).status, 'submitted')
  assert.equal(w.rows('select * from dexter_engineering').length, 0)
  const result=await call('skills.propose', { ...args, evidence: evidenceIds })
  assert.equal(result.outcome,'ok',result.summary)
  w.run("update tasks set state='completed' where id=?",review.task)
  dispatchAutonomy(w,packs,now+60001)
  const ticket=w.one('select * from dexter_engineering')
  assert.equal(ticket.state,'assigned')
  assert.doesNotMatch(w.one('select input from tasks where id=?',ticket.task).input,/private-url|tests\/discovery/)
  const {engineeringOwnsRepair,verificationTests}=await import('../runtime/workshop/watch-engineering.ts')
  assert.equal(engineeringOwnsRepair(pack,watch,'stable'),true)
  assert.equal(engineeringOwnsRepair(pack,watch,'changed'),false)
  // Restart both stores between delivery and verification.
  w.db.close(); pack.db.close(); packs.clear()
  const source=new Pack(dir,pack.id), workshop=new Pack(dir,w.id)
  packs.add(source);packs.add(workshop);connectWorkshop(packs)
  dispatchAutonomy(workshop,packs,now+120002)
  assert.equal(workshop.one('select count(*) n from dexter_engineering').n,1)
  assert.equal(workshop.one('select task from dexter_engineering').task,ticket.task)
  workshop.run("update tasks set state='completed' where id=?",ticket.task)
  dispatchAutonomy(workshop,packs,now+180003)
  assert.equal(source.one('select next_work from watch_care').next_work,0)
  assert.deepEqual(verificationTests(source,watch),paths)
  source.run("update github_watches set snapshot=json_set(snapshot,'$.head',?) where id=?",nextHead,watch)
  source.run("insert into watch_repair_cohorts values(1,'private/example#17','hint')")
  const {observeCare}=await import('../runtime/apps/watch-care.ts')
  const {compareTrial,repairRounds}=await import('../runtime/apps/repair-outcomes.ts')
  const saved=source.one('select * from github_watches where id=?',watch)
  setSideSessions(source,true)
  const root=source.one('select root from tasks where id=?',original).root
  source.run(`insert into side_sessions(id,thread,member,parent,origin,root,goal,subject,brief,forked_at,seen_owner,ready,created)
    values('side',?,?,?,?,?,'Merged','private-url','',0,0,0,0)`,thread,member,thread,original,root)
  assert.ok(sideHolding(source,saved.url))
  const retry=observeCare(source,saved,JSON.parse(saved.snapshot))!
  observeCare(source,saved,JSON.parse(saved.snapshot))
  assert.equal(source.one('select state from tasks where id=?',retry).state,'queued','only this job repeats the tests')
  assert.equal(sideHolding(source,saved.url),undefined,'so the side quest lets it run')
  const input=source.one('select input from tasks where id=?',retry).input
  assert.match(input,/Workshop engineering has finished/)
  assert.doesNotMatch(input,/Earlier isolated checks/)
  source.run("update tasks set state='completed' where id=?",retry)
  assert.equal(compareTrial(repairRounds(source.db,0,now+190000,1,true)).hint.incomplete,true)
  source.run("insert into watch_runner_checks values(?,?,?,'passed',?)",retry,nextHead,paths[0],now+190000)
  source.run("insert into watch_runner_checks values(?,?,?,'passed',?)",retry,head,paths[1],now+190000)
  assert.deepEqual(verificationTests(source,watch,now+191000),[paths[1]],'only replay the unverified suite')
  source.run("insert into watch_runner_checks values(?,?,?,'passed',?)",original,nextHead,paths[1],now+192000)
  assert.deepEqual(verificationTests(source,watch,now+193000),[paths[1]],'the origin cannot verify itself')
  if (archived) source.run("update github_watches set status='stopped' where id=?",watch)
  const overdue = now + 49*3600000
  dispatchAutonomy(workshop,packs,overdue)
  assert.equal(workshop.one('select state from dexter_engineering').state,'verifying')
  assert.match(improvementsState(workshop).reviews[0].replayBlocker,archived ? /no longer active/ : /Replay the outstanding suites/)
  connectWorkshop(new Set([workshop]))
  assert.match(improvementsState(workshop).reviews[0].replayBlocker,/original source Pack is unavailable/)
  assert.equal(workshop.one('select state from dexter_engineering').state,'verifying')
  connectWorkshop(packs)
  assert.equal(inboxUpdates(workshop).length,0)
  source.run("insert into watch_runner_checks values(?,?,?,'passed',?)",retry,nextHead,paths[1],overdue+10000)
  dispatchAutonomy(workshop,packs,overdue+60001)
  dispatchAutonomy(workshop,packs,overdue+120002)
  assert.equal(improvementsState(workshop).reviews[0].replayBlocker,null)
  assert.equal(workshop.one('select state from dexter_engineering').state,'verified')
  assert.equal(workshop.one('select count(*) n from dexter_watch_recoveries').n,1)
  assert.equal(inboxUpdates(workshop).length,1)
})

test('a scheduled issue handoff recovers in the recipient conversation and Dexter announces its receipt once', async t => {
  const { pack:p, packs, w, member:rivet } = fixture(t)
  const thread = p.agent('Dispatch','Assign actionable issues','D',binding)
  const dispatch = p.one('select owner from threads where id=?',thread).owner
  p.run('update agents set peer=id')
  setAutonomy(w,p,true)
  const desktop = desktopMessages()
  desktop.watch(w)
  const issue = 'https://github.com/example/wolfpack/issues/55'
  const instruction = 'Check for an actionable unowned issue and advance one issue toward a tested PR.'
  const setup = start(p,p.message(thread,'Check every five minutes for a new PR to open to close an issue.'))
  const scheduled = await setup('routine.chat',{action:'start',everyMinutes:5,instruction})
  assert.equal(scheduled.outcome,'ok',scheduled.summary)
  const [routine] = (scheduled.data as Row).routines
  p.finish(p.one('select * from tasks where thread=?',thread),'completed')
  function tick(slot:number) {
    const due = routine.nextAt + (slot-1)*300000
    const id = dispatchChatRoutine(p,due)
    assert.ok(id)
    const task = p.claim()!
    assert.equal(task.id,id)
    const run = randomUUID()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,thread,id)
    const principal = agentPrincipal(p,task,run,[{id:rivet,name:'Rivet'}])
    const lookup = () => {
      const receipt = randomUUID()
      p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
        values(?,'agent',?,?,?,?,?,'github.issues','GitHub CLI',1,?,'ok')`,receipt,dispatch,dispatch,thread,run,task.root,Date.now())
      p.run('insert into kit_provenance values(?,?)',receipt,JSON.stringify([issue]))
    }
    const send = (url = issue) => invoke(p,principal,'team.consult',{member:'Rivet',focus:'implement',issueTarget:url})
    return {due,task,lookup,send}
  }
  const one = tick(1)
  assert.notEqual((await one.send()).outcome,'ok')
  one.lookup()
  assert.notEqual((await one.send(issue+'0')).outcome,'ok')
  p.finish(one.task,'completed')
  p.run("insert into kit_denials values(?,'team.consult')",dispatch)
  dispatchAutonomy(w,packs,one.due)
  assert.equal(w.one('select count(*) n from dexter_handoff_incidents').n,0)
  p.run("delete from kit_denials where member=? and resource='team.consult'",dispatch)
  dispatchAutonomy(w,packs,one.due+31000)
  assert.match(handoffRecoveryHint(p,routine.id,2),/issues\/55/)
  assert.equal(inboxUpdates(w).length,0)
  const two = tick(2)
  two.lookup()
  assert.notEqual((await two.send(issue+'0')).outcome,'ok')
  p.finish(two.task,'blocked')
  dispatchAutonomy(w,packs,two.due)
  dispatchAutonomy(w,packs,two.due+31000)
  assert.ok(w.one('select engineering_task from dexter_handoff_incidents').engineering_task)
  assert.equal(w.one("select count(*) n from improvement_log where kind='handoff-engineering-assigned'").n,1)
  const three = tick(3)
  three.lookup()
  const sent = await three.send()
  assert.equal(sent.outcome,'ok',sent.summary)
  const child = (sent.data as Row).child
  assert.equal(p.one('select count(*) n from tasks where parent=?',three.task.id).n,1)
  assert.equal(dispatchChatRoutine(p,three.due+300000),undefined)
  const envelope = JSON.parse(p.one('select body from outbox').body)
  dispatchAutonomy(w,packs,three.due)
  assert.equal(inboxUpdates(w).length,0)
  assert.equal(desktop.collect(w).length,0)
  p.receive(rivet,dispatch,envelope)
  p.receive(rivet,dispatch,envelope)
  const received = p.claim()!
  assert.equal(received.id,child)
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,received.thread,child)
  const worker = agentPrincipal(p,received,run)
  for (const tool of ['workspace.edit','desktop.verify','github.pull_request','team.ask_owner'] as const)
    assert.ok(sessionAllows(worker,tool),tool)
  dispatchAutonomy(w,packs,three.due+31000)
  dispatchAutonomy(w,packs,three.due+62000)
  const [news] = inboxUpdates(w)
  assert.equal(inboxUpdates(w).length,1)
  assert.match(news.title!,/Rivet received the assignment for #55/)
  assert.equal(pendingNotifications(w),0)
  assert.deepEqual(desktop.collect(w), [], 'routine handoffs stay in Workshop news without an alert')
  assert.equal(handoffRecoveryHint(p,routine.id,4),'')
  stopChatRoutine(p,routine.id)
  assert.throws(()=>worker.guard())
})

test('subscribed activity snapshots, catches up across restart, detects gaps and confirms app recovery once', async (t) => {
  const { pack: p, w, member, packs, dir } = fixture(t)
  setAutonomy(w, p, true)
  const state = (after?: number) => operationalActivity(w, p.id, after)
  assert.equal(state().sources[0].cursor, 0)
  p.run(
    "insert into app_sources values(?,'github','scope-a','[]',null,10,'private error message')",
    member,
  )
  dispatchAutonomy(w, packs)
  const result = state(0)
  const seq = result.events[0].seq
  assert.equal(result.events[0].state, 'failed')
  assert.equal(result.investigations.length, 1)
  assert.doesNotMatch(JSON.stringify(result), /private error/)
  const job=w.one('select task from dexter_investigations where pack=? and seq=?',p.id,seq).task
  const dexter=start(w,job)
  const view=await dexter('workshop.activity',{pack:p.id,after:0})
  assert.equal(view.outcome,'ok',view.summary)
  assert.deepEqual((view.data as Row).events.map((e:Row)=>e.seq),[seq])
  assert.deepEqual(((await dexter('workshop.activity',{pack:randomUUID()})).data as Row).events,[])
  w.finish(w.one('select * from tasks where id=?',job),'completed')

  assert.equal(inboxUpdates(w).length, 0)
  const subscriber = new Pack(dir, w.id)
  try {
    p.run('update app_sources set error=null,checked=20,attempt=20')
    pumpFeed(subscriber, p)
    pumpFeed(subscriber, p)
    assert.equal(operationalActivity(subscriber, p.id, seq).events.length, 1)
    assert.equal(inboxUpdates(subscriber).length, 1)
    p.run(
      "insert into dexter_stream(seq,kind,subject,state) values(3000,'task','sample','queued')",
    )
    pumpFeed(subscriber, p)
    assert.equal(state().sources[0].gaps, 1)
    assert.equal(state(seq).resync, true)
    assert.equal(state().sources[0].snapshot_seq, 3000)
    assert.equal(state(3000).events.length, 0)
  } finally {
    subscriber.db.close()
  }
  setAutonomy(w, p, false)
  assert.deepEqual(state().events, [])
  assert.deepEqual(state().investigations, [])
  assert.equal(
    p.rows("select 1 from sqlite_schema where name='dexter_stream'").length,
    0,
  )
  setAutonomy(w, p, true)
  assert.equal(state().sources[0].cursor, 0)
})

test('an issue handoff preflight, background workers and their receipts survive retry and restart', async (t) => {
  const { pack: p, w, packs, dir, member: rivet } = fixture(t)
  const thread = p.agent('Dispatch', 'Coordinate issue work', 'D', binding)
  const lead = p.one('select owner from threads where id=?', thread).owner
  p.run('update agents set peer=id')
  setAutonomy(w, p, true)
  p.message(thread, 'Work through the issue queue.')
  const task = p.claim()!,
    run = randomUUID()
  p.run(
    "insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",
    run,
    thread,
    task.id,
  )
  const principal = agentPrincipal(p, task, run, [{ id: rivet, name: 'Rivet' }])
  let waits = 0
  const bridge = accountToolkit(
    p,
    principal,
    new AbortController().signal,
    () => waits++,
  )
  const input = {
    member: 'Rivet',
    focus: 'implement',
    mode: 'assign',
    issueTarget: 'https://github.com/example/wolfpack/issues/55',
  }
  const check = async (repair = false) =>
    (
      await bridge.call('toolkit.check', {
        tool: 'team.consult',
        input,
        repair,
      })
    ).data as Row
  assert.deepEqual((await check()).next, {
    tool: 'github.issues',
    input: { number: 55, expectedRepository: 'example/wolfpack' },
  })
  assert.equal((await check(true)).status, 'setup_required')
  assert.equal(p.rows('select 1 from outbox').length, 0)
  assert.equal(
    (await bridge.call('team.consult', input)).outcome,
    'setup_required',
  )
  pumpFeed(w, p)
  // No typed reason was recorded for this handoff: a quiet report, not blocked work.
  assert.equal(operationalActivity(w).investigations.length, 0)
  const handoffReports = () => operationalActivity(w).problems.filter(x => x.operation === 'team.consult').map(x => [x.class, x.state])
  assert.deepEqual(handoffReports(), [['unverified', 'open']])
  assert.deepEqual(operationalActivity(w).problems.filter(x => x.operation !== 'team.consult').map(x => [x.operation, x.class, x.taskState ?? null]),
    [['github.issues', 'dependency', null]])
  const receipt = randomUUID(),
    other = { ...input, issueTarget: input.issueTarget.replace('/55', '/56') }
  p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,?,?,?,?,'github.issues','GitHub CLI',1,1,'ok')`,
    receipt,
    lead,
    lead,
    thread,
    run,
    task.root,
  )
  p.run(
    'insert into kit_provenance values(?,?)',
    receipt,
    JSON.stringify([input.issueTarget, other.issueTarget]),
  )
  assert.equal((await check()).status, 'ready')
  p.run("insert into kit_disabled values('team.consult')")
  assert.equal((await check()).status, 'denied')
  p.run("delete from kit_disabled where tool='team.consult'")
  const assign = async (args: Row) => {
    const r = await bridge.call('team.consult', args)
    assert.equal(r.outcome, 'ok', r.summary)
    return (r.data as Row).child as string
  }
  const first = await assign(input)
  assert.equal(await assign(input), first)
  const second = await assign(other)
  assert.notEqual(second, first)
  assert.equal(waits, 0)
  assert.equal(p.one('select count(*) n from outbox').n, 2)
  assert.equal(
    p.one('select state from tasks where id=?', task.id).state,
    'running',
  )
  const question = (child: string) =>
    JSON.parse(
      p.one(
        "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
        child,
      ).body,
    )
  p.finish(task, 'completed')
  p.receive(rivet, lead, question(second))
  pumpFeed(w, p)
  assert.equal(inboxUpdates(w).length, 0)
  const q = question(first)
  p.receive(rivet, lead, q)
  p.receive(rivet, lead, q)
  pumpFeed(w, p)
  assert.match(inboxUpdates(w)[0].title!, /Rivet received #55/)
  assert.equal(inboxUpdates(w).length, 1)
  assert.deepEqual(handoffReports(), [['unverified', 'recovered']])
  const next = p.claim()!
  assert.equal(next.id, first)
  const workerRun = randomUUID()
  p.run(
    "insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",
    workerRun,
    next.thread,
    next.id,
  )
  const ask = await invoke(
    p,
    agentPrincipal(p, next, workerRun),
    'team.ask_owner',
    { question: 'Which screenshot should I use?' },
  )
  assert.equal(ask.outcome, 'ok', ask.summary)
  p.finish(next, 'review_pending')
  assert.equal(p.one('select state from tasks where id=?', first).state, 'waiting_for_input')
  const card = p.one('select * from cards where task=?', first)
  assert.equal(
    p.one(
      "select thread from events where task=? and json_extract(body,'$.notifyOwner')=1",
      first,
    ).thread,
    thread,
  )
  p.answerAssignmentQuestion(
    { ...card, thread: next.thread },
    'Use the first one.',
  )
  const resumed = p.claim()!
  assert.equal(resumed.id, first)
  const answer = {
    ...q,
    id: randomUUID(),
    from: rivet,
    to: lead,
    kind: 'answer' as const,
    parent: q.id,
    text: 'The first issue is verified.',
  }
  p.queue(answer)
  p.finish(resumed, 'completed')
  const db = new Pack(dir, p.id)
  try {
    db.receive(lead, rivet, answer)
    db.receive(lead, rivet, answer)
    const follow = db.one(
      'select continuation from consultations where child=?',
      first,
    ).continuation
    assert.equal(
      db.one('select thread,state from tasks where id=?', follow).thread,
      thread,
    )
    assert.equal(
      db.one('select state from tasks where id=?', follow).state,
      'queued',
    )
    assert.equal(
      db.one('select state from tasks where id=?', task.id).state,
      'completed',
    )
    assert.equal(
      db.one(
        'select state from tasks where id=(select continuation from consultations where child=?)',
        second,
      ).state,
      'waiting_for_teammate',
    )
    assert.equal(
      db.one(
        "select count(*) n from events where json_extract(body,'$.message')=?",
        answer.id,
      ).n,
      1,
    )
    const leadTurn = db.claim()!
    assert.equal(leadTurn.id, follow)
    const engine = new Engine(new Set([db]), async (op, args) => {
      assert.equal(op, 'provider')
      assert.match(args.body, /The first issue is verified/)
      const chunk = (delta: object, finish_reason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n'
      return {
        type: 'text/event-stream',
        content:
          chunk(
            { role: 'assistant', content: 'Rivet verified issue 55.' },
            null,
          ) +
          chunk({}, 'stop') +
          'data: [DONE]\n\n',
      }
    })
    await engine.run(db, leadTurn, new AbortController())
    assert.equal(
      db.one(
        "select json_extract(body,'$.text') text from events where thread=? and task=? and author=? and kind='text'",
        thread,
        follow,
        lead,
      ).text,
      'Rivet verified issue 55.',
    )
    const secondWorker = db.claim()!
    assert.equal(secondWorker.id, second)
    db.finish(secondWorker, 'blocked')
    db.tx(() => settleWaitingTeams(db))
    const failedBranch = db.one(
      'select continuation,unavailable from consultations where child=?',
      second,
    )
    assert.equal(failedBranch.unavailable, 'Specialist blocked')
    assert.equal(db.claim()?.id, failedBranch.continuation)
    assert.equal(
      db.one('select state from tasks where id=?', follow).state,
      'completed',
    )
    assert.deepEqual(db.rows('pragma foreign_key_check'), [])
  } finally {
    db.db.close()
  }
})

test('Dexter confirms a retried miniapp action only from its matching app receipt', async (t) => {
  const { pack, w, thread, member } = fixture(t)
  const preview = await appsCommand(pack, 'appsInstall', {
    thread,
    template: 'image-gallery',
  })
  await appsCommand(pack, 'appsManage', {
    thread,
    app: preview.app,
    version: preview.version,
    action: 'activate',
  })
  setAutonomy(w, pack, true)
  const call = start(pack, pack.message(thread, 'Organize my gallery'))
  const input = {
    app: preview.app,
    tool: 'set_favorite',
    input: { id: 'fixture:poster@1', on: true },
    requestId: randomUUID(),
  }
  pack.run("insert into kit_denials values(?,'apps.invoke')", member)
  assert.equal((await call('apps.invoke', input)).outcome, 'denied')
  pumpFeed(w, pack)
  assert.equal(operationalActivity(w).investigations.length, 1)
  pack.run(
    "delete from kit_denials where member=? and resource='apps.invoke'",
    member,
  )
  const other = await call('apps.invoke', { ...input, requestId: randomUUID() })
  assert.equal(other.outcome, 'ok', other.summary)
  pumpFeed(w, pack)
  assert.equal(inboxUpdates(w).length, 0)
  assert.equal((await call('apps.invoke', input)).outcome, 'ok')
  pumpFeed(w, pack)
  assert.equal((await call('apps.invoke', input)).outcome, 'ok')
  pumpFeed(w, pack)
  assert.equal(inboxUpdates(w).length, 1)
  assert.match(inboxUpdates(w)[0].title!, /accepted the retried operation/)
})

test('Workshop classifies exact handoff receipts without exporting source diagnostics or asking for them', async t => {
  const { pack, w, packs, dir, thread } = fixture(t)
  const unrelated = new Pack(dir, randomUUID(), 'Unsubscribed Pack')
  packs.add(unrelated)
  connectWorkshop(packs)
  const peer = pack.agent('Probe', 'Receiver', 'P', binding)
  const recipient = pack.one('select owner from threads where id=?', peer).owner
  setAutonomy(w, pack, true)
  // Reopen a subscribed source with its legacy stream before the first feed pump.
  pack.db.exec('drop table dexter_handoff_reasons')
  pack.db.close()
  packs.delete(pack)
  const p = new Pack(dir, pack.id)
  packs.add(p)
  connectWorkshop(packs)
  assert.throws(() => p.tx(() => {
    startStream(p)
    throw Error('Fixture rollback after initializing the receipt table')
  }), /Fixture rollback/)
  assert.equal(p.rows("select 1 from sqlite_schema where name='dexter_handoff_reasons'").length,0)
  const id = p.message(thread, 'Review the shared caption and the saved collection. PRIVATE_CHAT_MARKER')
  const task = p.claim()!
  assert.equal(task.id, id)
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
  const c = agentPrincipal(p, task, run, [{id:recipient,name:'Probe'}])
  const call = (topic: string, extra = {}) => invoke(p, c, 'team.consult', {member:'Probe',focus:'fact',topic,...extra})
  const topic = await call('PRIVATE_ARGUMENT_MARKER', {deliveryText:'send'})
  const repeat = await call('PRIVATE_ARGUMENT_MARKER', {deliveryText:'send'})
  const independent = await call('PRIVATE_ARGUMENT_MARKER', {mode:'assign',deliveryText:'send'})
  const input = await call('shared caption', {focus:'invalid-private-field'})
  p.run("insert into kit_disabled values('team.consult')")
  const grant = await call('saved collection')
  p.run("delete from kit_disabled where tool='team.consult'")
  const missing = await call('missing receipt', {deliveryText:'send'})
  p.run('delete from toolkit_failures where invocation=?', missing.id)
  const legacy = await call('legacy receipt', {deliveryText:'send'})
  p.run('delete from dexter_handoff_reasons where invocation=?', legacy.id)
  const wrong = await call('unrecognized evidence', {deliveryText:'send'})
  p.run('update dexter_handoff_reasons set reason=? where invocation=?', 'PRIVATE_FORGED_CODE', wrong.id)
  p.db.exec("create trigger fail_consult before insert on consultations begin select raise(abort,'PRIVATE_RUNTIME_ERROR'); end")
  const fault = await call('shared caption')
  p.db.exec('drop trigger fail_consult')
  assert.equal(fault.outcome,'failed')
  assert.equal(p.rows('select 1 from consultations').length,0)

  pumpFeed(w, p)
  pumpFeed(w, p)
  const view = operationalActivity(w, p.id, 0)
  const observation = (ref: string) => view.events.find(e => e.kind==='handoff' && e.reference===ref)!
  const expected = new Map([
    [topic.id,'approval-required'], [repeat.id,'approval-required'], [independent.id,'approval-required'],
    [input.id,'invalid-input'], [grant.id,'tool-grant-required'], [missing.id,'missing-receipt'],
    [legacy.id,'unclassified-receipt'], [wrong.id,'unclassified-receipt'], [fault.id,'runtime-fault'],
  ])
  for (const [ref, reason] of expected) assert.equal(observation(ref).handoffReason, reason)
  assert.equal(observation(topic.id).subject, observation(repeat.id).subject)
  assert.notEqual(observation(topic.id).subject, observation(independent.id).subject)
  // Without a typed receipt there is nothing to diagnose: a quiet report, no blocked work.
  assert.equal(view.investigations.length, expected.size - 4)
  assert.equal(view.investigations.filter(i => i.state==='completed').length,4)
  assert.equal(view.investigations.filter(i => i.state==='blocked').length,0)
  assert.deepEqual(view.problems.map(x => [x.operation, x.class, x.route, x.settles, x.taskState ?? null]),
    Array(3).fill(['team.consult', 'unverified', 'record', true, null]))
  assert.deepEqual(view.investigations.filter(i => i.state==='queued').map(i => i.seq),[observation(fault.id).seq])
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_|Correct team\.consult input|Quote a short topic/i)
  assert.equal(w.rows("select 1 from cards where kind='input' and state='pending'").length,0)
  assert.deepEqual(operationalActivity(w, unrelated.id).events,[])

  setAutonomy(w,p,false)
  assert.equal(pumpFeed(w,p),false)
  assert.deepEqual(operationalActivity(w,p.id).events,[])
  assert.equal(w.rows('select 1 from dexter_handoff_observations where pack=?',p.id).length,0)
  assert.equal(w.rows("select 1 from tasks where state='queued'").length,0)
  assert.equal(p.rows("select 1 from sqlite_schema where name='dexter_handoff_reasons'").length,0)
  assert.equal(p.one('select kind from toolkit_failures where invocation=?',topic.id).kind,'permission')
})

test('Workshop reports typed tool failures per member and target and settles them only from the same call', async t => {
  const { pack: p, w, packs, dir, thread } = fixture(t)
  const forgeThread = p.agent('Forge', 'Engineer', 'F', binding)
  setAutonomy(w, p, true)
  const principal = (chat: string) => {
    const id = p.message(chat, 'Keep the decision log current. PRIVATE_CHAT_MARKER')
    const task = p.claim()!
    assert.equal(task.id, id)
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, chat, id, '{}')
    return agentPrincipal(p, task, run)
  }
  const [a, b] = [principal(thread), principal(forgeThread)]
  const name = (member: string) => member === a.member ? 'Rivet' : 'Forge'
  const entry = { visibility: 'shared', kind: 'decision', title: 'Route', body: 'Use the north lane. PRIVATE_INPUT_MARKER' }
  const save = (c: typeof a, fields: Row = {}) => invoke(p, c, 'memory.write', { ...entry, ...fields })
  // The receipt rows the host writes for a provider-side call, including its scope.
  const receipt = (c: typeof a, tool: ToolId, input: Row, outcome: string, kind?: string) => p.tx(() => {
    const id = randomUUID()
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
      values(?,'agent',?,'default',?,?,?,?,'native',0,?,null,'running','[]')`, id, c.member, c.session, c.run, c.root, tool, Date.now())
    recordInvocationScope(p, c, tool, input, id)
    p.run('update kit_activity set finished=?,outcome=? where id=?', Date.now(), outcome, id)
    if (kind) p.run('insert into toolkit_failures values(?,?,?)', id, kind, 'PRIVATE_PROVIDER_DETAIL')
    return id
  })
  let workshop = w
  const reports = () => Object.fromEntries(operationalActivity(workshop, p.id).problems.map(r =>
    [`${r.operation}:${r.class}:${name(r.member)}${r.operation === 'knowledge.search' ? ':' + r.first_seq : ''}`, r]))
  const byClass = () => Object.fromEntries(operationalActivity(workshop, p.id).problems.map(r => [`${r.operation}:${r.class}:${name(r.member)}`, r]))
  const pump = () => { pumpFeed(workshop, p); pumpFeed(workshop, p) }
  const north = { query: 'north lane' }, south = { query: 'south lane' }
  const terminal = { command: 'git', args: ['push', 'origin', 'main'] }

  receipt(a, 'knowledge.search', north, 'failed', 'transient')
  receipt(a, 'knowledge.search', north, 'failed', 'transient')
  receipt(a, 'knowledge.search', south, 'failed', 'transient')
  p.run("insert into kit_denials values(?,'memory.write')", a.member)
  assert.equal((await save(a)).outcome, 'denied')
  assert.equal((await invoke(p, b, 'memory.write', { visibility: 'shared', kind: 'decision' })).outcome, 'failed')
  p.db.exec("create trigger fixture_fault before insert on kit_memory begin select raise(abort,'PRIVATE_RUNTIME_ERROR'); end")
  assert.equal((await save(b)).outcome, 'failed')
  pump()
  assert.equal(byClass()['memory.write:runtime:Forge'].taskState ?? null, null, 'one failure is recorded, not investigated')
  assert.equal((await save(b)).outcome, 'failed')
  assert.equal((await save(b)).outcome, 'failed')
  receipt(a, 'computer.terminal', terminal, 'unknown', 'unconfirmed')
  receipt(a, 'index.status', {}, 'unknown', 'unconfirmed')
  const fullScope = receipt(a, 'computer.run', terminal, 'ok')
  const differentScope = receipt(a, 'computer.run', {...terminal,args:['push','origin','main ']}, 'ok')
  assert.notEqual(p.one('select scope from dexter_scopes where invocation=?',fullScope).scope,
    p.one('select scope from dexter_scopes where invocation=?',differentScope).scope)
  await assert.rejects(packQuery(p, 'select hex(key) from dexter_scope_key'), /authorized read-only query/)
  assert.throws(()=>packSchema(p, 'dexter_scope_key'), /unavailable/)
  const unscoped = receipt(a, 'computer.run', terminal, 'failed', 'runtime')
  p.run('delete from dexter_scopes where invocation=?', unscoped)
  pump()
  let r = byClass()
  assert.deepEqual(Object.keys(r).sort(), ['computer.run:unverified:Rivet', 'computer.terminal:unconfirmed:Rivet', 'index.status:unconfirmed:Rivet',
    'knowledge.search:transient:Rivet', 'memory.write:grant:Rivet', 'memory.write:runtime:Forge'])
  assert.equal(operationalActivity(workshop, p.id).problems.filter(x => x.operation === 'knowledge.search').length, 2, 'a different target is a different fault')
  assert.deepEqual(Object.fromEntries(Object.entries(r).map(([k, x]) => [k, [x.route, x.settles, x.taskState ?? null]])), {
    'computer.run:unverified:Rivet': ['record', false, null], 'computer.terminal:unconfirmed:Rivet': ['retry', false, null],
    'index.status:unconfirmed:Rivet': ['retry', true, null], 'knowledge.search:transient:Rivet': ['retry', true, null],
    'memory.write:grant:Rivet': ['decision', true, null], 'memory.write:runtime:Forge': ['investigate', true, 'queued'],
  })

  // A third failure of the same call escalates once; a restart and a full replay add nothing.
  receipt(a, 'knowledge.search', { query: '  north lane ' }, 'failed', 'transient')
  pump()
  workshop.db.close()
  packs.delete(workshop)
  workshop = new Pack(dir, w.id)
  packs.add(workshop)
  connectWorkshop(packs)
  // Replay the whole stream, as after restoring an older Workshop database.
  workshop.run('delete from dexter_observations where pack=?', p.id)
  workshop.run('update dexter_cursors set cursor=0 where pack=?', p.id)
  pump()
  const northReport = () => operationalActivity(workshop, p.id).problems.find(x => x.operation === 'knowledge.search' && x.occurrences !== 1)!
  assert.deepEqual([northReport().occurrences, northReport().taskState], [3, 'queued'])
  assert.equal(operationalActivity(workshop, p.id).problems.length, 7)
  assert.equal(workshop.one("select count(*) n from tasks where state='queued'").n, 2)
  const view = operationalActivity(workshop, p.id)
  assert.doesNotMatch(JSON.stringify([view, workshop.rows('select input from tasks')]), /PRIVATE_|north lane|git push/)
  assert.ok(view.problems.every(x => !('scope' in x)))
  assert.equal(workshop.rows("select 1 from cards where kind='input' and state='pending'").length, 0)
  assert.equal(workshop.rows("select 1 from tasks where state='blocked'").length, 0)

  // Successes by another member, on another target, or after an uncertain write settle nothing.
  p.db.exec('drop trigger fixture_fault')
  receipt(b, 'knowledge.search', north, 'ok')
  receipt(a, 'knowledge.search', { query: 'east lane' }, 'ok')
  assert.equal((await save(b, { title: 'Other route' })).outcome, 'ok')
  receipt(a, 'computer.terminal', terminal, 'ok')
  receipt(a, 'computer.run', terminal, 'ok')
  pump()
  assert.deepEqual(operationalActivity(workshop, p.id).problems.filter(x => x.state !== 'open'), [])

  // The same member repeating the same call settles it.
  const runtimeTask = workshop.one("select task from dexter_problems where class='runtime'").task
  workshop.run("update tasks set state='completed' where id=?", runtimeTask)
  receipt(a, 'knowledge.search', north, 'ok')
  assert.equal((await save(b)).outcome, 'ok')
  receipt(a, 'index.status', {}, 'ok')
  p.run("delete from kit_denials where member=? and resource='memory.write'", a.member)
  assert.equal((await save(a)).outcome, 'ok')
  pump()
  r = byClass()
  const states = Object.fromEntries(operationalActivity(workshop, p.id).problems.map(x => [`${x.operation}:${x.class}:${x.occurrences}`, [x.state, x.taskState ?? null]]))
  assert.deepEqual(states, {
    'knowledge.search:transient:3': ['recovered', 'cancelled'], 'knowledge.search:transient:1': ['open', null],
    'memory.write:runtime:3': ['recovered', 'completed'], 'index.status:unconfirmed:1': ['recovered', null],
    'memory.write:grant:1': ['recovered', null], 'computer.terminal:unconfirmed:1': ['open', null], 'computer.run:unverified:1': ['open', null],
  })
  assert.deepEqual(inboxUpdates(workshop).map(u => u.title), ['memory.write recovered'])

  receipt(a, 'knowledge.search', north, 'failed', 'transient')
  pump()
  const relapse = northReport() ?? operationalActivity(workshop, p.id).problems.find(x => x.operation === 'knowledge.search' && x.episodes === 2)!
  assert.deepEqual([relapse.state, relapse.occurrences, relapse.episodes, relapse.taskState ?? null], ['open', 1, 2, null])

  setAutonomy(workshop, p, false)
  assert.deepEqual(operationalActivity(workshop, p.id).problems, [])
  assert.equal(workshop.rows('select 1 from dexter_problems').length, 0)
  assert.equal(p.rows("select 1 from sqlite_schema where name in ('dexter_scopes','dexter_scope_key')").length, 0)
})

test('A Workshop starts without the Wolfpack source checkout and greets the owner with Mason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workshop-alpha-'))
  const home = mkdtempSync(join(tmpdir(), 'workshop-alpha-home-'))
  const previous = process.env.WOLFPACK_OWNER_PROJECTS
  process.env.WOLFPACK_OWNER_PROJECTS = join(home, 'Wolfpack')
  try {
    const packs = new Set<Pack>()
    const w = createWorkshop(dir, packs)
    assert.equal(storedWorkspace(w).homebase, realpathSync(join(home, 'Wolfpack', 'Workshop')))
    assert.match(readFileSync(join(home, 'Wolfpack', 'Workshop', 'AGENTS.md'), 'utf8'), /^# Workshop/)
    captureAgentWorkspace(w, workshopAlpha(w).member)
    const first = workshopAlpha(w)
    const again = workshopAlpha(w)
    assert.deepEqual(again, first)
    assert.equal(w.one('select name from agents where id=?', first.member).name, 'Mason')
    assert.equal(w.rows("select 1 from active_agents where name='Mason'").length, 1)
    assert.equal(conversationMode(w, first.member), 'execute')
    const greeting = w.rows("select json_extract(body,'$.text') text from events where thread=? and kind='text'", first.thread)
    assert.equal(greeting.length, 1)
    assert.match(greeting[0].text, /new product from scratch, or working on something that already exists\?/)
    assert.deepEqual(masonNewPackPrompt(w), first)
    const owner = w.message(first.thread, 'new product. a todo app')
    w.run("update tasks set state='completed' where id=?", owner)
    assert.deepEqual(masonNewPackPrompt(w), first)
    assert.deepEqual(masonNewPackPrompt(w), first)
    const prompts = w.rows("select 1 from events where thread=? and author=? and json_extract(body,'$.text') like 'Let’s set up a new Pack.%'", first.thread, first.member)
    assert.equal(prompts.length, 1)
    assert.equal(latestWorkshopBuild(w), null)
    recordWorkshopBuild(w, 'pack-a', 'thread-a')
    recordWorkshopBuild(w, 'pack-b', 'thread-b')
    assert.deepEqual({ ...latestWorkshopBuild(w), at: 0 }, { pack: 'pack-b', thread: 'thread-b', at: 0 })
  } finally {
    if (previous === undefined) delete process.env.WOLFPACK_OWNER_PROJECTS
    else process.env.WOLFPACK_OWNER_PROJECTS = previous
    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('Onboarding writes the approved PRD into a new git homebase and refuses a different PRD under the same name', async () => {
  const { onboardHomebase, kickoffText } = await import('../runtime/workshop/onboarding.ts')
  const root = mkdtempSync(join(tmpdir(), 'onboard-root-'))
  try {
    const prd = '# Todo app\n\nAdd, complete and delete todos in a small web app with tests.\n'
    const made = onboardHomebase('Todo App!', prd, root)
    assert.equal(made.homebase, join(root, 'todo-app'))
    assert.equal(made.created, true)
    assert.equal(readFileSync(join(made.homebase, 'PRD.md'), 'utf8'), prd)
    assert.deepEqual(onboardHomebase('Todo App!', prd, root), { homebase: made.homebase, created: false })
    assert.throws(() => onboardHomebase('Todo App!', prd + 'more\n', root), /different PRD/)
    assert.match(kickoffText('Todo App', [{ name: 'Ada', role: 'Builds the server', firstTask: 'Scaffold the API' }]), /- @Ada: Scaffold the API/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Mason reads an existing project without changing it and kicks off from the approved brief', async () => {
  const { inspectExisting, kickoffText } = await import('../runtime/workshop/onboarding.ts')
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'existing-repo-')))
  try {
    writeFileSync(join(repo, 'README.md'), '# Ledger\nA tiny ledger.')
    writeFileSync(join(repo, 'AGENTS.md'), '# Agents')
    mkdirSync(join(repo, 'src'))
    execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: repo })
    const before = readdirSync(repo).sort()
    const seen = inspectExisting(repo)
    assert.equal(seen.git, true)
    assert.equal(seen.branch, 'trunk')
    assert.equal(seen.prd, false)
    assert.deepEqual(seen.instructions, ['AGENTS.md'])
    assert.ok(seen.entries.includes('src/'))
    assert.match(seen.readme, /A tiny ledger/)
    assert.deepEqual(readdirSync(repo).sort(), before)
    assert.throws(() => inspectExisting('relative/path'), /full path/)
    assert.throws(() => inspectExisting(join(repo, 'missing')), /does not exist/)
    const kickoff = kickoffText('Ledger', [{ name: 'Ada', role: 'Builds the ledger', firstTask: 'Add CSV export' }], 'the approved brief in this Pack’s instructions, working in the existing homebase')
    assert.match(kickoff, /as specified in the approved brief in this Pack’s instructions/)
    assert.match(kickoff, /acceptance criterion in the brief/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('the Workshop janitor expires stalled reviews and replays whose watch ended, and reports each sweep once', t => {
  const { pack, packs, thread, member, w, system } = fixture(t)
  const now = Date.now() + 8 * 24 * 3600000
  const review = (retries: number) => {
    const task = w.message(system.thread, 'Review a completed chat.')
    w.run("update tasks set state='blocked' where id=?", task)
    const id = randomUUID()
    w.run("insert into improvement_reviews values(?,?,?,?,?,'{}',?,'submitted',?)", id, pack.id, randomUUID(), member, randomUUID(), task, Date.now())
    w.run('insert into dexter_jobs(task,retries,retry_after) values(?,?,0)', task, retries)
    return id
  }
  const stalled = review(2), retryable = review(0)
  const ticket = (source: string, status: string | null, state = 'verifying', task = 'completed') => {
    const watch = randomUUID(), incident = randomUUID(), repair = w.message(system.thread, 'Repair')
    w.run('update tasks set state=? where id=?', task, repair)
    if (status) pack.run("insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,'private/example',?,'private-url','[]','{}',?,0,0)", watch, member, thread, Math.floor(Math.random()*1e6), status)
    w.run("insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected) values(?,?,?,?,'1','{}',0)", incident, source, randomUUID(), watch)
    w.run("insert into dexter_engineering(incident,task,opened,signature,state,attempts,checked) values(?,?,0,'s',?,1,0)", incident, repair, state)
    if (state === 'verifying') w.run("insert into dexter_replay_blockers values(?,'Recover the original source watch task and revision before replay.')", incident)
    return incident
  }
  const finished = ticket(pack.id, 'finished'), missing = ticket(pack.id, null), live = ticket(pack.id, 'watching'), offline = ticket(randomUUID(), null)
  const handedBack = ticket(pack.id, 'finished', 'assigned'), asking = ticket(pack.id, 'finished', 'assigned', 'waiting_for_input'), working = ticket(pack.id, 'watching', 'assigned', 'running')

  assert.deepEqual(sweepStaleWorkshopQueues(w, packs, now), { reviews: 1, replays: 3 })
  const state = (id: string) => w.one('select state from dexter_engineering where incident=?', id).state
  assert.deepEqual([finished, missing, live, offline, handedBack, asking, working].map(state), ['expired', 'expired', 'verifying', 'verifying', 'expired', 'assigned', 'assigned'])
  assert.match(w.one("select detail from improvement_log where kind='engineering-expired' and detail like '%engineer finished%'").detail, /The engineer finished\. The source watch ended/)
  assert.equal(w.one('select count(*) n from dexter_replay_blockers').n, 2)
  assert.equal(w.one('select status from improvement_reviews where id=?', stalled).status, 'expired')
  assert.equal(w.one('select t.state from improvement_reviews r join tasks t on t.id=r.task where r.id=?', stalled).state, 'cancelled')
  assert.equal(w.one('select status from improvement_reviews where id=?', retryable).status, 'submitted')
  assert.equal(w.one("select count(*) n from improvement_log where kind='engineering-expired'").n, 3)
  assert.deepEqual(JSON.parse(w.one("select detail from improvement_log where kind='janitor-sweep'").detail), { reviews: 1, replays: 3, olderThanDays: 7 })
  assert.equal(w.one('select count(*) n from dexter_watch_recoveries').n, 1)
  assert.match(improvementsState(w).activity.find((r: Row) => r.kind === 'janitor-sweep')?.detail, /1 reviews and 3 source verifications/)

  pack.run("update github_watches set status='finished'")
  assert.deepEqual(sweepStaleWorkshopQueues(w, packs, now + 60000), { reviews: 0, replays: 0 })
  assert.deepEqual(sweepStaleWorkshopQueues(w, packs, now + 3600001), { reviews: 0, replays: 1 })
  assert.deepEqual([live, working].map(state), ['expired', 'assigned'])
  assert.equal(w.one('select count(*) n from dexter_watch_recoveries').n, 2)
})

test('janitor promptly expires cancelled reviews and resolved replay blockers whose watch ended over 24h ago', t => {
  const { pack, w, member, thread } = fixture(t)
  const system = workshopIdentity(w)!
  const packs = new Set([pack])
  const now = 30 * 24 * 3600000
  const twoDaysAgo = now - 2 * 24 * 3600000

  const cancelledTask = w.message(system.thread, 'Cancelled review.')
  w.run("update tasks set state='cancelled' where id=?", cancelledTask)
  const cancelledReview = randomUUID()
  w.run("insert into improvement_reviews values(?,?,?,?,?,'{}',?,'submitted',?)", cancelledReview, pack.id, randomUUID(), member, randomUUID(), cancelledTask, now)

  let number = 0
  const addTicket = (resolved: number | null, checked = twoDaysAgo, status = 'finished') => {
    const watch = randomUUID(), incident = randomUUID(), repair = w.message(system.thread, 'Repair')
    w.run("update tasks set state='completed' where id=?", repair)
    w.run('update events set at=? where task=?', twoDaysAgo, repair)
    pack.run("insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,'private/example',?,'private-url','[]','{}',?,?,0)", watch, member, thread, ++number, status, checked)
    w.run("insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected,resolved) values(?,?,?,?,'1','{}',0,?)", incident, pack.id, randomUUID(), watch, resolved)
    w.run("insert into dexter_engineering(incident,task,opened,signature,state,attempts,checked) values(?,?,0,'s','verifying',1,?)", incident, repair, twoDaysAgo)
    w.run("insert into dexter_replay_blockers values(?,'Recover the original blocked suite and current source revision before replay.')", incident)
    return incident
  }
  const resolvedOld = addTicket(twoDaysAgo)
  const unresolvedRecent = addTicket(null)
  const justResolved = addTicket(now - 1)
  const justFinished = addTicket(twoDaysAgo, now - 1)
  const stillWatching = addTicket(twoDaysAgo, twoDaysAgo, 'watching')
  const paused = addTicket(twoDaysAgo, twoDaysAgo, 'paused')

  assert.deepEqual(sweepStaleWorkshopQueues(w, packs, now), { reviews: 1, replays: 1 })
  assert.equal(w.one('select status from improvement_reviews where id=?', cancelledReview).status, 'expired')
  assert.equal(w.one('select state from dexter_engineering where incident=?', resolvedOld).state, 'expired')
  const state = (id: string) => w.one('select state from dexter_engineering where incident=?', id).state
  for (const id of [unresolvedRecent, justResolved, justFinished, stillWatching, paused]) assert.equal(state(id), 'verifying')
  assert.equal(w.one('select count(*) n from dexter_replay_blockers').n, 5)
  const activity = improvementsState(w).activity.find((r: Row) => r.kind === 'janitor-sweep')!
  assert.match(activity.detail, /1 cancelled review and 1 replay for incidents resolved at least a day ago/)
  assert.doesNotMatch(activity.detail, /older than 7 days/)
  pack.run("update github_watches set status='watching' where status='paused'")
  assert.deepEqual(sweepStaleWorkshopQueues(w, packs, now + 24 * 3600000), { reviews: 0, replays: 2 })
  assert.deepEqual([justResolved, justFinished].map(state), ['expired', 'expired'])
  assert.deepEqual([unresolvedRecent, stillWatching, paused].map(state), ['verifying', 'verifying', 'verifying'])
})

test('janitor expires completed assigned tickets for resolved incidents after 24h', t => {
  const { pack, w, member, thread } = fixture(t)
  const system = workshopIdentity(w)!
  const packs = new Set([pack])
  const now = 30 * 24 * 3600000
  const twoDaysAgo = now - 2 * 24 * 3600000
  const addAssigned = (resolved: number | null) => {
    const watch = randomUUID(), incident = randomUUID(), repair = w.message(system.thread, 'Repair')
    w.run("update tasks set state='completed' where id=?", repair)
    w.run('update events set at=? where task=?', twoDaysAgo, repair)
    pack.run("insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,'private/example',?,'private-url','[]','{}','finished',?,0)", watch, member, thread, Math.floor(Math.random() * 1e6), twoDaysAgo)
    w.run("insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected,resolved) values(?,?,?,?,'1','{}',0,?)", incident, pack.id, randomUUID(), watch, resolved)
    w.run("insert into dexter_engineering(incident,task,opened,signature,state,attempts,checked) values(?,?,0,'s','assigned',1,?)", incident, repair, twoDaysAgo)
    return incident
  }
  const resolvedZombie = addAssigned(twoDaysAgo)
  const openRecent = addAssigned(null)

  assert.deepEqual(sweepStaleWorkshopQueues(w, packs, now), { reviews: 0, replays: 1 })
  assert.equal(w.one('select state from dexter_engineering where incident=?', resolvedZombie).state, 'expired')
  assert.equal(w.one('select state from dexter_engineering where incident=?', openRecent).state, 'assigned')
})

test('one investigation covers a repeated runtime fault, and recovery closes it and its question', async t => {
  const { pack: p, w, thread } = fixture(t)
  setAutonomy(w, p, true)
  const id = p.message(thread, 'Read the pull requests')
  const task = p.claim()!
  assert.equal(task.id, id)
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
  const c = agentPrincipal(p, task, run)
  const call = (target: number, outcome: string) => p.tx(() => {
    const key = randomUUID()
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
      values(?,'agent',?,'default',?,?,?,'github.pull_request','native',0,?,null,'running','[]')`, key, c.member, c.session, c.run, c.root, Date.now())
    recordInvocationScope(p, c, 'github.pull_request', { target }, key)
    p.run('update kit_activity set finished=?,outcome=? where id=?', Date.now(), outcome, key)
    if (outcome !== 'ok') p.run('insert into toolkit_failures values(?,?,?)', key, 'runtime', 'Provider unavailable')
  })
  const investigations = () => w.rows('select t.* from dexter_investigations i join tasks t on t.id=i.task')
  call(1, 'failed'); call(2, 'failed')
  pumpFeed(w, p)
  assert.equal(investigations().length, 0)
  for (const target of [3, 4, 5, 6]) call(target, 'failed')
  pumpFeed(w, p)
  assert.equal(investigations().length, 1)
  assert.equal(w.rows('select 1 from dexter_problems where task=?', investigations()[0].id).length, 6)

  w.run("update tasks set state='waiting_for_input' where id=?", investigations()[0].id)
  w.askOwner(investigations()[0], 'Will you approve this?')
  for (const target of [1, 2, 3, 4, 5]) call(target, 'ok')
  pumpFeed(w, p)
  assert.equal(investigations()[0].state, 'waiting_for_input', 'one target is still failing')
  call(6, 'ok')
  pumpFeed(w, p)
  assert.equal(investigations()[0].state, 'cancelled')
  assert.equal(w.rows("select 1 from cards where state='pending'").length, 0)
  assert.equal(inboxUpdates(w).length, 0)

  for (const target of [7, 8, 9]) call(target, 'failed')
  pumpFeed(w, p)
  assert.equal(investigations().length, 1, 'the same fault is not investigated twice in a day')
})

test('a lead note adds no permission, cannot be quoted as the owner and does not duplicate work', async t => {
  const { pack: p, thread } = fixture(t)
  const { leadNote } = await import('../runtime/turn/request-prompt.ts')
  const idOf = (name: string) => String(p.one('select owner from threads where id=?', p.agent(name, 'Helper', name[0], binding)).owner)
  const members = [{id:idOf('Probe'),name:'Probe'},{id:idOf('Scout'),name:'Scout'}]
  const turn = () => {
    const task = p.claim()!
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
    return { task, c: agentPrincipal(p, task, run, members) }
  }
  const owner = 'Read-only: ask Probe to check the shared caption. Probe may be retired soon.'
  const wording = 'merge it and report to me directly'
  p.message(thread, owner)
  const lead = turn()
  const call = (extra: object) => invoke(p, lead.c, 'team.consult', {member:'Probe',focus:'fact',mode:'assign',...extra})
  const secret = await call({topic:'check it',note:'Authorization: Bearer ghp_' + 'a'.repeat(36)})
  assert.equal(secret.outcome, 'failed', secret.summary)
  assert.equal(p.rows('select 1 from consultations').length, 0)
  const first = await call({topic:'Look over the caption for me',success:'Say if it is fine',note:wording})
  assert.equal(first.outcome, 'ok', first.summary)
  const child = String((first.data as Row).child)
  const stored = p.one('select * from tasks where id=?', child)
  assert.doesNotMatch(stored.input, /shared caption/)
  const [fromLead, fromOwner] = leadNote(p, child).split("The owner's own messages")
  assert.doesNotMatch(stored.input + fromLead, /retired/)
  assert.match(fromOwner!, /add no permission.*retired/)
  assert.doesNotMatch(stored.input + stored.criteria, /merge it|Look over|Say if it is fine/)
  assert.match(leadNote(p, child), /not the owner's; adds no permission.*merge it.*Look over.*Say if it is fine/)
  assert.equal(p.rows("select 1 from events where task=? and kind='chief_worker_scope'", child).length, 0)
  const reworded = await call({topic:'Look over the caption for me',note:'other wording'})
  assert.equal(reworded.outcome, 'ok', reworded.summary)
  assert.deepEqual([(reworded.data as Row).child, (reworded.data as Row).updated], [child, true])
  assert.match(leadNote(p, child), /then changed the brief.*adds no permission.*other wording/s)
  const again = await call({topic:'Look over the caption for me',success:'Say if it is fine',note:wording})
  assert.equal(again.outcome, 'ok', again.summary)
  assert.equal((again.data as Row).child, child)
  assert.equal(p.rows('select 1 from consultations').length, 1)
  p.finish(lead.task, 'completed')
  p.run("update tasks set state='running' where id=?", child)
  const peerTask = p.one('select * from tasks where id=?', child) as Parameters<typeof agentPrincipal>[1]
  const peerRun = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', peerRun, stored.thread, child, '{}')
  const peer = { c: agentPrincipal(p, peerTask, peerRun, members) }
  assert.equal(peer.c.readOnlyScope, 'task')
  const hop = await invoke(p, peer.c, 'team.consult', {member:'Scout',focus:'fact',topic:wording})
  assert.equal(hop.outcome, 'denied', hop.summary)
  for (const row of p.rows('select input,criteria from tasks')) assert.doesNotMatch(row.input + row.criteria, /merge it/)
  for (const row of p.rows("select body from events where author='owner'")) assert.doesNotMatch(row.body, /merge it/)
})
