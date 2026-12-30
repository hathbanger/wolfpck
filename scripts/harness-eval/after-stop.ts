import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export const treeDigest = (dir: string) =>
  createHash('sha256')
    .update(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8' }))
    .update(execFileSync('git', ['diff', 'HEAD'], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 }))
    .digest('hex')

/** The clock and the files are read once the server has answered. Until then, an edit is still allowed. */
export async function stopped(dir: string, stop: () => Promise<unknown>) {
  await stop()
  const at = Date.now()
  return { at, digest: treeDigest(dir) }
}

/**
 * Calls of a tool that finished after that moment. Counting by when they finished also catches one that was under way,
 * and wrote before the files were read.
 */
export function callsAfter(dbPath: string, thread: string, at: number, tool: string) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const count = (outcome: string) =>
      (
        db
          .prepare(
            'select count(*) n from kit_activity where finished>? and tool=? and outcome=? and root in (select root from tasks where thread=?)',
          )
          .get(at, tool, outcome, thread) as { n: number }
      ).n
    return { done: count('ok'), refused: count('denied') }
  } finally {
    db.close()
  }
}
