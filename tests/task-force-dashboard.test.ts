import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createGroupThread, setGroupArchived } from '../runtime/group-room.ts'
import { Pack } from '../runtime/store.ts'
import { dashboardTaskForce } from '../runtime/task-force.ts'

test('dashboardTaskForce summarizes the Task Force routine, PR funnel, and human queue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-task-force-'))
  const pack = new Pack(dir, randomUUID(), 'Acme Shops')
  try {
    const binding = { provider: 'ollama' as const, model: 'fixture' }
    const thread = pack.agent('Robin', 'Host', 'R', binding)
    const patchThread = pack.agent('Patch', 'Fixes', 'P', binding)
    const memberId = String(pack.one('select owner from threads where id=?', thread).owner)
    const patchId = String(pack.one('select owner from threads where id=?', patchThread).owner)
    const root = randomUUID()
    pack.run('insert into roots(id,objective) values(?,?)', root, 'Task Force')
    const req = pack.task(root, memberId, thread, 'Task Force', 'completed')
    const now = Date.now()
    const routineId = randomUUID()
    pack.run(
      `insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,occurrences,first_at,next_at,stopped)
       values(?,?,?,?,?,?,?,?,?,0)`,
      routineId,
      memberId,
      thread,
      req,
      'Acme Shops Task Force Lap (every 2 hours).',
      120,
      null,
      now - 60_000,
      now + 3_600_000,
    )
    pack.run(`insert into chat_routine_ticks(routine,slot,task) values(?,?,?)`, routineId, 1, req)

    const insertWatch = (id: string, who: string, num: number, snap: Record<string, unknown>) =>
      pack.run(
        `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
         values(?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        who,
        thread,
        'acme/shops',
        num,
        `https://github.com/acme/shops/pull/${num}`,
        '[]',
        JSON.stringify({ kind: 'pull_request', state: 'OPEN', ...snap }),
        'watching',
        now,
        now + 60_000,
      )

    // The watcher stores review, ci, draft and threads in the snapshot.
    const green = { baseBranch: 'main', mergeable: 'MERGEABLE', ci: 'SUCCESS', threads: 0, review: 'APPROVED' }
    insertWatch('w1', memberId, 41, green)
    insertWatch('w2', patchId, 42, { ...green, review: 'REVIEW_REQUIRED' })
    insertWatch('w3', patchId, 43, { ...green, draft: true, review: 'REVIEW_REQUIRED' })
    insertWatch('w4', memberId, 44, { ...green, mergeable: 'CONFLICTING', review: 'CHANGES_REQUESTED' })
    insertWatch('w5', memberId, 45, { ...green, review: 'CHANGES_REQUESTED' })
    insertWatch('w6', memberId, 46, { ...green, ci: 'PENDING' })
    insertWatch('w7', memberId, 47, { ...green, ci: 'FAILURE', review: 'REVIEW_REQUIRED' })
    insertWatch('w8', memberId, 48, { ...green, threads: 1 })
    insertWatch('w9', memberId, 49, { baseBranch: 'main', mergeStateStatus: 'BLOCKED' })

    const snap = dashboardTaskForce(pack)
    assert.ok(snap.routine)
    assert.equal(snap.routine.memberName, 'Robin')
    assert.equal(snap.routine.everyMinutes, 120)
    assert.equal(snap.routine.paused, false)
    assert.equal(snap.routine.runs, 1)

    assert.equal(snap.funnel.total, 9)
    assert.equal(snap.funnel.ready, 2)
    assert.equal(snap.funnel.moving, 3)
    assert.equal(snap.funnel.blocked, 4)
    assert.deepEqual(snap.funnel.buckets, {
      ready: 2,
      ci: 2,
      threads: 1,
      changes: 1,
      failed: 1,
      conflict: 1,
      draft: 1,
    })
    assert.deepEqual(
      snap.funnel.lanes.map((lane) => lane.number),
      [42, 41, 49, 46, 48, 45, 47, 44, 43],
      'lanes are sorted closest-to-merge first',
    )
    assert.equal(snap.funnel.lanes.find((lane) => lane.number === 48)?.detail, '1 thread')
    assert.deepEqual(snap.queue.map((item) => item.label).sort(), ['Approve #42', 'Review #45'])
    assert.ok(snap.queue.every((item) => item.actionLabel === 'Open PR'))
    assert.equal(snap.funnel.lanes.find((lane) => lane.number === 41)?.state, 'ready')
    assert.equal(snap.funnel.lanes.find((lane) => lane.number === 49)?.state, 'moving')

    // v2 scorecard, squad, and lap timeline
    assert.equal(snap.scorecard.merged7d, 0)
    assert.equal(snap.scorecard.activeWolves, 2)
    assert.equal(snap.scorecard.playbooks, 0)
    assert.equal(snap.squad.length, 2)
    assert.equal(snap.squad.find((member) => member.id === memberId)?.openPrs, 7)
    assert.equal(snap.laps.length, 1)
    assert.equal(snap.laps[0]?.slot, 1)
    assert.equal(snap.laps[0]?.state, 'completed')

    // A newer poll for this generation takes priority over the stored baseline.
    const live = JSON.stringify({ ...green, kind: 'pull_request', state: 'OPEN', review: 'CHANGES_REQUESTED' })
    pack.run("insert into watch_care(watch) values('w1')")
    pack.run("insert into watch_live select id,generation,?,? from github_watches where id='w1'", now + 1, live)
    const lane = () => dashboardTaskForce(pack).funnel.lanes.find((row) => row.number === 41)
    assert.equal(lane()?.detail, 'Changes requested')
    pack.run(
      "update watch_live set snapshot=? where watch='w1'",
      JSON.stringify({ kind: 'pull_request', state: 'CLOSED' }),
    )
    const closed = dashboardTaskForce(pack)
    assert.equal(closed.funnel.total, 8)
    assert.equal(
      closed.squad.find((member) => member.id === memberId)?.openPrs,
      6,
      'squad and lanes use the same live poll',
    )
    pack.run("update watch_live set generation=generation+1 where watch='w1'")
    assert.equal(lane()?.state, 'ready')

    const policy = { head: 'head', base: 'main', complete: true, checks: [{ name: 'test', state: 'PENDING' }] }
    const observation = { ...green, kind: 'pull_request', state: 'OPEN', head: 'head', requiredChecks: policy }
    pack.run("update github_watches set snapshot=? where id='w1'", JSON.stringify(observation))
    assert.equal(lane()?.state, 'moving')
    pack.run("update github_watches set snapshot=? where id='w1'", JSON.stringify({ ...observation, head: 'new' }))
    assert.equal(lane()?.state, 'ready')

    const workflow = { path: 'required.yml', state: 'PENDING' }
    const waiting = { ...observation, requiredChecks: { ...policy, checks: [], workflows: [workflow] } }
    pack.run("update github_watches set snapshot=? where id='w1'", JSON.stringify(waiting))
    const poll = {
      ...green,
      kind: 'pull_request',
      state: 'OPEN',
      head: 'head',
      coverage: 'Check details complete',
      checks: [],
    }
    pack.run("update watch_live set generation=generation-1,snapshot=? where watch='w1'", JSON.stringify(poll))
    assert.equal(lane()?.state, 'moving', 'a newer check poll does not erase a required workflow')
    pack.run("update watch_live set snapshot=? where watch='w1'", JSON.stringify({ ...poll, head: 'next' }))
    assert.equal(lane()?.state, 'ready', 'the old workflow cannot block a different head')

    // Complete required checks ignore non-required failures (e.g., License compliance check) and name real ones.
    insertWatch('w10', patchId, 50, {
      baseBranch: 'staging',
      head: 'h50',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'UNSTABLE',
      ci: 'FAILURE',
      failed: ['License compliance check'],
      threads: 0,
      review: '',
      requiredChecks: {
        head: 'h50',
        base: 'staging',
        complete: true,
        checks: [{ name: 'Lint / Build / Test', state: 'SUCCESS' }],
      },
    })
    insertWatch('w11', patchId, 51, {
      baseBranch: 'staging',
      head: 'h51',
      mergeable: 'MERGEABLE',
      ci: 'FAILURE',
      threads: 0,
      requiredChecks: {
        head: 'h51',
        base: 'staging',
        complete: true,
        checks: [{ name: 'Agent app contract', state: 'FAILURE' }],
      },
    })
    insertWatch('w12', patchId, 52, { ...green, review: 'REVIEW_REQUIRED', threads: null })
    insertWatch('w13', patchId, 53, {
      ...green,
      ci: 'FAILURE',
      requiredChecks: { complete: true, base: 'main', checks: [] },
    })
    const v3 = dashboardTaskForce(pack)
    assert.equal(v3.funnel.lanes.length, v3.funnel.total, 'all open PRs are returned without a 10-PR cap')
    assert.equal(v3.funnel.lanes.find((row) => row.number === 50)?.state, 'ready')
    assert.equal(v3.funnel.lanes.find((row) => row.number === 51)?.detail, 'Agent app contract')
    assert.equal(
      v3.funnel.lanes.find((row) => row.number === 52)?.state,
      'moving',
      'unknown threads do not clear a PR for approval',
    )
    assert.ok(!v3.queue.some((item) => item.label === 'Approve #52'))
    assert.equal(
      v3.funnel.lanes.find((row) => row.number === 53)?.bucket,
      'failed',
      'a policy without a head cannot erase a failed check',
    )

    // Live task_public_updates populate per-PR lastActivity and recent PR movement feed.
    const liveTask = pack.task(root, patchId, patchThread, 'Fix #51', 'running')
    pack.run(
      `insert into task_public_updates(task,at,text) values(?,?,?)`,
      liveTask,
      now + 1000,
      'Patch reproduced the Agent app contract failure on #51 and is rerunning the gate.',
    )
    pack.run(
      `insert into task_public_updates(task,at,text) values(?,?,?)`,
      req,
      now + 500,
      'Unrelated update mentioning #99999 should not attach to any lane.',
    )
    const v4 = dashboardTaskForce(pack)
    assert.equal(v4.funnel.active, 1)
    assert.equal(v4.activity.length, 1)
    assert.equal(v4.activity[0]?.prNumber, 51)
    assert.equal(v4.activity[0]?.wolf, 'Patch')
    assert.equal(v4.funnel.lanes.find((row) => row.number === 51)?.lastActivity?.active, true)
    assert.equal(v4.funnel.lanes.find((row) => row.number === 50)?.lastActivity, null)
    assert.equal(v4.funnel.lanes[0]?.number, 51, 'active PRs float to the top of the funnel')

    // PR numbers are unique only within a repository.
    const other = randomUUID()
    insertWatch(other, patchId, 9051, { title: 'The other repository' })
    pack.run(
      "update github_watches set repository='acme/tools',number=51,url='https://github.com/acme/tools/pull/51' where id=?",
      other,
    )
    assert.equal(dashboardTaskForce(pack).activity.length, 0)
    pack.run(
      'insert into task_public_updates(task,at,text) values(?,?,?)',
      liveTask,
      now + 2000,
      'Working on ACME/tools#51 and acme/shops#51',
    )
    pack.run(
      'insert into task_public_updates(task,at,text) values(?,?,?)',
      liveTask,
      now + 3000,
      'Retesting https://github.com/acme/tools/pull/51',
    )
    pack.run(
      'insert into task_public_updates(task,at,text) values(?,?,?)',
      liveTask,
      now + 4000,
      'Different project entirely/elsewhere#50',
    )
    const multi = dashboardTaskForce(pack)
    assert.deepEqual(
      multi.activity.map((item) => item.prUrl),
      [
        'https://github.com/acme/tools/pull/51',
        'https://github.com/acme/tools/pull/51',
        'https://github.com/acme/shops/pull/51',
      ],
    )
    assert.equal(new Set(multi.activity.map((item) => item.id)).size, 3)
    assert.equal(multi.funnel.active, 2)
    assert.match(multi.funnel.lanes.find((lane) => lane.id === other)!.lastActivity!.text, /^Retesting/)
    const group = createGroupThread(pack, [memberId, patchId], 'PR discussion')
    const groupTask = pack.task(root, patchId, group, 'Follow up', 'completed')
    pack.run('insert into task_public_updates(task,at,text) values(?,?,?)', groupTask, now + 5000, 'Discussed PR #50')
    assert.equal(dashboardTaskForce(pack).activity.length, 4)
    setGroupArchived(pack, group, true)
    assert.deepEqual(dashboardTaskForce(pack).activity, multi.activity)
    setGroupArchived(pack, group, false)
    assert.equal(dashboardTaskForce(pack).activity.length, 4)

    // Only the matching lap can report assignments. Generic issue counts and other tasks are unrelated.
    const update = (task: string, text: string) =>
      pack.run('insert into task_public_updates(task,at,text) values(?,?,?)', task, now + 6000, text)
    update(req, 'The backlog has 96 open GitHub issues.')
    update(req, 'Could not verify 28 open DEMO issues assigned to Blake.')
    update(liveTask, 'Verified 41 unique open DEMO issues assigned to someone else.')
    assert.equal(dashboardTaskForce(pack).scorecard.linear, null)
    // Linear scorecard falls back to the assigned count, then prefers task-force-linear.json.
    pack.run(
      `insert into task_public_updates(task,at,text) values(?,?,?)`,
      req,
      now + 2000,
      'Verified 12 unique open DEMO issues assigned to Blake.',
    )
    assert.equal(dashboardTaskForce(pack).scorecard.linear?.assignedOpen, 12)
    assert.equal(dashboardTaskForce(pack).scorecard.linear?.closed7d, 0)
    assert.equal(dashboardTaskForce(pack).scorecard.linear?.reportedProject, 'DEMO')
    pack.run("update tasks set state='running' where id=?", req)
    assert.equal(dashboardTaskForce(pack).scorecard.linear, null)
    pack.run("update tasks set state='completed' where id=?", req)
    writeFileSync(join(pack.dir, 'task-force-linear.json'), JSON.stringify({ assignedOpen: 9, updatedAt: now }))
    assert.equal(dashboardTaskForce(pack).scorecard.linear?.assignedOpen, 12)
    writeFileSync(
      join(pack.dir, 'task-force-linear.json'),
      JSON.stringify({
        assignedOpen: 11,
        closed7d: 4,
        recentClosed: ['DEMO-939', 'DEMO-904', 'DEMO-929', 'DEMO-905'],
        updatedAt: now + 3000,
      }),
    )
    const v5 = dashboardTaskForce(pack)
    assert.equal(v5.scorecard.linear?.assignedOpen, 11)
    assert.equal(v5.scorecard.linear?.closed7d, 4)
    assert.deepEqual(v5.scorecard.linear?.recentClosed, ['DEMO-939', 'DEMO-904', 'DEMO-929', 'DEMO-905'])

    // PR comments scorecard aggregates totalComments and openThreads across open PRs.
    pack.run(
      "update github_watches set snapshot=? where id='w8'",
      JSON.stringify({ ...green, kind: 'pull_request', state: 'OPEN', threads: 2, totalComments: 15 }),
    )
    const v6 = dashboardTaskForce(pack)
    assert.equal(v6.scorecard.comments.total, 15)
    assert.equal(v6.scorecard.comments.openThreads, 2)
    assert.equal(v6.scorecard.comments.commentSources, 1)
    assert.ok(v6.scorecard.comments.threadSources < v6.funnel.total)
    assert.equal('resolved' in v6.scorecard.comments, false)
    // An issue comment is not a review thread. Zero, missing and partial counts differ.
    pack.run('delete from watch_live')
    pack.run("update github_watches set status='stopped' where id!='w8'")
    const setCounts = (counts: Record<string, unknown>) => {
      pack.run(
        "update github_watches set snapshot=? where id='w8'",
        JSON.stringify({ kind: 'pull_request', state: 'OPEN', ...counts }),
      )
      return dashboardTaskForce(pack).scorecard.comments
    }
    assert.deepEqual(setCounts({ totalComments: 15, threads: 2 }), {
      total: 15,
      openThreads: 2,
      commentSources: 1,
      threadSources: 1,
    })
    assert.deepEqual(setCounts({ totalComments: 0, threads: 0 }), {
      total: 0,
      openThreads: 0,
      commentSources: 1,
      threadSources: 1,
    })
    assert.deepEqual(setCounts({ comments: ['partial'], threads: null }), {
      total: 0,
      openThreads: 0,
      commentSources: 0,
      threadSources: 0,
    })
  } finally {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Task Force never offers controls for an unrelated or ambiguous schedule', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-task-force-'))
  const pack = new Pack(dir, randomUUID(), 'Acme')
  try {
    const thread = pack.agent('Robin', 'Host', 'R', { provider: 'ollama', model: 'fixture' })
    const { owner } = pack.one('select owner from threads where id=?', thread)
    const schedule = (instruction: string) => {
      const root = randomUUID()
      const id = randomUUID()
      pack.run('insert into roots(id,objective) values(?,?)', root, instruction)
      const task = pack.task(root, owner, thread, instruction, 'completed')
      pack.run(
        `insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at,next_at,stopped)
         values(?,?,?,?,?,120,?,?,0)`,
        id,
        owner,
        thread,
        task,
        instruction,
        Date.now(),
        Date.now() + 60000,
      )
      return id
    }
    schedule('Weekly expenses')
    assert.equal(dashboardTaskForce(pack).routine, null)
    schedule('Summarize weekly expenses for the Task Force')
    assert.equal(dashboardTaskForce(pack).routine, null, 'a passing mention is not a Task Force schedule')
    schedule('Summarize weekly expenses for the Task Force Lap')
    assert.equal(dashboardTaskForce(pack).routine, null, 'only a Pack name can precede the heading')
    const id = schedule('Task Force lap')
    assert.equal(dashboardTaskForce(pack).routine?.id, id)
    pack.run('insert into chat_routine_controls(routine,revision,paused_next) values(?,1,?)', id, Date.now() + 60000)
    pack.run('update chat_routines set next_at=null where id=?', id)
    assert.equal(dashboardTaskForce(pack).routine?.paused, true)
    const other = schedule('Acme Task Force lap')
    assert.equal(dashboardTaskForce(pack).routine, null)
    pack.run('update chat_routines set stopped=1 where id=?', other)
    assert.equal(dashboardTaskForce(pack).routine?.id, id)
    pack.run("update pack set name='Task Force'")
    assert.equal(
      dashboardTaskForce(pack).routine?.id,
      id,
      'a bare heading works even when it starts with the Pack name',
    )
  } finally {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
