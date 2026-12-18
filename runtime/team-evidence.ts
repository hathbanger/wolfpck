// Only local reads and fixed GitHub queries are used by the Pack owner audit.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { promises as fs } from 'node:fs'
import { userInfo } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import ignore, { type Ignore } from 'ignore'
import { approvedRoot, safeFile } from './toolkit/sources.ts'
import { KitError, scrub, scrubSource } from './toolkit/contracts.ts'
import { appleDeveloperGit } from './toolkit/host-executable.ts'
import type { Pack } from './store.ts'

const execute = promisify(execFile)
const skip =
  /^(?:node_modules|vendor|coverage|target|build|dist|out|generated|__generated__|Library|__pycache__|venv|Pods|DerivedData|graphify-out|cache|artifacts|private|secure|keychains?|credentials?|secrets?)$|(?:^|[._-])(?:secret|secrets|credentials?|tokens?|private-key)(?:[._-]|$)|\.(?:p12|pfx|pem|key|sqlite3?|db)(?:$|-)/i
const allowedName = (name: string) =>
  !skip.test(name) && !/(?:^|[.])env(?:[.]|$)|^(?:id_(?:rsa|ed25519)|kubeconfig|netrc)$|\.(?:tfstate(?:\.backup)?|jks|keystore)$/i.test(name) && !/[\x00-\x1f\x7f]/.test(name) && scrub(name) === name
const docs = /\.(?:mdx?|rst|txt|adoc)$/i
const manifest =
  /^(?:package\.json|pyproject\.toml|requirements[^/]*\.txt|cargo\.toml|go\.mod|gemfile|composer\.json|pubspec\.yaml|package\.swift|build\.gradle(?:\.kts)?|pom\.xml|dockerfile(?:\..+)?|wrangler\.(?:toml|jsonc?)|compose\.ya?ml|cmakelists\.txt|mix\.exs|project\.clj)$/i
const sourceCode =
  /\.(?:[cm]?[tj]sx?|py|rb|rs|go|swift|kt|java|c|cpp|cs|sql|vue|svelte|dart|lua|sh)$/i
const compact = (text: string, n = 120) =>
  scrub(text)
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n)
export type Sample = {
  path: string
  text: string
  kind: 'manifest' | 'doc' | 'code' | 'workflow'
}
type GithubItem = {
  number: number
  title: string
  kind: 'Issue' | 'PR'
  labels: string[]
}
export type Github = {
  repo: string
  available: boolean
  issues?: number
  pulls?: number
  items: GithubItem[]
}
export type AuditRepo = {
  path: string
  branch: string
  revision: string
  commits: number
  hotspots: { path: string; touches: number }[]
  gitIssue?: string
  github?: Github
}
export type Inventory = {
  files: string[]
  samples: Sample[]
  graphDirs?: string[]
  repos: AuditRepo[]
  limited: boolean
  skipped: number
}
type Rule = { dir: string; rules: Ignore }

async function git(cwd: string, args: string[], signal: AbortSignal, preserveWhitespace = false) {
  const { stdout } = await execute(
    appleDeveloperGit() ?? '/usr/bin/git',
    [
      '--no-pager',
      '--no-optional-locks',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'log.showSignature=false',
      '-c',
      'core.quotePath=false',
      ...args,
    ],
    {
      cwd,
      signal,
      encoding: 'utf8',
      timeout: 7000,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/var/empty',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_ALLOW_PROTOCOL: '',
        LC_ALL: 'C',
      },
    },
  )
  return preserveWhitespace ? stdout : stdout.trimEnd()
}
export function githubSlug(remote: string) {
  const m =
    /^(?:https?:\/\/github\.com\/|(?:git@github\.com:|ssh:\/\/git@github\.com\/))([a-z\d][a-z\d-]{0,38})\/([a-z\d._-]{1,100}?)\/?$/i.exec(
      remote.trim(),
    )
  if (!m) return
  const repo = m[2].replace(/\.git$/i, '')
  if (repo && repo !== '.' && repo !== '..') return m[1] + '/' + repo
}
const query =
  'query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){issues(states:OPEN,first:8,orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{number title labels(first:5){nodes{name}}}} pullRequests(states:OPEN,first:8,orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{number title labels(first:5){nodes{name}}}}}}'
export async function githubWork(
  repo: string,
  signal: AbortSignal,
): Promise<Github> {
  if (githubSlug('https://github.com/' + repo) !== repo)
    throw Error('Invalid GitHub repository.')
  // Use the owner's existing gh login only inside this short-lived read-only process.
  const binary = (
    await Promise.all(
      ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'].map(
        async (path) =>
          await fs.access(path, 1).then(
            () => path,
            () => null,
          ),
      ),
    )
  ).find(Boolean)
  if (binary) {
    try {
      const [owner, name] = repo.split('/')
      const { stdout } = await execute(
        binary,
        [
          'api',
          '--hostname',
          'github.com',
          'graphql',
          '-f',
          'query=' + query,
          '-f',
          'owner=' + owner,
          '-f',
          'repo=' + name,
        ],
        {
          cwd: '/',
          signal,
          timeout: 7000,
          maxBuffer: 160000,
          encoding: 'utf8',
          env: {
            HOME: userInfo().homedir,
            PATH: '/usr/bin:/bin',
            GH_PROMPT_DISABLED: '1',
            GH_NO_UPDATE_NOTIFIER: '1',
            GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
          },
        },
      )
      const data = JSON.parse(stdout).data.repository
      return {
        repo,
        available: true,
        issues: data.issues.totalCount,
        pulls: data.pullRequests.totalCount,
        items: [
          ...workItems(data.issues.nodes, 'Issue'),
          ...workItems(data.pullRequests.nodes, 'PR'),
        ],
      }
    } catch {
      signal.throwIfAborted()
    }
  }
  // Public repositories also work without an installed or authenticated GitHub CLI.
  async function list(endpoint: string) {
    const r = await fetch(
      'https://api.github.com/repos/' +
        repo +
        '/' +
        endpoint +
        '?state=open&per_page=8&sort=updated&direction=desc',
      {
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Wolfpack-Team-Audit',
        },
      },
    )
    if (!r.ok) {
      await r.body?.cancel()
      throw Error('GitHub unavailable')
    }
    // Avoid loading issue bodies, diffs, or other remote content into the report.
    const reader = r.body!.getReader(),
      parts: Uint8Array[] = []
    let length = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.length
        if (length > 1000000) throw Error('GitHub response limit')
        parts.push(value)
      }
    } finally {
      await reader.cancel()
    }
    return JSON.parse(Buffer.concat(parts).toString())
  }
  try {
    const [issues, pulls] = await Promise.all([list('issues'), list('pulls')])
    return {
      repo,
      available: true,
      items: [
        ...workItems(
          issues.filter((i: { pull_request?: unknown }) => !i.pull_request),
          'Issue',
        ),
        ...workItems(pulls, 'PR'),
      ],
    }
  } catch {
    signal.throwIfAborted()
    return { repo, available: false, items: [] }
  }
}
function workItems(nodes: any[], kind: GithubItem['kind']): GithubItem[] {
  return nodes
    .slice(0, 8)
    .filter(
      (n) => Number.isSafeInteger(n.number) && typeof n.title === 'string',
    )
    .map((n) => ({
      number: n.number,
      title: compact(n.title),
      kind,
      labels: (n.labels?.nodes ?? n.labels ?? [])
        .slice(0, 5)
        .map((l: { name: string }) => compact(l.name, 35)),
    }))
}

// Accept an enclosing checkout and Git's own worktree/submodule pointers.
// Verify their return path before asking Git to read metadata outside the folder.
async function validCheckout(cwd: string, signal: AbortSignal) {
  let dir = cwd
  while (true) {
    signal.throwIfAborted()
    const marker = join(dir, '.git')
    const stat = await fs.lstat(marker).catch(() => null)
    if (stat) {
      let common = marker
      if (stat.isFile()) {
        const pointer = (await safeFile(dir, marker, 4096)).body.trim()
        if (!pointer.startsWith('gitdir: ')) return false
        const metadata = resolve(dir, pointer.slice(8))
        if ((await fs.realpath(metadata)) !== metadata) return false
        if (/\/\.git\/worktrees\/[^/]+$/.test(metadata)) {
          common = dirname(dirname(metadata))
          const backlink = (
            await safeFile(metadata, join(metadata, 'gitdir'), 4096)
          ).body.trim()
          const shared = (
            await safeFile(metadata, join(metadata, 'commondir'), 4096)
          ).body.trim()
          if (
            resolve(metadata, backlink) !== marker ||
            resolve(metadata, shared) !== common
          )
            return false
        } else if (metadata.includes('/.git/modules/')) {
          const parent = metadata.slice(
            0,
            metadata.lastIndexOf('/.git/modules/'),
          )
          if (!dir.startsWith(parent + '/')) return false
          common = metadata
          const config = join(metadata, 'config')
          if ((await fs.realpath(config)) !== config) return false
          const tree = await git(
            dir,
            [
              'config',
              '--file',
              config,
              '--no-includes',
              '--get',
              'core.worktree',
            ],
            signal,
          )
          if (resolve(metadata, tree) !== dir) return false
        } else return false
      } else if (!stat.isDirectory()) return false
      const config = join(common, 'config')
      return (await fs.realpath(config)) === config
    }
    const parent = dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

export async function checkoutHead(cwd: string, signal: AbortSignal) {
  if (!await validCheckout(cwd, signal)) return
  const [branch, hash] = await Promise.all([
    git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], signal).catch(() => ''),
    git(cwd, ['rev-parse', '--verify', 'HEAD'], signal).catch(() => ''),
  ])
  signal.throwIfAborted()
  return { branch: compact(branch), revision: /^[a-f\d]{40,64}$/.test(hash) ? hash : '' }
}

export async function readCheckoutRevision(
  root: string, path: string, revision: string | undefined, base: string | undefined,
  from: number, lines: number, signal: AbortSignal,
) {
  const sha = /^(?:[a-f0-9]{7,40}|[a-f0-9]{64})$/i
  if ((revision && !sha.test(revision)) || (base && !sha.test(base)))
    throw new KitError('failed','Use a commit SHA from the Council evidence.')
  const parts = path.split('/')
  if (parts.some((part,index) => !part || !allowedName(part) || !/^[\w@+().\[\] -]+$/.test(part) ||
      (part.startsWith('.') && !(index === 0 && (part === '.github' ||
        (parts.length === 1 && ['.gitignore','.gitattributes','.editorconfig'].includes(part)))))))
    throw new KitError('denied','Choose a relative project source or documentation file.')
  if (!await validCheckout(root,signal) || await git(root,['rev-parse','--show-toplevel'],signal) !== root)
    throw new KitError('setup_required','The Pack homebase must be a Git checkout root.')
  const resolveCommit = async (input: string) => {
    try {
      const commit = await git(root,['rev-parse','--verify','--end-of-options',input+'^{commit}'],signal)
      if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) &&
          (input === 'HEAD' || commit.startsWith(input.toLowerCase()))) return commit
    } catch { signal.throwIfAborted() }
    throw new KitError('stale','Commit '+input+' is unavailable in this Pack homebase. Continue with the evidence that is available.')
  }
  const head = await resolveCommit(revision ?? 'HEAD')
  const baseline = base ? await resolveCommit(base) : undefined
  const literalPath = ':(literal)' + path
  const blobAt = async (commit: string) => {
    const entry = await git(root,['ls-tree','-z',commit,'--',literalPath],signal)
    if (!entry) return
    const blob = /^100(?:644|755) blob ([a-f0-9]{40,64})\t/.exec(entry)?.[1]
    if (!blob) throw new KitError('denied','The selected revision must contain a regular file, not a symlink, directory or submodule.')
    const bytes = Number(await git(root,['cat-file','-s',blob],signal))
    if (!Number.isSafeInteger(bytes) || bytes > 262144)
      throw new KitError('limited','The selected file exceeds the 256 KB text limit.')
    return blob
  }
  const blob = await blobAt(head)
  const baseBlob = baseline ? await blobAt(baseline) : undefined
  if (!blob && !baseBlob) throw new KitError('failed','This file is absent at the selected revision.')
  const raw = baseline
    ? await git(root,['diff','--no-ext-diff','--no-textconv','--no-renames','--no-color',baseline,head,'--',literalPath],signal,true)
    : await git(root,['cat-file','blob',blob!],signal,true)
  if (raw.includes('\0') || /(?:^|\n)Binary files .* differ\n/.test(raw))
    throw new KitError('failed','Choose a text file.')
  const content = scrubSource(raw)
  const all = content ? content.replace(/\n$/,'').split('\n') : []
  const start = Math.min(from,all.length + 1)
  const selected: string[] = []
  let length = 0
  for (const line of all.slice(start-1,start-1+lines)) {
    if (selected.length && length + line.length + 1 > 12000) break
    selected.push(line.slice(0,12000))
    length += line.length + 1
  }
  const to = start-1+selected.length
  return {path, revision:head, ...(baseline && {base:baseline}), from:start,to,total:all.length,
    text:selected.join('\n'), ...(to<all.length && {next:to+1})}
}

// Git config may include login details, local paths, and transport-specific ports.
function remoteAddress(raw: string) {
  let url: URL
  try { url = new URL(raw.replace(/^git@([a-zA-Z0-9.-]+):/, 'ssh://git@$1/')) }
  catch { return '' }
  const transport = url.protocol === 'git:' || url.protocol === 'ssh:'
  if (!transport && !['https:', 'http:'].includes(url.protocol)) return ''
  if (url.search || url.hash || !/^\/(?:[\w.-]+\/)+[\w.-]+\/?$/.test(url.pathname)) return ''
  const hostname = transport && url.hostname === 'ssh.github.com' ? 'github.com' : url.hostname
  const origin = transport ? 'https://' + hostname : url.origin
  const address = origin + url.pathname.replace(/\/$/, '').replace(/\.git$/i, '')
  return scrub(address) === address ? address : ''
}

export async function checkoutRemotes(cwd: string, signal: AbortSignal, includeOtherTransports = false) {
  try {
    if (!(await validCheckout(cwd, signal))) return []
    const raw = await git(cwd, ['config', '--local', '--no-includes', '--get-regexp', '^remote\\..*\\.url$'], signal)
    const remotes = []
    for (const line of raw.split('\n')) {
      const match = /^remote\.([a-zA-Z0-9._-]{1,80})\.url (.+)$/.exec(line)
      if (!match) continue
      const address = remoteAddress(match[2])
      if (address || includeOtherTransports)
        remotes.push({ name: match[1], url: address, github: githubSlug(address) })
    }
    return remotes.sort((a,b) => Number(b.name === 'origin') - Number(a.name === 'origin'))
  } catch {
    signal.throwIfAborted()
    return []
  }
}

async function history(root: string, cwd: string, signal: AbortSignal) {
  const repo: AuditRepo = {
    path: relative(root, cwd) || '.',
    branch: '',
    revision: '',
    commits: 0,
    hotspots: [],
  }
  let slug: string | undefined
  try {
    if (!(await validCheckout(cwd, signal))) return
    await git(cwd, ['rev-parse', '--show-toplevel'], signal)
  } catch {
    signal.throwIfAborted()
    return
  }
  try {
    repo.branch = compact(
      await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], signal),
    )
    repo.revision = compact(
      await git(cwd, ['rev-parse', '--short=12', 'HEAD'], signal),
    )
    const log = await git(
      cwd,
      [
        'log',
        '-48',
        '--relative',
        '--format=@@%H',
        '--name-only',
        '--no-decorate',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--',
        '.',
      ],
      signal,
    )
    const changes = new Map<string, number>()
    for (const line of log.split('\n')) {
      if (/^@@[0-9a-f]{40,64}$/.test(line)) repo.commits++
      else if (
        line &&
        line
          .split('/')
          .every(
            (s) => allowedName(s) && (!s.startsWith('.') || s === '.github'),
          )
      )
        changes.set(line, (changes.get(line) ?? 0) + 1)
    }
    repo.hotspots = [...changes.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([path, touches]) => ({ path: compact(path, 220), touches }))
  } catch {
    signal.throwIfAborted()
    repo.gitIssue = 'Commit history unavailable or empty.'
  }
  slug = (await checkoutRemotes(cwd, signal)).find(r => r.github)?.github
  return { repo, slug }
}

export async function inventory(
  p: Pack,
  homebase: string,
  signal: AbortSignal,
  phase: (s: string) => void,
  lookup = githubWork,
): Promise<Inventory> {
  const root = await approvedRoot(p, homebase).catch(() => {
    throw Error(
      'Choose an accessible project folder outside application data in Edit Pack.',
    )
  })
  if (root !== homebase || !(await fs.stat(root)).isDirectory())
    throw Error('The homebase moved. Choose its current folder in Edit Pack.')
  const files: string[] = [],
    samples: Sample[] = [],
    repos: AuditRepo[] = []
  let limited = false,
    skipped = 0,
    entries = 0
  const repositoryDirs = new Set([root])
  const graphDirs:string[]=[]
  const folders: { dir: string; rules: Rule[]; depth: number }[] = [
    { dir: root, rules: [], depth: 0 },
  ]
  phase('Reading the project')
  for (let cursor = 0; cursor < folders.length; cursor++) {
    signal.throwIfAborted()
    const { dir, rules, depth } = folders[cursor]
    if ((await fs.realpath(dir).catch(() => null)) !== dir) {
      skipped++
      continue
    }
    const list = await fs
      .readdir(dir, { withFileTypes: true })
      .catch(() => null)
    if (!list) {
      if (!cursor)
        throw Error('Cannot read this homebase. Check its folder permissions.')
      skipped++
      continue
    }
    if(list.some(e=>e.name==='graphify-out' && e.isDirectory())) graphDirs.push(relative(root,dir)||'.')
    const nestedRepo = list.some(
      (e) => e.name === '.git' && (e.isDirectory() || e.isFile()),
    )
    if (nestedRepo) repositoryDirs.add(dir)
    let active = nestedRepo ? [] : rules
    if (list.some((e) => e.name === '.gitignore' && e.isFile())) {
      try {
        const raw = await safeFile(root, join(dir, '.gitignore'))
        active = [...active, { dir, rules: ignore().add(raw.body) }]
      } catch {
        skipped++
        continue
      }
    }
    for (const entry of list.sort((a, b) => a.name.localeCompare(b.name))) {
      if (++entries > 600000) {
        limited = true
        break
      }
      if (
        !allowedName(entry.name) ||
        (entry.name.startsWith('.') && entry.name !== '.github') ||
        entry.isSymbolicLink()
      )
        continue
      const path = join(dir, entry.name)
      let ignored = false
      for (const rule of active) {
        const match = rule.rules.test(
          relative(rule.dir, path) + (entry.isDirectory() ? '/' : ''),
        )
        if (match.ignored) ignored = true
        else if (match.unignored) ignored = false
      }
      if (ignored) continue
      if (entry.isDirectory()) {
        if (depth >= 48 || folders.length >= 60000) {
          limited = true
          continue
        }
        folders.push({ dir: path, rules: active, depth: depth + 1 })
      } else if (entry.isFile()) {
        if (files.length === 200000) {
          limited = true
          break
        }
        files.push(relative(root, path))
      }
    }
    if (entries > 600000 || files.length === 200000) {
      limited = true
      break
    }
  }
  const picks = [
    {
      kind: 'manifest' as const,
      paths: files.filter((f) => manifest.test(basename(f))),
      max: 64,
    },
    {
      kind: 'workflow' as const,
      paths: files.filter((f) =>
        /(?:^|\/)\.github\/workflows\/.*\.ya?ml$/i.test(f),
      ),
      max: 18,
    },
    {
      kind: 'doc' as const,
      paths: files
        .filter((f) => docs.test(f))
        .sort(
          (a, b) =>
            Number(!/readme|architecture|roadmap|brief|prd/i.test(a)) -
            Number(!/readme|architecture|roadmap|brief|prd/i.test(b)),
        ),
      max: 30,
    },
    {
      kind: 'code' as const,
      paths: files.filter(
        (f) => sourceCode.test(f) && !/\.min\.|\.generated\./i.test(f),
      ),
      max: 64,
    },
  ]
  for (const { kind, paths, max } of picks) {
    // Spread code samples across the tree; prioritize project briefs and manifests.
    const chosen =
      kind === 'code' && paths.length > max
        ? Array.from(
            { length: max },
            (_, i) => paths[Math.floor((i * paths.length) / max)],
          )
        : paths.slice(0, max)
    for (const file of chosen) {
      signal.throwIfAborted()
      try {
        const { body } = await safeFile(root, join(root, file))
        samples.push({
          path: file,
          text: body.slice(0, kind === 'manifest' ? 24000 : 6500),
          kind,
        })
      } catch {
        skipped++
      }
    }
  }
  phase('Checking Git history and GitHub')
  if (repositoryDirs.size > 6) limited = true
  const cache = new Map<string, Github>()
  for (const dir of [...repositoryDirs].slice(0, 6)) {
    signal.throwIfAborted()
    const h = await history(root, dir, signal)
    if (!h) continue
    if (h.slug) {
      const info = cache.get(h.slug) ?? (await lookup(h.slug, signal))
      cache.set(h.slug, info)
      h.repo.github = info
    }
    repos.push(h.repo)
  }
  return { files, samples, repos, limited, skipped, graphDirs }
}
