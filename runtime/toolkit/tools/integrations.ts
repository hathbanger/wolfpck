import { z } from 'zod'
import { defineTool, text, source, offset, tool, str, num, object, integrationResult } from './fields.ts'

export const integrationsTools = {
  'mcp.connect': defineTool(
    {
      ...tool(
        'Integrations',
        'MCP servers',
        'connect',
        'Connect or install a remote MCP server for this Pack by its https endpoint address. The owner signs in or approves on a card, and the server’s tools then join tools.find. Connecting a server again refreshes its tools or renews its sign-in. Works from the owner’s own request in your private chat.',
        {
          url: z.string().trim().max(500).describe('The MCP endpoint itself, not a page about it.'),
          name: z.string().trim().min(1).max(40).describe('What the owner calls this service.'),
        },
      ),
      timeoutMs: 100000,
    },
    object,
  ),
  'sentry.mcp': defineTool(
    {
      ...tool(
        'Integrations',
        'Sentry MCP',
        'read',
        'List, describe, or call Sentry tools. Read get_issue_activity to record closures. Writes require a private owner task.',
        {
          action: z.enum(['list', 'describe', 'call', 'evidence']).optional(),
          name: z.string().max(120).optional(),
          query: z.string().max(120).optional(),
          arguments: z.record(z.string(), z.unknown()).optional(),
          id: z.uuid().optional(),
          offset: z.number().int().nonnegative().optional(),
        },
      ),
      timeoutMs: 180000,
    },
    object,
  ),
  'sentry.issues': defineTool(
    tool(
      'Integrations',
      'Sentry MCP',
      'read',
      'Read an exact Sentry issue with issue (link, numeric ID or short ID). Use query to search the connected project and time window with Sentry search syntax.',
      {
        issue: text.optional(),
        query: text.optional(),
        limit: z.number().int().min(1).max(50).optional(),
        lookbackDays: z.number().int().min(1).max(14).optional(),
      },
    ),
    integrationResult.extend({
      items: z.array(z.object({ title: str, url: str, detail: str, status: str.optional() })).max(50),
    }),
  ),
  'gog.mail': defineTool(
    tool(
      'Integrations',
      'Google Workspace CLI',
      'read',
      'Search Gmail thread metadata in the Google account connected to this Pack. Use a Gmail query to restrict results.',
      { query: text.optional() },
    ),
    integrationResult,
  ),
  'gog.calendar': defineTool(
    tool(
      'Integrations',
      'Google Workspace CLI',
      'read',
      'List upcoming events on the connected account’s primary calendar. Choose 1 to 14 days.',
      { days: z.number().int().min(1).max(14).optional() },
    ),
    integrationResult,
  ),
  'gog.drive': defineTool(
    tool(
      'Integrations',
      'Google Workspace CLI',
      'read',
      'List or search Google Drive file metadata in the Google account connected to this Pack.',
      { query: text.optional() },
    ),
    integrationResult,
  ),
  'bird.posts': defineTool(
    tool(
      'Integrations',
      'Bird',
      'read',
      'Read recent authored X posts for the handle configured in this Pack. Birdclaw returns local cached posts.',
      {},
    ),
    integrationResult,
  ),
  'diagnostics.issues': defineTool(
    tool('Diagnostics', 'Sentry', 'read', 'Retrieve scoped Sentry issue metadata for the configured Pack project.', {
      deployment: z
        .string()
        .regex(/^[a-zA-Z0-9._@+-]{1,120}$/)
        .optional(),
      since: z.number().int().optional(),
    }),
    z.array(z.object({ id: str, count: num, level: str, lastSeen: num, link: str })).max(15),
  ),
  'diagnostics.query': defineTool(
    tool('Diagnostics', 'Wolfpack runtime', 'read', 'Inspect local run state, errors, and correlated tool calls.', {
      run: source.optional(),
      severity: z.enum(['info', 'error']).optional(),
      since: z.number().int().optional(),
      until: z.number().int().optional(),
      trace: source.optional(),
      service: z.enum(['runtime', 'toolkit']).optional(),
      deployment: text.optional(),
      offset,
    }),
    z.object({
      host: str,
      runtime: z.object({ node: str, pid: num, uptimeSeconds: num }),
      records: z
        .array(
          z.object({
            id: str,
            service: str,
            run: str,
            session: str,
            at: num,
            state: str,
            severity: str,
            taskState: str.optional(),
            summary: str.optional(),
          }),
        )
        .max(25),
    }),
  ),
}
