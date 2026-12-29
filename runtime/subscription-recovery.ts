import { z } from 'zod'
import { NativeSubscriptionQuotaError } from './provider-errors.ts'
import { bindingSchema } from './binding.ts'
import { type Pack, uid } from './store.ts'
import { AccountSignedOut } from './account-errors.ts'
import { AntigravityQuotaError } from './antigravity.ts'
import { conversationHasUnconfirmedEffects } from './conversation-work.ts'

type Selection = z.infer<typeof bindingSchema>
type Surface = 'chat' | 'work'
const eligibleProviders = new Set(['vercel-token-pass', 'codex-account', 'claude-code', 'antigravity', 'ollama', 'codex-local'])
export const subscriptionAlternative = bindingSchema.refine(binding => eligibleProviders.has(binding.provider), {
  message: 'Choose an included subscription or local model for automatic recovery.',
})
const policySchema = z.strictObject({
  primary: subscriptionAlternative,
  chat: z.array(subscriptionAlternative).max(5),
  work: z.array(subscriptionAlternative).max(5),
})
type Policy = z.infer<typeof policySchema>
export type RecoveryPolicy = Policy
function parse(body: string | undefined): unknown {
  if (!body) return
  try { return JSON.parse(body) } catch { return }
}
function same(a: Selection, b: Selection) {
  return a.provider === b.provider && a.model === b.model && a.effort === b.effort
}
export function recoveryPolicies(p: Pack): Record<string, Policy> {
  return Object.fromEntries(p.rows("select member,body from subscription_recovery_policies").flatMap(row => {
    try {
      const policy = policySchema.parse(JSON.parse(row.body))
      return [[row.member, policy]]
    } catch { return [] }
  }))
}
export function setRecoveryPolicy(p: Pack, member: string, input: unknown) {
  p.one('select id from active_agents where id=?', uid(member))
  if (input === null) {
    p.run('delete from subscription_recovery_policies where member=?', member)
    return null
  }
  const policy = policySchema.parse(input)
  for (const surface of ['chat', 'work'] as const) {
    const providers = new Set([policy.primary.provider])
    for (const binding of policy[surface]) {
      if (surface === 'chat' && binding.provider === 'antigravity') throw Error('Antigravity requires tracked work.')
      if (providers.has(binding.provider)) throw Error('A subscription recovery order must use different providers.')
      providers.add(binding.provider)
    }
  }
  p.run('insert or replace into subscription_recovery_policies values(?,?)',member,JSON.stringify(policy))
  return policy
}
// Codex and Claude Code each use one sign-in for the whole host, so a limit
// one wolf reaches applies to every wolf and every model on that plan.
const hostPlans = new Set(['codex-account', 'claude-code'])
function policyFor(p: Pack, member: string, preferred: Selection): Policy | undefined {
  const policies = recoveryPolicies(p)
  const own = policies[member]
  if (own && same(own.primary, preferred)) return own
  if (!hostPlans.has(preferred.provider)) return
  if (own) return own.primary.provider === preferred.provider ? own : undefined
  // A wolf without its own order, such as a new hire, uses its Pack's.
  const shared = Object.values(policies)
  return shared.find(policy => same(policy.primary, preferred)) ??
    shared.find(policy => policy.primary.provider === preferred.provider)
}
/** An agent’s backup order in a form another Pack’s new agent can use. Token Pass access belongs to one Pack. */
export function portableRecoveryPolicy(p: Pack, member: string, preferred: Selection): Policy | undefined {
  const policy = policyFor(p, member, preferred)
  if (!policy || policy.primary.provider === 'vercel-token-pass') return
  const portable = (order: Selection[]) => order.filter(({ provider }) => provider !== 'vercel-token-pass')
  return { ...policy, chat: portable(policy.chat), work: portable(policy.work) }
}
export function coolingDown(p: Pack, member: string, provider: string, now = Date.now()) {
  const until = p.one('select max(until) until from subscription_quota_cooldowns where provider=? and (member=? or ?)',
    provider,member,Number(hostPlans.has(provider))).until
  return typeof until === 'number' && until > now
}
function enabled(p: Pack, member: string, binding: Selection) {
  // Managed providers still need an enabled grant for this exact wolf. Native
  // account and local routes use their existing readiness checks at execution.
  return binding.provider !== 'vercel-token-pass' || !!p.rows(
    "select 1 from grants where member=? and scope='vercel-token-pass' and enabled=1", member,
  ).length
}
export function subscriptionBindingReady(p: Pack, member: string, binding: Selection) {
  return eligibleProviders.has(binding.provider) && enabled(p,member,binding) && !coolingDown(p,member,binding.provider)
}
export function noteSubscriptionQuota(p: Pack, member: string, binding: Selection, error: unknown) {
  const verified = error instanceof AntigravityQuotaError && String(binding.provider) === 'antigravity'
  const tokenPass = binding.provider === 'vercel-token-pass' && error instanceof Error &&
    error.message === 'Vercel Token Pass subscription allowance is exhausted.'
  const native = error instanceof NativeSubscriptionQuotaError && binding.provider === error.provider
  // A lost sign-in stops the plan for every wolf just as a used-up allowance does. The short wait lets work return soon after it is restored.
  const signedOut = error instanceof AccountSignedOut && String(binding.provider) === error.provider
  if (!verified && !tokenPass && !native && !signedOut) return false
  // Antigravity supplies a provider-confirmed reset. If no reset was provided,
  // retry the preferred subscription on a bounded cadence rather than guessing
  // its billing period or repeatedly hammering a depleted provider.
  const now = Date.now()
  const reset = (verified || native) && error.resetsAt ? error.resetsAt * 1000 : 0
  p.run('insert or replace into subscription_quota_cooldowns values(?,?,?)',member,binding.provider,Math.max(now + 5 * 60_000, reset))
  return true
}
export function nextRecoveryBinding(p: Pack, member: string, preferred: Selection, surface: Surface, excludedProvider?: string) {
  const policy = policyFor(p, member, preferred)
  if (!policy || !coolingDown(p, member, preferred.provider)) return
  return policy[surface].find(binding => binding.provider !== excludedProvider && !coolingDown(p, member, binding.provider) && enabled(p, member, binding))
}

// The plan each open chat is really answering on while its chosen one is over its
// limit. The chosen model stays saved, so clients need this to show the truth.
export function activeBackups(p: Pack) {
  const backups: Record<string, { provider: string; model: string; until: number }> = {}
  for (const thread of p.rows('select id,owner,binding from threads where peer is null and id in (select id from active_threads)')) {
    const preferred = bindingSchema.safeParse(parse(thread.binding))
    if (!preferred.success) continue
    const next = nextRecoveryBinding(p, thread.owner, preferred.data, 'chat')
    if (!next) continue
    const provider = preferred.data.provider
    const until = p.one('select max(until) until from subscription_quota_cooldowns where provider=? and (member=? or ?)',
      provider, thread.owner, Number(hostPlans.has(provider))).until
    backups[thread.id] = { provider: next.provider, model: next.model, until }
  }
  return backups
}

// A fresh provider session can safely repeat an unstarted model request. A
// task with tool activity or an external effect needs its current checkpoint
// and receipt reconciliation before a different harness can take over.
export function cleanRecoveryTask(p: Pack, task: { id: string; root: string }) {
  if (conversationHasUnconfirmedEffects(p, task.root)) return false
  return !p.rows(`select 1 from operations o join tasks t on t.id=o.task where t.root=?
    union all select 1 from kit_activity where root=?
    union all select 1 from tasks where root=? and id<>?
    union all select 1 from outbox where json_extract(body,'$.root')=?
    union all select 1 from conversation_deliveries d join tasks t on t.id=d.task where t.root=?
    union all select 1 from cards c join tasks t on t.id=c.task where t.root=? and c.state='pending'
    union all select 1 from segments s join tasks t on t.id=s.task where t.root=? and json_extract(s.binding,'$.provider') in ('antigravity','codex-local')
    limit 1`, task.root, task.root, task.root, task.id, task.root, task.root, task.root, task.root).length
}
// A job that has not called a tool, sent anything or asked for a decision has nothing to reconcile, whatever its
// teammates on the same request are doing.
function untouchedTask(p: Pack, task: string) {
  return !p.rows(`select 1 from operations where task=?
    union all select 1 from kit_activity k join segments s on s.id=k.run where s.task=?
    union all select 1 from conversation_deliveries where task=?
    union all select 1 from cards where task=? and state='pending'
    union all select 1 from segments where task=? and json_extract(binding,'$.provider') in ('antigravity','codex-local')
    limit 1`, task, task, task, task, task).length
}
// Started work may continue on the next plan once every recorded action has a
// known result: the new session receives those results. An action that may
// still be landing, an open decision or an untracked host-tool session keeps it
// in place. Gemini sessions only have Wolfpack's own tools, so they are tracked.
export function movableRecoveryTask(p: Pack, task: { id: string; root: string }) {
  if (untouchedTask(p, task.id)) return true
  if (conversationHasUnconfirmedEffects(p, task.root)) return false
  return !p.rows(`select 1 from operations o join tasks t on t.id=o.task where t.root=? and o.state='pending'
    union all select 1 from cards c join tasks t on t.id=c.task where t.root=? and c.state='pending'
      and coalesce(json_extract(c.scope,'$.assignmentQuestion'),0)=0
    union all select 1 from segments s where s.task=? and json_extract(s.binding,'$.provider')='codex-local'
    limit 1`, task.root, task.root, task.id).length
}
export function recoveryHandoff(p: Pack, task: string) {
  const moved = p.rows('select 1 from subscription_recovery_tasks where task=?',task).length > 0
  const restarted = !moved && p.rows(`select 1 from restart_interruptions r join tasks t on t.id=r.task
    where r.task=? and r.epoch=t.epoch-1 and r.outcome in ('paused','resumed')`,task).length > 0
  const resumed = !moved && !restarted && p.rows(`select 1 from run_stops s join tasks t on t.id=s.task
    where s.task=? and s.epoch=t.epoch-1 and s.resumed is not null`,task).length > 0
  if (!moved && !restarted && !resumed) return ''
  // The same GitHub tool can inspect a PR or write to it. Include the validated watch action, never raw arguments.
  // Keep the 40-call budget. Prefer actions that might have changed GitHub, then restore time order.
  const calls = p.rows(`select k.id receipt,k.tool,k.outcome,w.action,k.at,k.rowid seq from kit_activity k join segments s on s.id=k.run
    left join watch_work_steps w on w.invocation=k.id
    where s.task=? order by case when w.action not in ('inspect','check','diff','list') then 1 else 0 end desc,
    k.at desc,k.rowid desc limit 41`,task)
  const done = calls.slice(0,40).sort((a,b)=>a.at-b.at || a.seq-b.seq)
    .map(({receipt,tool,outcome,action}) => ({receipt,tool,outcome,...(action ? {action} : {})}))
  return done.length
    ? (moved ? '\nThis assignment moved to you because the previous model reached its plan limit or lost its sign-in.'
      : restarted ? '\nA Wolfpack restart paused this assignment and you are continuing it.'
        : '\nAn earlier attempt at this assignment stopped before it finished and you are continuing it.') +
      (calls.length>40 ? ' Some calls are omitted. Verify the current state before any write.' : '') +
      ' These tool calls already ran. Check what they changed, continue from there and do not repeat a completed write: ' +
      JSON.stringify(done)
    : ''
}
export function recoveryForTask(p: Pack, task: {id:string; root:string; owner:string}, preferred: Selection, excludedProvider?: string) {
  const stored = p.rows('select body from subscription_recovery_tasks where task=?',task.id)[0]
  const policy = policyFor(p,task.owner,preferred)
  const fallback = subscriptionAlternative.safeParse(parse(stored?.body))
  // The owner made the fallback's plan this wolf's own choice, so there is no other harness to fence off.
  // The record stays, so the next session still learns which actions already ran.
  const adopted = fallback.success && fallback.data.provider === preferred.provider && fallback.data.provider !== excludedProvider
  const row = adopted ? undefined : stored
  const pinned = subscriptionAlternative.safeParse(parse(row?.body))
  if (!row && !policy) return
  const authorized = pinned.success && pinned.data.provider !== excludedProvider && policy?.work.some(option=>same(option,pinned.data)) && enabled(p,task.owner,pinned.data)
  if (authorized && !coolingDown(p,task.owner,pinned.data.provider)) return {kind:'use',binding:pinned.data} as const
  // Revocation cannot silently open a different harness over already-started
  // work. Once every recorded action has a known result, a model that is allowed
  // now can continue from those results. Otherwise retain the pin so future
  // claims see the same fence after restart.
  if (row && !authorized && !cleanRecoveryTask(p,task)) {
    const allowed = movableRecoveryTask(p,task) ? nextRecoveryBinding(p,task.owner,preferred,'work',excludedProvider) ??
      (preferred.provider !== excludedProvider && subscriptionBindingReady(p,task.owner,preferred) ? preferred : undefined) : undefined
    if (allowed) {
      p.run('insert or replace into subscription_recovery_tasks values(?,?)',task.id,JSON.stringify(allowed))
      return {kind:'use',binding:allowed} as const
    }
    return {kind:'held',binding:pinned.success ? pinned.data : undefined} as const
  }
  if (!movableRecoveryTask(p,task)) return authorized ? {kind:'use',binding:pinned.data} as const : undefined
  const next = nextRecoveryBinding(p,task.owner,preferred,'work',excludedProvider)
  if (next) {
    p.run('insert or replace into subscription_recovery_tasks values(?,?)',task.id,JSON.stringify(next))
    return {kind:'use',binding:next} as const
  }
  if (authorized && !cleanRecoveryTask(p,task)) return {kind:'use',binding:pinned.data} as const
  if (row) p.run('delete from subscription_recovery_tasks where task=?',task.id)
}

/** Keep an agent’s personal recovery policy aligned when its primary model is switched via bind. */
export function realignRecoveryPolicyOnBind(p: Pack, member: string, nextPrimary: Selection) {
  if (!eligibleProviders.has(nextPrimary.provider)) return
  const row = p.rows('select body from subscription_recovery_policies where member=?', member)[0]
  if (!row) return
  let parsed: Policy
  try { parsed = policySchema.parse(JSON.parse(row.body)) } catch { return }
  if (same(parsed.primary, nextPrimary)) return
  const dedup = (order: Selection[]) => {
    const out: Selection[] = []
    for (const item of order) {
      if (item.provider === nextPrimary.provider) continue
      if (!out.some((x) => same(x, item))) out.push(item)
    }
    if (parsed.primary.provider !== nextPrimary.provider && !out.some((x) => x.provider === parsed.primary.provider)) {
      out.push(parsed.primary)
    }
    return out
  }
  const updated: Policy = { primary: nextPrimary, chat: dedup(parsed.chat), work: dedup(parsed.work) }
  p.run('insert or replace into subscription_recovery_policies values(?,?)', member, JSON.stringify(updated))
  return updated
}
