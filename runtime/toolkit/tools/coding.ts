import { z } from 'zod'
import { defineTool, text, tool, object } from './fields.ts'

export const codingTools = {
  'coding.serena': defineTool(
    tool(
      'Coding',
      'Serena',
      'source',
      'Find TypeScript definitions, symbol outlines and cross-file references. Preview a single symbol body replacement for owner review.',
      {
        action: z.enum(['overview', 'find', 'references', 'preview']),
        path: text,
        symbol: text.optional(),
        replacement: z.string().min(1).max(10000).optional(),
      },
    ),
    object,
  ),
  'coding.ast_grep': defineTool(
    tool(
      'Coding',
      'ast-grep',
      'source',
      'Match AST patterns in indexed source. Unscoped searches are capped: pass path to scope and check coverage before calling a match absent. Use knowledge.search to find where code lives. To preview a rewrite, pass one file and a replacement.',
      {
        language: z.enum(['typescript', 'tsx', 'javascript', 'jsx', 'rust', 'python', 'go']),
        pattern: text,
        path: text.optional(),
        rewrite: z.string().max(5000).optional(),
      },
    ),
    object,
  ),
  'coding.semgrep': defineTool(
    tool(
      'Coding',
      'Semgrep',
      'source',
      'Scan indexed JS, JSX, TS or TSX with the Pack’s local rules. Report findings and coverage. Use the project tests for behavioral verification.',
      { path: text.optional() },
    ),
    object,
  ),
  'coding.context7': defineTool(
    tool(
      'Coding',
      'Context7',
      'external docs',
      'Retrieve API documentation for a public package. Send a short public API question. Check dependency version, returned evidence and sources before applying recipes.',
      {
        library: z.string().regex(/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]{0,100}$/),
        question: z.string().trim().min(3).max(300),
        libraryId: z
          .string()
          .regex(/^\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/)
          .optional(),
      },
    ),
    object,
  ),
}
