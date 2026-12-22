import { z } from 'zod'
import { defineTool, text, tool, str, num, maybe, object } from './fields.ts'

export const browserTools = {
  'browser.verify': defineTool(
    tool(
      'Browser',
      'Playwright Chromium',
      'verify',
      'Exercise an approved local preview and capture evidence, or run an indexed maintained Playwright Test spec using its supported project settings.',
      {
        path: z.string().startsWith('/').max(512).optional(),
        spec: z
          .string()
          .min(1)
          .max(300)
          .optional()
          .describe('Indexed relative path to a literal Playwright Test journey. Use alone.'),
        steps: z
          .array(
            z.strictObject({
              action: z.enum(['click', 'fill']),
              label: text,
              value: z.string().max(200).optional(),
            }),
          )
          .max(8)
          .optional(),
        screenshot: z.boolean().optional(),
        close: z.boolean().optional().describe('Close this owned preview session after verification.'),
      },
    ),
    z.object({
      tool: str.optional(),
      pack: str.optional(),
      member: str.optional(),
      task: maybe.optional(),
      durationMs: num.optional(),
      version: str.optional(),
      executable: str.optional(),
      verification: object.optional(),
      source: str.optional(),
      revision: maybe.optional(),
      run: str.optional(),
      worktree: maybe.optional(),
      status: num.nullable(),
      outline: str,
      trace: z.array(z.object({ event: str, at: num, status: num.optional() })).max(120),
    }),
  ),
}
