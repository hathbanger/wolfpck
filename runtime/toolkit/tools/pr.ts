import { z } from 'zod'
import { body, defineTool, str, tool } from './fields.ts'

const path = z.string().min(1).max(360)
const sidePaths = z.array(path).min(1).max(300)

export const prTools = {
  'github.pr': defineTool(
    {
      ...tool(
        'Project',
        'GitHub CLI',
        'publish',
        'Work on an existing pull request. status says what is holding it up and numbers the checks and open review comments. Wolfpack remembers the commit, saved edits and pages for you. log reads a failing check. try tests edits and saves them without publishing; later edits add to them. push publishes the saved edits as one commit. reply answers a review comment, and resolve closes it. rerun retries a check the change did not break, in a job that looks after the PR. To open a PR use github.pr_open.',
        {
          action: z.enum(['status', 'log', 'read', 'diff', 'try', 'push', 'reply', 'rerun']),
          pr: z.string().max(300).optional().describe('URL or #number. Omit to stay on the same PR.'),
          check: z.coerce.string().max(180).optional().describe('Number or name from status.'),
          find: z.string().trim().min(1).max(200).optional().describe('log: only lines with this text.'),
          path: path.optional().describe('read: file or folder. With mergeTarget: a conflicted file.'),
          fromTarget: z.boolean().optional().describe('read: from the target branch.'),
          more: z.boolean().optional().describe('Next page of log, read, diff or conflicts.'),
          edits: z
            .array(z.strictObject({ path, before: z.string().max(10000), after: z.string().max(16000) }))
            .min(1)
            .max(16)
            .optional()
            .describe('Each replaces one unique before string. An empty before creates the file.'),
          tests: z.array(path).max(4).optional().describe('Test files to run.'),
          takeTarget: sidePaths
            .optional()
            .describe('try with mergeTarget: files to take from the target, dropping what this PR changed there.'),
          takePr: sidePaths.optional().describe('try with mergeTarget: conflicted files to keep as in this PR.'),
          fromDraft: z
            .uuid()
            .optional()
            .describe('try: the draft a teammate saved for you, by the id in their answer.'),
          startOver: z.boolean().optional().describe('Drop the saved edits first.'),
          mergeTarget: z
            .boolean()
            .optional()
            .describe('Bring in the target branch. Alone, shows conflicts. Settle them over several tries.'),
          format: z.boolean().optional().describe('Fix formatting. Send without edits.'),
          title: z.string().trim().min(1).max(160).optional().describe('Commit title.'),
          reviewFix: z.record(z.string(), z.unknown()).optional().describe('Only when the assignment asks for it.'),
          comment: z.coerce.number().int().positive().max(100).optional().describe('Number from status.'),
          body: body.optional().describe('The reply, or for rerun why the change is not the cause.'),
          resolve: z.boolean().optional(),
        },
      ),
      timeoutMs: 360000,
    },
    z.object({ url: str, next: str, text: str }),
  ),
}
