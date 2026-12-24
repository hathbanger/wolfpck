import { branchAuthor, rememberAuthor } from '../apps/pr-finish.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { branchPattern, environment, ghBin, projectDirectory, repository } from './github-repository.ts'
import { KitError, deny, scrub, type Principal, type Row } from './contracts.ts'
import type { Pack } from '../store.ts'

const exec = promisify(execFile)
const gitBin = '/usr/bin/git'
const oid = /^[a-f0-9]{40}$/

export async function pushBranch(p: Pack, c: Principal, input: Row, signal: AbortSignal, guard: () => void, resources: Set<string>) {
  if (c.readOnlyTask || !(c.privateAccess || c.workHandoff)) deny()
  const branch = String(input.branch ?? ''), target = branch
  if (!branchPattern.test(branch))
    throw new KitError('failed', 'Choose a local branch name made of letters, digits, ., _, / and -.')
  const repo = await repository(p, c, input, signal, resources)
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
  if (force) {
    const defaultBranch = JSON.parse(await run(gh, ['api', '--hostname', 'github.com', 'repos/' + repo])).default_branch
    if (defaultBranch === target) throw new KitError('denied', 'Force pushes to the default branch ' + target + ' are not allowed. Push a new branch and open a pull request.')
  }
  guard()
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
  // Recorded first: a push can land even when a later step fails, and its author must not review it.
  rememberAuthor(p, branchAuthor(repo, target), c.member)
  await git('push', '--porcelain', ...(force ? ['--force-with-lease=refs/heads/' + target + ':' + remote] : []), url, sha + ':refs/heads/' + target)
  const after = (await git('ls-remote', '--heads', url, 'refs/heads/' + target)).split(/\s+/)[0] ?? ''
  if (after !== sha) throw new KitError('unknown', 'GitHub did not report ' + target + ' at ' + sha.slice(0, 12) + ' after the push. Check the branch before retrying.')
  return { repo, branch, remoteBranch: target, sha, previous: remote || null, created: !remote, forced: force && !!remote, url: 'https://github.com/' + repo + '/tree/' + target, unchanged: false, ...await openPr() }
}
