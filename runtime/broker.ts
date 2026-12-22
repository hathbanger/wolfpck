import { createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { launcherFacts } from './project-environment.ts'
import { withRetries } from './provider-retry.ts'
import { checkBinding, providerRequest, providerRequestTimeout } from './providers.ts'
import { safeProviderErrors } from './provider-errors.ts'
import { context7Remote } from './toolkit/coding/context7.ts'

export type Args = Record<string, any>
export type Credential = (a: { pack: string; ref: string; member: string }, scope: string) => { value: string }
export type BrokerOp = (args: Args, signal: AbortSignal) => Promise<unknown>

const slug = /^[a-z0-9][a-z0-9_-]{0,79}$/

export function brokerError(e: unknown) {
  const message = e instanceof Error ? e.message : ''
  return safeProviderErrors.includes(message) ||
    /^(Provider returned HTTP \d{3}|Provider output withheld|Model unavailable in local Ollama|No desktop connected)$/.test(message)
    ? message
    : 'Connector unavailable or authorization declined'
}

async function verify(record: { value: string }) {
  const challenge = randomBytes(32)
  const mac = () => createHmac('sha256', record.value).update(challenge).digest('hex')
  const expected = mac()
  const server = createServer((req, res) => {
    res.writeHead(req.method === 'POST' && req.url === '/verify' && req.headers.authorization === expected ? 204 : 403).end()
  })
  try {
    await new Promise<void>((ok, bad) => server.once('error', bad).listen(0, '127.0.0.1', ok))
    const res = await fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/verify', {
      method: 'POST',
      headers: { authorization: mac() },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    if (res.status !== 204) throw Error('Verification denied')
    return { verified: true }
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

async function sentryIssues(a: Args, token: string) {
  if (![a.org, a.project].every((v) => slug.test(v))) throw Error('Invalid project')
  const url = new URL(`https://sentry.io/api/0/projects/${a.org}/${a.project}/issues/`)
  url.searchParams.set('limit', '15')
  if (a.deployment) url.searchParams.set('query', 'release:' + a.deployment)
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
    headers: { Authorization: 'Bearer ' + token },
  })
  if (!response.ok) throw Error('Connector unavailable')
  const issues = (await response.json()) as any[]
  return issues
    .slice(0, 15)
    .filter((i) => /^\d{1,24}$/.test(i.id) && i.project?.slug === a.project && Date.parse(i.lastSeen) >= (a.since ?? 0))
    .map((i) => ({
      id: i.id,
      count: Number(i.count) || 0,
      level: ['fatal', 'error', 'warning', 'info'].includes(i.level) ? i.level : 'unknown',
      lastSeen: Date.parse(i.lastSeen),
      link: 'https://sentry.io/issues/' + i.id + '/',
    }))
}

export function brokerOps(credential: Credential): Record<string, BrokerOp> {
  const key = (a: Args) => (['ollama', 'codex-local'].includes(a.binding.provider) ? '' : credential(a as any, a.binding.provider).value)
  return {
    verify: async (a) => verify(credential(a as any, 'connector.verify')),
    projectEnvironment: async (a) => launcherFacts(a.homebase),
    context7: async (a, signal) => {
      try {
        return await context7Remote(a.input, credential(a as any, 'toolkit.context7').value, AbortSignal.any([signal, AbortSignal.timeout(30000)]), !a.input)
      } catch (e: any) {
        return { failure: e.outcome || 'setup_required', message: e.outcome ? e.message : 'Check the approved Context7 credential.' }
      }
    },
    sentryIssues: async (a) => sentryIssues(a, credential(a as any, 'toolkit.sentry').value),
    railwayDeployments: async (a, signal) => {
      const { railwayDeployments } = await import('./railway-broker.ts')
      return railwayDeployments(a.projectId, a.environmentId, credential(a as any, 'toolkit.railway').value,
        AbortSignal.any([signal, AbortSignal.timeout(10000)]))
    },
    checkBinding: async (a) => checkBinding(a.binding, key(a)),
    provider: async (a, signal) => withRetries(
      () => providerRequest(a.binding, a.body, key(a), AbortSignal.any([signal, AbortSignal.timeout(providerRequestTimeout(a.binding.provider))])),
      a.beforeRetry, signal),
  }
}

export function broker(ops: Record<string, BrokerOp>, onFailure: (op: string, e: unknown) => void = () => {}) {
  return async (op: string, args: Args, signal = new AbortController().signal) => {
    const run = Object.hasOwn(ops, op) ? ops[op] : undefined
    if (!run) throw Error('Unsupported broker request')
    try {
      return await run(args, signal)
    } catch (e) {
      onFailure(op, e)
      throw Error(brokerError(e))
    }
  }
}
