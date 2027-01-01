import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { connectedRoutineIntent } from './connected-message.ts'
import { chatRoutineList } from './chat-routines.ts'
import { occurrence } from './routines.ts'
import { registeredModelEvaluator } from './workshop/model-evaluations.ts'
import type { addressDen } from './dens.ts'
import type { Pack } from './store.ts'
export { codeGardenInstruction } from './routine-kinds.ts'

const input = z.object({
  member: z.uuid(),
  instruction: z.string().trim().min(1).max(2000),
  everyMinutes: z.number().int().min(5).max(40320),
  firstAt: z.number().int().positive(),
  occurrences: z.number().int().min(1).max(1000).nullable().default(null),
})

const cadence = (minutes: number) =>
  minutes % 10080 === 0 ? (minutes === 10080 ? 'Every week' : `Every ${minutes / 10080} weeks`)
  : minutes % 1440 === 0 ? (minutes === 1440 ? 'Every day' : `Every ${minutes / 1440} days`)
  : minutes % 60 === 0 ? (minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`)
  : `Every ${minutes} minutes`

export function createOwnerRoutine(p: Pack, raw: unknown, now = Date.now(), modelEvaluation = false, signedOwner = false) {
  return p.tx(()=>insertRoutine(p,input.parse(raw),now,modelEvaluation,false,signedOwner))
}

// One explicit schedule applies atomically to the current roster. A retry reuses
// the same personal routines, which retain normal stop, pause and access checks.
export function createDenRoutines(p: Pack, den: ReturnType<typeof addressDen>, raw: unknown, now = Date.now()) {
  const request = input.omit({member:true}).strict().parse(raw)
  const {instruction,everyMinutes,firstAt,occurrences} = request
  const key = 'den-routine:'+createHash('sha256').update(JSON.stringify([den.id,instruction,everyMinutes,firstAt])).digest('hex')
  return p.tx(()=>{
    const prior = p.rows('select result from commands where id=?',key)[0]
    if (prior) {
      const saved = JSON.parse(prior.result)
      if (saved.occurrences!==occurrences) throw Error('Choose a new first run to change the occurrence count.')
      return (saved.ids as string[]).map(id=>{
        const routine = chatRoutineList(p,undefined,id)[0]
        if (routine?.den!==den.id) throw Error('This Den schedule is no longer available.')
        return {...routine,id,den:den.id}
      })
    }
    const routines = den.wolves.map(wolf=>{
      const personal = `${den.name} · ${wolf.name}\n${instruction}`
      const routine = insertRoutine(p,input.parse({...request,member:wolf.id,instruction:personal}),now,false,true)
      p.run('insert into den_routines(routine,den) values(?,?)',routine.id,den.id)
      return {...routine,id:String(routine.id),den:den.id}
    })
    p.run('insert into commands values(?,?)',key,JSON.stringify({occurrences,ids:routines.map(r=>r.id)}))
    return routines
  })
}

function insertRoutine(p: Pack, a: z.infer<typeof input>, now: number, modelEvaluation: boolean, forDen = false, signedOwner = false) {
  if (a.firstAt < now - 60_000) throw Error('Choose a first run in the future.')
  if (p.rows("select 1 from kit_disabled where tool='routine.chat' union all select 1 from kit_denials where member=? and resource='routine.chat'", a.member).length)
    throw Error('Scheduled replies are turned off for this agent. Allow routine.chat in the Toolkit first.')
  const thread = p.rows(
    `select h.id from app_threads h join active_agents m on m.id=h.owner where h.owner=? and h.peer is null
    and not exists(select 1 from groups g where g.id=h.id) limit 1`,
    a.member,
  )[0]
  if (!thread) throw Error('Choose a current Pack agent with a personal chat.')
  if (modelEvaluation) {
    const evaluator=registeredModelEvaluator(p)
    if (evaluator?.member!==a.member || evaluator.thread!==thread.id)
      throw Error('Scheduled matched model evaluations require the registered Workshop evaluator.')
  }
  const existing = p.rows(
    'select id,request_task from chat_routines where member=? and instruction=? and every_minutes=? and first_at=? and stopped=0',
    a.member, a.instruction, a.everyMinutes, a.firstAt,
  )[0]
  if (existing) {
    if (forDen) throw Error("A personal routine already occupies this slot. Choose a new first run.")
    const authorized=!!p.rows(`select 1 from events where task=? and author='owner' and kind='text'
      and json_extract(body,'$.modelEvaluationRoutine')=1`,existing.request_task).length
    if (authorized!==modelEvaluation) throw Error('Choose a new first run for the changed routine authorization.')
    return chatRoutineList(p, undefined, existing.id)[0]
  }
  const text = `Routine · ${cadence(a.everyMinutes)}${a.occurrences ? `, ${a.occurrences} times` : ''}, first run ${new Date(a.firstAt).toISOString().slice(0, 16).replace('T', ' ')} UTC:\n\n${a.instruction}`
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, text)
  const request = p.task(root, a.member, thread.id, text, 'completed')
  p.event(thread.id, request, 'owner', 'text', { text, routineText: 1, ...((signedOwner || forDen) && {ownerRoutineEditor:true}), ...(modelEvaluation && { modelEvaluationRoutine:true }), ...(connectedRoutineIntent(a.instruction)?.channel && {connectedRoutineEditor:true}) })
  const id = randomUUID()
  p.run(
    `insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,occurrences,first_at,next_at)
    values(?,?,?,?,?,?,?,?,?)`,
    id, a.member, thread.id, request, a.instruction, a.everyMinutes, a.occurrences, a.firstAt, a.firstAt,
  )
  return chatRoutineList(p, undefined, id)[0]
}

const revision = z.number().int().nonnegative()
const control = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('pause'), revision }),
  z.strictObject({ action: z.literal('resume'), revision }),
  z.strictObject({
    action: z.literal('edit'), revision,
    everyMinutes: z.number().int().min(1).max(525600).optional(),
    nextAt: z.number().int().positive().max(8_640_000_000_000_000),
  }),
])

// A busy thread can push next_at forward for a retry. The original grid and
// consumed ordinals determine which times actually elapsed before the change.
function holdElapsed(p: Pack, row: ReturnType<Pack['one']>, now: number, reason: 'Paused'|'Rescheduled'|'Replaced') {
  if (row.next_at==null || row.occurrences===1 || row.watchStatus) return
  const width=row.scheduleMinutes*60_000
  const due=row.clock ? row.next_at : row.scheduleFirst+row.used*width
  if (due>now) return
  const elapsed=1+Math.floor((now-due)/width)
  const slots=row.clock ? 1 : Math.min(elapsed,row.occurrences==null ? elapsed : row.occurrences-row.used)
  if (slots>0) p.run(`insert or ignore into routine_delivery_holds(routine,due,reason,slots,interval_ms)
    values(?,?,?,?,?)`,row.id,due,reason,slots,width)
}

export function controlOwnerRoutine(p: Pack, id: string, raw: unknown, now = Date.now()) {
  const request = control.parse(raw)
  return p.tx(() => {
    const row = p.rows(`select r.*,w.status watchStatus,coalesce(c.revision,0) revision,c.paused_next pausedNext,
      coalesce(c.every_minutes,r.every_minutes) scheduleMinutes,coalesce(c.first_at,r.first_at) scheduleFirst,s.clock,s.zone,
      (select coalesce(max(slot),0) from chat_routine_ticks where routine=r.id) used
      from chat_routines r join active_threads t on t.id=r.thread and t.owner=r.member and t.peer is null
      join active_agents a on a.id=r.member
      left join chat_routine_controls c on c.routine=r.id
      left join work_watches w on w.routine=r.id
      left join slack_report_routines s on s.routine=r.id
      where r.id=? and r.stopped=0
      and (r.next_at is not null or c.paused_next is not null)
      and (w.status is null or w.status!='done')
      and not exists(select 1 from groups g where g.id=t.id)`, id)[0]
    if (!row) throw Error('This routine has no editable schedule.')
    if (row.revision !== request.revision) throw Error('The schedule changed. Open the latest schedule and try again.')
    const paused = row.pausedNext !== null
    if (request.action !== 'resume')
      holdElapsed(p,row,now,request.action==='pause'?'Paused':'Rescheduled')
    if (request.action === 'pause') {
      if (paused) throw Error('This routine is already paused.')
      p.run('update chat_routines set next_at=null where id=?', id)
      p.run(`insert into chat_routine_controls(routine,revision,paused_next) values(?,?,?)
        on conflict(routine) do update set revision=excluded.revision,paused_next=excluded.paused_next`, id, row.revision+1, row.next_at)
      return chatRoutineList(p, undefined, id)[0]
    }
    if (request.action === 'resume' && !paused) throw Error('This routine is already scheduled.')
    if (p.rows(`select 1 from kit_disabled where tool='routine.chat'
      union all select 1 from kit_denials where member=? and resource='routine.chat'`, row.member).length)
      throw Error('Scheduled replies are turned off for this agent. Allow routine.chat in the Toolkit first.')
    if (row.watchStatus && p.rows(`select 1 from kit_disabled where tool='work.watch'
      union all select 1 from kit_denials where member=? and resource='work.watch'`, row.member).length)
      throw Error('Work watches are turned off for this agent. Allow work.watch in the Toolkit first.')
    if (row.clock) {
      if (request.action === 'edit') throw Error('A Slack report schedule is bound to the owner request. Pause or stop it instead.')
      const next = occurrence(now, row.clock, row.zone, false)
      p.run('update chat_routines set next_at=? where id=?', next, id)
      p.run('update chat_routine_controls set paused_next=null,revision=revision+1,first_at=? where routine=?', next, id)
      return chatRoutineList(p, undefined, id)[0]
    }
    const used = row.used
    const everyMinutes = request.action === 'edit' ? request.everyMinutes ?? row.scheduleMinutes : row.scheduleMinutes
    if (row.occurrences === 1 && everyMinutes !== row.scheduleMinutes) throw Error('Choose a new time for this one-time routine.')
    const width = everyMinutes * 60_000
    let nextAt
    if (request.action === 'edit') {
      if (request.nextAt <= now) throw Error('Choose a next run in the future.')
      nextAt = request.nextAt
    } else if (row.occurrences === 1) {
      if (row.scheduleFirst <= now) throw Error('The one-time run is in the past. Edit its time before resuming.')
      nextAt = row.scheduleFirst
    } else {
      const firstUnclaimed = row.scheduleFirst + used * width
      nextAt = firstUnclaimed + Math.max(0, 1 + Math.floor((now - firstUnclaimed) / width)) * width
    }
    // Move the grid while retaining the last consumed ordinal. Existing ticks
    // and their authorizations remain attached to the original routine.
    const remainPaused = paused && request.action === 'edit'
    p.run('update chat_routines set next_at=? where id=?', remainPaused ? null : nextAt, id)
    p.run(`insert into chat_routine_controls(routine,revision,paused_next,every_minutes,first_at) values(?,?,?,?,?)
      on conflict(routine) do update set revision=excluded.revision,paused_next=excluded.paused_next,
        every_minutes=excluded.every_minutes,first_at=excluded.first_at`,
      id, row.revision+1, remainPaused ? nextAt : null, everyMinutes, nextAt-used*width)
    return chatRoutineList(p, undefined, id)[0]
  })
}

/** Changes what a scheduled task does by ending it and scheduling its successor through the same path as a new routine. */
export function rewriteOwnerRoutine(p: Pack, id: string, raw: unknown, now = Date.now(), signedOwner = false) {
  const instruction = input.shape.instruction.parse(raw)
  return p.tx(() => {
    const row = p.rows(`select r.*,coalesce(c.first_at,r.first_at) scheduleFirst,coalesce(c.every_minutes,r.every_minutes) scheduleMinutes,c.paused_next pausedNext,coalesce(c.revision,0) revision,
      (select coalesce(max(slot),0) from chat_routine_ticks where routine=r.id) used,
      exists(select 1 from chat_routine_ticks x join tasks t on t.id=x.task where x.routine=r.id
        and t.state not in ('completed','blocked','interrupted','cancelled')) unfinished
      from chat_routines r join active_agents a on a.id=r.member
      left join chat_routine_controls c on c.routine=r.id
      where r.id=? and r.stopped=0 and (r.next_at is not null or c.paused_next is not null)
      and not exists(select 1 from work_watches w where w.routine=r.id)
      and not exists(select 1 from slack_report_routines s where s.routine=r.id)
      and not exists(select 1 from den_routines d where d.routine=r.id)`, id)[0]
    if (!row) throw Error('This routine’s instruction is fixed. Stop it and create a new one.')
    if (row.instruction === instruction) return chatRoutineList(p, undefined, id)[0]
    if (row.unfinished) throw Error('Wait for the current run to finish before changing what it does.')
    if (row.scheduleMinutes < 5) throw Error('Routines that repeat faster than every 5 minutes can only be changed by the agent in chat.')
    const next = Math.max(Number(row.next_at ?? row.pausedNext), now)
    const occurrences = row.occurrences === null ? null : Math.max(1, row.occurrences - row.used)
    holdElapsed(p,row,now,'Replaced')
    p.run('update chat_routines set stopped=1,next_at=null where id=?', id)
    p.run('update chat_routine_controls set paused_next=null,revision=revision+1 where routine=?', id)
    const created = insertRoutine(p, input.parse({ member: row.member, instruction, everyMinutes: row.scheduleMinutes, firstAt: next, occurrences }), now, false, false, signedOwner)
    if (row.pausedNext === null) return created
    p.run('update chat_routines set next_at=null where id=?', created.id)
    p.run('insert into chat_routine_controls(routine,revision,paused_next) values(?,1,?)', created.id, next)
    return chatRoutineList(p, undefined, String(created.id))[0]
  })
}
