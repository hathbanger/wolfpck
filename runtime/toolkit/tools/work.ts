import { swarmPostInput, swarmReadInput } from '../swarm-contract.ts'
import {
  coordinationPublishInput,
  coordinationPublishOutput,
  coordinationReadInput,
  coordinationReadOutput,
} from '../coordination-contract.ts'
import { sideInput } from '../side-tool-input.ts'
import { workBriefInput } from '../../work-brief.ts'
import { z } from 'zod'
import { defineTool, tool, workWatchReportFields, str, num, maybe, object } from './fields.ts'

export const workTools = {
  'work.watch': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'watch',
      'Check a condition once, then wait for a change. everyMinutes delays the first check (default 10; at least 5 without githubWatch). Link a github.watch ID from this chat with githubWatch to check on its changes. Otherwise the owner uses Check now when there is new evidence. Report current evidence, status and stable facts on each check.',
      {
        action: z.enum(['start', 'list', 'stop', 'report']),
        id: z.uuid().optional(),
        title: z.string().trim().min(1).max(140).optional(),
        condition: z.string().trim().min(1).max(1500).optional(),
        everyMinutes: z.number().int().min(1).max(525600).optional(),
        githubWatch: z.uuid().optional(),
        ...workWatchReportFields,
        status: workWatchReportFields.status.optional(),
        observation: workWatchReportFields.observation.optional(),
      },
    ),
    z.object({ watches: z.array(object).max(100), changed: z.boolean().optional() }),
  ),
  'work.side': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'record',
      'Side sessions (people say side quests): copies of you that work on one goal beside this chat. In your main chat: start (goal, optional subject such as a pull request URL, optional brief), list, read (id; next pages with offset), message (id) to steer one at any time: text, a new goal or subject, conditions to wait for instead, or state wake, bring_back or stop. In a side session: wait (conditions, missing), or return (report) once its goal is met.',
      sideInput,
    ),
    object,
  ),
  'work.artifact_publish': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'record',
      'Publish an immutable coordination artifact scoped to this root job and its source grants.',
      coordinationPublishInput,
    ),
    coordinationPublishOutput,
  ),
  'work.swarm_read': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'read',
      'Read up to four swarm findings after a cursor, workers and authorized reply receipts for the coordinator.',
      swarmReadInput,
    ),
    z.object({
      peers: z.array(z.object({ member: str, name: str, role: str, state: str })).max(5),
      notes: z
        .array(
          z.object({ id: str, seq: num, task: str, author: str, run: str, body: str, mentions: z.array(str).max(4) }),
        )
        .max(4),
      replies: z.array(z.object({ id: str, task: str, author: str, text: str, truncated: z.boolean() })).max(4),
      next: num,
      more: z.boolean(),
    }),
  ),
  'work.swarm_post': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'record',
      'Post an immutable finding; mention exact worker member IDs to wake their existing tasks. Reuse the same key when retrying.',
      swarmPostInput,
    ),
    z.object({
      id: str,
      seq: num,
      reused: z.boolean(),
      wakes: z
        .array(
          z.object({ member: str, status: z.enum(['queued', 'skipped_inactive', 'skipped_other_wait', 'capped']) }),
        )
        .max(4),
    }),
  ),
  'work.swarm_wait': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'record',
      'Park this worker at the end of the turn until its peer publishes a mention. Do not poll.',
      {},
    ),
    z.object({ waiting: z.boolean(), reason: str }),
  ),
  'work.artifact_read': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'read',
      'List authorized artifacts for this root job, or read a specified artifact.',
      coordinationReadInput,
    ),
    coordinationReadOutput,
  ),
  'work.proof': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'record',
      'Record a verified or unconfirmed outcome. Use the action’s top-level id as attempt. Evidence uses a later read’s top-level id or after.id. For desktop input, read the same window or Chrome tab and page. List proofs before retrying.',
      {
        action: z.enum(['record', 'list']).optional(),
        target: z.string().trim().min(1).max(300).optional(),
        observation: z.string().trim().min(1).max(1200).optional(),
        status: z.enum(['confirmed', 'unconfirmed']).optional(),
        attempt: z.uuid().optional(),
        evidence: z.array(z.uuid()).max(12).optional(),
        goalCompletion: z
          .boolean()
          .optional()
          .describe('Nominate fresh scoped evidence for separate owner-goal assessment. This does not close the goal.'),
      },
    ),
    z.union([
      z.object({
        proof: str,
        status: z.enum(['confirmed', 'unconfirmed']),
        notCounted: z.array(z.uuid()).max(12).optional(),
      }),
      z.object({ proofs: z.array(object).max(20) }),
    ]),
  ),
  'work.brief': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'compose',
      'Deliver a change brief. Reuse the stream on later checks. Empty or identical scheduled reports stay quiet. codexText is for an authorized Codex thread.',
      workBriefInput.shape,
    ),
    z.object({ changed: z.boolean(), card: str.nullable(), codexText: str }),
  ),
  'assignment.brief': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'read',
      'Read the current visible assignment brief or a named section offered in the prompt. Continue at the returned next offset; size requests up to 8000 characters.',
      {
        offset: z.number().int().nonnegative().optional(),
        size: z.number().int().min(1).max(8000).optional(),
        section: z
          .string()
          .regex(/^[a-z-]+$/)
          .max(64)
          .optional(),
      },
    ),
    z.object({
      text: str,
      next: num.nullable(),
      origin: z.object({ task: str, thread: str, events: z.array(z.object({ id: str, author: str })) }).optional(),
      build: z.object({ task: str, url: str, repository: str, base: maybe, assignee: str, epoch: num }).optional(),
    }),
  ),
}
