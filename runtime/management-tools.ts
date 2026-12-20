import { liveMessageOperation } from './live-messages.ts'
import { z } from 'zod'
import { routineKind } from './routine-kinds.ts'
const binding = z
  .object({
    provider: z.enum([
      'codex-account',
      'codex-local',
      'ollama',
      'openai',
      'anthropic',
      'openrouter',
      'vercel-token-pass',
    ]),
    model: z.string().regex(/^[\w.:/-]{1,120}$/),
  })
  .strict()
export const managementTools = {
  wolfpack_live_message: {
    description:'Create, update or read Pack-scoped live chat cards. Create needs thread, app, body and requestId. Update needs id, expectedRevision, body and requestId. Reuse requestId on retries. Get returns current state. Changes returns an ordered revision stream after a sequence cursor. Optional body.blocks supports the rich card layout. Private agent cards and bound values are not exposed by this Pack grant.',
    input:liveMessageOperation,
  },
  wolfpack_pack: {
    description:
      'Inspect this connected Pack, homebase, active agents, specialties and ownership. The grant selects the Pack.',
    input: z.object({}).strict(),
  },
  wolfpack_create_agent: {
    description:
      'Recruit a specialist with a name, operating instructions, specialties, ownership and model. Use a new UUID requestId per intended creation, and reuse it on retry. The agent inherits this Pack’s homebase, instructions and enabled tools.',
    input: z
      .object({
        requestId: z.uuid(),
        name: z.string().trim().min(1).max(60),
        role: z.string().trim().min(1).max(4000),
        specialties: z.string().trim().max(360),
        ownership: z.string().trim().max(360),
        binding,
      })
      .strict(),
  },
  wolfpack_team_builder: {
    description:
      'Start the frontier Pack builder or check its status. Use answer with revision, goal and answers to submit the owner’s interview. Poll status for the recommendation revision and specialty IDs.',
    input: z.discriminatedUnion('action', [
      z.object({ action: z.literal('status') }).strict(),
      z.object({ action: z.literal('start') }).strict(),
      z
        .object({
          action: z.literal('answer'),
          revision: z.uuid(),
          goal: z.string().min(1).max(5000),
          answers: z.array(z.string().max(2500)).max(5),
        })
        .strict(),
    ]),
  },
  wolfpack_recruit_team: {
    description:
      'Recruit selected specialists from a reviewed Pack builder recommendation. Uses stable recommendation IDs and the chosen model.',
    input: z
      .object({
        revision: z.uuid(),
        picks: z
          .array(
            z.object({
              id: z.string().max(4096),
              name: z.string().trim().min(1).max(60),
            }),
          )
          .min(1)
          .max(8),
        binding,
      })
      .strict(),
  },
  wolfpack_routine: {
    description:
      'Inspect, configure, run, pause or resume a Pack routine. Select github-issue-triage for GitHub issues or sentry-pr-triage for Sentry and open PRs. Configure with member, clock (HH:MM), zone and weekdays. With hourly=true the clock minute sets the first check and checks repeat every 60 minutes. Run requires a new requestId.',
    input: z.discriminatedUnion('action', [
      z.object({ action: z.literal('status'), routine: routineKind }).strict(),
      z
        .object({
          action: z.literal('configure'),
          routine: routineKind,
          member: z.uuid(),
          clock: z.string(),
          zone: z.string(),
          weekdays: z.boolean(),
          hourly: z.boolean().optional(),
        })
        .strict(),
      z
        .object({
          action: z.literal('run'),
          routine: routineKind,
          requestId: z.uuid(),
        })
        .strict(),
      z
        .object({ action: z.enum(['pause', 'resume']), routine: routineKind })
        .strict(),
    ]),
  },
}
export const isManagementTool = (
  s: string,
): s is keyof typeof managementTools => Object.hasOwn(managementTools, s)
