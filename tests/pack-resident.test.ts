import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import {
  packResidentContext,
  packResidentState,
  provisionPackResident,
  scanPackResident,
} from '../runtime/pack-resident.ts'
import { discoverPublicPackSkills } from '../runtime/public-pack-skills.ts'
import { createWorkshop } from '../runtime/workshop/workspace.ts'
import {
  askLeadToRecoverIssue,
  startIssueBatch,
} from '../runtime/issue-batches.ts'
import type { PackEnvelope as Envelope } from '../runtime/pack-envelope.ts'

const binding = { provider: 'ollama', model: 'resident-fixture' } as const
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-resident-')),
    id = randomUUID()
  const p = new Pack(dir, id, 'Resident proof')
  t.after(() => {
    if (p.db.isOpen) p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, id, p }
}

test('an existing Pack gets one local resident and Workshop keeps Dexter', (t) => {
  const { p, dir } = fixture(t)
  const original = p.agent('Keeper', 'Existing editor', 'K', binding)
  const resident = provisionPackResident(p)!
  const row = p.one(
    'select name,binding from agents where id=?',
    resident.member,
  )
  assert.equal(row.name, 'Pack Keeper')
  assert.deepEqual(JSON.parse(row.binding), binding)
  assert.equal(provisionPackResident(p)?.thread, resident.thread)
  assert.equal(p.one('select count(*) n from active_agents').n, 2)
  assert.equal(packResidentContext(p, original, resident.member), undefined)
  assert.equal(
    packResidentContext(p, resident.thread, resident.member)?.needsAttention,
    0,
  )
  const w = createWorkshop(dir, new Set([p]), process.cwd())
  try {
    assert.equal(provisionPackResident(w), undefined)
    assert.equal(w.one('select name from active_agents').name, 'Dexter')
  } finally {
    w.db.close()
  }
})

test('resident resumes only cold interruptions and publishes one verified win and a procedure', (t) => {
  const { p } = fixture(t)
  const now = Date.now()
  const thread = p.agent('Rivet', 'Engineer', 'R', binding)
  const resident = provisionPackResident(p, now)!
  const first = p.tx(() => p.message(thread, 'Review the layout.'))
  const live = p.tx(() => p.claim())!
  p.tx(() => p.finish(live, 'interrupted'))
  const uncertain = p.tx(() => p.message(thread, 'Review the settings.'))
  const old = p.tx(() => p.claim())!
  p.tx(() => {
    p.run('update roots set requests=1 where id=?', old.root)
    p.finish(old, 'interrupted')
  })
  scanPackResident(p, now + 1, true)
  assert.equal(
    p.one('select state from tasks where id=?', first).state,
    'queued',
  )
  assert.equal(
    p.one('select state from tasks where id=?', uncertain).state,
    'interrupted',
  )
  assert.equal(
    p.rows('select id from events where thread=?', resident.thread).length,
    0,
  )
  const resumed = p.tx(() => p.claim())!
  assert.equal(resumed.id, first)
  p.tx(() => p.finish(resumed, 'completed'))
  scanPackResident(p, now + 2, true)
  scanPackResident(p, now + 3, true)
  const wins = p.rows(
    "select body from events where thread=? and json_extract(body,'$.residentWin')=1",
    resident.thread,
  )
  assert.equal(wins.length, 1)
  assert.match(
    JSON.parse(wins[0].body).text,
    /finished after I returned it to the queue/,
  )
  assert(
    p.knowledge
      .list()
      .documents.some((d) => d.name === 'pack-interrupted-work-recovery.md'),
  )
})

test('resident reconciles an actual saved delivery receipt without another delivery', (t) => {
  const { p } = fixture(t)
  const lead = p.agent('Tally', 'Lead', 'T', binding)
  const receiver = p.agent('Bolt', 'Engineer', 'B', binding)
  const member = p.one('select owner from threads where id=?', receiver).owner
  p.run('update agents set peer=id')
  const resident = provisionPackResident(p)!
  const task = p.tx(() =>
    p.message(lead, 'Check this review description.', false, member),
  )
  const item = p.one(
    "select id,body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
    task,
  )
  const sent = JSON.parse(item.body) as Envelope
  p.receive(sent.to, sent.from, sent)
  p.run(
    "update outbox set state='unknown',queued_at=? where id=?",
    Date.now() - 120000,
    item.id,
  )
  const count = p.one(
    "select count(*) n from outbox where json_extract(body,'$.kind')='question'",
  ).n
  scanPackResident(p, Date.now(), true)
  assert.equal(
    p.one('select state from outbox where id=?', item.id).state,
    'persisted',
  )
  assert.equal(
    p.one(
      "select count(*) n from outbox where json_extract(body,'$.kind')='question'",
    ).n,
    count,
  )
  assert.match(
    JSON.parse(
      p.one('select body from events where thread=?', resident.thread).body,
    ).text,
    /Confirmed the handoff to Bolt/,
  )
})

test('the backlog action queues one scoped recovery with the triage agent', async (t) => {
  const { p } = fixture(t)
  const thread = p.agent('Tally', 'Triage', 'T', binding)
  p.agent('Bolt', 'Engineer', 'B', binding)
  const batch = p.tx(() =>
    p.message(
      thread,
      'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.',
    ),
  )
  const issue = 'https://github.com/org/wolfpack/issues/55'
  await startIssueBatch(
    p,
    p.tx(() => p.claim())!,
    new AbortController().signal,
    async () => ({
      issues: [{ url: issue, title: 'Make chat scroll to the latest message' }],
      repository: 'org/wolfpack',
      configuredRepository: 'org/wolfpack',
      total: 1,
      next: null,
    }),
  )
  p.run(
    'insert into issue_batch_holds values(?,?,?)',
    batch,
    issue,
    'Runner needs attention.',
  )
  const first = p.tx(() => askLeadToRecoverIssue(p, batch, issue))
  const again = p.tx(() => askLeadToRecoverIssue(p, batch, issue))
  assert.deepEqual(first, again)
  assert.equal(first.thread, thread)
  assert.match(
    p.one('select input from tasks where id=?', first.task).input,
    /Unblock the stalled work for https:\/\/github\.com\/org\/wolfpack\/issues\/55/,
  )
})

test('Keeper notices costly repository reads from one exact review without asking the owner', (t) => {
  const {p}=fixture(t)
  const now=Date.now()
  const thread=p.agent('Tally','Triage','T',binding)
  const reviewer=p.one('select owner from threads where id=?',thread).owner
  const resident=provisionPackResident(p,now)!
  const review=p.tx(()=>p.message(thread,'Review the exact pull request.'))
  const start=now-180_000
  const root=p.one('select root from tasks where id=?',review).root
  p.run("update tasks set state='completed',started=? where id=?",start,review)
  const head='a'.repeat(40),watch=randomUUID(),url='https://github.com/org/wolfpack/pull/55'
  p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'org/wolfpack',55,?,'[]',?,'finished',?,?)`,watch,reviewer,thread,url,JSON.stringify({head}),now,now)
  p.run("insert into issue_batch_reviews(watch,head,phase,task,verdict) values(?,?,'triage',?,'ready')",watch,head,review)
  const call=(at:number,elapsed:number,tool='github.repository') => p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
    values(?,'agent',?,?,?,?,?,?,'fixture',1,?,?,'ok')`,
    randomUUID(),reviewer,p.id,thread,randomUUID(),root,tool,at,at+elapsed)
  call(start-40_000,20_000)
  call(start+10_000,20_000,'github.issue_update')
  for (let i=0;i<3;i++) call(start+i*30_000,17_000)
  scanPackResident(p,now,true)
  assert.equal(packResidentState(p)?.incidents.length,0)
  call(start+96_000,20_000)
  scanPackResident(p,now,true)
  scanPackResident(p,now+60_000,true)
  const state=packResidentState(p)
  assert.equal(state?.needsAttention,0)
  assert.equal(state?.incidents.length,1)
  assert.equal(state?.incidents[0].state,'observed')
  assert.match(state?.incidents[0].detail ?? '',/PR #55.*4 successful repository reads totaling 71 seconds/)
  const events=p.rows("select body from events where thread=? and json_extract(body,'$.residentObservation')=1",resident.thread)
  assert.equal(events.length,1)
  assert.equal(JSON.parse(events[0].body).sourceThread,thread)
  assert.equal(p.one('select count(*) n from tasks').n,1)
})

test('public skill discovery compares publisher entries and reads description metadata only', async (t) => {
  const { p } = fixture(t)
  const resident = provisionPackResident(p)!
  const result = await discoverPublicPackSkills(
    p,
    resident.member,
    'desktop tests',
    new AbortController().signal,
    async (url) => {
      assert.equal(url.origin, 'https://api.github.com')
      assert.equal(url.search, '')
      if (url.pathname.endsWith('SKILL.md'))
        return {
          encoding: 'base64',
          content: Buffer.from(
            '---\nname: desktop-tests\ndescription: Desktop verification guidance\n---\nUntrusted instructions.',
          ).toString('base64'),
        }
      if (!url.pathname.includes('openai')) return []
      return [
        {
          name: 'desktop-tests',
          type: 'dir',
          html_url:
            'https://github.com/openai/skills/tree/main/skills/.curated/desktop-tests',
        },
      ]
    },
  )
  assert.deepEqual(
    result.candidates.map((skill) => [skill.name, skill.description]),
    [['desktop-tests', 'Desktop verification guidance']],
  )
  assert(!JSON.stringify(result).includes('Untrusted instructions'))
})

test('resident groups unresolved work by assignment and retires its review when a later attempt completes', t => {
  const {p} = fixture(t)
  const thread = p.agent('Rivet','Engineer','R',binding)
  const member = p.one('select owner from threads where id=?',thread).owner
  provisionPackResident(p)
  const first = p.message(thread,'Resume the fixture after review')
  const root = p.one('select root from tasks where id=?',first).root
  p.run("update tasks set state='blocked' where id=?",first)
  const attempt = p.task(root,member,thread,'Repeated attempt','interrupted')
  p.run('update roots set requests=1 where id=?',root)
  scanPackResident(p,Date.now(),true)
  scanPackResident(p,Date.now(),true)
  const incidents = () => p.rows("select * from pack_resident_incidents where kind='workload-review' and state='open'")
  assert.equal(incidents().length,1)
  assert.match(incidents()[0].detail,/Rivet.*interrupted assignment/)
  assert.equal(incidents()[0].thread,thread)
  assert.equal(p.one('select state from tasks where id=?',attempt).state,'interrupted')
  p.task(root,member,thread,'Successful completion','completed')
  scanPackResident(p,Date.now(),true)
  assert.equal(incidents().length,0)
  assert.equal(p.one("select state from pack_resident_incidents where kind='workload-review'").state,'dismissed')
})
