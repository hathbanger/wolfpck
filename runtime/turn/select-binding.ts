import { recoveryForTask } from '../subscription-recovery.ts'
import { assignmentModelTaskClass, modelPlacementForTask } from '../model-placement.ts'
import { goalForTask } from '../durable-goals.ts'
import { memoryReviewForTask } from '../workshop/memory-reviews.ts'
import { workshopOf } from '../workshop/workspace.ts'
import { nativeModelReview } from '../workshop/model-finding.ts'
import { JobBudgetError } from '../store.ts'
import { limits } from '../store.ts'
import { lightBinding, requestedTier, routineBinding, routineTask, taskTier } from '../model-usage.ts'
import type { Binding } from '../providers.ts'
import { awakeNow, awakeTimeout } from '../awake-clock.ts'
import type { Turn, TurnState } from './plan.ts'

export function selectBinding(turn: Turn) {
  const { controller, p, t } = turn
  const ch = p.one('select * from threads where id=?', t.thread),
    agent = p.one(
      'select a.*,x.description,x.ownership,x.dayToDay from agents a left join teammate_profiles x on x.member=a.id where a.id=?',
      t.owner,
    )
  const root = p.one('select * from roots where id=?', t.root)
  const selectionEvent = () =>
    p.rows(
      "select id from events where thread=? and kind='switch' and author='owner' order by rowid desc limit 1",
      ch.id,
    )[0]?.id
  const selectionAtStart = selectionEvent()
  const stillOwnsSelection = () => {
    const current = p.one('select binding,previous_binding from threads where id=?', ch.id)
    return (
      (!turn.t.executionBinding || turn.t.executionBinding === ch.binding) &&
      !recovered &&
      !placement &&
      current.binding === ch.binding &&
      current.previous_binding === ch.previous_binding &&
      selectionEvent() === selectionAtStart &&
      !p.rows('select 1 from switches where thread=?', ch.id).length &&
      p.one('select epoch from tasks where id=?', turn.t.id).epoch === turn.t.epoch
    )
  }
  const modelEvaluationBinding = t.parent
    ? p.rows('select binding from model_evaluation_workers where task=?', t.id)[0]?.binding
    : undefined
  let binding: Binding & { provider: string } = JSON.parse(modelEvaluationBinding ?? ch.binding)
  const group = p.rows('select id from groups where id=?', ch.id).length > 0
  if (t.executionBinding) binding = JSON.parse(t.executionBinding)
  else if (group && ch.owner !== t.owner) binding = JSON.parse(agent.binding)
  const preferred = binding
  let tier = taskTier(p, t.id, String(binding.provider))
  if (tier === 'light') binding = lightBinding(p, binding)
  else if (routineTask(p, t) && !nativeModelReview(p, t.id)) binding = routineBinding(binding)
  const placementEligible =
    !t.parent &&
    (!t.executionBinding || t.executionBinding === ch.binding) &&
    !group &&
    !ch.peer &&
    root.read_only_scope === 'task' &&
    !goalForTask(p, t.id) &&
    !['light', 'standard'].includes(requestedTier(p, t.id) ?? '') &&
    !!p.rows('select 1 from app_threads where id=? and owner=? and peer is null', ch.id, t.owner).length
  const placementTask = { id: t.id, root: t.root, owner: t.owner, thread: t.thread }
  const taskClass = placementEligible ? assignmentModelTaskClass(p, placementTask, String(root.objective)) : undefined
  const placement = modelPlacementForTask(p, placementTask, preferred, taskClass)
  if (placement?.kind === 'use' || placement?.kind === 'rollback') binding = placement.binding as typeof binding
  const recovery =
    placement || modelEvaluationBinding
      ? undefined
      : recoveryForTask(p, { id: t.id, root: t.root, owner: t.owner }, preferred)
  const recovered =
    placement?.kind === 'rollback' ? placement.binding : recovery?.kind === 'use' ? recovery.binding : undefined
  if (recovered) binding = recovered as typeof binding
  const remainingMs = Math.max(1, limits.computeMs * root.budget_windows - root.ms)
  const deadline = awakeNow() + remainingMs
  const timeout = awakeTimeout(() => controller.abort(new JobBudgetError()), remainingMs)
  const investigation =
    workshopOf(p) === p && p.rows('select 1 from dexter_investigations where task=?', t.id).length > 0
  const automaticReview = workshopOf(p) === p && p.rows('select 1 from dexter_jobs where task=?', t.id).length > 0
  const reflection = memoryReviewForTask(p, t.id)
  const live: TurnState = { binding, tier, suspended: false }

  return {
    ch,
    agent,
    root,
    stillOwnsSelection,
    modelEvaluationBinding,
    group,
    preferred,
    placement,
    recovery,
    recovered,
    deadline,
    investigation,
    automaticReview,
    reflection,
    live,
    timeout,
  }
}
