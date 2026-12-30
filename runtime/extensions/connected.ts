import { createHash } from 'node:crypto'
import { z } from 'zod'
import { oracleHost } from '../oracle/host.ts'
import type { Pack } from '../store.ts'
import { scrub } from '../credential-redaction.ts'
import type { ExtensionTool, Principal } from './api.ts'
import type { ExtensionToolEntry, LoadedExtension } from './registry.ts'

export type RemoteTool = {
  id: string
  name: string
  readOnly: boolean
  definition: string
  description: string
  input: Record<string, unknown>
}
export type ConnectedTool = { connection: string; url: string; host: string; name: string; tool: RemoteTool }

const remote = z.object({
  name: z.string().min(1).max(200),
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z.object({ readOnlyHint: z.boolean().optional() }).optional(),
})
const schemaLimit = 24_000
const linearEndpoint = 'https://mcp.linear.app/mcp'

export const namespace = (name: string, id: string) =>
  (name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '')
    .slice(0, 16)
    .replace(/-$/, '') || 'server') +
  '-' +
  id.slice(0, 4)

/** The tools a server listed, under Pack tool ids. A server that does not mark a tool read-only is taken to change things. */
export function remoteTools(space: string, listed: unknown): RemoteTool[] {
  const used = new Set<string>()
  return z
    .array(z.unknown())
    .parse(listed)
    .flatMap((item) => {
      const parsed = remote.safeParse(item)
      if (!parsed.success) return []
      const { name, title, description, inputSchema, annotations } = parsed.data
      const stem =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^[^a-z]+|_+$/g, '')
          .slice(0, 32) || 'tool'
      let id = stem
      for (let n = 2; used.has(id); n++) id = stem + '_' + n
      used.add(id)
      const { $schema: _, $id: __, id: ___, ...schema } = inputSchema
      const readOnly = annotations?.readOnlyHint === true
      return [
        {
          id: space + '.' + id,
          name,
          readOnly,
          description: scrub(description || title || name).slice(0, 2000),
          input: JSON.stringify(schema).length > schemaLimit ? { type: 'object' } : schema,
          definition: createHash('sha256')
            .update(JSON.stringify([name, title, description, inputSchema, readOnly]))
            .digest('hex'),
        },
      ]
    })
}

// Reads and changes share this surface. Whether a change may run is decided on each call.
export function connectedAllowed(c: Principal, readOnly: boolean, url?: string) {
  if (c.actor === 'owner') return readOnly
  // Only the paired owner's own turn can discover Linear reads. Never trust a server's display name.
  const slackRead = !!c.slackOwnerDM && c.privateAccess && !c.scheduled && readOnly && url === linearEndpoint
  return (
    (c.privateAccess || !!c.ownerExecution) &&
    (readOnly || !c.readOnlyRole) &&
    (!c.externalConversation || slackRead) &&
    !c.telegramGuestLevel &&
    !c.telegramOwnerRepository &&
    !c.slackNotesOnly &&
    !c.slackOperator &&
    !c.council &&
    !c.care &&
    !c.monitorAssist &&
    !c.reviewId &&
    !c.appDraft &&
    !c.issueBuild &&
    !c.batchRepair &&
    !c.batchReview &&
    !c.buildConversation &&
    !c.publicIssueOnly
  )
}

const entries = new Map<string, ExtensionToolEntry & { remote: ConnectedTool }>()
const loaded = new WeakMap<Pack, LoadedExtension[]>()

function load(p: Pack) {
  return p.rows("select * from mcp_connections where state!='adding'").flatMap((row) => {
    const host = new URL(row.url).host
    const extension: LoadedExtension = {
      manifest: {
        id: row.namespace,
        name: row.name,
        version: '1.0.0',
        description: host,
        tags: [],
        wolfpack: '*',
        main: 'connected.ts',
        permissions: { network: [], secrets: [], commands: [], files: [] },
        settings: {},
        links: [],
      },
      definition: { tools: {} },
      dir: '',
      settings: {},
      allPacks: false,
      links: [],
      base: {
        id: row.namespace,
        dir: '',
        settings: {},
        secret: () => undefined,
        log: () => {},
        fetch: (...args) => fetch(...args),
      },
    }
    for (const id of entries.keys()) if (id.startsWith(row.namespace + '.')) entries.delete(id)
    for (const tool of JSON.parse(row.tools) as RemoteTool[]) {
      const spec: ExtensionTool = {
        group: row.name,
        label: row.name + ' (' + host + ')',
        verb: tool.readOnly ? 'read' : 'write',
        description: tool.description,
        // Put the connected reader ahead of the optional team-key extension and issue-label tools.
        search:
          row.url === linearEndpoint && tool.readOnly && tool.name === 'ListIssues'
            ? ['Linear issues', 'Linear tickets', 'Linear MCP']
            : undefined,
        input: {},
        output: z.unknown(),
        timeoutMs: 90_000,
        newestRunOnly: true,
        allowed: (c) => connectedAllowed(c, tool.readOnly, row.url),
        run: async () => {
          throw Error('Connected tools run through their server')
        },
      }
      extension.definition.tools![tool.id] = spec
      entries.set(tool.id, {
        extension,
        id: tool.id,
        spec,
        input: z.looseObject({}).meta(tool.input),
        remote: { connection: row.id, url: row.url, host, name: row.name, tool },
      })
    }
    return row.state === 'disconnected' ? [] : [extension]
  })
}

/** An Oracle has no connections of its own. It sees its Pack's. */
export function connectedExtensions(of: Pack) {
  const p = oracleHost(of) ?? of
  let found = loaded.get(p)
  if (!found) loaded.set(p, (found = load(p)))
  return found
}
export const connectionsChanged = (p: Pack) => void loaded.set(p, load(p))
export const connectedTool = (id: string) => entries.get(id)
export const connectedToolIds = () => [...entries.keys()]
