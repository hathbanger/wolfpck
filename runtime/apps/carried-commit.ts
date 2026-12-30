import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { environment, ghBin } from '../toolkit/github-repository.ts'
import { fetchMergeHistory } from '../toolkit/pr-merge-history.ts'

type Git = (...args: string[]) => Promise<string>
type Api = (path: string) => Promise<any>
const oid = /^[a-f0-9]{40}$/
const longest = 20

export type Carrying = {
  onBase: (commit: string) => Promise<boolean>
  /** Called before each merge is repeated, so its history can be fetched. */
  ready?: (mine: string, theirs: string) => Promise<void>
}

/**
 * Whether everything between an approved commit and the new one is the base branch coming in, exactly as git merges it
 * without help. Each step back must be a merge of the previous commit with a commit that is on the base branch, and
 * hold the very files git's own merge gives. A conflict somebody settled, or a change slipped into a merge, differs.
 */
export async function onlyBringsInBase(git: Git, approved: string[], head: string, { onBase, ready }: Carrying) {
  if (![...approved, head].every((one) => oid.test(one)) || approved.includes(head)) return false
  let at = head
  for (let step = 0; step < longest; step++) {
    const [tree, ...parents] = (await git('show', '-s', '--format=%T %P', at)).trim().split(/\s+/)
    if (parents.length !== 2) return false
    const [mine, theirs] = parents as [string, string]
    if (!(await onBase(theirs))) return false
    await ready?.(mine, theirs)
    // It fails on a conflict, which leaves the decision with the owner.
    const merged = await git('merge-tree', '--write-tree', '--no-messages', mine, theirs).catch(() => '')
    if (!tree || merged.trim() !== tree) return false
    if (approved.includes(mine)) return true
    at = mine
  }
  return false
}

/** Cheap first look at GitHub's own record, so an ordinary new commit never costs a fetch. */
async function onlyMerges(api: Api, approved: string[], head: string) {
  let at = head
  for (let step = 0; step < longest; step++) {
    const parents = (await api('commits/' + at + '?per_page=1'))?.parents
    if (!Array.isArray(parents) || parents.length !== 2) return false
    at = String(parents[0].sha)
    if (approved.includes(at)) return true
  }
  return false
}

/** Git without anybody's settings: they could change how files merge, or start a program. */
export function privateGit(dir: string, gh: string, signal: AbortSignal, env: NodeJS.ProcessEnv = environment()): Git {
  const quiet = [
    'core.hooksPath=/dev/null',
    'core.fsmonitor=false',
    'core.attributesFile=/dev/null',
    'init.templateDir=',
    'credential.helper=',
  ]
  const options = [...quiet, `credential.helper=!${gh} auth git-credential`].flatMap((one) => ['-c', one])
  return async (...args) => {
    const limits = { cwd: dir, env, signal, timeout: 100_000, maxBuffer: 4 * 1024 * 1024 }
    return (await promisify(execFile)('/usr/bin/git', [...options, ...args], limits)).stdout.trimEnd()
  }
}

/** Repeats the merges in a private copy that nobody else can write to, from what GitHub sends. */
export async function carriesOver(
  repo: string,
  base: string,
  approved: string[],
  head: string,
  api: Api,
  signal: AbortSignal,
) {
  if (!(await onlyMerges(api, approved, head))) return false
  const dir = await mkdtemp(join(tmpdir(), 'wolfpack-carry-'))
  try {
    const git = privateGit(dir, await ghBin(), signal)
    await git('init', '-q')
    await git('remote', 'add', 'origin', `https://github.com/${repo}.git`)
    const refs = [`refs/heads/${base}:refs/wolfpack/base`, head]
    await git('fetch', '--no-tags', '--depth=64', '--filter=blob:none', 'origin', ...refs)
    const compare = (from: string, to: string) => api(`compare/${from}...${to}?per_page=1`)
    return await onlyBringsInBase(git, approved, head, {
      onBase: async (commit) =>
        ['ahead', 'identical'].includes((await compare(commit, encodeURIComponent(base)))?.status),
      ready: async (mine, theirs) => {
        const parted = (await compare(theirs, mine))?.merge_base_commit?.sha
        if (!oid.test(parted ?? '')) throw Error('GitHub did not say where the branches parted.')
        if (!(await fetchMergeHistory(git, dir, { head: mine, base: theirs, refs, parted }, async () => {})))
          throw Error('The branches share no history.')
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
