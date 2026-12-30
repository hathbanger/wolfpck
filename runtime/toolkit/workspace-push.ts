import { branchAuthor, rememberAuthor } from '../apps/pr-finish.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { branchPattern, environment, ghBin, projectDirectory, repository, repositoryProvider, type RepositoryProvider } from './github-repository.ts'
import { KitError, deny, scrub, type Principal, type Row } from './contracts.ts'
import type { Pack } from '../store.ts'
import { checkPushTypes, recordTypedPush, type PushedVersion } from './push-types.ts'

const exec = promisify(execFile)
const gitBin = '/usr/bin/git'
const oid = /^[a-f0-9]{40}$/

// GitHub decides which branch is the default. Its name proves nothing, so no answer means no push.
async function defaultBranchOf(repo: string, signal: AbortSignal, provider: Pick<RepositoryProvider, 'connect'>) {
  const found = await provider.connect(repo, signal).then((api) => api('')).then((r) => r?.default_branch, () => undefined)
  signal.throwIfAborted()
  if (typeof found === 'string' && found) return found
  throw new KitError('failed', 'GitHub did not say which branch is the default in ' + repo + ', so nothing was pushed. Try again shortly.')
}

export async function pushBranch(p: Pack, c: Principal, input: Row, signal: AbortSignal, guard: () => void, resources: Set<string>, provider: Pick<RepositoryProvider, 'connect' | 'resolveRemotes'> = repositoryProvider) {
  if (c.readOnlyTask || !(c.privateAccess || c.workHandoff)) deny()
  const branch = String(input.branch ?? ''), target = branch
  if (!branchPattern.test(branch))
    throw new KitError('failed', 'Choose a local branch name made of letters, digits, ., _, / and -.')
  const repo = await repository(p, c, input, signal, resources, provider.resolveRemotes)
  const dir = await projectDirectory(p, c, input, resources)
  const env = environment()
  let gh = ''
  const run = (file: string, args: string[]) => exec(file, args, { cwd: dir, env, signal, timeout: 90000, maxBuffer: 4 * 1024 * 1024 }).then(r => r.stdout.trim())
  const git = (...args: string[]) => run(gitBin, [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
    '-c', 'credential.helper=', '-c', 'credential.helper=!' + gh + ' auth git-credential', ...args,
  ]).catch(error => {
    signal.throwIfAborted()
    const stderr = scrub(String((error as { stderr?: string }).stderr ?? ''))
    if (args[0] === 'push' && /non-fast-forward|fetch first|stale info/.test(stderr))
      throw new KitError('conflict', 'GitHub has commits on ' + target + ' that this branch does not. Fetch and rebase or merge them, or pass force=true to replace them.')
    const detail = stderr.trim().split('\n').filter(line => line && !line.startsWith('hint:')).slice(-3).join(' ')
    throw new KitError('failed', 'git ' + args[0] + ' failed' + (detail ? ': ' + detail.slice(0, 400) : '.'))
  })
  const sha = await git('rev-parse', '--verify', '--end-of-options', 'refs/heads/' + branch + '^{commit}')
    .catch(() => { throw new KitError('failed', 'No local branch named ' + branch + '. Commit on a branch with computer.run first.') })
  if (!oid.test(sha)) throw new KitError('failed', 'Could not resolve ' + branch + '.')
  gh = await ghBin()
  const url = 'https://github.com/' + repo + '.git'
  const remote = (await git('ls-remote', '--heads', url, 'refs/heads/' + target)).split(/\s+/)[0] ?? ''
  const force = input.force === true
  const defaultBranch = remote === sha ? '' : await defaultBranchOf(repo, signal, provider)
  if (remote && remote !== sha && defaultBranch === target)
    throw new KitError('denied', target + ' is the default branch of ' + repo + ', so nothing was pushed. ' +
      'Commit on a new branch, push that and open a pull request: pass title to workspace.push. ' +
      'Direct pushes to the default branch are not available yet, even when the owner asks for one. If they did, tell them this.')
  guard()
  const types = async () => {
    const tree = await git('rev-parse', sha + '^{tree}')
    const base = String(input.base ?? defaultBranch)
    // The checkout keeps its own index. This one only describes the version being pushed.
    let index = ''
    const files = (root: string, ...args: string[]) =>
      exec(gitBin, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '--work-tree=' + root, ...args], {
        cwd: dir, env: { ...env, GIT_INDEX_FILE: index }, signal, timeout: 90000, maxBuffer: 4 * 1024 * 1024,
      })
    let known: Promise<{ tip: string; fork: string }> | undefined
    const target = () => known ??= (async () => {
      const tip = (await git('ls-remote', '--heads', url, 'refs/heads/' + base)).split(/\s+/)[0] ?? ''
      if (!oid.test(tip)) throw new KitError('failed', 'The base branch ' + base + ' is not on GitHub.')
      await git('cat-file', '-e', tip + '^{commit}').catch(() => git('fetch', '--no-tags', '--no-write-fetch-head', url, tip))
      return { tip, fork: await git('merge-base', tip, sha) }
    })()
    const version: PushedVersion = {
      repository: repo, tree,
      changed: async () => {
        // A push that merges the base in changes files its branch never touched, so the branch's own changes count then.
        const plain = remote && await git('merge-base', '--is-ancestor', remote, sha)
          .then(() => git('rev-list', '--merges', '--count', remote + '..' + sha)).then(n => n === '0', () => false)
        return (await git('diff', '--no-renames', '--name-only', '-z', plain ? remote : (await target()).fork, sha)).split('\0').filter(Boolean)
      },
      checkout: async (root, only) => {
        index = root + '.index'
        await files(root, 'read-tree', sha)
        const chosen = only && (await files(root, 'ls-files', '-z', '--', ...only)).stdout.split('\0').filter(Boolean)
        if (!chosen || chosen.length) await files(root, 'checkout-index', '--prefix=' + root + '/', ...(chosen ? ['--', ...chosen] : ['--all']))
      },
      toBase: async (root) => void await files(root, 'restore', '--source=' + (await target()).tip, '--worktree', '--', ':/'),
      trustedLock: async (oid, file = 'pnpm-lock.yaml') =>
        await git('rev-parse', '--verify', '--end-of-options', (await target()).fork + ':' + file).catch(() => '') === oid,
    }
    return { tree, line: await checkPushTypes(p, c, version, signal) }
  }
  const openPr = async () => {
    if (!input.title) return {}
    const base = String(input.base ?? JSON.parse(await run(gh, ['api', '--hostname', 'github.com', 'repos/' + repo])).default_branch)
    if (!branchPattern.test(base) || base === target) throw new KitError('failed', 'Choose a base branch different from ' + target + '.')
    guard()
    const existing = JSON.parse(await run(gh, ['pr', 'list', '--repo', repo, '--head', target, '--base', base, '--state', 'open', '--json', 'url', '--limit', '1']))
    if (existing[0]?.url) return { pullRequest: String(existing[0].url) }
    const url = await run(gh, ['pr', 'create', '--repo', repo, '--head', target, '--base', base, '--title', String(input.title), '--body', String(input.body ?? '')])
      .catch(error => { throw new KitError('unknown', 'Pushed ' + target + ' but GitHub did not confirm the PR: ' + scrub(String((error as { stderr?: string }).stderr ?? '')).trim().slice(0, 300) + ' Check for an open PR before retrying.') })
    const link = url.split('\n').map(line => line.trim()).find(line => /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(line))
    if (!link) throw new KitError('unknown', 'Pushed ' + target + ' but could not read the PR URL. Check for an open PR before retrying.')
    return { pullRequest: link }
  }
  if (remote === sha) return { repo, branch, remoteBranch: target, sha, previous: remote, created: false, forced: false, url: 'https://github.com/' + repo + '/tree/' + target, unchanged: true, ...await openPr() }
  const { tree, line } = await types()
  guard()
  // Recorded first: a push can land even when a later step fails, and its author must not review it.
  rememberAuthor(p, branchAuthor(repo, target), c.member)
  // An empty lease creates the default branch only while GitHub still has none.
  await git('push', '--porcelain', ...(force || defaultBranch === target ? ['--force-with-lease=refs/heads/' + target + ':' + remote] : []), url, sha + ':refs/heads/' + target)
  const after = (await git('ls-remote', '--heads', url, 'refs/heads/' + target)).split(/\s+/)[0] ?? ''
  if (after !== sha) throw new KitError('unknown', 'GitHub did not report ' + target + ' at ' + sha.slice(0, 12) + ' after the push. Check the branch before retrying.')
  recordTypedPush(p, repo, tree, sha)
  return { repo, branch, remoteBranch: target, sha, previous: remote || null, created: !remote, forced: force && !!remote, url: 'https://github.com/' + repo + '/tree/' + target, unchanged: false, ...(line ? { types: line } : {}), ...await openPr() }
}
