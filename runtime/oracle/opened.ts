import type { Pack } from '../store.ts'
import type { ToolId } from '../toolkit/contracts.ts'
import { connectedTool } from '../extensions/connected.ts'
import { oracleHost } from './host.ts'
import { readIdea } from './map.ts'
import { readsPack } from './policy.ts'
import { onSite } from './site.ts'

/** Remembers what a chat really opened: the call itself, and every file or page it returned. */
export function noteOpened(
  p: Pack,
  thread: string,
  tool: ToolId,
  result: { id: string; outcome: string; provenance: string[]; data?: unknown },
) {
  if (result.outcome !== 'ok' || !readsPack(tool)) return
  const app = connectedTool(tool)?.remote
  const items = app ? returnedItems(String((result.data as { text?: string })?.text ?? ''), app.host) : []
  for (const source of new Set([result.id, ...result.provenance, ...items]))
    p.run('insert or replace into oracle_opened values(?,?,?)', thread, source, Date.now())
}

/**
 * The items an app returned, by their own links. A link counts when it is a whole value of the answer and leads
 * to that app, so an address somebody typed into an issue's text never becomes a source.
 */
function returnedItems(text: string, host: string) {
  const values = [...text.matchAll(/"(https:\/\/[^"\s\\]{1,500})"|^(https:\/\/\S{1,500})$/gm)].map((m) => m[1] ?? m[2])
  return [...new Set(values)].filter((link) => onSite(link, host)).slice(0, 200)
}

/** An idea as the room shows it. A fact from an app the Pack has connected carries a link the owner can open. */
export function showIdea(store: Pack, id: string) {
  const idea = readIdea(store, id)
  const hosts = (oracleHost(store)?.rows('select url from mcp_connections') ?? []).map((row) => new URL(row.url).host)
  const link = ({ source }: { source: string | null }) =>
    source && hosts.some((host) => onSite(source, host)) ? source : undefined
  return { ...idea, facts: idea.facts.map((fact) => ({ ...fact, link: link(fact) })) }
}
export type ShownIdea = ReturnType<typeof showIdea>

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
