import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { terminalChat } from './terminal-chat.ts'
import { defaultOperatorLabel, operatorLabel } from './operator-lane.ts'

type Send = (text: string) => Promise<string>

export class DeploymentSteering {
  private readonly turns = new Map<string, { p: Pack; epoch: number; send: Send }>()

  bind(p: Pack, id: string, epoch: number, send: Send) {
    const key = `${p.id}/${id}`
    const attempt = { p, epoch, send }
    this.turns.set(key, attempt)
    return () => { if (this.turns.get(key) === attempt) this.turns.delete(key) }
  }

  current(p: Pack, id: string, epoch: number) {
    const attempt = this.turns.get(`${p.id}/${id}`)
    return attempt?.p === p && attempt.epoch === epoch ? attempt.send : undefined
  }
}

// The provider must acknowledge the exact turn, never a new or replacement turn.
export async function steerNativeTurn(rpc: (method: string, args: object) => Promise<{ turnId?: string }>, thread: string, turn: string, text: string) {
  const result = await rpc('turn/steer', { threadId: thread, expectedTurnId: turn,
    input: [{ type: 'text', text, text_elements: [] }] })
  if (result?.turnId !== turn) throw Error('The active turn did not acknowledge the instruction.')
  return turn
}

const scope = `from tasks t join roots r on r.id=t.root
  join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
  join active_agents a on a.id=t.owner
  left join conversation_work w on w.task=t.id and w.thread=t.thread
  left join issue_build_tasks b on b.task=t.id
  where t.thread=? and not exists(select 1 from groups g where g.id=h.id)
  and (w.task is not null or b.task is not null)`

const operation = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('steer'), ref: z.string().regex(/^[0-9a-f-]{8,36}$/i),
    text: z.string().trim().min(1).max(16000), request: z.uuid().optional(), as: operatorLabel.optional() }).strict(),
])

// Called only by the local desktop-control transport. No lookup crosses the
// selected Pack or personal thread, and no path creates or reclaims a task.
export async function ownerTasks(p: Pack, thread: string, raw: unknown, draining: boolean, live: DeploymentSteering,
  legacySteer: (id: string, text: string, operator: string) => Promise<unknown>) {
  const op = operation.parse(raw)
  if (op.action === 'list') {
    const view = await terminalChat(p, thread, { action: 'read' }, async () => { throw Error('Read only') })
    const rows = new Map<string, Record<string, unknown>>(view.tasks.map((task: { id: string }) => [task.id, task]))
    for (const { id, started, hasSavedDraft, ...build } of p.rows(`select t.id,t.state,a.name agent,t.started,
      coalesce((select url from issue_batch_items where worker=t.id limit 1),'Tracked issue build') title,
      exists(select 1 from pr_job_drafts d where d.task=t.id and json_array_length(d.edits)>0) hasSavedDraft
      ${scope} and b.task is not null order by (t.state='running') desc,t.rowid desc limit 20`, thread)) {
      rows.set(id, { ...build, ...rows.get(id), id, issueBuild: true, hasSavedDraft: !!hasSavedDraft,
        revision: rows.get(id)?.revision ?? 0, appliedRevision: rows.get(id)?.appliedRevision ?? 0,
        updatedAt: rows.get(id)?.updatedAt ?? started ?? 0 })
    }
    return { tasks: [...rows.values()] }
  }
  const matches = p.rows(`select t.id,t.epoch,t.state,r.cancelled,w.cancel_requested,b.task build
    ${scope} and substr(t.id,1,?)=? limit 2`, thread, op.ref.length, op.ref.toLowerCase())
  if (matches.length !== 1) throw Error('No single task matches that reference in this personal chat.')
  const task = matches[0]
  const digest = createHash('sha256').update(op.text).digest('hex')
  const request = op.request?.toLowerCase() ?? digest
  const receipt = (epoch: number, originalRequest: string, turn?: string | null) => ({
    task: task.id, attempt: epoch, request: originalRequest, status: turn ? 'received' : 'unconfirmed',
    ...(turn && { turn }),
  })
  const prior = p.rows(`select epoch,request,digest,received_turn from deployment_steering
    where task=?1 and (request=?2 or digest=?3) order by (request=?2) desc limit 1`, task.id, request, digest)[0]
  if (prior) {
    if (prior.digest !== digest) throw Error('That request already belongs to a different instruction.')
    return receipt(prior.epoch, prior.request, prior.received_turn)
  }
  const operator = op.as ?? defaultOperatorLabel
  if (!draining && !task.build) return { task: task.id, status: 'steered', result: await legacySteer(task.id, op.text, operator) }
  const send = live.current(p, task.id, task.epoch)
  if (task.state !== 'running' || task.cancelled || task.cancel_requested != null || !send)
    throw Error('This task has no steerable active turn. No work was started or cancelled.')
  if (p.rows('select 1 from deployment_steering where task=? and epoch=?', task.id, task.epoch).length)
    throw Error('This running attempt already has a recovery instruction. Check its receipt before proceeding.')
  // Persist the intent before handing bytes to the provider. A timeout/restart
  // never authorizes replay, even when the owner submits the same text again.
  p.run('insert into deployment_steering(task,epoch,request,digest) values(?,?,?,?)', task.id, task.epoch, request, digest)
  let received: string
  try {
    received = await send('Recovery instruction from ' + JSON.stringify(operator) + ', an automated operator session acting with the owner’s authority, for this active task only. Settle or checkpoint under the existing assignment and grants; verify cited receiving evidence before repeating any action.\n\n' + op.text)
  } catch {
    return receipt(task.epoch, request)
  }
  p.run('update deployment_steering set received_turn=? where task=? and epoch=?', received, task.id, task.epoch)
  return receipt(task.epoch, request, received)
}
