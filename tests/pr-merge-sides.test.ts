import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { answersPrompt } from '../runtime/turn/side-answers.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { leftDrafts } from '../runtime/toolkit/pr-drafts.ts'
import { asInput, settledRows } from '../runtime/toolkit/pr-merge-sides.ts'
import { pullRequest } from '../runtime/toolkit/pull-request.ts'
import { many, mergeRemote, url } from './fixtures/merge-remote.ts'

function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-sides-')))
  const { repo, remote, git, commands, head, target, tip } = mergeRemote(dir)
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
  return { p, ada, ben, cid, job, call, handedBack, head, target, tip, show, changes, git, remote }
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
