// A partial clone that merges asks GitHub for file contents while it writes merged files of its own. Git can then
// ask GitHub for one of those merged files, and GitHub refuses the whole batch, wanted files included.
// Reading each side's changes first brings in every file the merge needs, before Git has written any.
// If this lets a repair succeed where it used to stop, raise checkout in runtime/apps/repair-restarts.ts so held repairs try again.
export async function fetchMergeFiles(git: (...args: string[]) => Promise<string>, head: string, base: string) {
  const ancestors = (await git('merge-base', '--all', head, base)).split('\n').filter(Boolean)
  for (const ancestor of ancestors)
    for (const side of [head, base])
      await git('diff', '--shortstat', '--no-renames', '--no-ext-diff', '--no-textconv', ancestor, side)
}
