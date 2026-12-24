import type { ToolHandler } from './index.ts'
import { toolId, type Row } from '../contracts.ts'
import { mergeRequestRefusal } from '../../github-watches.ts'
import { checkAction } from '../host.ts'
import {
KitError
} from '../contracts.ts'
import {
allowedSources
} from '../sources.ts'
import { packQuery,packQueryRepair,packSchema,QueryError } from '../../pack-query.ts'
import { access,discover,workspaceToolAccess,type InvokeState } from '../host.ts'

export async function packSchemaTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "pack.schema" | "pack.query" | import("../contracts.ts").ExtensionToolId
      try {
        const out = t === 'pack.schema' ? packSchema(inv.p, inv.a.table) : await packQuery(inv.p, inv.a.sql, inv.a.limit ?? 100)
        inv.result.data = out
        inv.result.summary = 'rows' in out ? out.rows.length + (out.truncated ? '+' : '') + ' rows in ' + out.ms + ' ms' : out.tables.length + ' tables'
      } catch (e) {
        if (!(e instanceof QueryError)) throw e
        if (t !== 'pack.query' || !e.schemaIssue) throw new KitError('failed', e.message)
        inv.signal.throwIfAborted()
        access(inv.p,inv.c,t)
        try {
          access(inv.p,inv.c,'pack.schema')
        } catch (error) {
          if (error instanceof KitError && error.outcome === 'denied') throw new KitError('failed', e.message)
          throw error
        }
        const repair = packQueryRepair(inv.p,inv.a.sql,e.schemaIssue)
        inv.result.outcome = 'failed'
        inv.result.data = {repair}
        inv.result.summary = e.message + ('columns' in repair
          ? ' Use the verified columns in repair to revise and retry the query.'
          : ' Inspect the intended table with pack.schema, then revise and retry the query.')
      }
    }

export async function toolkitListTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const tools = discover(inv.p,inv.c).filter(x=>x.enabled && x.allowed)
      const { writable } = workspaceToolAccess(inv.p,inv.c,new Set(tools.map(x=>x.id)))
      inv.result.data = {
        tools: tools
          .filter(x=>x.id!=='workspace.edit' || writable)
          .map((x) =>
            inv.a.operation === x.id
              ? { id: x.id, description: x.description, input: x.input }
              : { id: x.id, category: x.category },
          ),
        sources: allowedSources(inv.p, inv.c).map((s) => ({
          id: s.id,
          name: s.label,
          kind: s.kind,
          state: s.state,
          revision: s.revision,
        })),
      }
    }

async function toolkitCheckTool(inv: InvokeState) {
  const { p, c, a, signal, result } = inv
      const {verifiedSourceBlock,...checked} = await checkAction(p,c,a,signal)
      const unapproved = ['available','ready'].includes(checked.status) && toolId(a.tool)==='github.watch' &&
        a.input?.action==='merge_when_ready' && typeof a.input.target==='string'
        ? mergeRequestRefusal(p,c,a.input.target) : undefined
      result.data=unapproved ? {status:'needs_input',reason:unapproved} : checked
      if (verifiedSourceBlock) result.provenance=[verifiedSourceBlock]
      result.summary=(result.data as Row).reason.slice(0,600)
}

export const packHandlers = {
  'pack.schema': packSchemaTool,
  'pack.query': packSchemaTool,
  'toolkit.check': toolkitCheckTool,
  'toolkit.list': toolkitListTool,
} satisfies Record<string, ToolHandler>
