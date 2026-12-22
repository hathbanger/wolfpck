import { z } from 'zod'
import { defineTool, text, source, version, body, offset, scope, kind, tool, str, num, changed } from './fields.ts'

export const memoryTools = {
  'memory.search': defineTool(
    tool('Memory', 'Pack SQLite', 'read', 'Find durable decisions or inspect their versions.', {
      query: text.optional(),
      visibility: scope.optional(),
      id: source.optional(),
      history: z.boolean().optional(),
      version: z.number().int().positive().optional(),
      offset,
    }),
    z
      .array(
        z.object({
          id: str,
          author: str,
          visibility: scope,
          version: num,
          editor: str,
          kind,
          title: str,
          body: str,
          state: str,
          origin: str,
          at: num,
          change: str,
        }),
      )
      .max(10),
  ),
  'memory.write': defineTool(
    tool('Memory', 'Pack SQLite', 'write', 'Curate a durable memory with explicit visibility.', {
      visibility: scope,
      kind,
      title: text,
      body,
    }),
    changed,
  ),
  'memory.update': defineTool(
    tool('Memory', 'Pack SQLite', 'write', 'Correct, supersede, archive, or explicitly promote an existing version.', {
      id: source,
      version,
      action: z.enum(['correct', 'supersede', 'archive', 'promote']),
      title: text.optional(),
      body: body.optional(),
    }),
    changed,
  ),
}
