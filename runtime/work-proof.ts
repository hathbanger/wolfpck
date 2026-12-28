import { contextExpired, reconcileSources } from './source-context.ts'
import { goalForTask, submitOwnerGoalEvidence } from './durable-goals.ts'
import { createHash } from 'node:crypto'
import { publishNativeLiveMessage } from './live-messages.ts'
import type { Pack } from './store.ts'
import { catalog, KitError, scrub, toolId, toolSpec, type Principal, type Row } from './toolkit/contracts.ts'
import { externalEvidenceUrl } from './toolkit/evidence-url.ts'

// These tools can also write, so only a call recorded as a pure read proves anything.
export const githubReadMark = 'github-read'
export const githubRead = (tool: string, action: unknown) =>
  ['github.issue_update','github.pull_request'].includes(tool) && ['inspect','diff'].includes(String(action ?? 'inspect'))

export function workProofSource(c:Principal, subject:string) {
  return 'work-proof/'+createHash('sha256').update(JSON.stringify([c.root,c.member,c.session,subject])).digest('hex')
}

export const receivingRead = 'Use a receipt from an evidence tool to verify the receiving side. For GitHub, inspect the item with github.issue_update or github.pull_request after the change and use that ID.'

export function recordWorkProof(p:Pack,c:Principal,input:Row) {
  c.guard()
  if (input.action === 'list') return {proofs:p.rows(`select id,json_extract(body,'$.title') target,
    case json_extract(body,'$.status') when 'succeeded' then 'confirmed' else 'unconfirmed' end status,
    json_extract(body,'$.summary') observation,updated from live_messages
    where thread=? and author=? and source like 'work-proof/%' order by updated desc,id limit 20`,c.session,c.member)}
  const { target, observation, status } = input
  const missing = Object.entries({target,observation,status}).flatMap(([name,value])=>value ? [] : [name])
  if (missing.length) throw new KitError('failed','Supply a destination, observation and proof status. Missing: '+missing.join(', ')+'.')
  if ([target,observation].some(text=>scrub(text)!==text)) throw new KitError('denied','Remove credentials from the proof.')
  const task = p.one('select task from segments where id=? and thread=?',c.run,c.session).task
  const read = (id:string, earlier = false) => p.rows(`select k.rowid seq,k.tool,k.outcome,k.run,refs.refs,
      segment.task,coalesce(chrome.kind,window.kind) desktopKind,coalesce(chrome.target,window.target) desktopTarget
    from kit_activity k left join kit_provenance refs on refs.invocation=k.id
    left join segments segment on segment.id=k.run and segment.thread=k.session
    left join kit_chrome_receipts chrome on chrome.invocation=k.id
    left join kit_window_receipts window on window.invocation=k.id
    where k.id=? and (k.root=? or ?) and k.member=? and k.session=? and k.finished is not null`,
    id,c.root,Number(earlier),c.member,c.session)[0]
  const attempt = input.attempt ? read(input.attempt,true) : undefined
  if (attempt && ['denied','stale','limited'].includes(attempt.outcome))
    throw new KitError('failed','That call was refused before it did anything, so there is no attempt to prove. Report the refusal, or leave out attempt.')
  if (input.attempt && (!attempt || !['ok','unknown','failed','partial'].includes(attempt.outcome)))
    throw new KitError('failed','Use the ID of an action you took yourself in this chat. To confirm someone else’s work, leave out attempt and give your own reads as evidence.')
  const desktopAction = attempt?.tool === 'computer.chrome' || attempt?.tool === 'computer.window'
  const destination = attempt?.tool === 'computer.chrome' ? 'Chrome tab and page' : 'Mac window'
  if (desktopAction && (attempt.desktopKind !== 'action' || attempt.task !== task || !['ok','unknown'].includes(attempt.outcome)))
    throw new KitError('failed','Use an input action from this task as the attempt.')
  if (desktopAction && status === 'confirmed' && !attempt.desktopTarget)
    throw new KitError('failed','The action has no verified '+destination+' identity.')
  const usable = (row: Row | undefined) => row && row.run===c.run && row.outcome==='ok' && !(attempt && row.seq <= attempt.seq)
  const given = [...new Set<string>(input.evidence ?? [])]
  // Receipts that failed or came too early prove nothing, so the later reads have to stand without them.
  const later = given.filter(id=>usable(read(id)))
  const ids = later.length ? later : given
  if (status === 'confirmed' && !ids.length)
    throw new KitError('failed','Confirm the result with a receiving-side evidence read.')
  const evidence = ids.map(id=>{
    const row = read(id)
    if (!usable(row))
      throw new KitError('failed','Use successful reads made after the attempted action, in this assignment.')
    const tool = toolId(row.tool)
    if (tool === 'computer.chrome' || tool === 'computer.window') {
      if (!desktopAction || tool !== attempt.tool || row.desktopKind !== 'observation' || row.task !== task ||
          !row.desktopTarget || row.desktopTarget !== attempt.desktopTarget)
        throw new KitError('failed','Use a fresh observation of the same '+destination+' after the requested action.')
    } else if (!/^(read|verify|inspect)$/.test(toolSpec(tool).permission) &&
      !['browser.verify','desktop.verify','desktop.app','computer.terminal','computer.run'].includes(tool) &&
      !(githubRead(tool,'inspect') && JSON.parse(row.refs ?? '[]').includes(githubReadMark)))
      throw new KitError('failed',receivingRead)
    if (['toolkit.list','toolkit.check','computer.tools'].includes(tool))
      throw new KitError('failed','Tool discovery does not verify the destination.')
    if (tool === 'computer.output')
      throw new KitError('failed','Use a fresh destination read to verify the result.')
    return {tool,refs:String(row.refs ?? '[]'),id}
  })
  if (desktopAction && status === 'confirmed' && !evidence.some(row=>row.tool === attempt.tool))
    throw new KitError('failed','Observe the same '+destination+' to confirm this action.')
  const source = workProofSource(c,input.attempt??target)
  const anchor=p.rows("select id from events where task=? and thread=? and kind='text' and (author='owner' or author='system' and json_extract(body,'$.chiefAssignment') is not null) order by rowid limit 1",task,c.session)[0]?.id
  const links = [...new Set<string>(evidence.flatMap(row=>JSON.parse(row.refs)).filter(externalEvidenceUrl))].slice(0,5)
  if (input.goalCompletion) {
    reconcileSources(p)
    if (contextExpired(p,c.run)) throw new KitError('stale','Goal evidence lost access. Take a fresh authorized read.')
  }
  return p.tx(()=>{
    const goal = input.goalCompletion && goalForTask(p,task)
    if (input.goalCompletion && (!goal || !c.privateAccess || c.externalConversation || status !== 'confirmed'))
      throw new KitError('denied','Only the current personal goal task can submit evidence for goal assessment.')
    if (goal && p.rows(`select 1 from operations o join tasks t on t.id=o.task where t.root=?
      and o.state in ('pending','executing','unknown') limit 1`,c.root).length)
      throw new KitError('conflict','Resolve pending or uncertain operations before completing this goal.')
    const submit = (proof: string) => {
      if (goal && goal.state!=='done') submitOwnerGoalEvidence(p,task,c.session,c.run,proof,ids)
    }
    const previous=p.rows("select id,body from live_messages where source=?",source)[0]
    const body = previous && JSON.parse(previous.body)
    if (body && body.title !== target) throw new KitError('conflict','The attempted operation already has a different destination.')
    if (body?.status === 'succeeded') {
      if (status !== 'confirmed') throw new KitError('conflict','This operation already has a verified result.')
      submit(previous.id)
      return {proof:previous.id,status:'confirmed'}
    }
    const message = publishNativeLiveMessage(p,source,c.session,c.member,'Verification',{
      title: target,
      status: status === 'confirmed' ? 'succeeded' : 'blocked',
      summary: observation,
      rows: [
        ...(attempt ? [{label:'Attempt',value:attempt.tool+' · '+attempt.outcome}] : []),
        ...evidence.map(row=>({label:'Evidence',value:row.tool+' · '+row.id})),
      ],
      actions:links.map((url,i)=>({kind:'open_evidence',id:'evidence-'+i,label:'Open evidence '+(i+1),url})),
    },anchor)
    submit(message.id)
    return {proof:message.id,status,...(ids.length < given.length && {notCounted:given.filter(id=>!ids.includes(id))})}
  })
}
