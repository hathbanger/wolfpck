import { denPlan } from '../../den-schema.ts'
import { expectationSchema, therapyTriageSchema } from '../../therapy-schema.ts'
import { z } from 'zod'
import { defineTool, tool, teammateMember, specialist, str, num } from './fields.ts'

export const teamTools = {
  'team.therapy_list': defineTool(
    tool(
      'Team',
      'Pack',
      'read',
      'Pack Alpha or Chief of Staff only. List behavior flags, open therapy sessions and fixes under watch. Dismiss flags that need no session. Use triage=true for a read-only preview grouping recorded denial flags; omit dismiss in triage mode.',
      { dismiss: z.array(z.uuid()).max(20).optional(), triage: z.boolean().optional() },
    ),
    z.union([
      z.object({
        flags: z.array(z.object({ id: str, member: str, name: str, trigger: str, evidence: z.unknown() })),
        sessions: z.array(z.object({ id: str, member: str, name: str, state: str, trigger: str })),
        watches: z.array(z.object({ session: str, member: str, name: str, state: str, runs: num, passed: num })),
        autoApply: z.boolean(),
      }),
      z.object({ triage: therapyTriageSchema }),
    ]),
  ),
  'team.therapy_open': defineTool(
    tool(
      'Team',
      'Pack',
      'write',
      'Pack Alpha or Chief of Staff only. Open a therapy session to adjust a teammate’s behavior, anchored on real runs: give the teammate, the task ids of the incident (or a flag id from team.therapy_list) and a note on what went wrong and what the owner wants instead. The session captures the owner request, the teammate’s replies and tool calls.',
      {
        member: teammateMember,
        tasks: z.array(z.uuid()).max(5).optional(),
        flag: z.uuid().optional(),
        note: z.string().trim().min(10).max(1200),
      },
    ),
    z.object({
      session: str,
      member: str,
      name: str,
      incident: z.unknown(),
      role: str,
      profile: z.unknown(),
      cases: num,
    }),
  ),
  'team.therapy_turn': defineTool(
    tool(
      'Team',
      'Pack',
      'write',
      'Pack Alpha or Chief of Staff only. Send the next therapist message in a therapy session. The teammate answers as itself, classifies the cause (instructions, context, permission, setup, model) and may propose the smallest edit to its role, notebook or profile. Each proposal is rehearsed against the teammate’s saved regression cases before you see it. Be constructive: name the behavior and its cost, ask what led to it, ask for the smallest lasting fix and a walk-through of the incident under the fix.',
      { session: z.uuid(), message: z.string().trim().min(1).max(3000) },
    ),
    z.object({
      reply: str,
      cause: str.nullable(),
      proposal: z.unknown().nullable(),
      suggestedCase: z.unknown().nullable(),
      cases: num,
    }),
  ),
  'team.therapy_case': defineTool(
    tool(
      'Team',
      'Pack',
      'write',
      'Pack Alpha or Chief of Staff only. Save a regression case for this teammate from the session: the owner message to replay (defaults to the incident request) and the checks a correct handling must pass (tool ids it must or must not call, phrases its reply must or must not mention, and keywords for which future requests the check applies to). Every later proposal for this teammate is rehearsed against its cases. To drop a case whose check is wrong, pass retire with its id instead of expect.',
      {
        session: z.uuid(),
        prompt: z.string().trim().min(1).max(2000).optional(),
        expect: expectationSchema.optional(),
        retire: z.uuid().optional(),
      },
    ),
    z.object({ case: str, cases: num }),
  ),
  'team.therapy_submit': defineTool(
    tool(
      'Team',
      'Pack',
      'write',
      'Pack Alpha or Chief of Staff only. Submit the session’s latest proposal for the owner to apply once it passes every rehearsal and the session has a regression case. Summarize the cause and the fix in one or two sentences. Only the owner applies changes, unless the owner turned on auto-apply.',
      { session: z.uuid(), summary: z.string().trim().min(10).max(1200) },
    ),
    z.object({ state: str, proposal: str.optional(), session: str.optional(), version: num.optional() }),
  ),
  'team.leave_message': defineTool(
    tool(
      'Team',
      'Pack',
      'handoff',
      'Create an original surprise or message for the owner to retrieve from the named agent later. The host composes in a separate turn, delivers privately, and records the recipient’s receipt. Choose the named holder and the type of message.',
      {
        member: teammateMember,
        kind: z.enum(['secret', 'message', 'surprise', 'note', 'line', 'phrase']),
      },
    ),
    z.object({ task: str }),
  ),
  'team.ask_owner': defineTool(
    tool(
      'Team',
      'Wolfpack',
      'ask',
      'Ask one short question only when safe progress requires an owner-only decision, exact fact, or approval. Asking does not stop your work: finish everything that does not depend on the answer. Check prior decisions, receipts and authorized sources first. Recover missing evidence when possible. For optional details, state your assumption and continue. Put your best verified answer and its limits in answer; it posts first. For confirmations name each exact action and target, include a decline, and label choices in order. Include exact PRs and base in merge context. Toolkit Sources: only if a failed read offers a source wait, set sourceBlocker to its invocation ID to wait for the existing homebase instead of posting another approval question. Otherwise offer Yes and No; Yes requires rechecking workspace access, and No stops that path. Offer 2–3 feasible answers as one-tap choices, best first. For facts include likely candidates; use free text only if none. Never ask for logs or receipts; report the gap. On agent-assigned work, supply answers. Isolated issue builds ask the backlog lead when available.',
      {
        sourceBlocker: z.uuid().optional(),
        answer: z.string().trim().min(1).max(1500).optional(),
        context: z.string().trim().min(1).max(1800).optional(),
        nextStep: z.string().trim().min(1).max(240).optional(),
        question: z.string().trim().min(1).max(300),
        answers: z.array(z.string().trim().min(1).max(160)).min(2).max(4).optional(),
        answerLabels: z.array(z.string().trim().min(1).max(32)).min(2).max(4).optional(),
        screened: z.uuid().optional(),
        choice: z.string().trim().min(1).max(300).optional(),
      },
    ),
    z.union([
      z.object({ card: str, open: z.boolean().optional(), alreadyAnswered: z.boolean().optional() }),
      z.object({ settled: str, decision: str, quote: str, reason: str, answering: str.optional() }),
      z.object({ recorded: str }),
      z.object({ outdated: str }),
      z.object({ build: str, child: str.optional(), thread: str.optional() }),
    ]),
  ),
  'team.den': defineTool(
    tool(
      'Team',
      'Pack',
      'propose',
      'Pack Alpha only. Propose a named Den within this Pack for owner review. Give a mission and 1–8 wolves in lead-first order. Use current names and IDs for existing wolves or names and roles for new ones. The owner creates the Den from the preview. No hiring, scheduling or sending happens on proposal.',
      denPlan.shape,
    ),
    z.object({ code: str, plan: denPlan }),
  ),
  'team.access': defineTool(
    tool(
      'Team',
      'Pack',
      'propose',
      'Pack Alpha only. When tools are switched off in this Pack, show the owner one card that lists them with a single button to open them all. Leave settings empty to list everything that is off, or name the tools the work needs, with an agent for a setting that is off for one agent. The owner’s tap opens exactly those settings and continues this conversation. Nothing opens on proposal. Use workshop.permissions for sign-in problems, other people’s access, other Packs, or a tool that is on but still fails.',
      {
        settings: z
          .array(
            z.strictObject({
              tool: z.string().trim().min(1).max(160),
              agent: z.string().trim().min(1).max(120).optional(),
            }),
          )
          .min(1)
          .max(200)
          .optional(),
      },
    ),
    z.object({ settings: z.array(z.string()), alreadyOpen: z.array(z.string()) }),
  ),
  'team.hire': defineTool(
    tool(
      'Team',
      'Pack',
      'hire',
      'Pack Alpha: add the one new member the owner’s current message directly names (“Add Muse”), without a Den or shortage. Otherwise hire one specialist from a verified shortage if owner-enabled. Access restrictions are inherited. Retries reuse the hire.',
      {
        skill: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/u),
        name: z
          .string()
          .trim()
          .min(2)
          .max(60)
          .regex(/^[^\u0000-\u001f\u007f]+$/u),
        role: z.string().trim().min(10).max(1200),
      },
    ),
    z.object({ member: str, name: str, thread: str, skill: str, shortage: str.optional(), reused: z.boolean() }),
  ),
  'team.consult': defineTool(
    tool(
      'Team',
      'Pack',
      'consult',
      'Delegate to Pack specialists. Brief them in your own words with note; the owner’s messages travel with it, labelled as theirs. useOwnerRequest: the whole request. Results: replyId; context: contextReplyId. mode=ask: shared/ordered work; assign or background=true: separate deliverables; additional: up to seven. Plans: plan, review, closeout. For a filed issue, use issueTarget with focus=recommendation or implement. Sentry: read live evidence, then sentryIssue, focus=review. PR review: focus=review, topic=returned PR URL.',
      {
        ...specialist.shape,
        member: teammateMember.optional(),
        den: z.string().trim().min(1).max(60).optional().describe('Ask every wolf by Den ID or name.'),
        capacityCandidates: z
          .array(z.uuid())
          .min(1)
          .max(8)
          .optional()
          .describe('Alpha assign: equally qualified offered IDs in expertise order. Omit member.'),
        capacitySkill: z
          .string()
          .regex(/^[a-z][a-z0-9-]{1,39}$/u)
          .optional()
          .describe('Stable skill slug for a complete capacity pool.'),
        mode: z.enum(['ask', 'assign']).optional(),
        approval: z
          .boolean()
          .optional()
          .describe('Owner requests preapproval of background work: true. Send one assignment per approval.'),
        openingReply: z
          .string()
          .trim()
          .min(1)
          .max(600)
          .optional()
          .describe('Immediately send your own portion of the answer in the owner chat while teammates work.'),
        deliveryText: z
          .string()
          .trim()
          .min(1)
          .max(600)
          .regex(/^[^\u0000-\u001f\u007f]+$/u)
          .optional()
          .describe(
            'Send only computed result when owner requests the later step. One member, focus=fact, topic quoting “send … to NAME”, completed replyId as dependency. Source reply stays private.',
          ),
        additional: z.array(specialist).max(7).optional(),
      },
    ),
    z.object({
      child: str,
      thread: str,
      notice: str.optional(),
      mode: z.literal('assign').optional(),
      additional: z.array(z.object({ child: str, thread: str, notice: str.optional() })).optional(),
    }),
  ),
}
