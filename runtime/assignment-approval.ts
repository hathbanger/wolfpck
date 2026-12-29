import { createHash } from 'node:crypto'
import { storedWorkspace } from './pack-config.ts'
import type { Sharing } from './authority/sharing.ts'
import { consultTeammate, type prepareConsultation } from './goal-consultation.ts'
import type { Pack } from './store.ts'
import { KitError, scrub, type Principal, type Row } from './toolkit/contracts.ts'

type Plan = ReturnType<typeof prepareConsultation>
const approvalLifetime = 30 * 60_000

function scope(p: Pack, c: Principal, plan: Plan, args: Row) {
  if (!c.privateAccess || c.scheduled || plan.task.parent || !plan.background || plan.requests.length !== 1 ||
      args.replyId || args.contextReplyId || args.reviewTarget || args.openingReply && scrub(args.openingReply) !== args.openingReply)
    throw new KitError('denied', 'Approve one stand-alone background assignment from the owner chat.')
  const request = plan.requests[0]
  const homebase = storedWorkspace(p).homebase
  const revision = p.one('select revision from kit_settings').revision
  const fingerprint = createHash('sha256').update(JSON.stringify([
    c.member, request.member, request.question, request.criteria, request.readOnly,
    args.focus, args.tier ?? null, args.openingReply ?? null, homebase, revision, ...(request.note ? [request.note] : []),
  ])).digest('hex')
  const details = { fingerprint, member: request.member,
    question: request.question + (request.note ? '\n\nThe lead’s wording: ' + request.note : ''), criteria: request.criteria, homebase, revision }
  const shown = JSON.stringify({ details, args })
  if (scrub(shown) !== shown)
    throw new KitError('denied', 'Remove sensitive text from the assignment before requesting approval.')
  return details
}

export function stageAssignmentApproval(p: Pack, c: Principal, plan: Plan, args: Row, id: string, sharing?: Sharing) {
  const details = scope(p, c, plan, args)
  if (plan.requests[0].prior) return { state: 'existing' as const, details }
  if (p.rows('select 1 from assignment_approval_rules where fingerprint=?', details.fingerprint).length)
    return { state: 'allowed' as const, details }
  p.tx(() => {
    c.guard()
    p.run("insert into operations values(?,?,'team.assignment',?,'pending')", id, plan.task.id, JSON.stringify({
      ...details, args, sharing, run: c.run, expires: Date.now() + approvalLifetime,
    }))
    p.event(plan.task.thread, plan.task.id, c.member, 'approval', { id })
    p.finish(plan.task, 'waiting_for_approval')
  })
  return { state: 'pending' as const, details }
}

export function recordAssignmentLaunch(p: Pack, task: Row, details: Row, id: string, child: string) {
  p.run("insert into operations values(?,?,'team.assignment',?,'completed')", id, task.id, JSON.stringify({
    ...details, child, decision: 'rule',
  }))
  p.event(task.thread, task.id, task.owner, 'approval', { id })
}

export function decideAssignmentApproval(p: Pack, op: Row, decision: 'once' | 'always' | 'deny' | 'forget',
  principal: (task: Row, run: string, member: string) => Principal,
  access: (c: Principal) => void,
  setTier: (child: string, tier: Row['tier']) => void) {
  const saved = JSON.parse(op.args)
  if (decision === 'forget') {
    p.run('delete from assignment_approval_rules where operation=?', op.id)
    return
  }
  if (op.state !== 'pending' || op.cancelled) throw Error('Approval closed')
  const task = p.one("select * from tasks where id=? and state='waiting_for_approval'", op.task)
  const stale = saved.expires <= Date.now() || saved.homebase !== storedWorkspace(p).homebase ||
    saved.revision !== p.one('select revision from kit_settings').revision
  if (decision === 'deny' || stale) {
    p.tx(() => {
      p.run("update operations set state=? where id=?", decision === 'deny' ? 'denied' : 'stale', op.id)
      p.run("update kit_activity set outcome=? where id=?", decision === 'deny' ? 'denied' : 'stale', op.id)
      p.run("update tasks set state='completed' where id=? and state='waiting_for_approval'", task.id)
    })
    return
  }
  const c = principal(task, saved.run, saved.member)
  consultTeammate(p, c, saved.args, op.id, { sharing: saved.sharing, approval: {
    begin() {
      p.one("select id from operations where id=? and state='pending' and kind='team.assignment'", op.id)
      p.one('select id from segments where id=? and task=? and not exists(select 1 from segments newer where newer.task=segments.task and newer.rowid>segments.rowid)', saved.run, task.id)
      p.run("update tasks set state='running',started=?,slept=0 where id=? and state='waiting_for_approval'", Date.now(), task.id)
      access(c)
    },
    verify(plan) {
      if (scope(p, c, plan, saved.args).fingerprint !== saved.fingerprint)
        throw new KitError('stale', 'The assignment or its permissions changed. Ask for a fresh approval.')
    },
    finish(child) {
      setTier(child, saved.args.tier)
      p.run("update operations set state='completed',args=? where id=?", JSON.stringify({
        fingerprint: saved.fingerprint, member: saved.member, question: saved.question, criteria: saved.criteria,
        homebase: saved.homebase, child, decision,
      }), op.id)
      if (decision === 'always') p.run('insert or replace into assignment_approval_rules values(?,?)', saved.fingerprint, op.id)
      p.run("update kit_activity set outcome='ok' where id=?", op.id)
      p.finish(task, 'completed')
    },
  } })
}
