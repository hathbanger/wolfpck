import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import {
  occurrence,
  saveRoutine,
  pauseRoutine,
  dispatchRoutine,
  runTriage,
  recoverRoutines,
  routineChatState,
  routineState,
  matchPull,
} from '../runtime/routines.ts'
import { pullIssueReferences } from '../runtime/ceremony-services.ts'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url.ts'
import { actOnGithubFinding, githubTriageReceipts, triageAssignmentKey } from '../runtime/github-triage-actions.ts'
import { findingGroup, githubHeadline, type GithubDigest } from '../runtime/github-triage-model.ts'

test('triage matches full alphanumeric Sentry IDs in long PR bodies and avoids prefix matches', () => {
  const references = pullIssueReferences(
    'Summary. '.repeat(300) + 'Closes APP-AUTH-15N and APP-WEB-X.',
  )
  const pr = { title: 'Fix login', excerpt: 'Summary.', url: '', references }
  for (const key of ['APP-AUTH-15N', 'APP-WEB-X'])
    assert.equal(
      matchPull({ title: key + ' · Login', url: '', detail: '' }, [pr]),
      pr,
    )
  assert.equal(
    matchPull({ title: 'APP-AUTH-15', url: '', detail: '' }, [pr]),
    undefined,
  )
  assert.ok(
    externalEvidenceUrl(
      'https://example.sentry.io/issues/?project=-1&statsPeriod=24h',
    ),
  )
  assert.ok(
    !externalEvidenceUrl(
      'https://example.sentry.io/issues/?project=-1&statsPeriod=24h&next=https://example.org',
    ),
  )
})

test('weekday scheduling follows the pinned zone, skips nonexistent times and coalesces repeated wall times', () => {
  const next = (base: string, time: string, zone: string, w = true) =>
    new Date(occurrence(Date.parse(base), time, zone, w)).toISOString()
  assert.equal(
    next('2026-12-04T17:00:00Z', '09:00', 'America/Mazatlan'),
    '2026-12-07T16:00:00.000Z',
  )
  assert.equal(
    next('2026-03-08T05:00:00Z', '02:30', 'America/New_York', false),
    '2026-03-09T06:30:00.000Z',
  )
  assert.equal(
    next('2026-11-01T04:00:00Z', '01:30', 'America/New_York', false),
    '2026-11-01T05:30:00.000Z',
  )
  assert.equal(
    next('2026-11-01T05:31:00Z', '01:30', 'America/New_York', false),
    '2026-11-02T06:30:00.000Z',
  )
})

test('hourly presets keep their elapsed cadence through DST, missed ticks, pause and restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hourly-preset-')), id = randomUUID()
  let p = new Pack(dir, id, 'Support')
  try {
    const thread = p.agent('HathBot', 'Triage', 'H', {provider:'ollama',model:'test'})
    const member = p.one('select owner from threads where id=?', thread).owner
    const first = Date.parse('2026-11-01T04:15:00Z')
    const hour = 3600000
    const settings = {member,clock:'09:15',zone:'America/New_York',hourly:true}
    assert.equal(saveRoutine(p, settings, first - 60000).routine?.next_at, first)
    const task = dispatchRoutine(p, first)
    assert.ok(task)
    assert.equal(p.one('select owner,thread from tasks where id=?', task).thread, thread)
    assert.equal(dispatchRoutine(p, first), undefined)
    const missed = first + 2 * hour + 60000
    assert.equal(dispatchRoutine(p, missed), task, 'one outstanding check')
    assert.equal(routineState(p).runs[0].coalesced_through, first + 2 * hour)
    const next = first + 3 * hour
    assert.equal(routineState(p).routine?.next_at, next)
    p.run("update tasks set state='completed' where id=?", task)
    pauseRoutine(p, true, missed)
    assert.equal(dispatchRoutine(p, next), undefined)
    pauseRoutine(p, false, missed)
    p.db.close()
    p = new Pack(dir, id)
    assert.equal(saveRoutine(p, settings, missed).routine?.next_at, next)
    const caughtUp = dispatchRoutine(p, next + 4 * hour + 5000)
    assert.notEqual(caughtUp, task)
    assert.equal(routineState(p).runs.length, 2)
    assert.equal(routineState(p).runs[0].scheduled, next + 4 * hour)
    assert.equal(dispatchRoutine(p, next + 4 * hour + 5000), undefined)
  } finally {
    p.db.close()
    rmSync(dir, {recursive:true,force:true})
  }
})

test('a partial PR scan holds unmatched issues until complete evidence reaches the triage owner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sentry-coverage-'))
  const p = new Pack(dir, randomUUID(), 'Support')
  try {
    const thread = p.agent('HathBot', 'Triage', 'H', {provider:'ollama',model:'test'})
    const member = p.one('select owner from threads where id=?', thread).owner
    const now = Date.now()
    saveRoutine(p, {member,clock:'09:00',zone:'UTC',hourly:true}, now)
    const issue = {title:'APP-1 · Login',url:'https://demo.sentry.io/issues/1/',detail:''}
    const reason = '2 events · Environment production · Assigned to backend'
    let exactReads = 0
    let prReads = 0
    let status = 'resolved'
    let fail = false, capped = false
    const check = async (partial: boolean) => {
      const task = dispatchRoutine(p, now, randomUUID())!
      const t = p.claim()!
      assert.equal(t.id, task)
      await runTriage(p, t, AbortSignal.timeout(5000), async (_pack, c, tool, input) => {
        assert.equal(c.member, member)
        const args = input as { issue?: string }
        if (args.issue) ++exactReads
        if (tool === 'github.issues') ++prReads
        if (fail)
          return {id:randomUUID(), outcome:'failed', summary:'Fixture unavailable', provenance:[], artifacts:[], next:null, data:null}
        return {
          id:randomUUID(), outcome:'ok', summary:'Checked', provenance:[], artifacts:[], next:null,
          data: tool === 'sentry.issues'
            ? {
              items: args.issue ? [{...issue, detail:reason, status}] :
                capped ? [issue, ...Array.from({length:49}, (_, i) => ({title:'APP-' + (i + 2) + ' · Fixture',url:'',detail:''}))] : [issue],
              scope:'demo/app · 1d',
            }
            : {repository:'demo/repo',issues:[],next:partial ? 'repeated-cursor' : null},
        }
      })
      return task
    }
    const partial = await check(true)
    assert.equal(prReads, 2)
    assert.equal(exactReads, 0)
    assert.equal(routineState(p).runs[0].outcome, 'partial')
    assert.match(routineState(p).runs[0].summary, /still pending/)
    assert.equal(p.one('select count(*) n from routine_seen').n, 0)
    assert.equal(p.one("select json_extract(body,'$.digest') digest from events where task=? and kind='text'", partial).digest, null)
    await check(false)
    assert.equal(routineState(p).runs[0].outcome, 'checked')
    assert.match(routineState(p).runs[0].summary, /1 issue no longer open/)
    assert.equal(p.one('select count(*) n from routine_seen').n, 0)
    status = 'unresolved'
    const complete = await check(false)
    assert.equal(routineState(p).runs[0].outcome, 'attention')
    const result = p.one("select thread,author,body from events where task=? and kind='text'", complete)
    assert.equal(result.thread, thread)
    assert.equal(result.author, member)
    assert.deepEqual(JSON.parse(result.body).digest.issues, [{title:issue.title,url:issue.url,reason}])
    await check(false)
    assert.equal(routineState(p).runs[0].outcome, 'checked')
    assert.equal(exactReads, 2)
    fail = true
    const failure = await check(false)
    fail = false
    capped = true
    await check(false)
    assert.equal(routineState(p).runs[0].outcome, 'attention')
    assert.equal(routineState(p).runs[0].complete, 0)
    assert.equal(routineChatState(p).notices[failure].recoveredAt, null)
    capped = false
    await check(false)
    assert.equal(routineState(p).runs[0].complete, 1)
    assert.ok(routineChatState(p).notices[failure].recoveredAt)
  } finally {
    p.db.close()
    rmSync(dir, {recursive:true,force:true})
  }
})

test('missed weekdays queue once; live reads run as the assigned member, avoid duplicate alerts and recover after restart', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'routine-test-'))),
    pid = randomUUID()
  let p = new Pack(join(root, 'packs'), pid, 'Demo')
  try {
    const t = p.agent('Scout', 'Triage', 'S', {
        provider: 'ollama',
        model: 'test',
      }),
      member = p.one('select owner from threads where id=?', t).owner
    const fri = Date.parse('2026-12-04T18:00Z'),
      tue = Date.parse('2026-12-08T18:00Z')
    saveRoutine(
      p,
      { member, clock: '09:00', zone: 'America/Mazatlan', weekdays: true },
      fri,
    )
    const task = dispatchRoutine(p, tue)
    assert.ok(task)
    assert.equal(dispatchRoutine(p, tue), undefined)
    const scheduled = p.one(
      'select scheduled from routine_runs where task=?',
      task,
    ).scheduled
    assert.equal(new Date(scheduled).toISOString(), '2026-12-08T16:00:00.000Z')
    const issue = (id: number) => ({
      url: 'https://demo.sentry.io/issues/' + id + '/',
      title: 'APP-' + id + ' · Error',
      detail: 'unresolved',
    })
    let fail = false
    const read = async (_p: any, c: any, name: any) => {
      c.guard()
      assert.equal(c.actor, 'agent')
      assert.equal(c.member, member)
      return fail
        ? { outcome: 'failed', summary: 'Check sign-in' }
        : {
            outcome: 'ok',
            data:
              name === 'sentry.issues'
                ? { scope: 'demo/all · 24h', items: [issue(1), issue(2)] }
                : {
                    repository: 'demo/repo',
                    next: null,
                    issues: [
                      {
                        title: 'Fix APP-2',
                        excerpt: '',
                        url: 'https://github.com/demo/repo/pull/1',
                      },
                    ],
                  },
          }
    }
    async function run(id: string) {
      p.run(
        "update tasks set state='running',started=?,epoch=epoch+1 where id=?",
        Date.now(),
        id,
      )
      await runTriage(
        p,
        p.one('select * from tasks where id=?', id),
        new AbortController().signal,
        read as any,
      )
    }
    await run(task)
    assert.equal(
      p.one('select outcome from routine_runs where task=?', task).outcome,
      'attention',
    )
    assert.equal(p.one("select count(*) n from events where kind='text'").n, 1)
    const key = randomUUID(),
      second = dispatchRoutine(p, tue, key)!
    assert.equal(dispatchRoutine(p, tue, key), second)
    await run(second)
    assert.equal(
      p.one('select outcome from routine_runs where task=?', second).outcome,
      'checked',
    )
    assert.equal(p.one("select count(*) n from events where kind='text'").n, 1)
    fail = true
    const failed = dispatchRoutine(p, tue, randomUUID())!
    await run(failed)
    await run(dispatchRoutine(p, tue, randomUUID())!)
    assert.equal(p.one("select count(*) n from events where kind='text'").n, 2)
    assert.equal(routineChatState(p).notices[failed].recoveredAt, null)
    fail = false
    await run(dispatchRoutine(p, tue, randomUUID())!)
    assert.ok(routineChatState(p).notices[failed].recoveredAt)
    assert.ok(routineState(p).runs.find((r) => r.task === failed)!.recoveredAt)
    assert.equal(p.one("select count(*) n from events where kind='text'").n, 2)
    const digest = JSON.parse(
      p.one("select body from events where task=? and kind='text'", task).body,
    ).digest
    assert.deepEqual(digest.issues, [
      { title: 'APP-1 · Error', url: 'https://demo.sentry.io/issues/1/', reason: 'unresolved' },
    ])
    pauseRoutine(p, true, tue)
    assert.equal(dispatchRoutine(p, tue + 86400000), undefined)
    pauseRoutine(p, false, tue)
    const retry = dispatchRoutine(p, tue, randomUUID())!
    p.run(
      "update tasks set state='running',started=?,epoch=1 where id=?",
      Date.now(),
      retry,
    )
    p.db.close()
    p = new Pack(join(root, 'packs'), pid)
    recoverRoutines(p)
    assert.equal(
      p.one('select state from tasks where id=?', retry).state,
      'queued',
    )
  } finally {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('scheduled provider outages retry quietly across restarts and report one persistent failure', async () => {
  const dir = mkdtempSync(join(tmpdir(),'routine-retry-')), pack = randomUUID()
  let p = new Pack(dir,pack,'Demo')
  try {
    const thread = p.agent('Triage','Review','T',{provider:'ollama',model:'demo'})
    const member = p.one('select owner from threads where id=?',thread).owner
    const day = Date.UTC(2026,11,3,12), minute = 60000
    saveRoutine(p,{member,clock:'09:00',zone:'UTC',weekdays:false},day-86400000)
    let task = dispatchRoutine(p,day)!
    assert.ok(task)
    const nextDay = routineState(p).routine!.next_at
    const fail = async (at: number, source: string) => {
      p.run("update tasks set state='running',started=?,epoch=epoch+1 where id=?",at,task)
      await runTriage(p,p.one('select * from tasks where id=?',task),new AbortController().signal,
        (async () => ({outcome:'failed',summary:source})) as any)
      p.run('update routine_runs set finished=? where task=?',at,task)
    }
    await fail(day,'Could not read Sentry issues.')
    assert.equal(dispatchRoutine(p,day+minute-1),undefined)
    p.db.close()
    p = new Pack(dir,pack)
    let due = day
    for (const minutes of [1,5,15]) {
      assert.equal(p.one("select count(*) n from events where kind='text'").n,0)
      due += minutes * minute
      task = dispatchRoutine(p,due)!
      assert.ok(task)
      assert.equal(dispatchRoutine(p,due),undefined)
      await fail(due,'Could not read Sentry issues.')
    }
    assert.equal(dispatchRoutine(p,due+59*minute),undefined)
    task = dispatchRoutine(p,due+60*minute)!
    assert.ok(task)
    await fail(due+60*minute,'Could not read Sentry issues.')
    assert.equal(routineState(p).routine!.next_at,nextDay)
    assert.equal(p.one("select count(*) n from events where kind='text'").n,1)
    task = dispatchRoutine(p,nextDay)!
    await fail(nextDay,'Sign in to Sentry.')
    assert.equal(dispatchRoutine(p,nextDay+minute),undefined)
    assert.match(routineChatState(p).notices[task].summary,/Sign in/)
  } finally { p.db.close(); rmSync(dir,{recursive:true,force:true}) }
})

test('GitHub triage runs independently, ranks actionable issues, resumes paging and only reports changed dispositions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'github-triage-'))
  const packId = randomUUID(),
    github = 'github-issue-triage'
  let p = new Pack(root, packId, 'Demo')
  try {
    const thread = p.agent('Scout', 'Review work', 'S', {
      provider: 'ollama',
      model: 'demo',
    })
    const member = p.one('select owner from threads where id=?', thread).owner
    const settings = { member, clock: '09:00', weekdays: true, zone: 'UTC' }
    saveRoutine(p, settings)
    saveRoutine(p, { ...settings, routine: github, clock: '09:15' })
    assert.equal(routineState(p).routine?.clock, '09:00')
    p.run('update kit_settings set budget=2')
    let offline = false
    const issue = (
      number: number,
      labels: string[],
      assignees: number | null = 0,
      closingPRs: number | null = 0,
    ) => ({
      number,
      labels,
      triage: { assignees, closingPRs, pullStatus: [] as {url:string;draft:boolean;review:string;mergeable:string;checks:string}[] },
      url: 'https://github.com/org/repo/issues/' + number,
      title: 'Item ' + number,
      updated: '2026-12-01',
      state: 'OPEN',
      kind: 'issue',
    })
    const items = [
      issue(1, ['bug']),
      issue(2, ['priority:p0']),
      issue(3, ['needs-human']),
      issue(4, [], 1),
      issue(5, ['bug'], 0, 1),
      issue(6, [], null, null),
    ]
    const pages: string[] = []
    const run = async () => {
      const task = dispatchRoutine(p, Date.now(), randomUUID(), github)!
      p.run(
        "update tasks set state='running',started=?,epoch=epoch+1 where id=?",
        Date.now(),
        task,
      )
      await runTriage(
        p,
        p.one('select * from tasks where id=?', task),
        new AbortController().signal,
        async (_p, c, name, args) => {
          c.guard()
          assert.equal(name, 'github.issues')
          assert.equal(c.member, member)
          const input = args as {
            cursor?: string
            expectedRepository?: string
            triage?: boolean
          }
          assert.equal(input.triage, true)
          if (input.cursor) assert.equal(input.expectedRepository, 'org/repo')
          pages.push(input.cursor ?? 'head')
          return {
            id: randomUUID(),
            summary: 'GitHub unavailable',
            provenance: [],
            artifacts: [],
            next: null,
            outcome: offline ? 'failed' : 'ok',
            data: {
              repository: 'Org/Repo',
              configuredRepository: 'org/repo',
              total: 7,
              issues:
                input.cursor === 'tail'
                  ? [issue(7, ['bug'])]
                  : input.cursor
                    ? []
                    : items,
              next:
                input.cursor === 'tail'
                  ? null
                  : input.cursor === 'middle'
                    ? 'tail'
                    : 'middle',
            },
          }
        },
      )
      return task
    }
    const first = await run()
    const digest = (id: string) =>
      JSON.parse(
        p.one("select body from events where task=? and kind='text'", id).body,
      ).githubDigest
    assert.deepEqual(
      digest(first).issues.map((i: { title: string }) => i.title),
      ['#2 · Item 2', '#3 · Item 3', '#1 · Item 1'],
    )
    assert.equal(digest(first).priority, 1)
    assert.match(digest(first).limitation, /continues/)
    assert.deepEqual(pages, ['head', 'middle'])
    p.db.close()
    p = new Pack(root, packId)
    const carryover: GithubDigest = digest(await run())
    assert.deepEqual(carryover.issues.map(i => [i.title,i.change]), [
      ['#7 · Item 7','new'],
      ['#2 · Item 2','unchanged'],
      ['#3 · Item 3','unchanged'],
      ['#1 · Item 1','unchanged'],
    ])
    assert.deepEqual(pages.slice(-2), ['head', 'tail'])
    const quiet = await run()
    assert.equal(
      p.one('select outcome from routine_runs where task=?', quiet).outcome,
      'checked',
    )
    items[3].labels = ['priority:high']
    items[3].triage.closingPRs = 1
    items[3].triage.pullStatus = [{
      url:'https://github.com/org/repo/pull/64', draft:false, review:'REVIEW_REQUIRED', mergeable:'MERGEABLE', checks:'SUCCESS',
    }]
    const changed: GithubDigest = digest(await run())
    const assigned = changed.issues[0]
    assert.equal(assigned.title, '#4 · Item 4')
    assert.equal(findingGroup(assigned), 'progress')
    assert.equal(assigned.pull?.status, 'Waiting for review')
    assert.match(githubHeadline(changed), /4 need attention · 1 in progress/)
    items[3].triage.pullStatus[0].checks = 'FAILURE'
    const failing: GithubDigest = digest(await run())
    assert.equal(failing.issues[0].pull?.status, 'Checks failing')
    assert.equal(failing.issues[0].changeDetail, 'Linked PR changed from waiting for review to checks failing.')
    const event = p.one("select e.id from events e join routine_runs r on r.task=e.task where r.routine=? and r.outcome='attention' order by e.rowid desc limit 1",github).id
    const targetThread = p.agent('Rivet','Engineer','R',{provider:'ollama',model:'demo'})
    const target = p.one('select owner from threads where id=?',targetThread).owner
    const decision = {event,issue:'https://github.com/org/repo/issues/3',member:target,answer:'Verify the desktop flow first.'}
    const receipt = await actOnGithubFinding(p,decision)
    assert.equal(receipt.thread,targetThread)
    assert.equal((await actOnGithubFinding(p,decision)).event,receipt.event)
    assert.equal(githubTriageReceipts(p).assignments[triageAssignmentKey(event,decision.issue)].name,'Rivet')
    assert.match(p.one('select input from tasks where id=(select task from events where id=?)',receipt.event).input,/Verify the desktop flow first/)
    await assert.rejects(actOnGithubFinding(p,{...decision,issue:'https://github.com/other/repo/issues/3'}),/no longer available/)
    const watch = await actOnGithubFinding(p,{event,issue:assigned.url,member:target},async (_p,c,tool,input)=>{
      c.guard()
      assert.equal(tool,'github.issues')
      assert.equal(input.number,64)
      return {
        repository:'Org/Repo', configuredRepository:'org/repo', tracker:'https://github.com/org/repo/issues',
        homepage:null, checkedAt:Date.now(), canonical:'Org/Repo', total:null, next:null,
        issues:[{number:64, kind:'pull_request', state:'OPEN', url:assigned.pull!.url, title:'Fix issue', labels:[],
          tracking:{linked:[],ci:'FAILURE',review:'REVIEW_REQUIRED',head:'a'.repeat(40)}}],
      }
    })
    assert.equal(watch.number,64)
    assert.equal(githubTriageReceipts(p).watches[assigned.pull!.url].name,'Rivet')
    assert.equal(p.one('select count(*) n from watch_merge').n,0)
    offline = true
    const failed = await run()
    assert.equal(routineChatState(p).notices[failed].recoveredAt, null)
    const sentry = dispatchRoutine(p, Date.now(), randomUUID())!
    p.run(
      "update routine_runs set outcome='checked',finished=? where task=?",
      Date.now(),
      sentry,
    )
    assert.equal(routineChatState(p).notices[failed].recoveredAt, null)
    offline = false
    await run()
    assert.ok(routineChatState(p).notices[failed].recoveredAt)
    pauseRoutine(p, true, Date.now(), github)
    assert.equal(routineState(p).routine?.enabled, 1)
    assert.equal(routineState(p, github).routine?.enabled, 0)
  } finally {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
