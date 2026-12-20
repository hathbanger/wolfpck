import { z } from 'zod'
import { NativeSubscriptionQuotaError } from './provider-errors.ts'
import { bindingSchema, type Pack, uid } from './store.ts'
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
function parse(body: string | undefined): unknown {
  if (!body) return
  try { return JSON.parse(body) } catch { return }
}
function same(a: Selection, b: Selection) {
  return a.provider === b.provider && a.model === b.model && a.effort === b.effort
}
export function recoveryPolicies(p: Pack) {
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
function policyFor(p: Pack, member: string, preferred: Selection): Policy | undefined {
  const result = policySchema.safeParse(parse(p.rows('select body from subscription_recovery_policies where member=?', member)[0]?.body))
  return result.success && same(result.data.primary, preferred) ? result.data : undefined
}
function coolingDown(p: Pack, member: string, provider: string, now = Date.now()) {
  const until = p.rows('select until from subscription_quota_cooldowns where member=? and provider=?',member,provider)[0]?.until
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
  if (!verified && !tokenPass && !native) return false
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
export function recoveryForTask(p: Pack, task: {id:string; root:string; owner:string}, preferred: Selection, excludedProvider?: string) {
  const row = p.rows('select body from subscription_recovery_tasks where task=?',task.id)[0]
  const policy = policyFor(p,task.owner,preferred)
  if (!row && !policy) return
  const pinned = subscriptionAlternative.safeParse(parse(row?.body))
  const authorized = pinned.success && pinned.data.provider !== excludedProvider && policy?.work.some(option=>same(option,pinned.data)) && enabled(p,task.owner,pinned.data)
  if (authorized && !coolingDown(p,task.owner,pinned.data.provider)) return {kind:'use',binding:pinned.data} as const
  if (!cleanRecoveryTask(p,task)) {
    // Revocation cannot silently open a different harness over already-started
    // work. Retain the pin so future claims see the same fence after restart.
    if (authorized) return {kind:'use',binding:pinned.data} as const
    if (row) return {kind:'held',binding:pinned.success ? pinned.data : undefined} as const
    return
  }
  const next = nextRecoveryBinding(p,task.owner,preferred,'work',excludedProvider)
  if (next) {
    p.run('insert or replace into subscription_recovery_tasks values(?,?)',task.id,JSON.stringify(next))
    return {kind:'use',binding:next} as const
  }
  if (row) p.run('delete from subscription_recovery_tasks where task=?',task.id)
}
