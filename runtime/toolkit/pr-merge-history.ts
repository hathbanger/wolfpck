import { promises as fs } from 'node:fs'
import { join } from 'node:path'

type Git = (...args: string[]) => Promise<string>
const steps = [['--deepen=256'], ['--deepen=1024'], ['--unshallow']]

/**
 * Fetches history until Git can see where the two branches parted. A merge from an older commit that the short
 * history happens to share reports conflicts in files neither branch disagrees on.
 * Returns whether the branches share any history.
 */
export async function fetchMergeHistory(
  git: Git,
  work: string,
  { head, base, refs, parted }: { head: string; base: string; refs: string[]; parted?: string },
  verify: () => Promise<void>,
) {
  const shallow = () =>
    fs.readFile(join(work, '.git', 'shallow'), 'utf8').then(
      (text) => text.split('\n'),
      () => undefined,
    )
  const bases = async () => (await git('merge-base', '--all', head, base).catch(() => '')).split('\n').filter(Boolean)
  const settled = async (cut: string[]) => {
    if (!parted || !(await bases()).includes(parted)) return false
    // History cut off after the branches parted could still hide another shared commit.
    const ends = await git('rev-list', '--max-parents=0', head, base, '^' + parted)
    return !ends.split('\n').some((commit) => commit && cut.includes(commit))
  }
  for (const step of steps) {
    const cut = await shallow()
    if (!cut || (await settled(cut))) break
    // Commits alone are enough to find the place. Git asks for the files of the ones it merges.
    await git('fetch', '--no-tags', ...step, '--filter=tree:0', 'origin', ...refs)
    await verify()
  }
  return (await bases()).length > 0
}
