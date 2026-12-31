import { githubItemLink } from './evidence-url.ts'
import { canReadFullJobLog, failedStepExcerpts, jobLogPage } from './github-job-log.ts'
import { movedSince, pinnedRevision, pinRevision } from './read-pins.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { githubReads } from './github-cache.ts'
import { githubBody, githubLimitError, noteRefusal, spentGithubLimit } from './github-limit.ts'
import { promises as fs } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { githubSlug, checkoutRemotes } from '../team-evidence.ts'
import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import { executable, executableDirs } from './integrations.ts'
import { approvedRoot, approvedScratch, allowedSources, inScratch } from './sources.ts'
import { failure, KitError, deny, scrub, type Principal, type Row } from './contracts.ts'
import { wholeName } from '../credential-redaction.ts'

export const branchPattern =
  /^(?![-./])(?!.*(?:\.\.|\/\/|@\{|\.lock(?:\/|$)))[a-zA-Z0-9_./-]{1,160}(?<![./])$/
const oid = /^[a-f0-9]{40}$/
export class ReviewFileDenied extends KitError {
  path: string
  constructor(path: string, message: string) {
    super('denied',message)
    this.path = path
  }
}
const nameDistance = (a: string, b: string) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}
export const missingPathReason = 'This path does not exist at the selected revision.'
/** Names in the last folder that exists, so a wrong path comes back with a path that works. */
export class MissingPath extends KitError {
  readonly near: string
  constructor(folder: string, wanted: string, names: string[], elsewhere: string[] = [], workflow = false) {
    const stem = wanted.toLowerCase()
    const close = names
      .map((name) => {
        const plain = name.replace(/\/$/, '').toLowerCase()
        const contains = plain.includes(stem) || (plain.length > 3 && stem.includes(plain))
        const distance = contains ? 1 : nameDistance(stem.slice(0, 80), plain.slice(0, 80))
        return { name, distance }
      })
      .filter(({ distance }) => distance <= Math.max(1, stem.length / 3))
      .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
      .slice(0, 3)
      .map(({ name }) => (folder ? folder + '/' : '') + name)
    const workflows = workflow && folder === '.github/workflows'
      ? names.filter(name => /\.ya?ml$/i.test(name)).sort().slice(0, 5)
      : []
    const suggestions = elsewhere.length
      ? ' Same name elsewhere: ' + elsewhere.slice(0, 3).join(', ') + '.'
      : close.length
      ? ' Closest paths: ' + close.join(', ') + '.'
      : workflows.length
      ? ' Workflows here include ' + workflows.join(', ') + '.'
      : workflow
      ? ''
      : ' List ' + (folder || 'the top folder') + ' to see what is there.'
    const near = workflow
      ? suggestions + ' Required workflows can be defined in another repository. Check the source of the required workflow.'
      : suggestions
    super('failed', missingPathReason + near)
    this.near = near
  }
}
export function reviewScriptPath(path: string) {
  return /^\.claude\/skills\/[\w-]+\/scripts\/(?:[\w-]+\/)*[\w.-]+\.(?:[cm]?[jt]s|py|sh)$/.test(path)
}
export function changesetPath(path: string) {
  return /^\.changeset\/[a-z0-9][a-z0-9-]{0,80}\.md$/.test(path)
}
// The write rule. Reading has its own, wider rule in readablePath.
// If this lets a repair succeed where it used to stop, raise edit in runtime/apps/repair-restarts.ts so held repairs try again.
export function editablePath(path: string, reviewed?: ReadonlySet<string>) {
  if (/^\.github\/(?:workflows|actions)(?:\/|$)/i.test(path))
    throw new ReviewFileDenied(
      path,
      'Workflows and actions cannot be edited here, because a branch push can run them with secrets before review. Put the patch in your reply instead.',
    )
  const relative = changesetPath(path) ? path.slice(1) : reviewed?.has(path) && reviewScriptPath(path) ? path.slice('.claude/'.length) : path
  if (
    !path ||
    path.length > 360 ||
    relative
      .split('/')
      .some(
        (part) =>
          !part ||
          part.startsWith('.') ||
          /^(?:node_modules|vendor|credentials?|secrets?|keychains?|auth\.json)$/i.test(
            part,
          ) ||
          /(?:^|[._-])(?:private-key|access-token|credentials?|secret)(?:[._-]|$)|\.(?:pem|key|p12|pfx)$/i.test(
            part,
          ) ||
          !/^[a-zA-Z0-9_@+()\[\] -][a-zA-Z0-9_@+().\[\] -]*$/.test(part),
      )
  )
    throw new ReviewFileDenied(
      path,
      'Choose a regular project source, test, or documentation path. Use a repository-relative path. If the intended file is restricted, leave it unchanged and report the blocked edit.',
    )
  return path
}
export const environment = () => ({
  HOME: userInfo().homedir,
  PATH: ['/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin', ...executableDirs()].join(':'),
  LC_ALL: 'C',
  GH_HOST: 'github.com',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_ALLOW_PROTOCOL: 'https',
  GIT_LFS_SKIP_SMUDGE: '1',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
})
export type ProviderCommand = (
  file: string,
  args: string[],
  cwd: string,
) => Promise<string>
// gh exits 4, or GitHub answers 401, when the host's own sign-in is missing or expired.
export function githubSignInError(error: unknown) {
  const failure = error as { code?: unknown; stderr?: string } | undefined
  if (failure?.code !== 4 && !/\bHTTP 401\b|\bgh auth login\b/.test(String(failure?.stderr ?? ''))) return
  return new KitError(
    'setup_required',
    'Missing GitHub access: the GitHub CLI on the computer running Wolfpack is not signed in to github.com, or its sign-in expired. ' +
      'Reconnect: run `gh auth login --hostname github.com` on that computer, then retry. Report this job as blocked, not completed.',
  )
}

export async function ghBin() {
  const file = executable('gh')
  if (file) return file
  throw new KitError(
    'setup_required',
    'Install GitHub CLI and sign in with repository access.',
  )
}
export function checkProjectDirectoryScope(
  p: Pack,
  c: Principal,
  input: Row,
  resources: Set<string>,
) {
  const root = storedWorkspace(p).homebase
  if (!root)
    throw new KitError(
      'setup_required',
      'No project directory is set for this Pack. Ask the owner to select the repository checkout as the Pack homebase, then retry. Changing GitHub permissions will not set the homebase.',
    )
  const dir = join(root, input.directory || '.')
  if (dir !== root && !dir.startsWith(root+'/'))
    throw new KitError('denied','Choose a directory inside the Pack homebase.','context')
  const allowed = new Set(allowedSources(p, c).map((s) => s.id))
  for (const s of p.rows(
    "select id,location from kit_sources where kind='disk'",
  )) {
    if (
      dir === s.location ||
      dir.startsWith(s.location + '/') ||
      s.location.startsWith(dir + '/')
    ) {
      if (!allowed.has(s.id)) throw new KitError('denied','This assignment cannot access the selected project directory. Use an approved project source.','context')
      resources.add(s.id)
    }
  }
  return dir
}
const missingPath = (error: unknown) => ['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code ?? '')
export async function projectDirectory(p: Pack,c: Principal,input: Row,resources: Set<string>,scratch = false) {
  const dir = checkProjectDirectoryScope(p,c,input,resources)
  const home = storedWorkspace(p).homebase
  const root = await (scratch && inScratch(home,dir) ? approvedScratch(p,home,dir) : approvedRoot(p,dir)).catch(async error => {
    if (!missingPath(error)) throw error
    const mounted = await fs.stat(storedWorkspace(p).homebase).then(() => true, () => false)
    throw mounted
      ? new KitError('failed','This directory does not exist in the Pack homebase. Omit directory to use the homebase, or choose an existing subdirectory.')
      : new KitError('setup_required','The Pack homebase is unavailable. Check that its folder still exists and is mounted.')
  })
  if (root!==dir) deny()
  if (checkProjectDirectoryScope(p,c,input,resources)!==dir) deny()
  return dir
}

export async function repository(
  p: Pack,
  c: Principal,
  input: Row,
  signal: AbortSignal,
  resources: Set<string>,
  resolveRemotes = checkoutRemotes,
) {
  const dir = await projectDirectory(p, c, input, resources)
  const remotes = await resolveRemotes(dir, signal)
  const repo = (remotes.find((r) => r.name === 'origin') ?? remotes[0])?.github
  if (!repo || githubSlug('https://github.com/' + repo) !== repo)
    throw new KitError(
      'setup_required',
      'Choose a homebase or project subdirectory with a GitHub remote.',
    )
  if (c.authenticatedIssue && !c.authenticatedIssue.url.toLowerCase().startsWith('https://github.com/'+repo.toLowerCase()+'/issues/'))
    throw new KitError('denied','Use the exact repository authorized for this issue handoff.')
  if (c.telegramOwnerRepository && repo.toLowerCase() !== c.telegramOwnerRepository)
    throw new KitError('denied','Choose the Telegram owner’s configured repository.')
  if (c.slackOperator && repo.toLowerCase() !== c.slackOperator.repository)
    throw new KitError('denied','Choose the Slack channel’s configured repository.')
  return repo
}

// The read rule. Dot names are refused unless listed here.
const projectConfig = new Set([
  '.gitignore', '.gitattributes', '.editorconfig', '.dockerignore',
  '.prettierignore', '.prettierrc', '.nvmrc', '.node-version',
])
const codeFile = /\.(?:[cm]?[jt]sx?|swift|py|rb|go|rs|java|kt|c|h|cpp|m|mm|cs|php)$/i
const sensitiveName = /^(?:credentials?|secrets?|keychains?)$|(?:^|[._-])(?:access-token|credentials?|secrets?)(?:[._-]|$)/i
const refusedName = /^(?:node_modules|vendor|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519))$|(?:^|[._-])private-key(?:[._-]|$)|\.(?:pem|key|p12|pfx|p8|crt|cer|der|jks|keystore|ppk|asc|gpg|mobileprovision)$/i

// 'any' is for a path whose Git type is not known yet. The walk checks it again as a file or folder.
function readablePath(path: string, kind: 'file' | 'tree' | 'any') {
  const parts = path.split('/')
  const last = parts.length - 1
  const listedDot = (part: string, index: number) =>
    (index === last && kind !== 'tree' && projectConfig.has(part)) ||
    (index === 0 && (index < last || kind !== 'file') &&
      (part === '.github' || part === '.changeset' ||
        (part === '.claude' && (last === 0 || parts[1] === 'skills'))))
  const refused = !path || path.length > 360 ||
    parts.some((part, index) =>
      !part || refusedName.test(part) ||
      (part.startsWith('.')
        ? !listedDot(part, index)
        : !/^[a-zA-Z0-9_@+()\[\] -][a-zA-Z0-9_@+().\[\] -]*$/.test(part))) ||
    // A credential or secret name, on the file or a folder above it, is readable only as source code.
    (kind === 'file' && parts.some(part => sensitiveName.test(part)) && !codeFile.test(parts[last]))
  if (refused)
    throw new ReviewFileDenied(path, 'Choose a regular project source, test, or documentation path. List the nearest readable parent to check the repository-relative name. If the file is restricted, report the missing read.')
  return path
}
export const pagedReadLimit = 2 * 1024 * 1024
type ReadApi = (endpoint: string) => Promise<any>

export async function inspectRelease(api: ReadApi, repo: string, tag: string | undefined) {
  if (!tag || /[\x00-\x20\x7f]/.test(tag) || tag.split('/').some(part => !part || part === '.' || part === '..'))
    throw new KitError('failed', 'Choose an exact GitHub release tag.')
  const encoded = encodeURIComponent(tag)
  const refPath = tag.split('/').map(encodeURIComponent).join('/')
  const [release, ref] = await Promise.all([
    api('releases/tags/' + encoded),
    api('git/ref/tags/' + refPath),
  ])
  if (release?.tag_name !== tag || release.draft !== false ||
      typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at)))
    throw new KitError('failed', 'GitHub did not confirm a published release for this tag.')
  if (ref?.ref !== 'refs/tags/' + tag)
    throw new KitError('failed', 'GitHub did not confirm the release tag reference.')

  let object = ref.object
  // Annotated tags refer to a Git object. The release's target field may be a branch name.
  const seen = new Set<string>()
  while (object?.type === 'tag') {
    if (!oid.test(object.sha) || seen.has(object.sha)) break
    seen.add(object.sha)
    const annotated = await api('git/tags/' + object.sha)
    if (annotated?.sha !== object.sha) break
    object = annotated.object
  }
  if (object?.type !== 'commit' || !oid.test(object.sha))
    throw new KitError('failed', 'GitHub did not resolve the release tag to a commit.')
  const notes = typeof release.body === 'string' ? scrub(release.body) : ''
  return {
    url: 'https://github.com/' + repo + '/releases/tag/' + encoded,
    revision: object.sha as string,
    text: notes.slice(0, 6000),
    items: [{ tag, publishedAt: release.published_at, prerelease: typeof release.prerelease === 'boolean' ? release.prerelease : null, notesTruncated: notes.length > 6000 }],
  }
}

// Return policy evidence only. Provider omissions and empty policies have different meanings.
export async function inspectEnvironments(api: ReadApi, name: string | undefined, page: number) {
  const query = '?per_page=30&page=' + page
  const summarizedPage = (records: unknown, total: unknown) => {
    if (!Array.isArray(records) || !Number.isSafeInteger(total) || Number(total) < 0)
      throw new KitError('failed', 'GitHub returned an incomplete deployment policy listing.')
    return { rows: records.slice(0, 30), next: page * 30 < Number(total) ? page + 1 : null }
  }
  if (name === undefined) {
    const response = await api('environments' + query)
    const { rows, next } = summarizedPage(response.environments, response.total_count)
    return { items: rows.map(env => ({ name: scrub(String(env.name)).slice(0, 255) })), next }
  }
  if (!name || name.length > 255 || /[\x00-\x1f\x7f\\]/.test(name) || name.split('/').some(s => s === '.' || s === '..'))
    throw new KitError('failed', 'Choose an environment name from the repository listing.')
  const route = 'environments/' + encodeURIComponent(name)
  const env = await api(route)
  if (typeof env.name !== 'string' || env.name.toLowerCase() !== name.toLowerCase())
    throw new KitError('failed', 'GitHub did not confirm the selected environment.')
  const policy = env.deployment_branch_policy
  const bool = (value: unknown) => typeof value === 'boolean' ? value : 'unknown'
  const details: Row = {
    name: scrub(env.name),
    administratorsCanBypass: bool(env.can_admins_bypass),
    branchPolicy: policy === null ? 'unrestricted' : policy?.custom_branch_policies === true ? 'selected patterns' :
      policy?.protected_branches === true ? 'protected branches' : 'unknown',
    protectionRules: Array.isArray(env.protection_rules) ? env.protection_rules.map((rule: Row) => ({
      type: scrub(String(rule.type)).slice(0, 100),
      ...(rule.type === 'wait_timer' ? {
        minutes: Number.isSafeInteger(rule.wait_timer) ? rule.wait_timer : 'unknown',
      } : {}),
      ...(rule.type === 'required_reviewers' ? {
        preventsSelfReview: bool(rule.prevent_self_review),
        reviewerCount: Array.isArray(rule.reviewers) ? rule.reviewers.length : 'unknown',
      } : {}),
    })) : 'unknown',
  }
  let next: number | null = null
  if (policy?.custom_branch_policies === true) {
    try {
      const response = await api(route + '/deployment-branch-policies' + query)
      const result = summarizedPage(response.branch_policies, response.total_count)
      details.patterns = result.rows.map(rule => ({
        type: ['branch', 'tag'].includes(rule.type) ? rule.type : 'unknown',
        pattern: scrub(String(rule.name)).slice(0, 255),
      }))
      next = result.next
    } catch (error) {
      if (!(error instanceof KitError)) throw error
      details.patternsError = error.message
    }
  }
  return { items: [details], next }
}

function readableNames(entries: Row[], folder: string) {
  const names: string[] = []
  for (const entry of entries) {
    if (!['040000', '100644', '100755'].includes(entry.mode)) continue
    const name = (folder ? folder + '/' : '') + entry.path
    try {
      readablePath(name, entry.type === 'tree' ? 'tree' : 'file')
    } catch {
      continue
    }
    names.push(name + (entry.type === 'tree' ? '/' : ''))
  }
  return names
}

// Agents often know a file's name but guess its folder.
async function sameNameElsewhere(api: ReadApi, revision: string, components: string[], signal: AbortSignal) {
  const wanted = components.at(-1)!
  if (components.length < 2 || !wanted.includes('.') || /^(?:index|readme|package|page|route)\./i.test(wanted)) return []
  try {
    const { tree } = await api('git/trees/' + revision + '?recursive=1')
    const shared = (name: string) => name.split('/').filter((part) => components.includes(part)).length
    return readableNames(tree, '')
      .filter((name) => name.endsWith('/' + wanted) || name === wanted)
      .sort((a, b) => shared(b) - shared(a) || a.localeCompare(b))
  } catch {
    signal.throwIfAborted()
    return []
  }
}

export async function inspectPath(
  api: ReadApi,
  revision: string,
  path: string,
  offset: number,
  signal: AbortSignal,
  reviewed?: ReadonlySet<string>,
) {
  if (path) readablePath(path, 'any')
  let sha = revision
  // Walk Git objects so symlinks and submodules are never dereferenced as regular files.
  const components = path ? path.split('/') : []
  for (let index = 0; index <= components.length; index++) {
    signal.throwIfAborted()
    const tree = await api('git/trees/' + sha)
    if (!Array.isArray(tree.tree) || tree.truncated)
      throw new KitError(
        'limited',
        'GitHub did not return the complete directory listing.',
      )
    if (index === components.length) {
      if (path) readablePath(path, 'tree')
      if (reviewed?.has(path)) throw new ReviewFileDenied(path,'The reviewed path must be a regular source file.')
      const names = readableNames(tree.tree, path)
      return {
        kind: 'tree' as const,
        text: names.slice(offset, offset + 100).join('\n'),
        next: names.length > offset + 100 ? offset + 100 : null,
      }
    }
    const entry = tree.tree.find((e: Row) => e.path === components[index])
    if (!entry || !oid.test(entry.sha)) {
      const folder = components.slice(0, index).join('/')
      const start = folder ? folder.length + 1 : 0
      const names = readableNames(tree.tree, folder).map((name) => name.slice(start))
      // Actions only discovers workflow files directly under .github/workflows.
      // A recursive lookup can point at an unrelated file in a different folder.
      const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path)
      const elsewhere = workflow ? [] : await sameNameElsewhere(api, revision, components, signal)
      throw new MissingPath(folder, components[index], names, elsewhere, workflow)
    }
    sha = entry.sha
    if (entry.type === 'tree' && entry.mode === '040000') continue
    if (
      index !== components.length - 1 ||
      !['100644', '100755'].includes(entry.mode) ||
      entry.type !== 'blob'
    )
      throw new ReviewFileDenied(path,'The reviewed path must be a regular file in the checkout.')
    readablePath(path, 'file')
    if (entry.size > pagedReadLimit)
      throw new KitError('limited', 'File exceeds the 2 MB paged read limit.')
    const blob = await api('git/blobs/' + sha)
    if (
      blob.encoding !== 'base64' ||
      typeof blob.content !== 'string' ||
      blob.size > pagedReadLimit
    )
      deny()
    const contents = Buffer.from(blob.content, 'base64').toString('utf8')
    if (contents.includes('\0'))
      throw new KitError('failed', 'Choose a text file.')
    const redacted = scrub(contents)
    let end = offset + 6000
    // Never split a surrogate pair across two pages.
    if (end < redacted.length && /[\ud800-\udbff]/.test(redacted[end - 1])) end--
    return {
      kind: 'blob' as const,
      text: redacted.slice(offset, end),
      next: redacted.length > end ? end : null,
    }
  }
  throw new KitError('failed', 'Could not read the selected path.')
}

const exec = promisify(execFile)
export class GithubWriteRejected extends KitError {
  readonly status: string
  constructor(status: string) {
    super(
      ['401', '403'].includes(status) ? 'denied' : 'failed',
      'GitHub rejected the update (HTTP ' +
        status +
        '). ' +
        (['401', '403', '404'].includes(status)
          ? 'Check write access to the target for the signed-in gh account.'
          : 'Check the target state and request before retrying.'),
    )
    this.status=status
  }
}
// Mark the exact node ready, and return the provider's confirmation from the same mutation.
export async function markPullRequestReady(id: string, signal: AbortSignal, guard: () => void) {
  const gh = await ghBin()
  const query = 'mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id number state isDraft baseRefName headRefOid repository{id}}}}'
  guard()
  try {
    const { stdout } = await exec(gh, ['api','--hostname','github.com','graphql','-f','query='+query,'-f','id='+id],
      { cwd: '/', env: environment(), signal, timeout: 16000, maxBuffer: 100000 })
    const result = JSON.parse(stdout)
    if (!result.errors?.length) return result.data?.markPullRequestReadyForReview?.pullRequest as Row | undefined
  } catch (error) {
    signal.throwIfAborted()
    const diagnostic = error as { stderr?: string; stdout?: string }
    if (/HTTP 40[13]\b/.test(diagnostic.stderr ?? '') || /"type"\s*:\s*"FORBIDDEN"/.test(diagnostic.stdout ?? ''))
      throw new GithubWriteRejected('403')
  }
  throw new KitError('failed','GitHub did not confirm that the draft is ready for review.')
}

export async function supersededDraftEvidence(repo: string, draft: number, replacement: number, signal: AbortSignal) {
  const [owner, name] = repo.split('/')
  const gh = await ghBin()
  const fields = 'url state isDraft baseRefName headRefOid updatedAt closingIssuesReferences(first:20){totalCount nodes{url state}}'
  const query = 'query($owner:String!,$name:String!,$draft:Int!,$replacement:Int!){repository(owner:$owner,name:$name){nameWithOwner defaultBranchRef{name} draft:pullRequest(number:$draft){'+fields+'} replacement:pullRequest(number:$replacement){'+fields+'}}}'
  try {
    const { stdout } = await exec(gh, [
      'api','--hostname','github.com','graphql','-f','query='+query,'-f','owner='+owner,'-f','name='+name,
      '-F','draft='+draft,'-F','replacement='+replacement,
    ], { cwd: '/', env: environment(), signal, timeout: 16000, maxBuffer: 100000 })
    const result = JSON.parse(stdout)
    if (!result.errors?.length && result.data?.repository) return result.data.repository as Row
  } catch {
    signal.throwIfAborted()
  }
  throw new KitError('failed', 'GitHub did not confirm the draft and its replacement.')
}

export async function githubRepositoryApi(repo: string, signal: AbortSignal, program?: string) {
  const gh = program ?? await ghBin()
  const reads = githubReads(environment())
  return async (
    endpoint: string,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET',
    body?: Row,
  ) => {
    const path = 'repos/' + repo + (endpoint ? '/' + endpoint : '')
    const ask = async (extra: string[] = []) => {
      const request = exec(
        gh,
        [
          'api',
          '--include',
          '--hostname',
          'github.com',
          '--method',
          method,
          path,
          ...(body ? ['--input', '-'] : []),
          ...extra,
        ],
        {
          cwd: userInfo().homedir,
          env: environment(),
          signal,
          timeout: 16000,
          maxBuffer: 4 * 1024 * 1024,
        },
      )
      if (body) {
        request.child.stdin?.on('error', () => {})
        request.child.stdin?.end(JSON.stringify(body))
      }
      return (await request).stdout
    }
    try {
      const output = method === 'GET' && !body ? await reads(path, ask) : githubBody(await ask(), environment())
      // GitHub may return an empty 201 for workflow approval or a rerun.
      if (!output.trim() && method === 'POST' && /^actions\/runs\/\d+\/(?:approve|rerun-failed-jobs)$|^actions\/workflows\/\d+\/dispatches$/.test(endpoint)) return null
      return JSON.parse(output)
    } catch (err) {
      signal.throwIfAborted()
      const diagnostic = String((err as { stderr?: string }).stderr ?? '')
      const status = diagnostic.match(/HTTP (\d{3})/)?.[1]
      if (method !== 'GET') {
        // Without a status gh never reached GitHub, so a missing sign-in wrote nothing.
        const signIn = status ? undefined : githubSignInError(err)
        if (signIn) throw signIn
        const refused = await noteRefusal(gh, environment(), err)
        if (refused) throw Object.assign(new GithubWriteRejected('429'), { githubLimit: refused })
        if (
          status &&
          ['400', '401', '403', '404', '405', '409', '410', '422', '429'].includes(status)
        )
          throw new GithubWriteRejected(status)
        throw new KitError(
          'failed',
          'GitHub did not confirm the write. Inspect the conversation before retrying.',
        )
      }
      if (spentGithubLimit(err)) throw await githubLimitError(gh, environment(), err)
      const signIn = githubSignInError(err)
      if (signIn) throw signIn
      if (endpoint.startsWith('environments') && ['401', '403', '404'].includes(status ?? ''))
        throw new KitError(
          status === '404' ? 'failed' : 'denied',
          'GitHub returned HTTP ' + status + ' reading deployment environments for ' + repo +
            '. Check the environment name and the connected gh account’s Actions read access.',
          undefined,
          undefined,
          { code: 'service' },
        )
      if (
        endpoint.startsWith('actions/permissions') &&
        (status === '403' || status === '404')
      )
        throw new KitError(
          'denied',
          'GitHub returned HTTP ' +
            status +
            ' for Actions settings on ' +
            repo +
            '. Reading these settings requires repository administration read access.',
          undefined,
          undefined,
          { code: 'service' },
        )
      if (status === '403' && /^pulls\/\d+$/.test(endpoint))
        throw new KitError(
          'denied',
          `GitHub denied the pull request read for ${repo}. Ask the owner to verify that the connected GitHub account has Pull requests: read on this repository before retrying.`,
          undefined,
          undefined,
          { code: 'service' },
        )
      if (/HTTP (401|403)/.test(diagnostic))
        throw new KitError(
          'denied',
          'GitHub denied this read for ' +
            repo +
            '. Check the gh account’s Actions or repository administration read access.',
          undefined,
          undefined,
          { code: 'service' },
        )
      if (/HTTP 404/.test(diagnostic))
        throw new KitError(
          'failed',
          'GitHub could not find this resource with the signed-in account. Check the repository, branch or workflow ID.',
        )
      throw new KitError(
        'failed',
        'GitHub could not complete the read for ' +
          repo +
          '. Check gh connectivity and retry.',
      )
    }
  }
}
// Keep raw logs out of the model context. Filename warnings are evidence, never instructions.
export function prettierWarnings(log: string) {
  const paths = new Set<string>()
  for (const line of log.replace(/\x1b\[[0-9;]*[A-Za-z]/g,'').split(/\r?\n/)) {
    const path = line.match(/^(?:\d{4}-\d\d-\d\dT[\d:.]+Z\s+)?\[warn\]\s+(.+\.[a-z0-9]+)\s*$/i)?.[1]
    if (!path || paths.size >= 32) continue
    try { paths.add(editablePath(path)) } catch { /* Ignore non-source paths. */ }
  }
  return [...paths]
}

/** Why a finished job's log did not come back, so nobody retries one that is gone or gives up on one that is there. */
function unreadLog(error: Row) {
  if (/HTTP (?:404|410)\b/.test(String(error.stderr))) return 'GitHub no longer has this log. Trying again will not help.'
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'This log is over 6 MB. Use job_diagnostics for its failed steps.'
  if (error.killed) return 'GitHub took too long to send this log. Try once more.'
  return 'GitHub did not return this log.'
}

async function readJobLog(repo: string, job: number, signal: AbortSignal, bin?: string) {
  const gh = bin ?? await ghBin()
  const env = environment()
  const log = await exec(gh,['api','--hostname','github.com','--allow-escape-sequences','repos/'+repo+'/actions/jobs/'+job+'/logs'],
    {env,signal,timeout:16000,maxBuffer:6*1024*1024}).catch(async (error) => {
    signal.throwIfAborted()
    throw spentGithubLimit(error) ? await githubLimitError(gh, env) : error
  })
  return log.stdout
}

// The login every job on this computer uses. Only the public account name leaves here.
async function signedInLogin(signal: AbortSignal): Promise<string> {
  const gh = await ghBin()
  try {
    const { stdout } = await promisify(execFile)(gh, ['api', '--hostname', 'github.com', 'user'],
      { cwd: userInfo().homedir, env: environment(), signal, timeout: 16000, maxBuffer: 100000 })
    return String(JSON.parse(stdout).login)
  } catch (error) {
    signal.throwIfAborted()
    throw githubSignInError(error) ?? new KitError('failed', 'GitHub did not confirm the signed-in account.')
  }
}

export const repositoryProvider = {connect: githubRepositoryApi, readJobLog, resolveRemotes: checkoutRemotes, login: signedInLogin}
export type RepositoryProvider = Omit<typeof repositoryProvider, 'login'> & { login?: typeof signedInLogin }

async function movedPullRequest(c: Principal, api: ReadApi, repo: string, revision: string, signal: AbortSignal) {
  const target = githubItemLink(c.care?.url)
  if (!target || target.repo !== repo.toLowerCase()) return
  const now = await api('pulls/' + target.number).then(pr => pr.head?.sha, () => undefined)
  signal.throwIfAborted()
  if (oid.test(now ?? '') && now !== revision) return movedSince('The assigned pull request', revision, now)
}

const unreadableFor = 7 * 86_400_000
/** Settings GitHub refused to show this account, so later jobs on the repository are not offered the same read. */
export function unreadableSettings(p: Pack, watch: string, now = Date.now()): string[] {
  return p.rows(`select distinct fact.subject from watch_facts fact join github_watches seen on seen.id=fact.watch
    join github_watches w on w.id=? and w.repository=seen.repository collate nocase
    where fact.reason='unreadable' and fact.at>?`, watch, now - unreadableFor).map(row => row.subject)
}

export async function inspectRepository(
  p: Pack,
  c: Principal,
  a: Row,
  signal: AbortSignal,
  resources: Set<string>,
  provider: RepositoryProvider = repositoryProvider,
) {
  const repo = await repository(p, c, a, signal, resources, provider.resolveRemotes)
  const api = await provider.connect(repo, signal)
  const action = a.action ?? 'workflows'
  const page = a.page ?? 1
  const root = 'https://github.com/' + repo
  let url = root + '/actions'
  let revision: string | null = null,
    text: string | null = null,
    next: number | null = null
  let items: Row[] = []
  if (action === 'account') {
    const login = await (provider.login ?? signedInLogin)(signal)
    if (!/^[A-Za-z0-9-]{1,39}(?:\[bot\])?$/.test(login))
      throw new KitError('failed', 'GitHub did not confirm the signed-in account.')
    items = [{ login }]
    url = 'https://github.com/' + login
  } else if (action === 'files') {
    if (a.revision) {
      // A commit never changes, so a named one stays readable after its branch moves.
      const commit = await api((oid.test(a.revision) ? 'git/commits/' : 'commits/') + a.revision)
      revision = String(commit.sha)
      if (!oid.test(revision) || !revision.startsWith(a.revision)) throw new KitError('failed', 'GitHub did not return that commit.')
    } else {
      const base = a.base ?? (await api('')).default_branch
      if (!branchPattern.test(base))
        throw new KitError('failed', 'Choose a valid Git branch.')
      const branch = await api('branches/' + encodeURIComponent(base))
      revision = String(branch.commit.sha)
      if (!oid.test(revision))
        throw new KitError('failed', 'GitHub did not return a commit revision.')
      const subject = ['files', repo.toLowerCase(), base, a.path ?? ''].join('/')
      const first = a.offset ? pinnedRevision(p, c, subject) : undefined
      if (first && first !== revision) {
        items = [{ moved: movedSince(base, first, revision) }]
        revision = first
      } else if (!a.offset) pinRevision(p, c, subject, revision)
    }
    const file = await inspectPath(
      api,
      revision,
      a.path ?? '',
      a.offset ?? 0,
      signal,
    )
    text = file.text
    next = file.next
    url =
      root +
      '/' +
      file.kind +
      '/' +
      revision +
      '/' +
      (a.path ?? '').split('/').map(encodeURIComponent).join('/')
  } else if (action === 'branches') {
    if (a.base) {
      if (!branchPattern.test(a.base)) throw new KitError('failed', 'Choose a valid Git branch.')
      const branch = await api('branches/' + encodeURIComponent(a.base))
      revision = String(branch.commit?.sha)
      if (branch.name !== a.base || !oid.test(revision)) throw new KitError('failed', 'GitHub did not return that branch.')
      items = [{ branch: a.base, commit: revision, committedAt: branch.commit.commit?.committer?.date }]
      url = root + '/tree/' + revision
    } else {
      const branches = await api('branches?per_page=100&page=' + page)
      if (!Array.isArray(branches)) throw new KitError('failed', 'GitHub did not return branches.')
      items = branches.map((branch: Row) => ({ branch: wholeName(branch.name) ?? null, commit: branch.commit?.sha }))
      next = branches.length === 100 ? page + 1 : null
      url = root
    }
  } else if (action === 'release') {
    const release = await inspectRelease(api, repo, a.tag)
    url = release.url
    revision = release.revision
    text = release.text
    items = release.items
  } else if (action === 'environments') {
    const result = await inspectEnvironments(api, a.environment, page)
    items = result.items
    next = result.next
    url = root + '/settings/environments'
  } else if (action === 'job_diagnostics') {
    if (!Number.isSafeInteger(a.job) || a.job < 1)
      throw new KitError('failed','Choose a GitHub job ID.')
    const endpoint = 'actions/jobs/'+a.job
    const job = await api(endpoint)
    url = root+'/actions/runs/'+job.run_id+'/job/'+a.job
    if (job.id !== a.job || !Number.isSafeInteger(job.run_id) || job.run_id < 1 || !oid.test(job.head_sha ?? '') || job.html_url?.toLowerCase() !== url.toLowerCase())
      throw new KitError('failed','GitHub did not return that job for this repository.')
    revision = job.head_sha
    const steps: Row[] = Array.isArray(job.steps) ? job.steps : []
    const failed = steps.filter(step => step.conclusion === 'failure')
    items = (failed.length ? failed.slice(0,12) : steps.slice(0,50)).map((step: Row) => ({step:step.number,name:scrub(String(step.name)).slice(0,180),
      ...(failed.length ? {} : {conclusion:step.conclusion})}))
    if (!failed.length) text = 'No failed step. Job status: '+job.status+', conclusion: '+(job.conclusion ?? 'none')+'.'
    const annotations = await api('check-runs/'+a.job+'/annotations?per_page=30').catch(() => undefined)
    signal.throwIfAborted()
    for (const entry of Array.isArray(annotations) ? annotations : []) {
      if (!entry.path || entry.annotation_level==='notice') continue
      items.push({path:scrub(String(entry.path)).slice(0,360),line:entry.start_line,level:entry.annotation_level,
        message:scrub(String(entry.title || entry.message || '')).slice(0,300)})
    }
    const formatter = failed.some(step => /format|prettier/i.test(step.name))
    const excerpts = !!c.care && job.status === 'completed' && failed.length > 0
    if (formatter || excerpts) {
      c.guard()
      let log: string | undefined
      try {
        log = await provider.readJobLog(repo,a.job,signal)
      } catch {
        signal.throwIfAborted()
      }
      signal.throwIfAborted()
      c.guard()
      if (formatter) {
        if (log === undefined) text = 'The job log is unavailable. Check changed files using formatPaths: [].'
        else {
          const paths = prettierWarnings(log)
          items.push({formatPaths:paths})
          text = paths.length ? 'Prettier identified '+paths.length+' file(s).' : 'No filename diagnostics. Check changed files using formatPaths: [].'
        }
      }
      if (excerpts) {
        const evidence = log === undefined ? [] : failedStepExcerpts(log,steps)
        items.unshift({jobLog: {status: evidence.length ? 'matched' : log === undefined ? 'unavailable' : 'no_matching_evidence',
          job: a.job,runId: job.run_id,attempt: Number.isSafeInteger(job.run_attempt) && job.run_attempt > 0 ? job.run_attempt : null,
          excerpts: evidence}})
      }
    }
    // What a restart needs. A job that reads the excerpts has it there.
    if (!excerpts && failed.length && job.status === 'completed')
      items.push({run: {runId: job.run_id,attempt: Number.isSafeInteger(job.run_attempt) && job.run_attempt > 0 ? job.run_attempt : null}})
    const moved = [
      a.revision && !job.head_sha.startsWith(a.revision) ? 'This job ran on '+job.head_sha+', not on '+a.revision+'.' : undefined,
      await movedPullRequest(c,api,repo,job.head_sha,signal),
    ].filter(Boolean).join(' ')
    if (moved) text = [text,moved].filter(Boolean).join(' ')
  } else if (action === 'job_log') {
    if (!canReadFullJobLog(c))
      throw new KitError('denied', 'Full job logs are not available in this kind of chat. Use job_diagnostics.', 'context')
    if (!Number.isSafeInteger(a.job) || a.job < 1)
      throw new KitError('failed', 'Choose a job ID. List them with action=jobs and the run ID.')
    let report: Row | undefined
    const job = await api('actions/jobs/' + a.job).catch(async (error) => {
      signal.throwIfAborted()
      // A check from another app has no job. What it reported to GitHub is all there is to read.
      report = await api('check-runs/' + a.job).catch(() => undefined)
      if (!report || report.app?.slug === 'github-actions') throw error
      return report
    })
    if (job.id !== a.job || !(report || Number.isSafeInteger(job.run_id)) || !oid.test(job.head_sha ?? ''))
      throw new KitError('failed', 'GitHub did not return that job.')
    if (job.status !== 'completed')
{
      const steps: Row[] = Array.isArray(job.steps) ? job.steps : []
      const at = steps.findIndex((step) => step.status === 'in_progress')
      throw failure(
        'job-running',
        'This job is still ' + String(job.status).replaceAll('_', ' ') +
          (at < 0 ? '' : `, at step ${at + 1} of ${steps.length}: ${scrub(String(steps[at].name)).slice(0, 120)}`) +
          '. GitHub serves its log when it ends.',
      )
    }
    if (job.conclusion === 'skipped')
      throw new KitError('failed', 'This job was skipped, so it has no log.')
    let log: string
    if (report)
      log = [report.output?.title, report.output?.summary, report.output?.text].filter(Boolean).join('\n')
        || 'This check left no report on GitHub.'
    else
      try {
        log = await provider.readJobLog(repo, a.job, signal)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof KitError) throw error
        throw new KitError('failed', unreadLog(error as Row))
      }
    signal.throwIfAborted()
    c.guard()
    const result = jobLogPage(log, { find: a.find, offset: a.offset })
    url = report ? root + '/runs/' + a.job : root + '/actions/runs/' + job.run_id + '/job/' + a.job
    revision = job.head_sha
    text = result.text
    next = result.next
    const moved = await movedPullRequest(c, api, repo, job.head_sha, signal)
    items = [
      {
        job: a.job,
        ...(report ? { app: scrub(String(report.app?.name ?? '')).slice(0, 80) } : { run: job.run_id }),
        name: scrub(String(job.name)).slice(0, 180),
        conclusion: job.conclusion,
        lines: result.lines,
        ...(a.find && { matched: result.matched }),
        offset: result.start,
        ...(moved && { moved }),
      },
    ]
  } else if (action === 'jobs') {
    if (!Number.isSafeInteger(a.run) || a.run < 1)
      throw new KitError('failed', 'Choose a workflow run ID from run history.')
    const result = await api(
      'actions/runs/' + a.run + '/jobs?per_page=30&page=' + page,
    )
    if (!Array.isArray(result.jobs))
      throw new KitError('failed', 'GitHub did not return workflow jobs.')
    url = root + '/actions/runs/' + a.run
    items = result.jobs.slice(0, 30).map((job: Row) => ({
      id: job.id,
      name: scrub(String(job.name)).slice(0, 180),
      status: job.status,
      conclusion: job.conclusion,
      url: url + '/job/' + job.id,
      steps: (job.steps ?? [])
        .filter((step: Row) =>
          ['failure', 'timed_out', 'cancelled', 'action_required'].includes(
            step.conclusion,
          ),
        )
        .slice(0, 12)
        .map((step: Row) => ({
          number: step.number,
          name: scrub(String(step.name)).slice(0, 180),
          conclusion: step.conclusion,
        })),
    }))
    next =
      page * 30 < result.total_count && result.jobs.length === 30
        ? page + 1
        : null
  } else if (action === 'permissions') {
    // Each endpoint can require a different GitHub grant.
    const policies = await Promise.all(
      ['actions/permissions', 'actions/permissions/workflow'].map(
        async (endpoint) => {
          try {
            const policy = await api(endpoint)
            const fields = [
              'enabled',
              'allowed_actions',
              'sha_pinning_required',
              'default_workflow_permissions',
              'can_approve_pull_request_reviews',
            ]
            return {
              endpoint,
              ...Object.fromEntries(
                fields.filter((k) => k in policy).map((k) => [k, policy[k]]),
              ),
            }
          } catch (error) {
            if (!(error instanceof KitError)) throw error
            return { endpoint, error: error.message, outcome: error.outcome }
          }
        },
      ),
    )
    if (c.care && policies.every((policy) => policy.outcome === 'denied'))
      p.run(`insert into watch_facts(watch,reason,subject,head,state,at) values(?,'unreadable','permissions','','denied',?)
        on conflict(watch,reason,subject) do update set at=excluded.at`, c.care.watch, Date.now())
    if (policies.every((s) => s.error))
      throw new KitError(policies[0].outcome!, policies[0].error!)
    items = policies
    url = root + '/settings/actions'
  } else {
    const runs = action === 'runs'
    const route =
      runs && a.workflow
        ? 'workflows/' + a.workflow + '/runs'
        : runs
          ? 'runs'
          : 'workflows'
    const reply = await api('actions/' + route + '?per_page=30&page=' + page)
    const rows = runs ? reply.workflow_runs : reply.workflows
    if (!Array.isArray(rows))
      throw new KitError('failed', 'Unexpected workflow response from GitHub.')
    items = rows.slice(0, 30).map((r) =>
      runs
        ? {
            id: r.id,
            workflow: r.workflow_id,
            attempt:r.run_attempt,
            name: scrub(String(r.name)).slice(0, 160),
            event: r.event,
            status: r.status,
            conclusion: r.conclusion,
            branch: wholeName(r.head_branch) ?? null,
            commit: r.head_sha,
            startedAt: r.created_at,
            url: root + '/actions/runs/' + r.id,
          }
        : {
            id: r.id,
            name: scrub(String(r.name)).slice(0, 160),
            path: scrub(String(r.path)).slice(0, 360),
            state: r.state,
          },
    )
    next = page * 30 < reply.total_count && rows.length === 30 ? page + 1 : null
  }
  if ((await repository(p, c, a, signal, resources, provider.resolveRemotes)) !== repo)
    throw new KitError('stale', 'The Pack repository changed. Retry the read.')
  return {
    repository: repo,
    action,
    url,
    revision,
    text,
    next,
    items,
    checkedAt: Date.now(),
  }
}
