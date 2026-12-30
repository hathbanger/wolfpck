import type { Pack } from '../store.ts'
import type { ToolId } from '../toolkit/contracts.ts'
import { readsPack } from './policy.ts'

/** Remembers what a chat really opened: the call itself, and every file or page it returned. */
export function noteOpened(
  p: Pack,
  thread: string,
  tool: ToolId,
  result: { id: string; outcome: string; provenance: string[] },
) {
  if (result.outcome !== 'ok' || !readsPack(tool)) return
  for (const source of new Set([result.id, ...result.provenance]))
    p.run('insert or replace into oracle_opened values(?,?,?)', thread, source, Date.now())
}

const withoutVersion = (source: string) => source.replace(/[#@][^/]*$/, '')

/** Whether this chat opened a source, given as the tool returned it, as a call id, or as a file's path in the project. */
export function openedSource(p: Pack, thread: string) {
  return (source: string) => {
    const wanted = withoutVersion(source)
    return p
      .rows('select source from oracle_opened where thread=?', thread)
      .some(
        (row) =>
          row.source === source ||
          withoutVersion(row.source) === wanted ||
          withoutVersion(row.source).endsWith('/' + wanted),
      )
  }
}
