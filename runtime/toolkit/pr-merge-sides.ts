import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { KitError, type Row } from './contracts.ts'
import { editablePath, ReviewFileDenied } from './github-repository.ts'
import { unfitEdits } from './pr-drafts.ts'

type Git = (...args: string[]) => Promise<string>
export type Side = 'target' | 'pr'

export const takeRows = (input: Row): Row[] => [
  ...(input.takeTarget ?? []).map((path: string) => ({ path, take: 'target' })),
  ...(input.takePr ?? []).map((path: string) => ({ path, take: 'pr' })),
]

/** Taking a side starts that file over, so only what came after the last choice still counts. */
export function settledRows(rows: Row[]) {
  const last = new Map<string, number>()
  rows.forEach((row, at) => row.take && last.set(row.path, at))
  return rows.filter((row, at) => at >= (last.get(row.path) ?? 0))
}

/** The same rows as tool input. The order between files does not matter, and within a file the side comes first. */
export function asInput(rows: Row[]) {
  const paths = (side: Side) => rows.filter((row) => row.take === side).map((row) => row.path as string)
  return {
    edits: rows.filter((row) => !row.take),
    ...(paths('target').length && { takeTarget: paths('target') }),
    ...(paths('pr').length && { takePr: paths('pr') }),
  }
}

export function countRows(rows: Row[]) {
  const takes = rows.filter((row) => row.take).length
  const edits = rows.length - takes
  return [
    (edits || !takes) && (edits === 1 ? '1 edit' : edits + ' edits'),
    takes && (takes === 1 ? '1 file taken from one side' : takes + ' files taken from one side'),
  ]
    .filter(Boolean)
    .join(' and ')
}

const listed = (text: string) => text.split('\0').filter(Boolean)
export const isProtected = (path: string, reviewed?: ReadonlySet<string>) => {
  try {
    editablePath(path, reviewed)
    return false
  } catch (error) {
    if (error instanceof ReviewFileDenied) return true
    throw error
  }
}

export const protectedAdvice = (paths: string[], branch: string) =>
  `Cannot be edited here: ${JSON.stringify(paths)}. takeTarget accepts the target branch's version unchanged. Any other version needs a person who can push to ${branch}.`

const numstat = (text: string) =>
  listed(text).map((line) => {
    const [added, removed, ...path] = line.split('\t')
    return { path: path.join('\t'), added, removed }
  })

type Merge = { head: string; base: string }
/**
 * Picks what still holds from a merge prepared on earlier commits. A file that either branch changed since then is left
 * as a conflict to look at again, and so is one whose edits no longer fit.
 */
export async function carryMerge(
  git: Git,
  work: string,
  earlier: Merge & { rows: Row[] },
  now: Merge & { conflicts: string[]; reviewed?: ReadonlySet<string> },
  blobs: (revision: string, paths: string[]) => Promise<Map<string, string>>,
) {
  // Git names the target commit in the conflict itself, so the same conflict reads differently on a newer one.
  const marked = (text: string) => text.replaceAll('>>>>>>> ' + earlier.base, '>>>>>>> ' + now.base)
  const rows = settledRows(earlier.rows).map((row) =>
    row.take ? row : { ...row, before: marked(row.before ?? ''), after: marked(row.after ?? '') },
  )
  const paths = [...new Set(rows.map((row) => row.path as string))]
  const [oldHead, oldBase, head, base] = await Promise.all(
    [earlier.head, earlier.base, now.head, now.base].map((revision) => blobs(revision, paths)),
  )
  const left: Record<'changed' | 'settled' | 'unfit' | 'locked', string[]> = {
    changed: [],
    settled: [],
    unfit: [],
    locked: [],
  }
  const carried: string[] = []
  for (const path of paths) {
    const own = rows.filter((row) => row.path === path)
    const side = own.find((row) => row.take)?.take as Side | undefined
    if (!now.conflicts.includes(path) && side !== 'target') left.settled.push(path)
    else if (oldBase.get(path) !== base.get(path) || oldHead.get(path) !== head.get(path)) left.changed.push(path)
    // The earlier job may have been cleared to edit a protected file. That does not extend to this one.
    else if (isProtected(path, now.reviewed) && own.some((row) => row.take !== 'target')) left.locked.push(path)
    else {
      const from = side && (side === 'target' ? now.base : now.head)
      const read = async () =>
        from
          ? (await git('ls-tree', from, '--', path)) && (await git('show', from + ':' + path)) + '\n'
          : fs.readFile(join(work, path), 'utf8').catch(() => undefined)
      const edits = own.filter((row) => !row.take)
      const misfits = edits.length ? await unfitEdits(edits, async () => (await read()) || undefined) : []
      ;(misfits.length ? left.unfit : carried).push(path)
    }
  }
  const named = (files: string[]) =>
    files.slice(0, 60).join(', ') + (files.length > 60 ? ` and ${files.length - 60} more` : '')
  const notes = [
    `Your earlier merge was prepared on pull request ${earlier.head.slice(0, 12)} and target ${earlier.base.slice(0, 12)}.`,
    carried.length && `Carried over, tests not run yet: ${named(carried)}`,
    left.changed.length &&
      `Not carried over, a branch changed the file since. Look at it again: ${named(left.changed)}`,
    left.unfit.length && `Not carried over, the edits no longer fit: ${named(left.unfit)}`,
    left.locked.length && `Not carried over, the file is protected here: ${named(left.locked)}`,
    left.settled.length && `Not needed any more, the file no longer conflicts: ${named(left.settled)}`,
  ].filter((note) => typeof note === 'string')
  return { rows: rows.filter((row) => carried.includes(row.path)), notes }
}

const size = (row?: { added: string; removed: string }) =>
  !row ? 'no lines' : row.added === '-' ? 'binary' : `+${row.added} −${row.removed}`

/** Applies the chosen sides and the edits in order. Returns the files that still conflict and what each choice gives up. */
export async function settleConflicts(
  git: Git,
  work: string,
  merge: { head: string; base: string; conflicts: string[]; autoResolved: ReadonlySet<string> },
  rows: Row[],
  apply: (edits: Row[]) => Promise<void>,
  reviewed?: ReadonlySet<string>,
) {
  const { head, base, conflicts } = merge
  const changed = async (revision: string) =>
    new Set(listed(await git('diff', '--cached', '--no-renames', '--name-only', '-z', revision)))
  const conflicting = new Set([...conflicts, ...merge.autoResolved])
  const sides = new Map(rows.filter((row) => row.take).map((row) => [row.path as string, row.take as Side]))
  const edited = new Set(rows.filter((row) => !row.take).map((row) => row.path as string))
  const outside = [...edited].filter((path) => !conflicting.has(path) && !sides.has(path))
  if (outside.length)
    throw new KitError(
      'conflict',
      `Supply a resolution for each unresolved file only: ${JSON.stringify(conflicts)}. To change another file in this merge, name it in takeTarget first.`,
    )
  const [fromPr, fromTarget] = sides.size ? await Promise.all([changed(base), changed(head)]) : [new Set(), new Set()]
  for (const [path, side] of sides) {
    const both = conflicting.has(path) || (fromPr.has(path) && fromTarget.has(path))
    if (side === 'pr' && !conflicting.has(path))
      throw new KitError(
        'conflict',
        `${JSON.stringify(path)} does not conflict, so both sides are already in the merge.`,
      )
    if (isProtected(path, reviewed) && (side === 'pr' || (fromPr.has(path) && !both)))
      throw new ReviewFileDenied(
        path,
        side === 'pr'
          ? 'Only the target’s version of this protected file can be taken here.'
          : 'Only the pull request changed this protected file, so undoing that needs a person.',
      )
  }
  const notes: string[] = []
  if (sides.size) {
    const cut = (await git('merge-base', head, base)).trim()
    const [mine, theirs] = await Promise.all(
      [head, base].map(async (side) => {
        const stat = await git('diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--numstat', '-z', cut, side)
        return new Map(numstat(stat).map((row) => [row.path, row]))
      }),
    )
    for (const [path, side] of sides) {
      const lost = side === 'target' ? mine.get(path) : theirs.get(path)
      const after = edited.has(path) ? ', before the edits here' : ''
      if (lost)
        notes.push(
          side === 'target'
            ? `Drops this pull request's own change in ${path} (${size(lost)})${after}`
            : `Undoes the target branch's change in ${path} (${size(lost)})${after}`,
        )
    }
  }
  for (const row of rows) {
    if (!row.take) {
      await apply([row])
      continue
    }
    const from = row.take === 'target' ? base : head
    const spec = ':(literal)' + row.path
    if (await git('ls-tree', from, '--', row.path)) await git('checkout', '-q', from, '--', spec)
    else await git('rm', '-q', '-f', '--ignore-unmatch', '--', spec)
  }
  const open: string[] = []
  for (const path of conflicts) {
    if (!sides.has(path) && !edited.has(path)) open.push(path)
    else if (edited.has(path)) {
      const text = await fs.readFile(join(work, path), 'utf8')
      if (/^<{7} /m.test(text) && /^>{7} /m.test(text)) open.push(path)
    }
  }
  if (!open.length && edited.size) {
    await git('add', '--', ...[...edited].map((path) => ':(literal)' + path))
    const check = async (against: string, paths: string[]) =>
      paths.length &&
      (await git('diff', '--cached', '--check', against, '--', ...paths.map((path) => ':(literal)' + path)))
    try {
      await check(
        head,
        [...edited].filter((path) => sides.get(path) !== 'target'),
      )
      await check(
        base,
        [...edited].filter((path) => sides.get(path) === 'target'),
      )
    } catch {
      throw new KitError('failed', 'The resolution contains whitespace errors or conflict markers.')
    }
    notes.push('Passed git diff --check on conflict resolutions')
  }
  return { open, notes }
}

/** What the pull request still changes once the target is merged in. */
export async function remainingDiff(git: Git, base: string) {
  const files = numstat(
    await git('diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv', '--numstat', '-z', base),
  )
  if (!files.length) return 'After this merge the pull request changes nothing compared with its target.'
  const shown = files.slice(0, 60).map((file) => `${file.path} ${size(file)}`)
  return (
    `After this merge the pull request changes ${files.length === 1 ? '1 file' : files.length + ' files'} compared with its target:\n` +
    shown.join('\n') +
    (files.length > shown.length ? `\nand ${files.length - shown.length} more` : '')
  )
}
