import { parentPort, Worker, workerData } from 'node:worker_threads'
import { addOwnWorktree, buildRepository, removeOwnWorktree, WorktreeBlocked } from './build-worktrees.ts'
import { KitError } from './toolkit/contracts.ts'

// The Git work waits for its commands, and a large checkout takes seconds. A worker keeps the server free meanwhile.

type Job = { root: string; member: { id: string; name: string }; action: 'add' | 'remove'; from?: string }
type Answer = { said: string } | { blocked: string }

const list = (dirs: string[]) =>
  dirs.slice(0, 20).join(', ') + (dirs.length > 20 ? ` and ${dirs.length - 20} more` : '')

function work({ root, member, action, from }: Job) {
  if (action === 'remove') {
    const { path, branch } = removeOwnWorktree(root, member)
    return `Removed ${path}.${branch ? ` Its branch ${branch} is still in the repository.` : ''}`
  }
  const at = addOwnWorktree(root, member, from)
  return [
    at.existed
      ? `You already have a worktree: ${at.path}, on ${at.branch || 'no branch'} at ${at.commit}, with ${at.changes || 'no'} uncommitted ${at.changes === 1 ? 'change' : 'changes'}. It was left as it is. For other work, commit what is there, then use git switch -c <branch> <start>.`
      : `Your worktree is ${at.path}, on new branch ${at.branch} at ${at.commit}.`,
    `Run commands there with git -C or cd, and commit there. workspace.push pushes its branch. In workspace.edit, start paths with ${at.path.slice(root.length + 1)}/.`,
    ...(at.packages.length
      ? [
          `Packages are not installed there. These folders in the homebase fit its lock files. Copy what you need with cp -cR: ${list(at.packages)}`,
        ]
      : []),
  ].join('\n')
}

if (parentPort && workerData?.ownWorktree) {
  let answer: Answer
  try {
    answer = { said: work(workerData.ownWorktree) }
  } catch (error) {
    if (!(error instanceof WorktreeBlocked)) throw error
    answer = { blocked: `${error.command} did not run. ${error.message}` }
  }
  parentPort.postMessage(answer)
}

let last: Promise<unknown> = Promise.resolve()

/** What Wolfpack knows about the agent's other jobs. */
type Jobs = { others: () => number; done: () => void }

/** One at a time. A started one is never cut off halfway: asking again finds what it made. */
export async function ownWorktree(job: Job, signal: AbortSignal, jobs: Jobs) {
  if (!buildRepository(job.root))
    throw new KitError('setup_required', 'Worktrees need a homebase that is a Git checkout on a Mac.')
  const next = last.then(async () => {
    signal.throwIfAborted()
    const others = jobs.others()
    const [who, them] =
      others === 1 ? ['Another open job of yours has', 'it'] : [`${others} other open jobs of yours have`, 'them']
    if (others && job.action === 'remove')
      throw new KitError(
        'conflict',
        `${who} been given this worktree, so it stays. Remove it when no other job needs it.`,
      )
    const answer = await new Promise<Answer>((resolve, reject) => {
      const worker = new Worker(new URL('./own-worktree.ts', import.meta.url), {
        execArgv: [],
        workerData: { ownWorktree: job },
      })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(Error('The worktree step ended early. Ask again to see what is there.')))
    })
    if ('blocked' in answer) throw new KitError('failed', answer.blocked)
    jobs.done()
    return others
      ? `${answer.said}\n${who} been given this worktree too. Switching its branch or changing files there changes them for ${them} as well. The homebase checkout is the alternative.`
      : answer.said
  })
  last = next.catch(() => {})
  return next
}
