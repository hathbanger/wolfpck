import { randomUUID } from 'node:crypto'
import { notifyBoardMessage } from './extensions/registry.ts'
import { activeCoordinationTask, coordinationResources, exposeCoordination, mayPublishCoordination } from './job-coordination.ts'
import { contextExpired, reconcileSources, rememberSources, sourcesFor } from './source-context.ts'
import type { Pack } from './store.ts'
import { canQueueSwarmWait, queueSwarmWait, swarmPeerCanWake, swarmPending, swarmRole, swarmRoster, swarmWakeLimit } from './swarm-state.ts'
import { inheritAccess, recordAccess } from './toolkit/access.ts'
import { KitError, scrub, type Principal, type Row } from './toolkit/contracts.ts'
import { consultationReplies, permitsSharedEvidence } from './work-handoffs.ts'

const noteLimit = 32
const pageSize = 4
const live = ['running','queued','waiting_for_event']
const boardColumns = 'id,seq,task,author,run,body,mentions'

function noteReadable(p: Pack, c: Principal, note: Row) {
  return !contextExpired(p,note.id) && permitsSharedEvidence(p,[note.author,c.member,...c.audience],coordinationResources(p,note.id))
}

function swarmWorkerReplies(p: Pack, c: Principal, lead: string) {
  const workers = p.rows(`select w.task,w.member,h.answer id from swarm_workers w join work_handoffs h on h.child=w.task
    where w.root=? and h.answer is not null`,c.root)
  const authorized = consultationReplies(p,lead,workers.map(worker=>worker.id),[c.member,...c.audience])
  return authorized.flatMap(reply=>{
    const worker = workers.find(worker=>worker.id===reply.id)
    return worker ? [{...reply,task:worker.task,author:worker.member}] : []
  })
}

export function finishIncompleteSwarmWorker(p: Pack, c: Principal, task: { id: string; thread: string }, reply: string) {
  reconcileSources(p)
  const hasFinding = p.rows(`select ${boardColumns} from swarm_notes where root=? and task=? and author=?`,c.root,task.id,c.member)
    .some(note=>noteReadable(p,c,note))
  if (hasFinding && reply.trim()) return
  const retryKey = hasFinding ? 'swarmMissingReply' : 'swarmMissingFinding'
  if (p.rows(`select 1 from events where task=? and kind='task_continuation' and author='system'
    and json_extract(body,?)=1 limit 1`,task.id,'$.'+retryKey).length) {
    p.event(task.thread,task.id,'system','error',{text:hasFinding
      ? 'This swarm worker returned an empty final reply after retrying.'
      : 'This swarm worker could not post an authorized finding after retrying.'})
    return 'blocked'
  }
  p.event(task.thread,task.id,'system','task_continuation',{
    [retryKey]:true,
    text:hasFinding
      ? 'Your authorized board finding is already recorded, but your final reply was empty. Read the board if needed and return your requested answer as a nonempty final reply. Do not repeat the post.'
      : 'Your assignment is missing a verified board finding. Use work.swarm_post to publish your authorized evidence, then finish the same assignment. If publication is unavailable, state the blocker.'
  })
  return 'queued'
}

export function swarmBoard(p: Pack, c: Principal, tool: 'work.swarm_read'|'work.swarm_post'|'work.swarm_wait', input: Row) {
  c.guard()
  const task = activeCoordinationTask(p,c)
  const root = c.root
  const role = task && root && swarmRole(p,root,task)
  if (!task || !root || !role) throw new KitError('denied','Only the current participant task can access this swarm board.')
  reconcileSources(p)
  const roster = swarmRoster(p,root)
  const peers = roster.map(({member,name,role,state})=>({member,name,role,state}))
  if (tool==='work.swarm_read') {
    const cursor = input.after ?? 0
    const visible = p.rows(`select ${boardColumns} from swarm_notes where root=? and seq>? order by seq`,root,cursor)
      .filter(note=>noteReadable(p,c,note))
    const notes = visible.slice(0,pageSize)
    const replies = role==='coordinator' ? swarmWorkerReplies(p,c,task) : []
    p.tx(()=>{
      for (const note of notes) {
        exposeCoordination(p,c,note.id)
        if (role==='coordinator') p.run('insert or ignore into swarm_reads values(?,?)',c.run,note.id)
      }
      for (const reply of replies) {
        exposeCoordination(p,c,reply.segment)
        recordAccess(p,c,new Set(reply.resources))
      }
    })
    return { peers, notes:notes.map(note=>({...note,mentions:JSON.parse(note.mentions)})),
      replies:replies.map(({id,task,author,text})=>({id,task,author,text:Array.from(text).slice(0,800).join(''),truncated:Array.from(text).length>800})),
      next:notes.at(-1)?.seq ?? cursor, more:visible.length>pageSize }
  }
  if (tool==='work.swarm_wait') {
    if (role!=='worker') throw new KitError('denied','Only a swarm worker can wait for a peer mention.')
    if (swarmPending(p,task)) return { waiting:false, reason:'A mention is already pending; read the board before finishing.' }
    if (!swarmPeerCanWake(p,root,task) || p.one('select count(*) n from swarm_wakes where task=?',task).n>=swarmWakeLimit)
      return { waiting:false, reason:'No peer can wake this task within its wake limit. Finish with the evidence you have.' }
    p.run(`insert into swarm_waits select id,?,epoch from tasks where id=?
      on conflict(task) do update set run=excluded.run,epoch=excluded.epoch`,c.run,task)
    return { waiting:true, reason:'End this turn without a final finding. This task will resume on a peer mention or when no peer is still working.' }
  }
  const audience = [...new Set([...c.audience,...roster.map(peer=>String(peer.member))])]
  if (!mayPublishCoordination(p,c,audience)) throw new KitError('denied','This run includes private, revoked, or unavailable evidence for this board.')
  const {key,body} = input
  if (scrub(body)!==body) throw new KitError('denied','Remove credentials from the finding.')
  const bytes = Buffer.byteLength(body)
  if (bytes>1000) throw new KitError('denied',`body is ${bytes} bytes and the limit is 1000. Accented letters, symbols and emoji use more than one byte. Shorten it or post the rest under another key.`)
  const mentions = [...new Set<string>(input.mentions ?? [])].sort()
  const recipients = mentions.map(member=>roster.find(peer=>peer.member===member && peer.role==='worker' && peer.task!==task))
  if (recipients.some(peer=>!peer)) throw new KitError('denied','Mention only other workers on this board, by their exact member IDs.')
  const encoded = JSON.stringify(mentions)
  const created = p.tx(()=>{
    const prior = p.rows(`select ${boardColumns},wakes from swarm_notes where root=? and task=? and key=?`,root,task,key)[0]
    if (prior) {
      if (!noteReadable(p,c,prior) || prior.body!==body || prior.mentions!==encoded)
        throw new KitError('denied','That key already identifies an immutable finding or its original evidence is no longer available.')
      return { id:prior.id, seq:prior.seq, reused:true, wakes:JSON.parse(prior.wakes) }
    }
    const seq = p.one('select coalesce(max(seq),0)+1 n from swarm_notes where root=?',root).n
    if (seq>noteLimit) throw new KitError('limited','This board has reached its finding limit.')
    const id = randomUUID()
    p.run('insert into swarm_notes(id,root,seq,task,author,run,key,body,mentions) values(?,?,?,?,?,?,?,?,?)',id,root,seq,task,c.member,c.run,key,body,encoded)
    inheritAccess(p,id,[],[c.run])
    rememberSources(p,id,sourcesFor(p,{contexts:[c.run]}))
    const wakes = recipients.map(peer=>{
      const {member,task:recipient,state} = peer!
      if (!live.includes(state)) return {member,status:'skipped_inactive'}
      if (state==='waiting_for_event' && !canQueueSwarmWait(p,recipient)) return {member,status:'skipped_other_wait'}
      if (p.one('select count(*) n from swarm_wakes where task=?',recipient).n>=swarmWakeLimit) return {member,status:'capped'}
      p.run('insert into swarm_wakes(task,note) values(?,?)',recipient,id)
      queueSwarmWait(p,recipient)
      return {member,status:'queued'}
    })
    p.run('update swarm_notes set wakes=? where id=?',JSON.stringify(wakes),id)
    return { id,seq,reused:false,wakes }
  })
  if (!created.reused) {
    notifyBoardMessage(p, { packId: p.id, id: created.id, author: c.member, text: body, created: Date.now() })
  }
  return created
}

export function swarmReadyForAssessment(p: Pack, c: Principal) {
  reconcileSources(p)
  const lead = activeCoordinationTask(p,c)
  if (!lead) return false
  const workers = swarmWorkerReplies(p,c,lead)
  const active = swarmRoster(p,c.root!).filter(row=>row.role==='worker')
  if (workers.length<2 || workers.length!==active.length || workers.length!==p.one('select count(*) n from swarm_workers where root=?',c.root).n) return false
  const notes = p.rows(`select ${boardColumns} from swarm_notes where root=?
    and exists(select 1 from swarm_reads where run=? and note=swarm_notes.id)`,c.root,c.run)
  return workers.every(worker=>notes.some(note=>note.task===worker.task && note.author===worker.author && noteReadable(p,c,note)))
}
