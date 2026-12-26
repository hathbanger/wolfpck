import { execFileSync } from 'node:child_process'
import { gitBinary } from './build-worktrees.ts'
import { githubSlug } from './team-evidence.ts'
import { scrub } from './toolkit/contracts.ts'
import { executable } from './toolkit/integrations.ts'

export type BuildBase = {
  // The commit a new worktree starts from.
  commit: string
  // Fetched commits the homebase does not have yet.
  merge: string[]
  // What to tell the owner. Empty when the homebase has no remote.
  note: string
  current: boolean
  // Changes when there is something new to tell.
  key: string
}

// Runs outside the command sandbox: no hooks, and only HTTPS can reach another repository.
export const host = {
  git(root: string, args: string[]): string {
    const gh = executable('gh')
    const options = [
      'core.hooksPath=/dev/null',
      'core.fsmonitor=false',
      'gc.auto=0',
      'maintenance.auto=false',
      'credential.helper=',
      ...(gh ? ['credential.helper=!' + gh + ' auth git-credential'] : []),
    ]
    return execFileSync(gitBinary(), [...options.flatMap((option) => ['-c', option]), ...args], {
      cwd: root,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: 'https',
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
    }).trim()
  },
}

const short = (sha: string) => sha.slice(0, 12)

// Fetches the homebase's upstream branch without moving any local branch or file.
// Undefined when there is no commit to start from.
export function buildBase(root: string): BuildBase | undefined {
  const git = (...args: string[]) => host.git(root, args)
  const read = (...args: string[]) => {
    try {
      return git(...args)
    } catch {
      return ''
    }
  }
  const head = read('rev-parse', '--verify', 'HEAD')
  if (!head) return
  const local = { commit: head, merge: [] as string[] }
  const stale = (reason: string): BuildBase => ({
    ...local,
    current: false,
    key: 'stale:' + reason,
    note: `Wolfpack couldn’t fetch the latest base branch: ${reason}. This Build is working from local commit ${short(head)}, which may be out of date.`,
  })
  try {
    const remotes = git('remote').split('\n').filter(Boolean)
    if (!remotes.length) return { ...local, current: true, key: '', note: '' }
    const branch = read('symbolic-ref', '--quiet', '--short', 'HEAD')
    if (!branch) return stale('the homebase is not on a branch')
    const remote =
      read('config', '--get', `branch.${branch}.remote`) || (remotes.includes('origin') ? 'origin' : remotes[0])
    const ref = read('config', '--get', `branch.${branch}.merge`) || 'refs/heads/' + branch
    const name = remote + '/' + ref.replace(/^refs\/heads\//, '')
    const slug = githubSlug(read('config', '--get', `remote.${remote}.url`))
    if (!slug) return stale(`remote ${remote} is not a github.com repository`)
    const url = `https://github.com/${slug}.git`
    const sha = git('ls-remote', '--', url, ref).split(/\s+/)[0]
    if (!sha) return stale(`${name} was not found on GitHub`)
    git('fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--', url, ref)
    git('cat-file', '-e', sha + '^{commit}')
    const contains = (ancestor: string, commit: string) => {
      try {
        git('merge-base', '--is-ancestor', ancestor, commit)
        return true
      } catch {
        return false
      }
    }
    const fetched = { current: true, key: sha }
    if (sha === head)
      return {
        ...local,
        ...fetched,
        note: `This Build starts from ${short(sha)}, the latest ${name}, fetched just now.`,
      }
    if (contains(sha, head))
      return {
        ...local,
        ...fetched,
        note: `This Build starts from local commit ${short(head)}, which includes the latest ${name} (${short(sha)}), fetched just now.`,
      }
    if (contains(head, sha))
      return {
        ...fetched,
        commit: sha,
        merge: [sha],
        note: `This Build starts from ${short(sha)}, the latest ${name}, fetched just now. The homebase was at ${short(head)}.`,
      }
    return {
      ...fetched,
      commit: head,
      merge: [sha],
      note: `Local commit ${short(head)} and the latest ${name} (${short(sha)}, fetched just now) have diverged. This Build takes in both.`,
    }
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
    const reason = scrub(stderr || (error as Error).message)
      .split('\n')
      .slice(-2)
      .join(' ')
    return stale(reason.slice(0, 200).replace(/[.\s]+$/, ''))
  }
}
