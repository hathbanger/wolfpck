import { personAliases, personMembership, personName, rememberInput } from '../../people.ts'
import { z } from 'zod'
import { defineTool, tool, str } from './fields.ts'

export const peopleTools = {
  'people.invite': defineTool(
    tool(
      'Team',
      'People',
      'contacts',
      'Create a one-time invite link that lets a teammate sign in with Google or GitHub and fill in, fix and confirm their own profile. Creates the contact if new. Works once and expires in 7 days. Share it only with that person.',
      {
        person: personName,
        email: personMembership.shape.email.default(''),
        github: personMembership.shape.github.default(''),
      },
    ),
    z.object({ person: z.string(), url: z.string(), expires: z.string() }),
  ),
  'people.lookup': defineTool(
    tool(
      'Team',
      'People',
      'contacts',
      'Look up an owner-approved human contact shared with this Pack by exact name, alias, or handle. Use before identifying a human recipient. If there are multiple matches, ask the owner. This tool cannot send messages or grant access.',
      { query: z.string().trim().min(1).max(254) },
    ),
    z.object({
      matches: z.array(
        personMembership.omit({ pack: true }).extend({
          name: personName,
          aliases: personAliases,
          accounts: z.array(z.string()).optional(),
          facts: z.array(z.record(z.string(), z.unknown())).optional(),
        }),
      ),
    }),
  ),
  'people.remember': defineTool(
    tool(
      'Team',
      'People',
      'contacts',
      'Save work-relevant facts about a person the moment you learn them: birthday (MM-DD), work_anniversary, role, team, location, timezone, relationship to the owner, project, preference or note. Creates the contact if new. Never record health, religion, politics, sexuality, finances or family details.',
      {
        person: personName,
        aliases: personAliases.default([]),
        email: personMembership.shape.email.default(''),
        github: personMembership.shape.github.default(''),
        telegram: personMembership.shape.telegram.default(''),
        accounts: rememberInput.shape.accounts.describe(
          'Other accounts that are the same person, like github:login on another computer or email:address',
        ),
        facts: rememberInput.shape.facts,
      },
    ),
    z.object({
      person: z.object({ id: str, name: str, created: z.boolean() }),
      accounts: z.array(str),
      added: z.array(z.unknown()),
      updated: z.array(z.unknown()),
      pending: z.array(z.unknown()),
      unchanged: z.array(z.unknown()),
    }),
  ),
  'people.suggest': defineTool(
    tool(
      'Team',
      'People',
      'contacts',
      'Queue contact facts from a direct owner statement in this personal chat. Leave unknown fields empty. The owner reviews the draft in Command Center → People.',
      {
        name: personName,
        aliases: personAliases.default([]),
        context: personMembership.shape.context.default(''),
        email: personMembership.shape.email.default(''),
        github: personMembership.shape.github.default(''),
        telegram: personMembership.shape.telegram.default(''),
        x: personMembership.shape.x,
      },
    ),
    z.object({ suggestion: str }),
  ),
  'pack.handoff': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'coordinate',
      'Verified Slack owner: directory lists leads; dispatch sends selected evidence to a Pack/member with request and criteria. results lists same-thread receipts; result reads a completed assignment (offset for more). Never redispatch to read.',
      {
        action: z.enum(['directory', 'dispatch', 'results', 'result']),
        pack: z.uuid().optional(),
        member: z.uuid().optional(),
        request: z.string().trim().min(1).max(4000).optional(),
        criteria: z.string().trim().min(1).max(800).optional(),
        assignment: z.uuid().optional(),
        offset: z.number().int().min(0).optional(),
      },
    ),
    z.record(z.string(), z.unknown()),
  ),
  'chief.staff': defineTool(
    {
      ...tool(
        'Team',
        'Command Center',
        'coordinate',
        'Directory lists Pack and agent IDs (tool queries grants, offset/limit for pages), dispatch with a self-contained request and criteria including relevant owner context and constraints, status for receipts, brief for outcomes, and feed for what every wolf is doing right now, the live feed beside your chat (pack narrows it). Use deck for the live Clear the deck pending owner decisions (pack/root for a specific item, offset/limit for pages). Reconcile one exact question only on a matching native owner instruction: Reconcile deck question <card> version <version> event <event> task <task> root <root> pack <pack> as <answered|superseded> using <evidence>. Restore uses Restore deck question <card> version <version> event <event> task <task> root <root> pack <pack> using <evidence>. question_receipt reads the exact binding without writing. Operational items are for the Pack lead, not owner approval. Use includeForwarded only to share necessary forwarded evidence with a teammate in its source Pack. For librarian, supply a question with a Pack ID or all=true. During review, follow_up uses the assignment ID, at most three per owner request. For a direct native owner instruction to amend existing tasks, use find_task without IDs to discover only the original tasks named by the owner (work description, agent plus work description, or task ID/prefix). Use amend_task separately with each returned Pack, task, root, thread, member and revision. Never supply amendment text, infer missing targets, or dispatch replacement tasks. Completed work resumes only at explicit owner direction. For a correction without execution use Correct result <event ID> of task <task ID> in Pack <Pack ID> with this correction: <literal text>.',
        {
          action: z.enum([
            'directory',
            'dispatch',
            'status',
            'brief',
            'feed',
            'follow_up',
            'librarian',
            'deck',
            'reconcile_question',
            'restore_question',
            'question_receipt',
            'find_task',
            'amend_task',
          ]),
          pack: z.uuid().optional(),
          member: z.uuid().optional(),
          tool: z.string().min(1).max(80).optional(),
          card: z.uuid().optional(),
          event: z.uuid().optional(),
          version: z
            .number()
            .int()
            .positive()
            .max(Number.MAX_SAFE_INTEGER - 1)
            .optional(),
          evidence: z.uuid().optional(),
          disposition: z.enum(['answered', 'superseded']).optional(),
          task: z.uuid().optional(),
          thread: z.uuid().optional(),
          revision: z
            .number()
            .int()
            .positive()
            .max(Number.MAX_SAFE_INTEGER - 1)
            .optional(),
          root: z.uuid().optional(),
          offset: z.number().int().nonnegative().optional(),
          limit: z.number().int().min(1).max(100).optional(),
          request: z.string().trim().min(1).max(4000).optional(),
          criteria: z.string().trim().min(1).max(800).optional(),
          assignment: z.uuid().optional(),
          question: z.string().trim().min(1).max(3000).optional(),
          all: z.literal(true).optional(),
          includeForwarded: z.literal(true).optional(),
        },
      ),
      timeoutMs: 300000,
    },
    z.record(z.string(), z.unknown()),
  ),
}
