import { externalEvidenceUrl, sentryItemLink } from './evidence-url.ts'
import { sentryResolutions, type SentryResolution } from '../pack-outcomes.ts'
import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Pack } from '../store.ts'
import { KitError, scrub, type Row } from './contracts.ts'

export const externalTools = [
  'sentry.issues',
  'sentry.mcp',
  'gog.drive',
  'gog.mail',
  'gog.calendar',
  'bird.posts',
] as const
type ExternalTool = (typeof externalTools)[number]
export function isExternal(tool: string): tool is ExternalTool {
  return (externalTools as readonly string[]).includes(tool)
}

const slug = /^[a-z0-9][a-z0-9_-]{0,79}$/
const issueId = /^(?:[1-9]\d{0,24}|[a-z0-9][a-z0-9_-]{0,90}-[a-z0-9]{1,16})$/i

function bareSentryIssue(value: string) {
  const clean = /^<(https:\/\/[^|>]+)(?:\|[^>]+)?>$/.exec(value.trim())?.[1] ?? value.trim()
  return issueId.test(clean) ? clean : sentryItemLink(clean.split(/[?#]/,1)[0])?.url
}

function issueReference(value: string, org: string) {
  const clean = bareSentryIssue(value)
  const ref = clean && sentryItemLink(issueId.test(clean) ? 'https://'+org+'.sentry.io/issues/'+clean : clean)
  if (!ref) throw new KitError('failed','Use a Sentry issue link, numeric ID or short ID.')
  if (ref.host !== org+'.sentry.io') throw new KitError('denied','That issue is outside this Pack’s connected Sentry organization.')
  return ref
}
const sentryPeriods = [
  ['1h', 1],
  ['24h', 24],
  ['7d', 168],
  ['14d', 336],
  ['30d', 720],
  ['90d', 2160],
] as const

export function sentryWindow(requested: string, query: string) {
  if (!/^[1-9]\d{0,2}[hd]$/.test(requested))
    throw Error('Choose a Sentry window between one hour and 90 days.')
  const hours = parseInt(requested, 10) * (requested.endsWith('d') ? 24 : 1)
  const window = sentryPeriods.find(([, max]) => max >= hours)
  if (!window) throw Error('Sentry issue search supports up to 90 days.')
  const term = query || 'is:unresolved'
  return {
    period: window[0],
    query: hours === window[1] ? term : '(' + term + ') lastSeen:-' + requested,
  }
}
export function sentryScope(input: string) {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw Error('Paste a Sentry issues link or a scoped Sentry MCP URL.')
  }
  const dashboard = /^([a-z0-9][a-z0-9-]{0,62})\.sentry\.io$/.exec(url.hostname)
  const mcp =
    url.hostname === 'mcp.sentry.dev' &&
    /^\/mcp\/([^/]+)(?:\/([^/]+))?\/?$/.exec(url.pathname)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    (!dashboard && !mcp)
  )
    throw Error(
      'Use an HTTPS organization link from sentry.io or mcp.sentry.dev.',
    )
  if (dashboard && !/^\/(?:issues\/?)?$/.test(url.pathname))
    throw Error('Open the Issues list in Sentry and copy its URL.')
  const org = dashboard?.[1] ?? (mcp && mcp[1])
  const projects = url.searchParams.getAll('project')
  if (projects.length > 1)
    throw Error('Choose one Sentry project or All Projects.')
  const project =
    (mcp && mcp[2]) || (projects[0] === '-1' ? '' : projects[0]) || ''
  const period = url.searchParams.get('statsPeriod') || '24h'
  if (
    !org ||
    !slug.test(org) ||
    (project && !slug.test(project)) ||
    !/^(?:[1-9]\d{0,2}[hd])$/.test(period)
  )
    throw Error('Check the Sentry organization, project and time window.')
  sentryWindow(period, '')
  const inspectIssues = [...new Set(url.searchParams.getAll('inspectIssue').map(value => issueReference(value,org).id.toUpperCase()))].sort()
  if (inspectIssues.length > 12) throw Error('Choose up to 12 explicitly allowed Sentry issues.')
  const canonical = new URL(
    mcp
      ? 'https://mcp.sentry.dev/mcp/' + org + (project ? '/' + project : '')
      : 'https://' + org + '.sentry.io/issues/',
  )
  if (!mcp) canonical.searchParams.set('project', project || '-1')
  canonical.searchParams.set('statsPeriod', period)
  for (const id of inspectIssues) canonical.searchParams.append('inspectIssue',id)
  return { org, project, period, inspectIssues, target: canonical.toString() }
}
export function executableDirs(home = userInfo().homedir) {
  const nvm = join(home, '.nvm', 'versions', 'node')
  let versions: string[] = []
  try {
    versions = readdirSync(nvm)
      .filter((version) => /^v\d+\.\d+\.\d+$/.test(version))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((version) => join(nvm, version, 'bin'))
  } catch {}
  return ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local/bin'), ...versions, '/usr/bin', '/bin']
}
export function executable(name: string) {
  return executableDirs()
    .map((d) => join(d, name))
    .find((path) => {
      try {
        accessSync(path, constants.X_OK)
        return statSync(path).isFile()
      } catch {
        return false
      }
    })
}
const birdBinary = () => executable('bird') ?? executable('birdclaw')
const gitTools = ['github.create_issue', 'github.issues', 'github.repository', 'github.issue_update', 'github.pull_request']
export function connectionRecord(row?: Row) {
  // Older Packs recorded a failing project test as a broken GitHub connection.
  if (row?.tool === 'github.pull_request' && row.health === 'failed' && row.detail?.startsWith('Isolated test failed:'))
    return { ...row, health: null, checked: null, detail: null }
  return row
}
export function integrationSettings(p: Pack) {
  const rows = p.rows('select * from kit_integrations')
  const disabled = new Set(
    p.rows('select tool from kit_disabled').map((r) => r.tool),
  )
  return [...externalTools, ...gitTools].map((tool) => {
    const row = connectionRecord(rows.find((r) => r.tool === tool))
    const installed =
      tool.startsWith('sentry.') ||
      !!(tool === 'bird.posts'
        ? birdBinary()
        : executable(tool.startsWith('gog.') ? 'gog' : 'gh'))
    return {
      tool,
      configured: !!row || gitTools.includes(tool),
      enabled: !disabled.has(tool),
      target: row?.target ?? '',
      installed,
      provider:
        tool === 'bird.posts' && birdBinary()?.endsWith('/birdclaw')
          ? 'Birdclaw (local cache)'
          : undefined,
      checked: row?.checked ?? null,
      health: row?.health ?? null,
      detail: row?.detail ?? null,
    }
  })
}
export function configureIntegration(
  p: Pack,
  tool: string,
  raw: unknown,
  remove: boolean,
) {
  if (!gitTools.includes(tool) && !isExternal(tool))
    throw Error('Unknown Pack integration.')
  if (remove) {
    p.run('delete from kit_integrations where tool=?', tool)
    p.run('insert or ignore into kit_disabled values(?)', tool)
    return
  }
  let target = z
    .string()
    .trim()
    .max(2048)
    .parse(raw ?? '')
  if (tool.startsWith('sentry.')) {
    const scope = sentryScope(target)
    if (tool === 'sentry.mcp' && /^\d+$/.test(scope.project))
      throw Error('Use an organization link or an MCP link with the Sentry project slug.')
    target = scope.target
  }
  if (tool.startsWith('gog.') && !z.email().safeParse(target).success)
    throw Error('Enter the email of an account signed into gog.')
  if (tool === 'bird.posts') {
    target = target.replace(/^@/, '').toLowerCase()
    if (!/^[a-z0-9_]{1,15}$/.test(target))
      throw Error(
        'Enter an X handle with up to 15 letters, numbers or underscores.',
      )
  }
  if (gitTools.includes(tool)) target = ''
  p.run(
    'insert or replace into kit_integrations(tool,target,revision) values(?,?,?)',
    tool,
    target,
    randomUUID(),
  )
  p.run('delete from kit_disabled where tool=?', tool)
}
const text = (s: unknown, limit = 250) =>
  typeof s === 'string'
    ? scrub(s)
        .replace(/[\x00-\x1f]/g, ' ')
        .slice(0, limit)
    : ''
type Item = { title: string; url: string; detail: string }
const loginHint =
  'Sign in with sentry auth login --read-only (or npx @sentry/mcp-server@0.51.0 auth login --read-only), then test again.'
function setup(detail: string): never {
  throw new KitError('setup_required', detail)
}
const exec = promisify(execFile)
const require = createRequire(import.meta.url)
export const binEnv = () => ({
  HOME: userInfo().homedir,
  PATH: executableDirs().join(':'),
  NO_COLOR: '1',
  CI: '1',
})
async function list(bin: string, args: string[], signal: AbortSignal) {
  const { stdout } = await exec(bin, args, {
    env: { ...binEnv(), BIRDCLAW_BACKUP_AUTO_SYNC: '0' },
    cwd: userInfo().homedir,
    signal,
    timeout: 18000,
    maxBuffer: 1024 * 1024,
  })
  return JSON.parse(stdout)
}

export async function searchBirdSkills(query:string,signal:AbortSignal,run=list,
  executables={bird:executable('birdclaw'),xurl:executable('xurl')}) {
  if (!executables.bird || !executables.xurl) setup('Install Birdclaw and its xurl transport to search recent X posts.')
  let status:Row
  try {
    status=await run(executables.bird,['--json','auth','status'],signal)
  } catch {
    signal.throwIfAborted()
    setup('Birdclaw could not check its X connection.')
  }
  if (status.availableTransport!=='xurl') setup('Connect your X account to Birdclaw through xurl to search live posts.')
  const params=new URLSearchParams({query:query+' -is:retweet -is:reply','max_results':'10',
    'tweet.fields':'created_at,author_id,public_metrics','user.fields':'username',expansions:'author_id'})
  let data:Row
  try {
    data=await run(executables.xurl,['--auth','oauth2','/2/tweets/search/recent?'+params],signal)
    if (data.errors?.length && !Array.isArray(data.data)) throw Error('X search was rejected')
  } catch {
    signal.throwIfAborted()
    throw new KitError('failed','X recent search is unavailable. Check the Birdclaw sign-in and its search access.')
  }
  const authors=new Map<string,string>((Array.isArray(data.includes?.users) ? data.includes.users : [])
    .flatMap((user:Row)=>/^[a-z0-9_]{1,15}$/i.test(user.username ?? '') ? [[String(user.id),user.username]] : []))
  const items=(Array.isArray(data.data) ? data.data : []).slice(0,10).flatMap((post:Row)=>{
    const id=String(post.id ?? '')
    if (!/^\d{1,24}$/.test(id)) return []
    const author=authors.get(String(post.author_id))
    return [{title:text(post.text,500),url:author ? 'https://x.com/'+author+'/status/'+id : 'https://x.com/i/web/status/'+id,
      author,createdAt:text(post.created_at,32),likes:Number.isSafeInteger(post.public_metrics?.like_count) ? post.public_metrics.like_count : null}]
  })
  return {provider:'Birdclaw · signed-in X recent search',items}
}
type SentryCall = (name: string, args: Row, timeout?: number) => Promise<Row>
type SentryConnection = <T>(org:string, project:string, signal:AbortSignal, read:(call:SentryCall)=>Promise<T>) => Promise<T>

export async function withSentryClient<T>(org: string, project: string, signal: AbortSignal,
  mode: 'inspect' | 'all', operation: (client: Client) => Promise<T>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      require.resolve('@sentry/mcp-server/dist/sentry-mcp.cjs'),
      'mcp',
      org + '/' + project,
      ...(mode === 'all' ? ['--all-skills'] : ['--skills','inspect']),
    ],
    env: {
      ...binEnv(),
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    },
    cwd: userInfo().homedir,
    stderr: 'ignore',
    maxBufferSize: 1024 * 1024,
  })
  const client = new Client({ name: 'wolfpack', version: '1' })
  try {
    await client.connect(transport, { signal, timeout: 10000 })
    return await operation(client)
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof KitError) throw e
    throw new KitError('failed', mode === 'inspect'
      ? 'Could not read Sentry issues. Test the Sentry connection in Edit Pack and check the selected project and network.'
      : 'Could not connect to Sentry MCP. Check the Sentry CLI sign-in and the selected project.')
  } finally {
    await client.close()
  }
}

const withSentry: SentryConnection = (org,project,signal,read) =>
  withSentryClient(org,project,signal,'inspect',async client => {
    const tools = await client.listTools({}, { signal })
    return await read(async (name,args,timeout = 16_000) => {
      if (!tools.tools.some(tool => tool.name === name))
        setup('The Sentry MCP server did not advertise '+name+'.')
      const r = await client.callTool({name,arguments:args},undefined,{signal,timeout})
      const body = Array.isArray(r.content)
        ? r.content.find((b) => b.type === 'text')?.text
        : ''
      if (r.isError && typeof body === 'string') {
        if (/outside the active project constraint/i.test(body))
          throw new KitError('denied','That issue is outside this Pack’s configured Sentry project.')
        if (
          /401|unauthenticated|not authenticated|sign in|login required/i.test(
            body,
          )
        )
          setup(loginHint)
        if (/429|rate limit/i.test(body))
          throw new KitError(
            'failed',
            'Sentry rate-limited this check. Retry after the provider cooldown.',
          )
        if (
          /input validation|invalid arguments|invalid query|search syntax/i.test(
            body,
          )
        )
          throw new KitError(
            'failed',
            'Sentry rejected the request. Check the issue reference or search parameters.',
          )
      }
      if (r.isError || typeof body !== 'string')
        throw Error('Sentry query failed')
      return JSON.parse(body)
    })
  })

async function sentryIssues(target: string, query: string, signal: AbortSignal, limit = 12, days?: number) {
  const { org, project, period: configuredPeriod } = sentryScope(target)
  const period = days ? days + 'd' : configuredPeriod
  const isId = /^\d+$/.test(project)
  return withSentry(org,isId ? '' : project,signal,async call => {
    const data = await call('search_issues',{
      ...sentryWindow(period,query),limit,fresh:true,
      ...(limit > 12 ? {sort:'recommended'} : {}),
      ...(isId ? {projectSlugOrId:project} : {}),
    })
    if (!Array.isArray(data.issues)) throw Error('Unexpected issue result')
    const items: Item[] = data.issues.slice(0, limit).map((i: Row) => {
      if (project && !isId && i.projectSlug !== project)
        throw Error('Unexpected project')
      const url =
        externalEvidenceUrl(i.url) &&
        i.url.startsWith('https://' + org + '.sentry.io/issues/')
          ? i.url
          : ''
      return {
        title: text(i.shortId, 60) + ' · ' + text(i.title),
        url,
        detail: [text(i.projectSlug), text(i.status), text(i.lastSeen)]
          .filter(Boolean)
          .join(' · '),
      }
    })
    return {
      provider: 'Sentry MCP',
      scope: org + '/' + (project || 'all projects') + ' · ' + period,
      items,
    }
  })
}

export async function readSentryIssue(target: string, issue: string, signal: AbortSignal, connect = withSentry) {
  const {org, project, inspectIssues} = sentryScope(target)
  const ref = issueReference(issue,org)
  const allowedLink = inspectIssues.includes(ref.id.toUpperCase())
  const numericProject = /^\d+$/.test(project)
  const mcpProject = allowedLink || numericProject ? '' : project
  return connect(org,mcpProject,signal,async call => {
    const data = await call('get_sentry_resource',{url:ref.url,fresh:true})
    const item = data.issue
    const actual = sentryItemLink(item?.url)
    if (!actual || actual.host !== ref.host || !slug.test(item.project ?? '') ||
      (!/^\d+$/.test(ref.id) && ref.id.toUpperCase() !== item.shortId?.toUpperCase()))
      throw new KitError('failed','Sentry did not return the requested issue.')
    if (project && !allowedLink) {
      const expected = numericProject
        ? (await call('find_projects',{query:project,fresh:true})).projects?.some((row:Row) => row.slug === item.project)
        : item.project === project
      if (!expected) throw new KitError('denied','That issue is outside this Pack’s configured Sentry project.')
    }
    const event = data.event
    const tag = (key: string) => text(Array.isArray(event?.tags) ? event.tags.find((t: Row) => t.key === key)?.value : '',100)
    const count = (value: unknown, label: string) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value+' '+label : ''
    const title = text(item.shortId,60)+' · '+text(item.title)
    let resolutions: SentryResolution[] = []
    const sameIdentifier = actual.id.toUpperCase() === ref.id.toUpperCase()
    // Links separately allowed for inspection are not part of the Pack's outcome scope.
    if (!allowedLink && (!numericProject || sameIdentifier) && item.status === 'resolved') {
      try {
        const history = await call('get_issue_activity',{issueUrl:ref.url,includeComments:false,limit:25},5_000)
        resolutions = sentryResolutions(history,org,ref.id,sameIdentifier ? title : undefined)
      } catch {
        signal.throwIfAborted()
        // An unavailable activity feed must not discard the exact issue read.
      }
    }
    return {
      provider:'Sentry MCP',
      scope:org+'/'+item.project+' · exact issue',
      resolutions,
      items:[{
        title,
        url:ref.url,
        ...(item.status && {status:text(item.status,40)}),
        detail:[text(item.project),text(item.status),text(item.substatus),count(item.occurrences,'events'),
          count(item.usersImpacted,'affected users'),item.firstSeen && 'First seen '+text(item.firstSeen,35),
          item.lastSeen && 'Last seen '+text(item.lastSeen,35),tag('environment') && 'Environment '+tag('environment'),
          tag('release') && 'Latest event release '+tag('release'),tag('console.surface') && 'Surface '+tag('console.surface'),
          item.assignedTo && 'Assigned to '+text(item.assignedTo,100)].filter(Boolean).join(' · '),
      }],
    }
  })
}

export async function runIntegration(
  tool: Exclude<ExternalTool,'sentry.mcp'>,
  target: string,
  input: Row,
  signal: AbortSignal,
  onSentryResolution?: (resolutions: SentryResolution[]) => void,
) {
  if (tool === 'sentry.issues') {
    const query: string = input.query?.trim() ?? ''
    const referenced = /^issue:([^\s]+)$/i.exec(query)?.[1] ?? (/^<?https:\/\//.test(query) ? query : '')
    const issue = input.issue ?? bareSentryIssue(referenced)
    if (!issue) return sentryIssues(target,query,signal,input.limit,input.lookbackDays)
    const { resolutions, ...data } = await readSentryIssue(target,issue,signal)
    onSentryResolution?.(resolutions)
    return data
  }
  if (tool === 'gog.mail' || tool === 'gog.calendar') {
    const bin = executable('gog')
    if (!bin) setup('Install gogcli and sign in to the chosen account.')
    const calendar = tool === 'gog.calendar'
    try {
      const args = [
        '--account',
        target,
        '--json',
        '--no-input',
        '--readonly',
        ...(calendar
          ? [
              'calendar',
              'events',
              'primary',
              '--days',
              String(input.days ?? 3),
              '--max',
              '10',
              '--fields',
              'items(id,summary,start,end),nextPageToken',
            ]
          : [
              'gmail',
              'search',
              '--max',
              '10',
              '--',
              input.query || 'in:inbox newer_than:7d',
            ]),
      ]
      const data = await list(bin, args, signal)
      const items = calendar ? (data.events ?? data.items) : data.threads
      if (!Array.isArray(items)) throw Error()
      return {
        provider: calendar ? 'Google Calendar' : 'Gmail',
        scope: target,
        items: items.slice(0, 10).map((r: Row) => ({
          title: text(calendar ? r.summary : r.subject) || '(Untitled)',
          url: '',
          detail: calendar
            ? text(r.start?.dateTime ?? r.start?.date)
            : [text(r.date), text(r.from)].filter(Boolean).join(' · '),
        })),
      }
    } catch {
      signal.throwIfAborted()
      throw new KitError(
        'failed',
        'Could not read ' +
          (calendar ? 'Calendar' : 'Gmail') +
          '. Check the selected account and its gog authorization.',
      )
    }
  }
  if (tool === 'gog.drive') {
    const bin = executable('gog')
    if (!bin)
      setup(
        'Install gogcli, sign in to the selected Google account, then test again.',
      )
    try {
      const args = [
        '--account',
        target,
        '--json',
        '--no-input',
        '--readonly',
        'drive',
        ...(input.query ? ['search'] : ['ls']),
        '--max',
        '10',
        '--fields',
        'nextPageToken,files(id,name,mimeType,modifiedTime)',
        ...(input.query ? ['--', input.query] : []),
      ]
      const result = await list(bin, args, signal)
      if (!Array.isArray(result.files)) throw Error('Unsupported gog result')
      return {
        provider: 'Google Drive · gog',
        scope: target,
        items: result.files.slice(0, 10).map((f: Row) => ({
          title: text(f.name),
          detail: text(f.mimeType) + ' · ' + text(f.modifiedTime),
          url: /^[\w-]{1,200}$/.test(f.id)
            ? 'https://drive.google.com/open?id=' + f.id
            : '',
        })),
      }
    } catch {
      signal.throwIfAborted()
      throw new KitError(
        'failed',
        'Drive could not be read. Check the account, gog Drive authorization, and support for --readonly.',
      )
    }
  }
  const bin = birdBinary()
  if (!bin)
    setup(
      'Install bird or Birdclaw, configure its local account, then test again.',
    )
  const cached = bin.endsWith('/birdclaw')
  try {
    const data = await list(
      bin,
      cached
        ? [
            '--json',
            'search',
            'tweets',
            '--resource',
            'authored',
            '--account',
            target,
            '--limit',
            '10',
          ]
        : ['user-tweets', '@' + target, '-n', '10', '--json'],
      signal,
    )
    const posts = Array.isArray(data)
      ? data
      : (data.tweets ?? data.rows ?? data.items)
    if (!Array.isArray(posts)) throw Error('Unexpected post result')
    const items: Item[] = posts.slice(0, 10).flatMap((post: Row) => {
      const id = String(post.id ?? post.tweetId ?? '')
      const author = String(
        post.author?.username ??
          post.author?.handle ??
          post.authorUsername ??
          post.username ??
          '',
      )
        .replace(/^@/, '')
        .toLowerCase()
      if (author !== target || !/^\d{1,24}$/.test(id)) return []
      return [
        {
          title: text(post.text, 400),
          url: 'https://x.com/' + target + '/status/' + id,
          detail: text(post.createdAt),
        },
      ]
    })
    return {
      provider: cached ? 'Birdclaw · cached authored posts' : 'Bird · X posts',
      scope: '@' + target,
      items,
    }
  } catch {
    signal.throwIfAborted()
    throw new KitError(
      'failed',
      cached
        ? 'Check that this account has a configured Birdclaw cache.'
        : 'Check the local Bird sign-in and the selected public handle.',
    )
  }
}

export async function signedInGoogle() {
  const bin = executable('gog')
  if (!bin) throw Error('Install gogcli to connect Google Workspace.')
  const data = await list(
    bin,
    ['auth', 'list', '--json', '--no-input'],
    AbortSignal.timeout(10000),
  )
  const accounts = (data.accounts ?? []).filter(
    (r: Row) => z.email().safeParse(r.email).success,
  )
  if (accounts.length !== 1)
    throw Error(
      'Choose the intended Google account in the integration settings.',
    )
  const account = accounts[0],
    services = new Set(account.services ?? [])
  const ids = Object.entries({
    gmail: 'gog.mail',
    calendar: 'gog.calendar',
    drive: 'gog.drive',
  })
    .filter(([service]) => services.has(service))
    .map(([, tool]) => tool)
  if (!ids.length)
    throw Error(
      'Authorize Gmail, Calendar, or Drive in gog, then connect again.',
    )
  return { email: account.email, ids }
}
