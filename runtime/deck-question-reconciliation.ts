import { type Pack } from './store.ts'
import { KitError, type Row } from './toolkit/contracts.ts'

// Keeper's #1132 rule: a submitted card alone is not proof of an owner answer.
export function recordedQuestionAnswers(p: Pack, task: { id: string; thread: string }, terms: Row) {
  return p.rows(`select c.id,c.version,c.rowid sequence,e.id receipt,e.rowid answeredAt,
    json_extract(e.body,'$.text') answer from cards c join events e on e.task=c.task
    where c.task=? and c.kind='input' and c.state='submitted'
    and json_extract(c.scope,'$.assignmentQuestion')=1 and json_extract(c.scope,'$.question')=?
    and coalesce(json_extract(c.scope,'$.context'),'')=?
    and coalesce(json_extract(c.scope,'$.nextStep'),'')=?
    and coalesce(json_extract(c.scope,'$.answers'),'[]')=?
    and coalesce(json_extract(c.scope,'$.answerLabels'),'[]')=?
    and e.author='owner' and e.kind='text' and json_extract(e.body,'$.request')=c.id
    and json_extract(e.body,'$.text')=json_extract(c.answer,'$.answer') and json_extract(c.answer,'$.lesson') is null
    and (e.thread=? or e.thread=json_extract(c.scope,'$.originThread'))
    and not exists(select 1 from hidden_messages h where h.event=e.id)
    and 1=(select count(*) from events r where r.task=e.task and r.kind='text' and r.author='owner'
      and json_extract(r.body,'$.request')=c.id)
    and not exists(select 1 from events newer where newer.task=e.task and newer.author='owner'
      and newer.kind='text' and newer.rowid>e.rowid)
    order by c.rowid desc limit 2`, task.id, terms.question, terms.context ?? '', terms.nextStep ?? '',
    JSON.stringify([...new Set<string>(terms.answers ?? [])]), JSON.stringify(terms.answerLabels ?? []), task.thread)
}

export type QuestionBinding = { pack: string; root: string; task: string; card: string; event: string; version: number }
export type QuestionEvidence = { evidence: string; disposition: 'answered' | 'superseded' }
export type QuestionActor = { pack: string; member: string; run: string; origin: string }
const conflict = (message: string): never => { throw new KitError('conflict', message) }

function audit(p: Pack, key: QuestionBinding) {
  if (key.pack !== p.id) conflict('The question belongs to a different Pack.')
  const rows = p.rows(`select id,at,body from events where task=? and kind='deck_question_receipt' and author='system'
    and json_extract(body,'$.card')=? and json_extract(body,'$.event')=?
    and json_extract(body,'$.version')=? and json_extract(body,'$.root')=?
    and json_extract(body,'$.pack')=? limit 2`, key.task,key.card,key.event,key.version,key.root,key.pack)
  if (rows.length > 1) conflict('The reconciliation receipt is ambiguous.')
  const row = rows[0]
  return row ? { ...JSON.parse(row.body), receipt: row.id as string, at: row.at as number } : null
}

export function deckQuestionReceipt(p: Pack, key: QuestionBinding) {
  const receipt = audit(p,key)
  const current = receipt && p.rows(`select c.state,c.version,t.state taskState,r.cancelled from cards c
    join tasks t on t.id=c.task join roots r on r.id=t.root
    where c.id=? and t.id=? and t.root=?`,key.card,key.task,key.root)[0]
  return { receipt, current: current ?? null }
}

function canonicalQuestion(p: Pack, key: QuestionBinding) {
  if (p.id !== key.pack) conflict('The question belongs to a different Pack.')
  const row = p.rows(`select c.*,c.rowid sequence,t.thread,t.owner,t.root,t.state taskState
    from cards c join tasks t on t.id=c.task join roots r on r.id=t.root
    where c.id=? and t.id=? and t.root=? and c.kind='input' and r.cancelled=0`,key.card,key.task,key.root)[0]
  if (!row || row.version !== key.version) return conflict('The question or version is stale.')
  const scope = JSON.parse(row.scope)
  const route = p.ownerQuestionTarget({id:key.task,root:key.root,owner:row.owner})
  const canonical = p.rows(`select e.id,e.thread,e.author,e.rowid sequence from events e join active_threads h on h.id=e.thread
    where e.task=? and e.thread=? and e.kind='card' and e.author=? and h.peer is null
      and json_extract(e.body,'$.id')=? and json_extract(e.body,'$.text')=?
      and json_extract(e.body,'$.ownerQuestion')=1 and json_extract(e.body,'$.notifyOwner')=1
      and not exists(select 1 from hidden_messages m where m.event=e.id)
      and not exists(select 1 from groups g where g.id=e.thread)
      and not exists(select 1 from councils g where g.id=e.thread) limit 2`,
    key.task,route.thread,route.author,key.card,scope.question ?? '')
  if (scope.originThread!==route.thread || canonical.length!==1 || canonical[0].id!==key.event)
    return conflict('Use the exact visible question event in its canonical personal chat.')
  return { row,scope,canonical:canonical[0] }
}

// Legacy free text has no authoritative risk classification. Accept a bounded
// vocabulary of strictly observational choices, not arbitrary decisions.
const readOnlyChoices = new Set(['read tests','read logs','read status','inspect tests','inspect logs','inspect status'])
function checkObservationalQuestion(p: Pack, task: string, scope: Row) {
  const allowed = new Set(['assignmentQuestion','question','answers','answerLabels','originThread','askedBy'])
  if (scope.assignmentQuestion !== true || Object.keys(scope).some(key=>!allowed.has(key)) ||
    !/^Which (?:read-only check|status source) should I (?:inspect|read|check)\?$/iu.test(scope.question) ||
    !Array.isArray(scope.answers) || scope.answers.length<2 || scope.answers.length>3 ||
    new Set(scope.answers).size !== scope.answers.length ||
    !scope.answers.every((value: unknown)=>typeof value==='string' && readOnlyChoices.has(value.toLowerCase())) ||
    (scope.answerLabels !== undefined && (!Array.isArray(scope.answerLabels) || scope.answerLabels.length!==scope.answers.length ||
      !scope.answerLabels.every((label: unknown,i: number)=>typeof label==='string' && label.toLowerCase()===scope.answers[i].toLowerCase()))) ||
    p.rows(`select 1 from operations where task=? union all select 1 from team_message_batches where task=? limit 1`,task,task).length)
    throw new KitError('denied','Only classified read-only choices are supported; leave this decision in its original chat.')
}

export function reconcileDeckQuestion(p: Pack, key: QuestionBinding, proof: QuestionEvidence, actor: QuestionActor) {
  return p.tx(()=>{
    const existing = audit(p,key)
    if (existing) {
      if (existing.evidence!==proof.evidence || existing.disposition!==proof.disposition)
        return conflict('A different disposition is already recorded for this version.')
      const current = deckQuestionReceipt(p,key).current
      if (current?.state!=='cancelled' || current.version!==key.version || current.cancelled)
        return conflict('The recorded question version is no longer retired.')
      return { status:'already_recorded', ...deckQuestionReceipt(p,key) }
    }
    const { row, scope, canonical } = canonicalQuestion(p,key)
    if (row.state!=='pending') return conflict('This question is no longer pending.')
    checkObservationalQuestion(p,key.task,scope)
    const answers = recordedQuestionAnswers(p,{ id:key.task,thread:row.thread },scope)
    const source = answers[0]
    if (answers.length!==1 || source.receipt!==proof.evidence || !scope.answers.includes(source.answer))
      return conflict('No unique, current owner receipt matches the exact question and original choice.')
    const answerBody = JSON.parse(p.one('select body from events where id=?',source.receipt).body)
    if (answerBody.lane || answerBody.operator || answerBody.chiefConnector || source.version!==1)
      return conflict('The answer is not an original owner receipt for a supported version.')
    const sourceQuestion = p.one('select scope from cards where id=?',source.id)
    checkObservationalQuestion(p,key.task,JSON.parse(sourceQuestion.scope))
    // Only an exact same-task reissue can supersede an earlier question. A PR,
    // teammate assertion, or unrelated successful task is not causal evidence.
    const sourceEvents = p.rows(`select e.id,e.rowid sequence from events e where e.task=? and e.thread=?
      and e.kind='card' and json_extract(e.body,'$.id')=? and e.author=?
      and json_extract(e.body,'$.ownerQuestion')=1 and json_extract(e.body,'$.notifyOwner')=1
      and json_extract(e.body,'$.text')=?
      and not exists(select 1 from hidden_messages h where h.event=e.id) limit 2`,
      key.task,canonical.thread,source.id,canonical.author,scope.question)
    if (sourceEvents.length!==1 || sourceEvents[0].sequence>=source.answeredAt ||
      (proof.disposition==='answered' ? source.answeredAt>=canonical.sequence || source.sequence>=row.sequence :
        sourceEvents[0].sequence<=canonical.sequence || source.sequence<=row.sequence))
      return conflict('The receipt does not establish the requested causal order.')
    if (p.run("update cards set state='cancelled' where id=? and task=? and version=? and state='pending'",
      key.card,key.task,key.version).changes!==1) return conflict('This question changed before it could be reconciled.')
    p.event(canonical.thread,key.task,'system','deck_question_receipt',{
      ...key,...proof,actor,sourceCard:source.id,sourceEvent:sourceEvents[0].id,sourceVersion:source.version,
      ...(proof.disposition==='answered' ? { choice:source.answer } : { restorable:true }),taskState:row.taskState,
    })
    return { status:'recorded',...deckQuestionReceipt(p,key) }
  })
}

export function restoreDeckQuestion(p: Pack, key: QuestionBinding, evidence: string, actor: QuestionActor) {
  return p.tx(()=>{
    const old = audit(p,key)
    if (!old || old.receipt!==evidence || old.disposition!=='superseded' || !old.restorable)
      return conflict('An exact restorable question receipt is required.')
    const { row,canonical } = canonicalQuestion(p,key)
    if (row.state!=='cancelled' || row.taskState!=='waiting_for_input' || p.rows(
      "select 1 from cards where task=? and state='pending' limit 1",key.task).length)
      return conflict('The original task is no longer waiting for this question alone.')
    if (p.run("update cards set state='pending',version=version+1 where id=? and version=? and state='cancelled'",
      key.card,key.version).changes!==1) return conflict('The question changed before it could be restored.')
    const receipt=p.event(canonical.thread,key.task,'system','deck_question_receipt',{
      ...key,version:key.version+1,disposition:'restored',evidence,actor,taskState:row.taskState,
    })
    return {status:'restored',receipt,version:key.version+1}
  })
}
