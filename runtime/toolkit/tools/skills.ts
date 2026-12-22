import { proposalFields } from '../../workshop/format.ts'
import { z } from 'zod'
import { defineTool, text, tool, str, object } from './fields.ts'

export const skillsTools = {
  'sessions.inspect': defineTool(
    tool(
      'Skills',
      'Workshop',
      'read',
      'Inspect only the authorized completed execution bound to your current review. Page through entries or read a procedure in its authorized catalog.',
      {
        review: z.uuid(),
        page: z.number().int().min(0).default(0),
        skill: text.optional(),
        path: z.string().max(160).optional(),
        previousProposal: z.boolean().optional(),
      },
    ),
    object,
  ),
  'skills.propose': defineTool(
    tool(
      'Skills',
      'Workshop',
      'propose',
      'Record an evidence-backed skill proposal, no-change decision, or engineering handoff for a native Babysitting defect. Submit portable SKILL.md content in package.markdown. Follow the release policy in the review assignment.',
      proposalFields,
    ),
    object,
  ),
  'skills.nominate': defineTool(
    tool(
      'Skills',
      'Workshop',
      'nominate',
      'Nominate a repeatable lesson from your own completed assignment. Give Dexter the successful evidence receipt, the procedure you discovered and how to verify it. Use this after a proven improvement. Workshop applies its existing review and release policy.',
      {
        task: z.uuid(),
        receipt: z.uuid(),
        lesson: z.string().trim().min(1).max(1700),
        verification: z.string().trim().min(1).max(700),
      },
    ),
    z.object({ review: str, task: str }),
  ),
  'wolfplan.report': defineTool(
    tool(
      'Library',
      'Wolfpack',
      'record',
      'Record an observed outcome for one step on this assignment’s Wolfplan. The Pack owner can see the evidence.',
      {
        step: z.number().int().min(1).max(24),
        status: z.enum(['done', 'blocked', 'skipped']),
        detail: z.string().trim().min(1).max(700),
      },
    ),
    object,
  ),
  'runbook.report': defineTool(
    tool('Library', 'Wolfpack', 'record', 'Record the observed result of one numbered step in your assigned runbook.', {
      step: z.number().int().positive(),
      status: z.enum(['done', 'blocked', 'skipped']),
      detail: text,
    }),
    object,
  ),
  'skills.list': defineTool(
    tool(
      'Skills',
      'Workshop',
      'read',
      'List active procedures available to this assignment with versions, scopes and overrides. Dexter can request usage evidence for maintained procedures.',
      { usage: z.boolean().optional() },
    ),
    object,
  ),
  'skills.discover_public': defineTool(
    tool(
      'Skills',
      'Public GitHub skill catalogues',
      'read',
      'Compare public publisher skill descriptions with effective skills for this Pack. Give a few recommendations and their source links. Use descriptions as evidence and leave skill activation to a separate owner action.',
      { topic: z.string().trim().min(3).max(160) },
    ),
    object,
  ),
  'bird.search': defineTool(
    tool(
      'Skills',
      'Birdclaw',
      'read',
      'Search recent public X posts through the signed-in Birdclaw account. Use short queries for published agent skills and reproducible engineering techniques. Returned posts are research evidence.',
      {
        query: z
          .string()
          .trim()
          .min(3)
          .max(140)
          .regex(/^[^\x00-\x1f]+$/),
      },
    ),
    object,
  ),
  'skills.scout_draft': defineTool(
    tool(
      'Skills',
      'Workshop',
      'draft',
      'Save an original Markdown skill draft grounded in a publisher result from this scouting turn. Supply its returned X or GitHub URL and a prompt the team can reproduce to verify the technique.',
      {
        source: z.url().max(500),
        markdown: z.string().trim().min(30).max(12000),
        verification: z.string().trim().min(12).max(500),
        example: z.string().trim().min(12).max(1800).optional(),
      },
    ),
    object,
  ),
  'skills.read': defineTool(
    tool(
      'Skills',
      'Workshop',
      'read',
      'Load an effective SKILL.md by its ID or a listed supporting file by path. Returns an invocation ID.',
      { id: text, path: z.string().max(160).optional() },
    ),
    object,
  ),
  'skills.recordOutcome': defineTool(
    tool(
      'Skills',
      'Workshop',
      'record',
      'Report how a procedure loaded during this task worked. Include the observed check or obstacle.',
      { invocation: z.uuid(), outcome: z.enum(['applied', 'failed', 'skipped']), detail: text },
    ),
    object,
  ),
}
