// Only typed, non-credential facts cross from the project or launcher into Pack context.
import { realpathSync } from 'node:fs'
export type ProjectFact = { kind: string; value: string; source: string }

export function webOrigin(value: string) {
  try {
    const url = new URL(value)
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.hostname.includes('$')
    )
      return url.origin
  } catch {}
}
// Manifest and GitHub homepages can point to a project under a shared host.
export function projectWebsite(value: string) {
  const origin = webOrigin(value)
  if (!origin) return
  const path = new URL(value).pathname
  if (path === '/') return origin
  if (
    path.length > 240 ||
    !path.split('/').every((segment) => /^[a-z\d._~-]{0,65}$/i.test(segment)) ||
    /(?:token|secret|password|github_pat_|gh[pousr]_|sk-|[a-f\d]{32,})/i.test(
      path,
    )
  )
    return origin
  return origin + path
}
const addresses = [
  'APP_URL',
  'PUBLIC_URL',
  'SITE_URL',
  'PUBLIC_SITE_URL',
  'NEXT_PUBLIC_APP_URL',
  'NEXT_PUBLIC_SITE_URL',
  'VITE_APP_URL',
  'VITE_SITE_URL',
  'NUXT_PUBLIC_SITE_URL',
  'RAILWAY_PUBLIC_DOMAIN',
  'VERCEL_PROJECT_PRODUCTION_URL',
  'VERCEL_URL',
  'DEPLOY_PRIME_URL',
  'DEPLOY_URL',
]
const metadata: Record<string, string> = {
  NODE_ENV: 'Environment',
  APP_ENV: 'Environment',
  VERCEL_ENV: 'Vercel environment',
  RAILWAY_PROJECT_NAME: 'Railway project',
  RAILWAY_SERVICE_NAME: 'Railway service',
  RAILWAY_ENVIRONMENT_NAME: 'Railway environment',
  FLY_APP_NAME: 'Fly app',
  GITHUB_REF_NAME: 'GitHub ref',
  CI_COMMIT_REF_NAME: 'GitLab ref',
  VERCEL_GIT_COMMIT_REF: 'Vercel Git ref',
  AWS_REGION: 'AWS region',
  FLY_REGION: 'Fly region',
}
const integrations: Record<string, string> = {
  DATABASE_URL: 'Database',
  POSTGRES_URL: 'PostgreSQL',
  REDIS_URL: 'Redis',
  SENTRY_DSN: 'Sentry',
  SENTRY_AUTH_TOKEN: 'Sentry',
  STRIPE_SECRET_KEY: 'Stripe',
  RAILWAY_TOKEN: 'Railway',
  FLY_API_TOKEN: 'Fly',
  VERCEL_TOKEN: 'Vercel',
  OPENAI_API_KEY: 'OpenAI',
  ANTHROPIC_API_KEY: 'Anthropic',
  GITHUB_TOKEN: 'GitHub',
  GH_TOKEN: 'GitHub',
  SUPABASE_URL: 'Supabase',
}
export function environmentFacts(
  env: Record<string, string | undefined>,
  source: string,
) {
  const facts: ProjectFact[] = []
  function add(kind: string, value: string | undefined, key: string) {
    if (value) facts.push({ kind, value, source: source + ' · ' + key })
  }
  for (const key of addresses) {
    const v = env[key]
    if (v)
      add(
        'Website',
        webOrigin(
          /DOMAIN$|^VERCEL_/.test(key) && !v.includes('://')
            ? 'https://' + v
            : v,
        ),
        key,
      )
  }
  for (const [key, kind] of Object.entries(metadata)) {
    const v = env[key]
    if (
      v &&
      /^[\w][\w./ -]{0,75}$/.test(v) &&
      !/^(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)|[\da-f]{32,}/i.test(v)
    )
      add(kind, v, key)
  }
  for (const key of ['GITHUB_REPOSITORY', 'VERCEL_GIT_REPO_SLUG']) {
    const v =
      key === 'GITHUB_REPOSITORY'
        ? env[key]
        : env.VERCEL_GIT_REPO_OWNER + '/' + env[key]
    if (
      v &&
      !v.includes('undefined') &&
      /^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(v) &&
      !v.endsWith('/..') &&
      !v.endsWith('/.')
    )
      add('Repository hint', 'https://github.com/' + v, key)
  }
  for (const [key, provider] of Object.entries(integrations))
    if (env[key]) add('Integration hint', provider, key)
  return facts
}
export function launcherFacts(homebase: string, env = process.env) {
  // A Finder launch has no project environment. Never apply another checkout's shell or CI context.
  const anchor =
    env.GITHUB_WORKSPACE || env.CI_PROJECT_DIR || env.INIT_CWD || env.PWD
  let match = false
  try {
    match = !!anchor && realpathSync(anchor) === homebase
  } catch {}
  return match ? environmentFacts(env, 'Launcher') : []
}
