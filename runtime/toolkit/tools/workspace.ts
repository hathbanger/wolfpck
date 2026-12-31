import { z } from 'zod'
import { defineTool, text, tool, str, num } from './fields.ts'

export const workspaceTools = {
  'workspace.edit': defineTool(
    {
      ...tool(
        'Computer',
        'Pack homebase',
        'edit',
        'Apply a unified diff or *** Begin Patch edit to homebase files, with surrounding lines in each hunk so it matches one place. Changes persist for testing and review. computer.run shares this write grant. Without this tool, local commands see a read-only homebase. Instead of patch, worktree=add gives you a Git worktree of your own in the homebase, starting at from (default HEAD), and worktree=remove takes it away once its work is committed. Commands cannot add or remove worktrees.',
        {
          patch: z.string().min(1).max(20000).optional(),
          worktree: z.enum(['add', 'remove']).optional(),
          from: text.optional(),
        },
      ),
      timeoutMs: 120000,
    },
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
        'Push a committed homebase branch to the Pack GitHub repo. The default branch is refused. force uses a lease. title opens a PR to base.',
        {
          branch: text,
          force: z.boolean().optional(),
          title: text.optional(),
          body: z.string().max(20000).optional(),
          base: text.optional(),
        },
      ),
      timeoutMs: 210000,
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
      types: str.optional(),
      pullRequest: str.optional(),
    }),
  ),
}
