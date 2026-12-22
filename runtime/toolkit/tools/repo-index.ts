import { z } from 'zod'
import { defineTool, text, tool, str, num, maybe } from './fields.ts'

export const repoIndexTools = {
  'index.status': defineTool(
    tool(
      'Search',
      'Homebase',
      'read',
      'Inspect the native index and Pack Graphify snapshot separately. Optionally follow a queued job.',
      { job: z.uuid().optional() },
    ),
    z.object({
      native: z.object({
        state: str,
        revision: str,
        indexed: num.nullable(),
        freshness: str,
        issue: maybe,
        job: z.object({ id: str, state: str, phase: maybe }).nullable(),
      }),
      graph: z.object({ revision: str, built: num, files: num }).nullable(),
    }),
  ),
  'index.coverage': defineTool(
    tool('Search', 'Homebase', 'read', 'Explain coverage of one relative homebase file.', {
      path: z.string().min(1).max(500),
    }),
    z.object({ path: str, state: str }),
  ),
  'index.refresh': defineTool(
    tool(
      'Search',
      'Homebase',
      'index',
      'Queue or reuse a native homebase indexing job. Poll index.status with its job ID.',
      {},
    ),
    z.object({ job: str }),
  ),
  'graph.refresh': defineTool(
    {
      ...tool(
        'Code',
        'Graphify',
        'index',
        'Build a Pack-local Graphify snapshot of indexed homebase files without modifying the checkout.',
        {},
      ),
      timeoutMs: 120000,
    },
    z.object({ report: str, files: num, revision: str }),
  ),
  'graph.query': defineTool(
    tool(
      'Code',
      'Graphify',
      'read',
      'Explore the Pack Graphify snapshot with a question and return source references.',
      { question: text },
    ),
    z.object({ text: str, revision: str }),
  ),
}
