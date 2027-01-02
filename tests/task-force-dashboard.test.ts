import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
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

    insertWatch('w1', memberId, 41, {
      title: 'Add pickup times',
      baseBranch: 'staging',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'UNSTABLE',
    })
    insertWatch('w2', patchId, 42, {
      title: 'Fix the shop fixture',
      baseBranch: 'main',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BLOCKED',
    })
    insertWatch('w3', patchId, 43, {
      title: 'Paginate orders',
      baseBranch: 'staging',
      isDraft: true,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BLOCKED',
    })
    insertWatch('w4', memberId, 44, {
      title: 'Release checkout updates',
      baseBranch: 'main',
      mergeable: 'CONFLICTING',
      mergeStateStatus: 'DIRTY',
      reviewDecision: 'CHANGES_REQUESTED',
    })

    const snap = dashboardTaskForce(pack)
    assert.ok(snap.routine)
    assert.equal(snap.routine.memberName, 'Robin')
    assert.equal(snap.routine.everyMinutes, 120)
    assert.equal(snap.routine.paused, false)
    assert.equal(snap.routine.runs, 1)

    assert.equal(snap.funnel.total, 4)
    assert.equal(snap.funnel.ready, 2) // #41 UNSTABLE + #42 main BLOCKED (needs approval)
    assert.equal(snap.funnel.moving, 1) // #43 draft
    assert.equal(snap.funnel.blocked, 1) // #44 conflict

    // Only #42 (approval on main) enters Your queue; drafts/conflicts stay out.
    assert.equal(snap.queue.length, 1)
    assert.equal(snap.queue[0]?.label, 'Approve #42')
    assert.equal(snap.queue[0]?.actionLabel, 'Open PR')
  } finally {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
