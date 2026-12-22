import { z } from 'zod'
import { defineTool, text, source, version, offset, directory, tool, str, num, maybe, ref } from './fields.ts'

export const knowledgeTools = {
  'project.context': defineTool(
    tool(
      'Project',
      'Homebase discovery',
      'read',
      'Discover the current project repository, Git remotes, website, issue tracker, deployment configuration and recognized environment hints. Use directory for a subproject.',
      { directory },
    ),
    z.object({
      directory: str,
      remotes: z.array(z.object({ name: str, url: str, tracker: maybe })),
      facts: z.array(z.object({ kind: str, value: str, source: str })),
      checkouts: z.array(str),
      checkedAt: num,
    }),
  ),
  'knowledge.librarian': defineTool(
    {
      ...tool(
        'Search',
        'Pack Library',
        'read',
        'Ask the current Pack’s Librarian for a sourced answer about the shared homebase documents. Use it for a second opinion, finding relevant docs, or identifying documentation to review. Return the Librarian’s answer with its sources.',
        { question: z.string().trim().min(1).max(3000) },
      ),
      timeoutMs: 125000,
    },
    z.discriminatedUnion('state', [
      z.object({
        state: z.literal('answered'),
        answer: str,
        sources: z.array(z.object({ title: str, paths: z.array(str) })),
      }),
      z.object({ state: z.literal('unavailable'), reason: str }),
    ]),
  ),
  'knowledge.guide': defineTool(
    tool(
      'Search',
      'Pack knowledge',
      'read',
      'Read the Pack’s maintained project overview, development commands, reading list, import map and shared team learning. List entries first, then supply an entry key for its text and revision-pinned sources.',
      { entry: z.string().min(1).max(1100).optional() },
    ),
    z.object({
      state: str,
      entries: z.array(
        z.object({
          key: str,
          title: str,
          text: str,
          group: str,
          by: str.optional(),
          version: num.optional(),
          at: num.optional(),
          refs: z.array(z.object({ source: str, path: str, hash: str })),
        }),
      ),
    }),
  ),
  'knowledge.search': defineTool(
    tool('Search', 'Local index + Ollama', 'read', 'Search approved sources by exact terms and meaning.', {
      query: text,
      source: source.optional(),
      extension: text.optional(),
      since: z.number().int().optional(),
      offset,
    }),
    z.object({
      mode: z.enum(['lexical', 'hybrid']),
      hits: z
        .array(
          z.object({
            source: str,
            project: str,
            path: str,
            line: num,
            hash: str,
            revision: str,
            indexed: num,
            branch: maybe,
            commit: maybe,
            snippet: str,
            relationships: z
              .array(z.object({ path: str, relation: str, origin: str, detail: str }))
              .max(3)
              .optional(),
          }),
        )
        .max(10),
      next: num.nullable(),
      freshness: z
        .array(
          z.object({
            source: str,
            project: str,
            branch: str,
            commit: str,
            upstream: str,
            ahead: num,
            behind: num,
            fetchedAt: num.nullable(),
            note: str,
          }),
        )
        .optional(),
    }),
  ),
  'source.read': defineTool(
    tool(
      'Search',
      'Local index',
      'read',
      'Read up to 30 indexed lines. Supply the hash from a knowledge.search hit or the source revision from toolkit.list. Use line to read another section.',
      {
        source,
        path: text,
        hash: text.optional(),
        revision: text.optional(),
        line: version.optional(),
      },
    ),
    z.object({
      source: str,
      path: str,
      hash: str,
      line: num,
      text: str,
    }),
  ),
  'code.inspect': defineTool(
    tool(
      'Code',
      'TypeScript 5.9.3',
      'read',
      'Resolve TypeScript or JavaScript symbols in an indexed workspace at a one-based line and column.',
      {
        source,
        path: text,
        line: version,
        column: version,
        operation: z.enum(['definition', 'references', 'type', 'implementations', 'callers', 'dependencies']),
        revision: text.optional(),
      },
    ),
    z.object({
      source: str,
      revision: str,
      branch: maybe,
      commit: maybe,
      worktree: str,
      coverage: str,
      truncated: z.boolean(),
      results: z
        .array(
          z.union([
            ref.extend({ type: str.optional() }),
            z.object({
              specifier: str,
              site: ref.nullable(),
              target: ref.nullable(),
            }),
            z.object({
              name: str,
              location: ref.nullable(),
              calls: z.array(ref.nullable()),
            }),
          ]),
        )
        .max(60),
    }),
  ),
  'docs.lookup': defineTool(
    tool(
      'Docs',
      'Installed package documentation',
      'read',
      'Read documentation for the workspace dependency and compare installed and requested versions.',
      {
        source,
        package: z
          .string()
          .regex(/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/)
          .max(150),
        query: text.optional(),
        version: text.optional(),
        refresh: z.boolean().optional(),
      },
    ),
    z.object({
      package: str,
      declared: str,
      locked: maybe,
      requested: str,
      actual: str,
      coverage: str,
      retrieved: num,
      path: str,
      line: num,
      hash: str,
      url: str,
      excerpt: str,
    }),
  ),
}
