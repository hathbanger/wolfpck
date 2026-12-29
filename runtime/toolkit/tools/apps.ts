import { z } from 'zod'
import { defineTool, tool, teammateMember, object } from './fields.ts'

export const appsTools = {
  'apps.delegate': defineTool(
    tool(
      'Apps',
      'Pack collaboration',
      'delegate',
      'Ask a member of this Pack to implement and preview one app draft, then return it to this conversation for activation. Select a builder by their actual role in the roster and describe the app work in topic.',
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
      'Build or evolve a Pack app. Start draft with app slug and optional template, describe the draft or a field, edit package fields (content is source or JSON), build for tested React preview, then activate/pin by version. Tool code is function handle(ctx,input) returning {value,state?}; UI is function View(props) using React. Use a distinct title, compact evidence-based rows, and select(record.id) for host actions. Read existing fields before editing. Preserve existing work. Rollback restores an earlier compatible version.',
      {
        action: z.enum(['draft', 'describe', 'edit', 'build', 'preview', 'activate', 'rollback', 'pin']),
        app: z.string().max(48).optional(),
        template: z.enum(['issue-queue', 'image-gallery']).optional(),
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
      'Call an installed Pack app by app ID and tool from apps.list. Omit version to use the active release. Use a UUID requestId for state changes, reused on retry.',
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
