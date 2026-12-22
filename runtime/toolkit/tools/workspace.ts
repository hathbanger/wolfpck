import { z } from 'zod'
import { defineTool, text, tool, str, num } from './fields.ts'

export const workspaceTools = {
  'workspace.edit': defineTool(
    tool(
      'Computer',
      'Pack homebase',
      'edit',
      'Apply a unified diff or *** Begin Patch edit to homebase files, with surrounding lines in each hunk. Changes persist for testing and review. This tool and computer.run share the same workspace write grant. Removing this tool makes the homebase read-only during local commands.',
      { patch: z.string().min(1).max(20000) },
    ),
    z.object({
      command: str,
      stdout: str,
      stderr: str,
      exitCode: num,
      truncated: z.boolean(),
      location: z.literal('workspace'),
      writable: z.boolean(),
    }),
  ),
  'workspace.push': defineTool(
    {
      ...tool(
        'Computer',
        'GitHub',
        'push',
        'Push a committed homebase branch to the Pack GitHub repo. force uses a lease, not on the default branch. title opens a PR to base.',
        {
          branch: text,
          force: z.boolean().optional(),
          title: text.optional(),
          body: z.string().max(20000).optional(),
          base: text.optional(),
        },
      ),
      timeoutMs: 120000,
    },
    z.object({
      repo: str,
      branch: str,
      remoteBranch: str,
      sha: str,
      previous: str.nullable(),
      created: z.boolean(),
      forced: z.boolean(),
      url: str,
      unchanged: z.boolean().optional(),
      pullRequest: str.optional(),
    }),
  ),
}
