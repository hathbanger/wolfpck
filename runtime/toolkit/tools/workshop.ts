import { modelEvaluationInput } from '../../workshop/model-evaluation-schema.ts'
import { expectationSchema } from '../../therapy-schema.ts'
import { z } from 'zod'
import { defineTool, tool, str, object } from './fields.ts'

export const workshopTools = {
  'workshop.onboard': defineTool(
    {
      ...tool(
        'Workshop',
        'Workshop',
        'build',
        'Build the owner’s Pack during onboarding. For a new product, homebase creates ~/Wolfpack/<product> with the approved PRD as PRD.md and a first commit; use it only after the owner approves the PRD. For an existing project, existing reads the folder at the absolute path the owner gives (top-level files, README, git branch, whether it has PRD.md or AGENTS.md) and changes nothing; use it before drafting the brief. build creates the Pack on the homebase, hires the approved crew on your model, opens a Build group chat with them and posts the kickoff; use it only after the owner approves the crew. For an existing project without PRD.md, pass the approved brief as prd to build; it becomes the Pack instructions and the repository is not modified. All are safe to retry.',
        {
          action: z.enum(['homebase', 'existing', 'build']),
          product: z.string().trim().min(1).max(80),
          prd: z.string().trim().min(40).max(40000).optional(),
          homebase: z.string().trim().min(1).max(4096).optional(),
          crew: z
            .array(
              z.object({
                name: z.string().trim().min(1).max(40),
                role: z.string().trim().min(12).max(1500),
                firstTask: z.string().trim().min(8).max(600),
              }),
            )
            .min(2)
            .max(6)
            .optional(),
        },
      ),
      timeoutMs: 120000,
    },
    object,
  ),
  'workshop.activity': defineTool(
    tool(
      'Workshop activity',
      'Workshop',
      'read',
      'Read subscribed Pack snapshots and recent task transitions, failed tools, typed handoff reasons, delivery receipts and app refreshes. Supply a Pack and sequence to read subsequent events.',
      { pack: z.uuid().optional(), after: z.number().int().nonnegative().optional() },
    ),
    object,
  ),
  'workshop.model_evaluation': defineTool(
    tool(
      'Workshop model evaluation',
      'Wolfpack',
      'write',
      'Record Gauge’s matched model comparison from this owner-evaluation task. Include actual matching fixture counts, accepted results and measured costs. For automatic placement include the exact task-class cohort, affected Pack/member when measured there (a comparison without a Pack counts as the Workshop’s own and can promote a model only there), provider/model/effort, median and tail latency. Distinguish reference rates and reported charges. A failed or outdated comparison removes qualification for new work. This does not establish cash savings.',
      modelEvaluationInput.shape,
    ),
    object,
  ),
  'workshop.model_metrics': defineTool(
    tool(
      'Workshop model advisor',
      'Wolfpack',
      'read',
      'Read aggregate model metrics across the owner’s Packs. Compare equal current and previous windows by Pack, member, provider, model, effort, surface and tier. Narrow to a Pack or member ID for a targeted comparison. Use the same asOf and nextOffset to continue the evidence page. A completed task is not a quality grade; absent reported cost means unknown spend. No task text or raw events are returned.',
      {
        days: z.number().int().min(1).max(14).optional(),
        asOf: z.number().int().positive().optional(),
        pack: z.uuid().optional(),
        member: z.uuid().optional(),
        offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    ),
    object,
  ),
  'workshop.wolf_health': defineTool(
    tool(
      'Workshop steward',
      'Wolfpack',
      'read',
      'Read how every agent in the owner’s Packs is doing: jobs finished and stopped, tool calls that failed, the models it ran on, waiting behavior flags and role length, against the previous equal window. Agents that need a look come first. Give pack and member together to read one agent with its role, why its jobs stopped, why its tool calls were refused and the tools turned off for it. Fixed reasons, counts and configuration only; never job text or messages.',
      {
        days: z.number().int().min(1).max(14).optional(),
        asOf: z.number().int().positive().optional(),
        pack: z.uuid().optional(),
        member: z.uuid().optional(),
        offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    ),
    object,
  ),
  'workshop.agents': defineTool(
    {
      ...tool(
        'Workshop',
        'Wolfpack',
        'coordinate',
        'Work with any agent in any of the owner’s Packs. directory lists Packs and agents. read returns one agent’s role, model, notebook, recent jobs and chat messages; pass before for older ones. For any other record use pack.query with pack. ask sends a job with a completion check to an agent’s own chat; the reply comes back to your chat when it settles, so do not poll. status lists jobs you sent. flags lists behavior flags waiting in each Pack. To change how an agent works: tune_open (member, note, and flag or tasks), tune_turn (message) until it proposes an edit, tune_case (expect) to save a check, then tune_submit (summary). A change applies only after it passes every rehearsal, and it is watched afterwards. versions and undo restore earlier settings; tune_close ends a session. Quote one Pack’s chats in another only when the job needs it.',
        {
          action: z.enum([
            'directory',
            'read',
            'ask',
            'status',
            'flags',
            'tune_open',
            'tune_turn',
            'tune_case',
            'tune_submit',
            'tune_close',
            'versions',
            'undo',
          ]),
          pack: z.string().trim().min(1).max(120).optional(),
          member: z.string().trim().min(1).max(120).optional(),
          before: z.number().int().positive().optional(),
          limit: z.number().int().min(1).max(50).optional(),
          request: z.string().trim().min(1).max(4000).optional(),
          criteria: z.string().trim().min(1).max(800).optional(),
          session: z.uuid().optional(),
          flag: z.uuid().optional(),
          tasks: z.array(z.uuid()).max(5).optional(),
          note: z.string().trim().min(10).max(1200).optional(),
          message: z.string().trim().min(1).max(3000).optional(),
          prompt: z.string().trim().min(1).max(2000).optional(),
          expect: expectationSchema.optional(),
          retire: z.uuid().optional(),
          summary: z.string().trim().min(10).max(1200).optional(),
          version: z.number().int().positive().optional(),
        },
      ),
      timeoutMs: 300000,
    },
    object,
  ),
  'workshop.plugin_catalog': defineTool(
    tool(
      'Workshop',
      'Plugin catalog',
      'read',
      'Read the live Wolfpack plugin catalog (wolfpackctl ext catalog --json), with versions, permissions, hashes and update state. Prefer this read-only operation over a shell command.',
      {},
    ),
    object,
  ),
  'workshop.plugin_inventory': defineTool(
    tool(
      'Workshop',
      'Plugin inventory',
      'read',
      'Read the live installed Wolfpack plugin inventory (wolfpackctl ext list --json), including hashes, enabled status and Packs. No settings or credentials.',
      {},
    ),
    object,
  ),
  'workshop.permissions': defineTool(
    {
      ...tool(
        'Workshop',
        'Latch',
        'repair access',
        'Request an on-call permission case from Chief or a Pack Alpha, or work the current case as Latch. Request with the affected Pack, recipient and issue when known; the original request and selected screenshot follow. Directory lists exact Packs and agents. Inspect a Pack without resource for route IDs. For an owner command Open routes <tool IDs> for <agent> in <Pack>, request without resource. Latch calls repair without resource for all selected routes. Use workshop.plugin_catalog and workshop.plugin_inventory for live plugin reads. Only an authenticated owner selection can open those routes. Inspect a member’s tool or mounted source with member and resource, or a verified Telegram guest with kind=telegram_guest and recipient. Repair an authorized local grant using enabled and, for Telegram, brief/read/work level. A member-specific case stays bound to that member; use scope=pack for an explicitly Pack-wide tool setting. Pass invocation when the exact denied receipt is known. Bind the repair and affected person in the request, use notify=false for repair without outreach. Verify the actual permission before notify; send the affected contact one direct retry message through their existing connection. Status and cases return durable repair and delivery receipts. Report a precise unresolved provider blocker with request. Escalate a reproduced runtime policy bug to Workshop engineering with sanitized technical evidence.',
        {
          action: z.enum([
            'request',
            'directory',
            'cases',
            'status',
            'inspect',
            'repair',
            'notify',
            'report',
            'escalate',
          ]),
          case: z.uuid().optional(),
          pack: z.string().trim().min(1).max(120).optional(),
          request: z.string().trim().min(1).max(4000).optional(),
          mode: z.enum(['inspect', 'repair']).optional(),
          kind: z.enum(['tool', 'telegram_guest']).optional(),
          member: z.string().trim().min(1).max(120).optional(),
          resource: z.string().trim().min(1).max(160).optional(),
          scope: z.enum(['pack']).optional(),
          invocation: z.uuid().optional(),
          notify: z.boolean().optional(),
          recipient: z.string().trim().min(1).max(120).optional(),
          level: z.enum(['brief', 'read', 'work']).optional(),
          enabled: z.boolean().optional(),
          channel: z.enum(['telegram', 'slack']).optional(),
        },
      ),
      timeoutMs: 40000,
    },
    z.record(z.string(), z.unknown()),
  ),
  'builders.list': defineTool(
    tool(
      'Project',
      'Wolfpack Builders',
      'read',
      'Read live Builders rows and blockers across your Pack. Pass issue with its full GitHub URL to read that issue directly, or start with {} for unfinished work. Follow next as the offset until it is null. Use uniqueIssues to count distinct issues across backlogs. To include completed history, set state to all. Workshop may name a subscribed Pack.',
      {
        pack: z.string().trim().min(1).max(80).optional(),
        issue: z.string().trim().min(1).max(512).optional(),
        state: z.enum(['unfinished', 'all']).default('unfinished'),
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(25).default(15),
      },
    ),
    object,
  ),
  'builders.retry': defineTool(
    tool(
      'Project',
      'Wolfpack Builders',
      'record',
      'Retry one held build in a backlog you lead. Read builders.list with the full issue URL first, then send the current batch and build IDs. Provide new evidence or a concrete recovery step. With resumeDraft=true, recover the current task and its saved unpublished PR draft. Reconcile possible publication first. A fresh retry uses the normal GitHub preflight.',
      {
        issue: z.string().trim().min(1).max(512),
        batch: z.uuid(),
        build: z.uuid(),
        guidance: z.string().trim().min(1).max(2000),
        resumeDraft: z.boolean().optional(),
      },
    ),
    z.object({ issue: str, batch: str, previousBuild: str, resumedBuild: str.optional() }),
  ),
}
