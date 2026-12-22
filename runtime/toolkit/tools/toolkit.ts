import { z } from 'zod'
import { defineTool, text, tool, str, maybe, object } from './fields.ts'

export const toolkitTools = {
  'toolkit.check': defineTool(
    tool(
      'Search',
      'Pack registry',
      'read',
      'Check access and arguments. For source.read, input.path can be an exact absolute file path to resolve an indexed source. For team.consult, pass exact arguments. repair=true fills a missing authorized issue lookup without sending.',
      { tool: text, input: z.record(z.string(), z.unknown()).optional(), repair: z.boolean().optional() },
    ),
    object,
  ),
  'toolkit.list': defineTool(
    tool(
      'Search',
      'Pack registry',
      'read',
      'List permitted sources and inherited tools. Get source IDs here before code, docs or file lookups.',
      { operation: text.optional() },
    ),
    z.object({
      tools: z.array(
        z.object({
          id: str,
          category: str.optional(),
          description: str.optional(),
          input: object.optional(),
        }),
      ),
      sources: z.array(z.object({ id: str, name: str, kind: str, state: str, revision: maybe })),
    }),
  ),
}
