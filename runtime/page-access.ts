import { z } from 'zod'

const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const domain = /^@(?:[a-z0-9-]+\.)+[a-z]{2,}$/
const login = /^github:[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/
const org = /^github-org:[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/

export const audienceRule = z.string().trim().toLowerCase().max(320).refine(
  (rule) => /^account:[a-f0-9]{64}$/.test(rule) || rule === 'owner' || email.test(rule) || domain.test(rule) || login.test(rule) || org.test(rule),
  'Use an email (ada@example.com), a domain (@example.com), github:<login>, github-org:<org> or owner',
)

const rules = z.array(audienceRule).max(200).transform((entries) => [...new Set(entries)])
// A claimed account and an independent Pack rule must both match at sign-in.
// Keep these separate from direct grants, including subsequent owner approvals.
const packReaders = z.object({
  accounts: z.array(z.string().regex(/^account:[a-f0-9]{64}$/)).min(1).max(200),
  rules,
})
export const pageAccess = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('link') }),
  z.object({ mode: z.literal('signed-in'), allow: rules, packReaders: packReaders.optional(), members: z.literal(false).optional() }),
])
export type PageAccess = z.infer<typeof pageAccess>
export const linkAccess: PageAccess = { mode: 'link' }

export type Viewer = {
  provider: 'google' | 'github'
  subject: string
  account?: string
  email?: string
  emails?: string[]
  hostedDomain?: string
  login?: string
  orgs?: string[]
  name?: string
  picture?: string
}

export function parseAccess(raw: unknown): PageAccess | undefined {
  if (raw === null || raw === undefined || raw === '') return
  const parsed = pageAccess.safeParse(typeof raw === 'string' ? safeJson(raw) : raw)
  return parsed.success ? parsed.data : undefined
}

function safeJson(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function effectiveAccess(...levels: unknown[]): PageAccess {
  for (const level of levels) {
    const access = parseAccess(level)
    if (access) return access
  }
  return linkAccess
}

export function viewerEmails(viewer: Viewer) {
  return [...new Set([viewer.email, ...(viewer.emails ?? [])].filter((e): e is string => !!e).map((e) => e.toLowerCase()))]
}

export function matchesRule(rule: string, viewer: Viewer, owner: readonly string[] = []): boolean {
  if (rule.startsWith('account:')) return rule === viewer.account
  if (rule === 'owner') return owner.some((r) => r !== 'owner' && matchesRule(r, viewer))
  const emails = viewerEmails(viewer)
  if (rule.startsWith('github-org:')) return viewer.provider === 'github' && (viewer.orgs ?? []).some((o) => o.toLowerCase() === rule.slice(11))
  if (rule.startsWith('github:')) return viewer.provider === 'github' && viewer.login?.toLowerCase() === rule.slice(7)
  if (rule.startsWith('@')) {
    const host = rule.slice(1)
    if (viewer.provider === 'google' && viewer.hostedDomain) return viewer.hostedDomain.toLowerCase() === host
    return emails.some((e) => e.endsWith('@' + host))
  }
  return emails.includes(rule)
}

export function allows(access: PageAccess, viewer: Viewer | undefined, owner: readonly string[] = []) {
  if (access.mode === 'link') return true
  if (!viewer) return false
  if (matchesRule('owner',viewer,owner) || access.allow.some(rule => matchesRule(rule,viewer,owner))) return true
  return !!(viewer.account && access.packReaders?.accounts.includes(viewer.account) &&
    access.packReaders.rules.some(rule => matchesRule(rule,viewer,owner)))
}

/** Pack members open its signed-in pages unless someone marked the page confidential or only for named people. */
export function openToMembers(access: PageAccess, confidential: unknown) {
  return access.mode === 'signed-in' && access.members !== false && confidential !== true && confidential !== 1
}

export function narrows(base: PageAccess, next: PageAccess) {
  if (base.mode === 'link') return true
  if (next.mode === 'link') return false
  return [...next.allow, ...(next.packReaders?.rules ?? [])].every((rule) => rule === 'owner' || base.allow.includes(rule) ||
    (email.test(rule) && base.allow.includes('@' + rule.split('@')[1])))
}

export function describeAccess(access: PageAccess, members = false) {
  if (access.mode === 'link') return 'Anyone with the link'
  const people = access.allow.filter((r) => r !== 'owner').map(r=>r.startsWith('account:') ? 'direct recipient' : r)
  if (access.packReaders) people.push('verified Pack readers')
  if (members) people.unshift('Pack members')
  return people.length ? `Signed in: ${people.join(', ')}` : 'Only you'
}
