import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { answersPrompt } from '../runtime/turn/side-answers.ts'
import { KitError, type Row } from '../runtime/toolkit/contracts.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { leftDrafts } from '../runtime/toolkit/pr-drafts.ts'
import { asInput, settledRows } from '../runtime/toolkit/pr-merge-sides.ts'
import { runPrTool, type RunTool } from '../runtime/toolkit/pr-tool.ts'
import { pullRequest } from '../runtime/toolkit/pull-request.ts'
import { lines, many, mergeRemote, url } from './fixtures/merge-remote.ts'

function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-sides-')))
  const { repo, remote, git, commit, commands, head, target, tip } = mergeRemote(dir)
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'North')
  saveWorkspace(p, 'North', resolveWorkspace({ homebase: repo }, join(dir, 'profile', 'packs')).settings)
  t.after(() => (p.db.close(), rmSync(dir, { recursive: true, force: true })))
  const people = ['Ada', 'Ben', 'Cid'].map((name) => {
    const thread = p.agent(name, 'Engineer', name[0], { provider: 'ollama', model: 'fixture' })
    return { thread, id: p.one('select owner from threads where id=?', thread).owner as string }
  })
  const [ada, ben, cid] = people
  const job = (who: (typeof people)[number], root = randomUUID()) =>
    p.tx(() => {
      p.run("insert or ignore into roots(id,objective) values(?,'Finish it')", root)
      const task = p.task(root, who.id, who.thread, 'Finish it')
      p.run("update tasks set state='running',started=? where id=?", Date.now(), task)
      const run = randomUUID()
      p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, who.thread, task)
      return { ...ownerPrincipal(p, who.id), actor: 'agent' as const, root, run, session: who.thread, task }
    })
  type Job = ReturnType<typeof job>
  /** Work Ada handed to Ben, finished with these edits saved for a new pull request. */
  const handedBack = (lead: Job, edits: Row[], state = 'completed') =>
    p.tx(() => {
      const source = p.one('select * from tasks where id=?', lead.task)
      const request = p.event(ada.thread, source.id, 'owner', 'text', { text: source.input })
      const child = p.consult(source, ben.id, request, 'Prepare the change')
      if (!p.rows('select 1 from work_handoffs where child=?', child).length)
        p.run(
          "insert into work_handoffs(child,request,question,checks) values(?,?,'Prepare the change','[]')",
          child,
          request,
        )
      p.run('update tasks set state=? where id=?', state, child)
      p.run(
        "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) values(?,'fixture/project','','staging',?,'',?)",
        child,
        target,
        JSON.stringify(edits),
      )
      return child as string
    })
  const call = (as: Job, input: Row) =>
    pullRequest(p, as, { target: url, revision: head, ...input }, AbortSignal.timeout(60_000), () => {}, commands)
  const show = (revision: string, path: string) => git(remote, 'show', `${revision}:${path}`)
  const changes = (revision: string) =>
    git(remote, 'diff', '--name-only', target, revision).trim().split('\n').filter(Boolean)
  return {
    p,
    ada,
    ben,
    cid,
    job,
    call,
    handedBack,
    head,
    target,
    tip,
    show,
    changes,
    git,
    remote,
    repo,
    commit,
    commands,
  }
}

test('a long conflict is settled over several calls, by side and by edit, and says what each choice drops', async (t) => {
  const { p, ada, job, call, head, target, tip, show, git, remote } = setup(t)
  const lead = job(ada)
  const merge = { action: 'check', baseRevision: target }
  const first = await call(lead, merge)
  assert.equal(first.unresolved?.length, 22)
  assert.match(first.text, /takeTarget accepts the target branch's version unchanged.*push to feature/)

  const some = await call(lead, { ...merge, takeTarget: many.slice(0, 15), takePr: many.slice(15) })
  assert.deepEqual(some.unresolved, ['.npmrc', 'a.mjs'])
  assert.equal(some.draftSaved, true)
  assert.ok(some.checks.some((line) => line === `Drops this pull request's own change in ${many[0]} (+1 −1)`))
  assert.ok(some.checks.some((line) => line === `Undoes the target branch's change in ${many[19]} (+1 −1)`))
  await assert.rejects(
    call(lead, { ...merge, action: 'update', reuseDraft: true, title: 'Too early', tests: ['check.test.mjs'] }),
    /each unresolved file only: .*a\.mjs/,
  )

  const rest = await call(lead, {
    ...merge,
    reuseDraft: true,
    takeTarget: ['.npmrc', 'a.mjs'],
    edits: [{ path: 'a.mjs', before: "'theirs'", after: "'both'" }],
  })
  assert.equal(rest.unresolved, undefined)
  assert.match(rest.text, /changes 7 files compared with its target/)
  assert.equal(tip('feature'), head)
  await assert.rejects(call(lead, { ...merge, action: 'update', takeTarget: ['a.mjs'], title: 'Unseen' }), /with check/)

  const done = await call(lead, {
    ...merge,
    action: 'update',
    reuseDraft: true,
    title: 'Merge staging',
    tests: ['check.test.mjs'],
  })
  assert.equal(tip('feature'), done.revision)
  assert.equal(git(remote, 'show', '-s', '--format=%P', done.revision).trim(), `${head} ${target}`)
  assert.equal(show(done.revision, '.npmrc'), 'color=always\n')
  assert.match(show(done.revision, 'a.mjs'), /'both'/)
  assert.match(show(done.revision, many[0]), /theirs/)
  assert.match(show(done.revision, many[19]), /mine/)
  assert.match(show(done.revision, 'extra.mjs'), /1/)
  assert.equal(p.rows('select 1 from pr_job_drafts where task=?', lead.task).length, 0)
})

test('a protected file only takes the target version', async (t) => {
  const { ada, job, call, target } = setup(t)
  const lead = job(ada)
  const merge = { action: 'check', baseRevision: target }
  await assert.rejects(call(lead, { ...merge, takePr: ['.npmrc'] }), /Only the target’s version/)
  await assert.rejects(
    call(lead, {
      ...merge,
      takeTarget: ['.npmrc'],
      edits: [{ path: '.npmrc', before: 'always', after: 'never' }],
    }),
  )
  assert.ok(!(await call(lead, { ...merge, takeTarget: ['.npmrc'] })).unresolved?.includes('.npmrc'))
  await assert.rejects(call(lead, { ...merge, takePr: ['extra.mjs'] }), /does not conflict/)
  await assert.rejects(call(lead, { action: 'check', takeTarget: ['a.mjs'] }), /supply baseRevision/)
})

test('a teammate draft made on the target becomes the pull request, for the agent that assigned it', async (t) => {
  const { ada, job, call, handedBack, target, head, tip, changes, show } = setup(t)
  const lead = job(ada)
  const child = handedBack(lead, [
    { path: 'a.mjs', before: "'theirs'", after: "'ben'" },
    { path: 'new.mjs', before: '', after: 'export const n = 1\n' },
  ])
  const merge = { action: 'check', baseRevision: target, tests: ['check.test.mjs'] }
  await assert.rejects(
    call(lead, { action: 'check', fromDraft: child, tests: merge.tests }),
    /bring in the target branch/,
  )
  const tried = await call(lead, { ...merge, fromDraft: child, takeTarget: [...many, '.npmrc', 'extra.mjs'] })
  assert.ok(tried.checks.includes('Passed check.test.mjs'))
  assert.deepEqual({ ...tried.tests }, { passed: 1, left: 0 })
  assert.ok(tried.checks.includes("Drops this pull request's own change in extra.mjs (+1 −1)"))
  assert.match(tried.text, /changes 2 files compared with its target:\na\.mjs \+1 −1\nnew\.mjs \+1 −0/)
  assert.match(tried.text, /\+export const n = 1/)
  assert.equal(tip('feature'), head)
  const done = await call(lead, { ...merge, action: 'update', reuseDraft: true, title: 'Use Ben’s version' })
  assert.deepEqual(changes(done.revision), ['a.mjs', 'new.mjs'])
  assert.match(show(done.revision, 'a.mjs'), /'ben'/)
})

test('a teammate draft stays out of reach once its evidence, its assignment or its conversation is withdrawn', async (t) => {
  const { p, ada, ben, cid, job, call, handedBack, target } = setup(t)
  const lead = job(ada)
  const child = handedBack(lead, [{ path: 'a.mjs', before: "'theirs'", after: "'ben'" }])
  const use = { action: 'check', baseRevision: target, fromDraft: child }
  const none = /No finished work that you assigned/
  assert.ok(await call(job(ada), use), 'a later request in the same chat')
  await assert.rejects(call(job(cid, lead.root), use), none, 'someone who did not assign it')
  await assert.rejects(call(job(ben, lead.root), use), none, 'the teammate has their own way to resume')
  await assert.rejects(call(lead, { ...use, action: 'update', title: 'Unchecked' }), /with check/)
  p.run("update tasks set state='cancelled' where id=?", child)
  await assert.rejects(call(lead, use), none, 'a cancelled assignment')
  p.run("update tasks set state='completed' where id=?", child)
  const run = randomUUID()
  p.run(
    "insert into segments(id,thread,task,binding,manifest) select ?,thread,id,'{}','{}' from tasks where id=?",
    run,
    child,
  )
  p.run("insert into kit_exposure(context,member,resource,epoch) values(?,?,'github.issues',0)", run, ben.id)
  p.run("insert into kit_denials(member,resource) values(?,'github.issues')", ada.id)
  await assert.rejects(call(lead, use), /not shared with you/)
  p.run('delete from kit_denials')
  p.run('update roots set cancelled=1 where id=?', lead.root)
  await assert.rejects(call(job(ada), use), none, 'work the owner stopped')
})

test('a draft that no longer applies names the edits that do not fit', async (t) => {
  const { p, ada, job, call, handedBack, target } = setup(t)
  const lead = job(ada)
  const child = handedBack(lead, [
    { path: 'a.mjs', before: "'theirs'", after: "'ben'" },
    { path: many[0], before: 'older text', after: 'x' },
    { path: 'gone.mjs', before: 'y', after: 'z' },
    { path: 'extra.mjs', before: '', after: 'z' },
  ])
  await assert.rejects(call(lead, { action: 'check', baseRevision: target, fromDraft: child }), (error: Error) => {
    assert.match(error.message, /^3 of 4 edits in that draft no longer fit/)
    assert.match(error.message, /edit 2 in many\/f0\.mjs \(its text has changed\)/)
    assert.match(
      error.message,
      /edit 3 in gone\.mjs \(no such file\); edit 4 in extra\.mjs \(the file already exists\)/,
    )
    return true
  })
  assert.equal(p.rows('select 1 from pr_job_drafts where task=?', lead.task).length, 0)
})

test('the lead is told what a teammate left unpublished', (t) => {
  const { p, ada, ben, job, handedBack, target } = setup(t)
  const lead = job(ada)
  const child = handedBack(lead, [
    { path: 'a.mjs', before: 'x', after: 'y' },
    { path: 'a.mjs', before: 'z', after: 'w' },
  ])
  const left = [{ fromDraft: child, madeFor: 'a new pull request into staging', revision: target, files: 1 }]
  assert.deepEqual(leftDrafts(p, child), left)
  const answer = p.event(ben.thread, child, ben.id, 'text', { text: 'It is ready.' })
  p.run('update consultations set continuation=?,answer=? where child=?', lead.task, answer, child)
  const [told] = answersPrompt(p, p.one('select * from tasks where id=?', lead.task), lead.run)
  assert.equal(told.answer, 'It is ready.')
  assert.deepEqual(told.savedDrafts, left)
})

test('choosing a side again starts that file over', () => {
  const rows = [
    { path: 'a', before: '1', after: '2' },
    { path: 'b', before: '1', after: '2' },
    { path: 'a', take: 'target' },
    { path: 'a', before: '3', after: '4' },
  ]
  assert.deepEqual(settledRows(rows), rows.slice(1))
  assert.deepEqual(asInput(settledRows(rows)), { edits: [rows[1], rows[3]], takeTarget: ['a'] })
})

/** Ada settled the whole merge in a job that ended before publishing it. Her next job starts after the branches moved. */
async function interrupted(t: TestContext) {
  const all = setup(t)
  const { p, ada, job, call, target, git, repo, commit } = all
  const first = job(ada)
  const merge = { action: 'check', baseRevision: target }
  await call(first, { ...merge, takeTarget: ['.npmrc', ...many.slice(0, 10)], takePr: many.slice(10) })
  // An edit to the conflict itself quotes the staging commit Git named in it.
  const settled = await call(first, {
    ...merge,
    reuseDraft: true,
    edits: [
      { path: 'a.mjs', before: '<<<<<<< HEAD\n', after: '' },
      { path: 'a.mjs', before: "=======\nexport const a = 'theirs'\n>>>>>>> " + target + '\n', after: '' },
    ],
    tests: ['check.test.mjs'],
  })
  assert.equal(settled.unresolved, undefined)
  p.run("update tasks set state='completed' where id=?", first.task)
  const next = job(ada)
  /** Moves a branch and leaves the checkout on staging. */
  const move = (branch: string, files: Record<string, string>) => {
    git(repo, 'checkout', '-q', branch)
    const sha = commit(branch, files)
    git(repo, 'checkout', '-q', 'staging')
    return sha
  }
  return { ...all, first, next, move }
}
const line = (checks: string[], start: string) => checks.find((check) => check.startsWith(start)) ?? ''

test('a merge left unfinished is carried to a newer staging, and needs its tests again', async (t) => {
  const { next, move, call, head, tip, show } = await interrupted(t)
  const baseRevision = move('staging', { 'elsewhere.mjs': 'export const e = 1\n' })
  const merge = { action: 'check', baseRevision, reuseDraft: true }
  await assert.rejects(call(next, { ...merge, action: 'update', title: 'Unseen' }), /no staged edits/)
  const carried = await call(next, merge)
  assert.equal(carried.unresolved, undefined)
  assert.match(line(carried.checks, 'Carried over, tests not run yet'), /\.npmrc.*a\.mjs|a\.mjs.*\.npmrc/)
  assert.equal(line(carried.checks, 'Not carried over'), '')
  assert.ok(!carried.checks.includes('Passed check.test.mjs'))
  await assert.rejects(call(next, { ...merge, action: 'update', title: 'Untested' }), /test/i)
  assert.equal(tip('feature'), head)
  const done = await call(next, { ...merge, action: 'update', title: 'Merge staging', tests: ['check.test.mjs'] })
  assert.match(show(done.revision, 'a.mjs'), /'mine'/)
  assert.doesNotMatch(show(done.revision, 'a.mjs'), /<<<<|>>>>|theirs/)
  assert.match(show(done.revision, 'elsewhere.mjs'), /e = 1/)
})

test('a file staging changed since comes back as a conflict', async (t) => {
  const { next, move, call } = await interrupted(t)
  const baseRevision = move('staging', { [many[0]]: "export const v = 'newer'\n", 'a.mjs': lines('newer') })
  const carried = await call(next, { action: 'check', baseRevision, reuseDraft: true })
  assert.deepEqual([...carried.unresolved!].sort(), ['a.mjs', many[0]])
  assert.match(line(carried.checks, 'Not carried over, a branch changed'), /a\.mjs/)
  assert.ok(!line(carried.checks, 'Carried over').includes('a.mjs'))
})

test('a new pull request commit only reopens the files it changed', async (t) => {
  const { next, move, call, target } = await interrupted(t)
  const revision = move('feature', { [many[12]]: "export const v = 'again'\n" })
  const carried = await call(next, { action: 'check', revision, baseRevision: target, reuseDraft: true })
  assert.deepEqual(carried.unresolved, [many[12]])
  assert.match(line(carried.checks, 'Not carried over, a branch changed'), /f12\.mjs/)
})

test('a protected file is carried only as the target version, and only while it is unchanged', async (t) => {
  const { p, first, next, move, call } = await interrupted(t)
  let baseRevision = move('staging', { '.npmrc': 'color=never\n' })
  const changed = await call(next, { action: 'check', baseRevision, reuseDraft: true })
  assert.deepEqual(changed.unresolved, ['.npmrc'])
  p.run('delete from pr_job_drafts where task=?', next.task)
  const [saved] = p.rows('select rowid id,edits from pr_job_drafts where task=?', first.task)
  const rows = (JSON.parse(saved.edits) as Row[]).map((row) => (row.path === '.npmrc' ? { ...row, take: 'pr' } : row))
  p.run('update pr_job_drafts set edits=?,base_revision=? where rowid=?', JSON.stringify(rows), baseRevision, saved.id)
  baseRevision = move('staging', { 'elsewhere.mjs': 'export const e = 1\n' })
  const locked = await call(next, { action: 'check', baseRevision, reuseDraft: true })
  assert.ok(locked.unresolved?.includes('.npmrc'))
  assert.match(line(locked.checks, 'Not carried over, the file is protected'), /\.npmrc/)
})

test('an edit that no longer applies, or is no longer needed, does not hold up the rest', async (t) => {
  const { p, first, next, move, call } = await interrupted(t)
  const [saved] = p.rows('select rowid id,edits from pr_job_drafts where task=?', first.task)
  const rows = (JSON.parse(saved.edits) as Row[]).filter((row) => row.path !== 'a.mjs')
  rows.push({ path: 'a.mjs', before: 'gone', after: 'x' }, { path: 'extra.mjs', take: 'pr' })
  p.run('update pr_job_drafts set edits=? where rowid=?', JSON.stringify(rows), saved.id)
  const baseRevision = move('staging', { 'elsewhere.mjs': 'export const e = 1\n' })
  const carried = await call(next, { action: 'check', baseRevision, reuseDraft: true })
  assert.deepEqual(carried.unresolved, ['a.mjs'])
  assert.match(line(carried.checks, 'Not carried over, the edits no longer fit'), /a\.mjs/)
  assert.match(line(carried.checks, 'Not needed any more'), /extra\.mjs/)
})

test('someone else’s unfinished merge and one the owner stopped are not picked up', async (t) => {
  const { p, ben, job, first, next, move, call } = await interrupted(t)
  const baseRevision = move('staging', { 'elsewhere.mjs': 'export const e = 1\n' })
  const merge = { action: 'check', baseRevision, reuseDraft: true }
  await assert.rejects(call(job(ben), merge), /no staged edits/)
  p.run('update roots set cancelled=1 where id=?', first.root)
  await assert.rejects(call(next, merge), /no staged edits/)
})

/** The agent's own tool on the real merge code. Only GitHub's answers about the pull request are stand-ins. */
function toolFor(all: Awaited<ReturnType<typeof interrupted>>, as = all.next) {
  const { p, call, tip } = all
  const sent: Row[] = []
  const broken = { next: false }
  const run: RunTool = async (tool, input) => {
    const reply = async (): Promise<Row> => {
      if (tool === 'github.issues') {
        const tracking = { head: tip('feature'), ci: 'SUCCESS', coverage: 'Check details complete', checks: [] }
        return {
          issues: [
            { number: 17, kind: 'pull_request', url, title: 'Mine', state: 'OPEN', baseBranch: 'staging', tracking },
          ],
        }
      }
      if (tool === 'github.pr_inspect') return { baseRevision: tip('staging'), checks: [], text: '' }
      sent.push(input)
      if (broken.next) throw ((broken.next = false), new KitError('failed', 'GitHub did not answer.'))
      return await call(as, { action: tool === 'github.pr_update' ? 'update' : 'check', ...input })
    }
    const base = { id: randomUUID(), artifacts: [], provenance: [], next: null }
    try {
      return { ...base, outcome: 'ok', summary: '', data: await reply() }
    } catch (error) {
      if (!(error instanceof KitError)) throw error
      return { ...base, outcome: error.outcome, summary: error.message, data: null }
    }
  }
  const pr = async (input: Row, who = as) => {
    const { summary, data, outcome } = await runPrTool(p, who, { pr: url, ...input }, () => {}, run)
    return { summary, outcome, text: ((data as Row)?.text ?? '') as string }
  }
  return { pr, sent, broken }
}
const settleAll = {
  action: 'try',
  mergeTarget: true,
  takeTarget: ['.npmrc', 'a.mjs', ...many],
}

test('an earlier merge of which nothing holds is checked once, then the agent settles the conflicts itself', async (t) => {
  const all = await interrupted(t)
  const { p, next, move, show, tip } = all
  const newer = Object.fromEntries(many.map((path) => [path, "export const v = 'newer'\n"]))
  move('staging', { ...newer, 'a.mjs': lines('newer'), '.npmrc': 'color=never\n' })
  const { pr, sent } = toolFor(all)
  assert.match((await pr({ action: 'status' })).text, /left an unfinished merge/)
  const checked = await pr(settleAll)
  assert.match(checked.summary, /Nothing from your earlier merge was kept. 22 conflicts left/)
  assert.doesNotMatch((await pr({ action: 'status' })).text, /unfinished merge/)

  // The same job after a restart: another run, with only what the Pack has on disk.
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, next.session, next.task)
  const again = { ...next, run }
  assert.doesNotMatch((await pr({ action: 'status' }, again)).text, /unfinished merge/)
  const settled = await pr({ ...settleAll, tests: ['check.test.mjs'] }, again)
  assert.match(settled.summary, /^Tried 22 files taken from one side/)
  assert.deepEqual(
    sent.map((input) => !!input.reuseDraft),
    [true, false],
  )
  assert.match((await pr({ action: 'push', mergeTarget: true, title: 'Merge staging' }, again)).summary, /^Pushed/)
  assert.match(show(tip('feature'), 'a.mjs'), /newer/)

  // Another job later: what was published is not offered as unfinished.
  p.run("update tasks set state='completed' where id=?", next.task)
  const later = toolFor(all, all.job(all.ada))
  assert.doesNotMatch((await later.pr({ action: 'status' })).text, /unfinished merge/)
})

test('a check that failed keeps the earlier merge, and one that was kept can be replaced or dropped whole', async (t) => {
  const all = await interrupted(t)
  const { p, next, move, first } = all
  move('staging', { 'a.mjs': lines('newer') })
  const { pr, sent, broken } = toolFor(all)
  await pr({ action: 'status' })
  broken.next = true
  assert.equal((await pr({ action: 'try', mergeTarget: true })).outcome, 'failed')
  assert.match((await pr({ action: 'status' })).text, /left an unfinished merge/)
  assert.match((await pr({ action: 'try', mergeTarget: true })).summary, /^Kept 21 files .* 1 conflict left/)

  const changed = await pr(settleAll)
  assert.match(changed.summary, /^Tried 22 files taken from one side/)
  await pr({ action: 'try', mergeTarget: true, startOver: true })
  assert.equal(p.rows('select 1 from pr_job_drafts where task=?', next.task).length, 0)
  assert.equal(p.rows('select 1 from pr_job_drafts where task=?', first.task).length, 1)
  assert.match((await pr(settleAll)).summary, /^Tried 22 files/)
  assert.deepEqual(
    sent.filter((input) => input.action !== 'check').map((input) => !!input.reuseDraft),
    [true, true, true, false],
  )
})

test('a merge from this same job is checked once too when nothing of it holds', async (t) => {
  const all = await interrupted(t)
  const { p, first, next, move } = all
  p.run('update pr_job_drafts set task=? where task=?', next.task, first.task)
  const newer = Object.fromEntries(many.map((path) => [path, "export const v = 'newer'\n"]))
  move('staging', { ...newer, 'a.mjs': lines('newer'), '.npmrc': 'color=never\n' })
  const { pr } = toolFor(all)
  await pr({ action: 'status' })
  assert.match((await pr({ action: 'try', mergeTarget: true })).summary, /^Nothing .* 22 conflicts left/)
  assert.match((await pr({ ...settleAll, takeTarget: ['a.mjs'] })).summary, /^21 conflicts left/)
  assert.match((await pr({ ...settleAll, takeTarget: ['.npmrc', ...many] })).summary, /^Tried 22 files/)
})

test('commits GitHub no longer has end the check, while a failed fetch does not', async (t) => {
  const { p, first, next, move, call, commands } = await interrupted(t)
  const baseRevision = move('staging', { 'elsewhere.mjs': 'export const e = 1\n' })
  const merge = { action: 'check', baseRevision, reuseDraft: true, target: url, revision: all17(p, first) }
  const offline = async (file: string, args: string[], cwd: string) => {
    if (args.some((arg) => arg.endsWith('earlier-merge')) && args.includes('fetch'))
      throw Object.assign(Error('offline'), { stderr: 'fatal: unable to access: Could not resolve host' })
    return commands(file, args, cwd)
  }
  await assert.rejects(
    pullRequest(p, next, merge, AbortSignal.timeout(60_000), () => {}, offline),
    /resolve host/,
  )
  p.run('update pr_job_drafts set base_revision=? where task=?', 'e'.repeat(40), first.task)
  const gone = await call(next, merge)
  assert.equal(gone.unresolved?.length, 22)
  assert.match(line(gone.checks, 'Your earlier merge edits were not carried'), /no longer has the commits/)
})
const all17 = (p: Pack, { task }: { task: string }) =>
  p.one('select revision from pr_job_drafts where task=?', task).revision as string

test('a plain look at the conflicts picks up an earlier merge by itself, once', async (t) => {
  const { p, next, move, call } = await interrupted(t)
  const baseRevision = move('staging', { 'a.mjs': lines('newer') })
  const merge = { action: 'check', baseRevision }
  // Leaving it out on purpose, or reading one file, does not bring it back.
  assert.equal((await call(next, { ...merge, reuseDraft: false })).unresolved?.length, 22)
  assert.equal((await call(next, { ...merge, path: 'a.mjs' })).unresolved?.length, 22)
  const picked = await call(next, merge)
  assert.deepEqual(picked.unresolved, ['a.mjs'])
  assert.match(line(picked.checks, 'Carried over'), /f0\.mjs/)
  assert.match(line(picked.checks, 'What was carried over is saved'), /reuseDraft=true/)
  const rest = await call(next, { ...merge, reuseDraft: true, takeTarget: ['a.mjs'] })
  assert.equal(rest.unresolved, undefined)

  const [saved] = p.rows('select rowid id from pr_job_drafts where task=?', next.task)
  p.run('delete from pr_job_drafts where rowid=?', saved.id)
  assert.equal((await call(next, { ...merge, path: 'a.mjs' })).unresolved?.length, 22)
})

test('a plain look at the conflicts re-checks nothing twice when no part of the earlier merge holds', async (t) => {
  const { next, move, call } = await interrupted(t)
  const newer = Object.fromEntries(many.map((path) => [path, "export const v = 'newer'\n"]))
  const baseRevision = move('staging', { ...newer, 'a.mjs': lines('newer'), '.npmrc': 'color=never\n' })
  const merge = { action: 'check', baseRevision }
  const start = 'Your earlier merge was prepared'
  assert.ok(line((await call(next, merge)).checks, start))
  assert.equal(line((await call(next, merge)).checks, start), '')
  // Edits sent straight away count from the first call.
  assert.equal((await call(next, { ...merge, takeTarget: ['a.mjs', '.npmrc', ...many] })).unresolved, undefined)
})

test('a repair saves the target commit it really merged, and nothing before that', async (t) => {
  const { p, ada, job, call, head, target } = setup(t)
  const lead = job(ada)
  p.run(
    `insert into github_watches(id,thread,member,repository,number,url,resources,snapshot,status,checked,next_at)
    values('w',?,?,'fixture/project',1,?,'[]','{}','watching',0,0)`,
    ada.thread,
    ada.id,
    url,
  )
  p.run("insert into watch_care(watch,task) values('w',?)", lead.task)
  p.run("insert into watch_care_jobs values(?,'w','')", lead.task)
  p.run(
    "insert into watch_repair_rounds(task,head,strategy,target,given) values(?,?,'repair','old',?)",
    lead.task,
    head,
    JSON.stringify({ threads: 0, items: [] }),
  )
  const repair = { ...lead, care: { task: lead.task, watch: 'w', url } }
  const saved = () => JSON.parse(p.one('select given from watch_repair_rounds').given).shown
  await assert.rejects(call(repair, { action: 'check', baseRevision: 'f'.repeat(40) }), /target branch changed/)
  assert.equal(saved(), undefined)
  await call(repair, { action: 'check', baseRevision: target })
  const [merge] = saved()
  assert.deepEqual([merge.kind, merge.run, merge.target, merge.items], ['merge', lead.run, target, ['conflict']])
})
