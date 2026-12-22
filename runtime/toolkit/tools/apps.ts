import { appImprovementFields } from '../../workshop/format.ts'
import { z } from 'zod'
import { defineTool, tool, teammateMember, object } from './fields.ts'

export const appsTools = {
  'apps.improve': defineTool(
    tool(
      'Apps',
      'Workshop',
      'workspace',
      'Improve the installation identified by this autonomous review. A Babysitting incident targets its source Pack. Inspect its version and files (page using offset), then publish small exact edits to View.tsx or handlers/<tool>.ts or add a read-only newTool. Include cited evidence, a summary, and a new passing handler test or newly visible expectedText. Compiles and tests the candidate against fixtures before activating it in the reviewed installation.',
      appImprovementFields,
    ),
    object,
  ),
  'apps.delegate': defineTool(
    tool(
      'Apps',
      'Pack collaboration',
      'delegate',
      'Ask a member of this Pack to implement and preview one app draft, then return it to this conversation for activation. Select a builder by their actual role in the roster and quote a short exact passage of the owner request as topic.',
      { draft: z.uuid(), member: teammateMember, topic: z.string().min(2).max(420) },
    ),
    object,
  ),
  'apps.list': defineTool(
    tool(
      'Apps',
      'Pack apps',
      'read',
      'Discover installed Pack apps, their builders and the tools any teammate can call. Pins are personal shortcuts. Use apps.invoke to do work through another member’s app.',
      {},
    ),
    object,
  ),
  'apps.author': defineTool(
    tool(
      'Apps',
      'Pack apps',
      'workspace',
      'Build or evolve a Pack app. Start draft with app slug and optional template, describe the draft or a field, edit package fields (content is source or JSON), build for tested React preview, then activate/pin by version. Tool code is function handle(ctx,input) returning {value,state?}; UI is function View(props) using React. For issue/PR watch lists start from babysitting. Use a distinct title, compact evidence-based rows, and select(record.id) for host actions. Read existing fields before editing. Preserve existing work. Rollback restores an earlier compatible version.',
      {
        action: z.enum(['draft', 'describe', 'edit', 'build', 'preview', 'activate', 'rollback', 'pin']),
        app: z.string().max(48).optional(),
        template: z.enum(['pr-desk', 'babysitting', 'issue-queue', 'image-gallery']).optional(),
        draft: z.uuid().optional(),
        version: z.string().max(64).optional(),
        file: z.string().max(64).optional(),
        before: z.string().max(10000).optional(),
        content: z.string().max(40000).optional(),
      },
    ),
    object,
  ),
  'apps.invoke': defineTool(
    tool(
      'Apps',
      'Pack apps',
      'workspace',
      'Call an installed Pack app by app ID and tool from apps.list. Omit version to use the active release. The Babysitting app’s babysit tool takes a PR target and an optional watcher name or ID. It defaults to the app builder. Use a UUID requestId for state changes, reused on retry.',
      {
        app: z.string().max(48),
        version: z.string().max(64).optional(),
        tool: z.string().max(48),
        input: z.record(z.string(), z.unknown()).optional(),
        requestId: z.uuid().optional(),
      },
    ),
    object,
  ),
}
