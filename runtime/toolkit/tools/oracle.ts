import { z } from 'zod'
import { factKinds, linkKinds, needLevels } from '../../oracle/map.ts'
import { defineTool, object, tool } from './fields.ts'

const words = (max: number) => z.string().trim().min(1).max(max)
const why = words(600)
const facts = z
  .array(
    z.strictObject({
      kind: z.enum(factKinds),
      text: words(600),
      source: words(500)
        .optional()
        .describe(
          'What shows this: a file path, link or result id that you opened in this chat. Without one it is saved as a guess.',
        ),
    }),
  )
  .max(12)

export const oracleTools = {
  'oracle.map': defineTool(
    tool(
      'Ideas',
      'Wolfpack',
      'read',
      'The idea map. list (default) gives the goals and ideas in brief, newest change first; filter with text or state. read gives one idea in full with its needs, facts and links. history says who changed what and why, for one idea or the whole map.',
      {
        action: z.enum(['list', 'read', 'history']).optional(),
        id: z.uuid().optional(),
        text: words(200).optional(),
        state: z.enum(['open', 'parked', 'killed', 'merged', 'made_real']).optional(),
        offset: z.number().int().min(0).optional(),
        before: z.number().int().optional(),
      },
    ),
    object,
  ),
  'oracle.change': defineTool(
    tool(
      'Ideas',
      'Wolfpack',
      'record',
      'Change the idea map. add (name, summary), edit (id, revision as you last read it, and any of name, summary, needs, facts, removeFacts), link and unlink (id, other, kind, why). The strategist can also merge (id into other, why), park, kill and bring_back (id, why), and draft a goal (add_goal: name, summary, doneWhen). Only the owner confirms goals. Nothing is ever deleted.',
      {
        action: z.enum(['add', 'edit', 'link', 'unlink', 'merge', 'park', 'kill', 'bring_back', 'add_goal']),
        id: z.uuid().optional(),
        other: z.uuid().optional(),
        revision: z.number().int().min(1).optional(),
        name: words(80).optional(),
        summary: words(1200).optional(),
        doneWhen: words(600).optional(),
        kind: z.enum(linkKinds).optional(),
        why: why.optional(),
        needs: z
          .array(z.strictObject({ goal: z.uuid(), level: z.enum(needLevels), why }))
          .max(12)
          .optional(),
        facts: facts.optional(),
        removeFacts: z.array(z.uuid()).max(20).optional(),
      },
    ),
    object,
  ),
  'oracle.ask': defineTool(
    tool(
      'Ideas',
      'Wolfpack',
      'record',
      'Put a question to an idea’s own session, which thinks about that one idea and remembers its past talks. It answers in its own chat and saves what it finds on the map; you do not get the answer in this turn. Up to three questions a turn.',
      { id: z.uuid(), question: words(4000) },
    ),
    object,
  ),
}
