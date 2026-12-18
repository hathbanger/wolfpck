import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { controlOwnerRoutine, createOwnerRoutine } from '../runtime/owner-routines.ts'
import { routineOutcomes } from '../runtime/command-center.ts'
import {
  chatRoutineList,
  dispatchChatRoutine,
  stopChatRoutine,
} from '../runtime/chat-routines.ts'
import {
  agentPrincipal,
  invoke,
  toolkitCommand,
} from '../runtime/toolkit/host.ts'
import { routineAllowsIssueWork } from '../runtime/goal-consultation.ts'
import { piToolkit, accountToolkit } from '../runtime/toolkit/adapters.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

test('chat schedules use the shared bridges, run each slot once, survive restart and honor stop and access', async () => {
  const base = mkdtempSync(join(tmpdir(), 'wp-chat-schedules-')),
    id = randomUUID()
  let p = new Pack(base, id, 'Chat schedules')
  try {
    const binding = { provider: 'ollama', model: 'test' } as const
    const thread = p.agent('Patch', 'Engineer', 'P', binding),
      other = p.agent('Triage', 'Triage', 'T', binding)
    const controller = new AbortController()
    const segment = (task: Row) => {
      const seg = randomUUID()
      p.run(
        'insert into segments values(?,?,?,?,null,null,null,?)',
        seg,
        task.thread,
        task.id,
        JSON.stringify(binding),
        '{}',
      )
      return agentPrincipal(p, task, seg)
    }
    const ask = async (thread: string, input: string, action: Row) => {
      p.message(thread, input)
      const task = p.claim()!,
        c = segment(task)
      assert(
        piToolkit(p, c, controller.signal).some(
          (t) => t.name === 'pack_routine_chat' || t.name === 'pack_tools_call',
        ),
      )
      assert(
        accountToolkit(p, c, controller.signal).tools.some(
          (t) => t.id === 'routine.chat',
        ),
      )
      const result = await invoke(p, c, 'routine.chat', action)
      if (result.outcome === 'ok' && action.action === 'start') {
        const again = await invoke(p, c, 'routine.chat', {
          ...action,
          instruction: action.instruction + ' please.',
        })
        assert.equal(
          (again.data as Row).routines[0].id,
          (result.data as Row).routines[0].id,
        )
      }
      p.finish(task, 'completed')
      return result
    }
    const delivery = 'Send me a different joke'
    const request =
      'Check my PR once. ' + delivery + ' every five minutes for the next hour.'
    const scheduled = await ask(thread, request, {
      action: 'start',
      instruction: delivery,
      everyMinutes: 5,
      occurrences: 12,
    })
    assert.equal(scheduled.outcome, 'ok', scheduled.summary)
    const r = (scheduled.data as Row).routines[0],
      first = r.nextAt,
      width = r.everyMinutes * 60_000
    assert.equal(r.occurrences, 12)
    assert.equal(
      ((await ask(other, 'List my routines', { action: 'list' })).data as Row)
        .routines.length,
      0,
    )
    assert.equal(
      (await ask(other, 'Stop that routine', { action: 'stop', id: r.id }))
        .outcome,
      'failed',
    )
    assert.equal(chatRoutineList(p, thread).length, 1)
    p.db.close()
    p = new Pack(base, id)
    assert.equal(dispatchChatRoutine(p, first - 1), undefined)
    for (let n = 1; n <= 12; n++) {
      const due = first + (n - 1) * width
      assert(dispatchChatRoutine(p, due))
      assert.equal(dispatchChatRoutine(p, due), undefined)
      const task = p.claim()!
      assert.equal(task.thread, thread)
      assert.equal(task.input, delivery)
      assert(
        !accountToolkit(p, segment(task), controller.signal).tools.some(
          (t) => t.id === 'routine.chat',
        ),
      )
      p.finish(task, 'completed')
    }
    assert.equal(dispatchChatRoutine(p, first + 12 * width), undefined)
    assert.equal(chatRoutineList(p, thread)[0].status, 'ended')
    const paused = (
      await ask(thread, 'Every minute for three minutes send a tip', {
        action: 'start',
        instruction: 'send a tip',
        everyMinutes: 1,
        occurrences: 3,
      })
    ).data as Row
    assert.equal(
      dispatchChatRoutine(p, paused.routines[0].nextAt + 6 * 60_000),
      undefined,
    )
    const stopMe = (
      await ask(thread, 'Send me a tip every minute', {
        action: 'start',
        instruction: 'Send me a tip',
        everyMinutes: 1,
      })
    ).data as Row
    const stopped = await ask(thread, 'Stop my tip routine', {
      action: 'stop',
      id: stopMe.routines[0].id,
    })
    assert.equal((stopped.data as Row).routines[0].status, 'stopped')
    const live = (
      await ask(thread, 'Every minute send a tip until stopped', {
        action: 'start',
        instruction: 'send a tip',
        everyMinutes: 1,
      })
    ).data as Row
    const current = live.routines[0]
    const pending = dispatchChatRoutine(p, current.nextAt + 4 * 60_000)!
    assert.equal(
      p.one('select slot from chat_routine_ticks where task=?', pending).slot,
      5,
    )
    stopChatRoutine(p, current.id)
    assert.equal(
      p.one('select state from tasks where id=?', pending).state,
      'cancelled',
    )
    assert.equal(chatRoutineList(p, thread, current.id)[0].status, 'stopped')
    const again = (
      await ask(thread, request, {
        action: 'start',
        instruction: delivery,
        everyMinutes: 5,
        occurrences: 12,
      })
    ).data as Row
    await toolkitCommand(p, 'toolkitAccess', {
      resource: 'routine.chat',
      member: again.routines[0].member,
      enabled: false,
    })
    assert.equal(
      chatRoutineList(p, thread, again.routines[0].id)[0].status,
      'stopped',
    )
  } finally {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  }
})

test('an issue lookup on an observation-only schedule cannot start implementation work', () => {
  const fix = 'Advance one unowned issue toward a tested PR.'
  for (const original of ['Every five minutes report on open issues.', 'Read-only. List issues to fix.',
    'Keep this checkout read-only. Find an issue to fix.', 'Just monitor which fixes ship.',
    "Check what needs a PR, but don't delegate."]) {
    assert.equal(routineAllowsIssueWork({original,instruction:fix},'Dispatch'),false,original)
    assert.equal(routineAllowsIssueWork({original:fix,instruction:original},'Dispatch'),false,original)
  }
})

test('editing a paused finite routine keeps its owner, consumed ordinal, history and pending run', t => {
  const base = mkdtempSync(join(tmpdir(), 'wp-edit-chat-routine-'))
  const id = randomUUID()
  let pack = new Pack(base, id, 'Finite schedule')
  t.after(() => { pack.db.close(); rmSync(base, {recursive:true, force:true}) })
  const thread = pack.agent('Anvil', 'Read a synthetic worksheet', 'A', {provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const hour = 3_600_000, now = 1_800_000_000_000, firstAt = now + hour
  const input = {member,instruction:'Summarize the synthetic worksheet.',firstAt,everyMinutes:60,occurrences:5}
  const routine = createOwnerRoutine(pack,input,now)
  const thirdTime = firstAt + 2 * hour
  const result = dispatchChatRoutine(pack,thirdTime)
  assert.ok(result)
  const task = pack.one('select * from tasks where id=?',result)
  assert.equal(pack.one('select slot from chat_routine_ticks where task=?',result).slot,3)
  pack.run("update tasks set state='waiting_for_input' where id=?",result)
  assert.equal(controlOwnerRoutine(pack,routine.id,{action:'pause',revision:0},thirdTime+1).status,'paused')
  assert.equal(pack.one('select state from tasks where id=?',result).state,'waiting_for_input')
  assert.equal(dispatchChatRoutine(pack,thirdTime + 24*hour),undefined)

  pack.db.close()
  pack = new Pack(base,id,'Finite schedule')
  const nextAt = thirdTime + 48*hour
  const edited = controlOwnerRoutine(pack,routine.id,{action:'edit',revision:1,everyMinutes:90,nextAt},thirdTime + 24*hour)
  assert.equal(edited.id,routine.id)
  assert.equal(edited.status,'paused')
  assert.equal(edited.nextAt,null)
  assert.equal(edited.pausedNextAt,nextAt)
  assert.equal(edited.everyMinutes,90)
  assert.deepEqual({...pack.one('select every_minutes,first_at from chat_routines where id=?',routine.id)},
    {every_minutes:60,first_at:firstAt}, 'Edits do not change the original creation key or cadence receipt')
  assert.throws(() => controlOwnerRoutine(pack,routine.id,{action:'resume',revision:1},nextAt-hour),/schedule changed/)
  assert.equal(pack.memberArchiveImpact(member).chatRoutines,1)
  assert.equal(createOwnerRoutine(pack,input,now).id,routine.id,'The original creation request stays idempotent')
  pack.run("update tasks set state='completed' where id=?",result)
  assert.equal(routineOutcomes([pack])[0].at,thirdTime)

  const resumed = controlOwnerRoutine(pack,routine.id,{action:'resume',revision:2},nextAt-hour)
  assert.equal(resumed.nextAt,nextAt)
  assert.equal(resumed.thread,thread)
  assert.equal(dispatchChatRoutine(pack,nextAt-1),undefined)
  const fourth = dispatchChatRoutine(pack,nextAt)
  assert.ok(fourth)
  assert.equal(pack.one('select slot from chat_routine_ticks where task=?',fourth).slot,4)
  assert.equal(pack.one('select scheduled_at from chat_routine_tick_schedule where task=?',fourth).scheduled_at,nextAt)
  assert.equal(pack.one('select context_root from roots where id=(select root from tasks where id=?)',fourth).context_root,
    pack.one('select root from tasks where id=(select request_task from chat_routines where id=?)',routine.id).root)
  assert.equal(pack.one('select thread from tasks where id=?',task.id).thread,thread)
  pack.run("update tasks set state='completed' where id=?",fourth)
  const fifth = dispatchChatRoutine(pack,nextAt + 90*60_000)
  assert.ok(fifth)
  assert.equal(pack.one('select slot from chat_routine_ticks where task=?',fifth).slot,5)
  assert.equal(chatRoutineList(pack,thread,routine.id)[0].status,'finishing')
  assert.equal(dispatchChatRoutine(pack,nextAt + 100*hour),undefined)
  assert.throws(() => controlOwnerRoutine(pack,routine.id,{action:'pause',revision:3},nextAt+100*hour),/no editable schedule/)
})

test('paused one-time routines require a future time and cannot bypass a Pack pause or tool denial', t => {
  const base = mkdtempSync(join(tmpdir(), 'wp-pause-chat-routine-'))
  const pack = new Pack(base,randomUUID(),'One-time schedule')
  t.after(() => { pack.db.close(); rmSync(base, {recursive:true, force:true}) })
  const thread = pack.agent('Anvil','Read a synthetic receipt','A',{provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const now = 1_800_000_000_000, firstAt = now + 60_000
  const routine = createOwnerRoutine(pack,{member,instruction:'Check the synthetic receipt once.',firstAt,everyMinutes:60,occurrences:1},now)
  controlOwnerRoutine(pack,routine.id,{action:'pause',revision:0},now)
  assert.throws(() => controlOwnerRoutine(pack,routine.id,{action:'resume',revision:1},firstAt+1),/Edit its time/)
  const nextAt = firstAt + 3_600_000
  pack.run('update pack set paused=1')
  controlOwnerRoutine(pack,routine.id,{action:'edit',revision:1,nextAt},firstAt+1)
  pack.run("insert into kit_denials values(?,'routine.chat')",member)
  assert.throws(() => controlOwnerRoutine(pack,routine.id,{action:'resume',revision:2},firstAt+1),/turned off/)
  pack.run("delete from kit_denials where member=? and resource='routine.chat'",member)
  assert.equal(controlOwnerRoutine(pack,routine.id,{action:'resume',revision:2},firstAt+1).nextAt,nextAt)
  assert.equal(dispatchChatRoutine(pack,nextAt),undefined)
  controlOwnerRoutine(pack,routine.id,{action:'pause',revision:3},firstAt+1)
  stopChatRoutine(pack,routine.id)
  assert.equal(chatRoutineList(pack,thread,routine.id)[0].status,'stopped')
  assert.throws(() => controlOwnerRoutine(pack,routine.id,{action:'resume',revision:4},firstAt+1),/no editable schedule/)
  assert.equal(pack.one('select count(*) n from chat_routine_ticks').n,0)
})
