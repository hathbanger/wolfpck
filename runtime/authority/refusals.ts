import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'

/** Why a call was refused, from the check that refused it. */
export type RefusalCode =
  | 'member_off'
  | 'pack_off'
  | 'teammate_off'
  | 'plugin_off'
  | 'owner_route'
  | 'not_connected'
  | 'job_scope'
  | 'owner_hold'
  | 'lead_limit'
  | 'service'
  | 'call'
  | 'temporary'
  | 'unconfirmed'
  | 'bug'
/** `resource` is the switch that is off, when it is not the tool that was called. */
export type Refusal = { code: RefusalCode; resource?: string }

export const refusalSchema = `
create table toolkit_refusals(invocation text primary key references kit_activity, code text not null, resource text);
create table kit_switch_offs(resource text not null, member text not null, at integer not null, primary key(resource,member));
insert into kit_switch_offs select resource,member,unixepoch()*1000 from kit_denials;
insert into kit_switch_offs select tool,'',unixepoch()*1000 from kit_disabled;
create trigger kit_member_switched_off after insert on kit_denials begin
  insert or replace into kit_switch_offs values(new.resource,new.member,cast(unixepoch('subsec')*1000 as integer)); end;
create trigger kit_pack_switched_off after insert on kit_disabled begin
  insert or replace into kit_switch_offs values(new.tool,'',cast(unixepoch('subsec')*1000 as integer)); end;`

const byKind: Record<string, RefusalCode> = {
  dependency: 'not_connected',
  runtime: 'bug',
  transient: 'temporary',
  unconfirmed: 'unconfirmed',
  context: 'job_scope',
  grant: 'job_scope',
}

/** The code for a failure whose check did not give one, from the kind Wolfpack recorded. */
export const refusalFromKind = (kind: string | null | undefined): RefusalCode => byKind[kind ?? ''] ?? 'call'

export type RecordedRefusal = Refusal & {
  invocation: string
  tool: string
  at: number
  task: string
  detail: string
}

const lookBack = 3 * 24 * 60 * 60 * 1000

/** What Wolfpack refused this agent, newest first. With a root, only in that job. */
export function recordedRefusals(
  p: Pack,
  { member, root }: { member?: string; root?: string },
  now = Date.now(),
): RecordedRefusal[] {
  return p
    .rows(
      `select a.id,a.tool,a.at,s.task,f.kind,f.detail,r.code,r.resource from kit_activity a join segments s on s.id=a.run
        join toolkit_failures f on f.invocation=a.id left join toolkit_refusals r on r.invocation=a.id
        where a.actor='agent' and (? is null or a.member=?) and (? is null or a.root=?) and a.at>?
          and a.tool not in ('workshop.permissions','toolkit.check','toolkit.list')
        order by a.at desc,a.rowid desc limit 40`,
      member ?? null,
      member ?? null,
      root ?? null,
      root ?? null,
      now - lookBack,
    )
    .map((row) => ({
      invocation: String(row.id),
      tool: String(row.tool),
      at: Number(row.at),
      task: String(row.task),
      detail: String(row.detail),
      code: (row.code as RefusalCode | null) ?? refusalFromKind(row.kind),
      ...(row.resource && { resource: String(row.resource) }),
    }))
}

/** The refusal to work on when the agent did not choose one: the newest that a corrected call would not solve. */
export const mostBlocking = (refusals: readonly RecordedRefusal[]) =>
  refusals.find((one) => !['call', 'temporary', 'unconfirmed'].includes(one.code)) ?? refusals[0]

/** Failures an agent settles by itself. They say nothing about a tool that keeps blocking people. */
export const settledByAgent = ['call', 'temporary', 'unconfirmed'] as const

/** One plain sentence on what is wrong and one on who can change it. */
export function explainRefusal(code: RefusalCode, tool: string, who: string): { reason: string; next: string } {
  const said: Record<RefusalCode, [string, string]> = {
    member_off: [`${tool} is turned off for ${who}.`, 'The owner can turn it on.'],
    pack_off: [`${tool} is turned off for the whole Pack.`, 'Only the owner can turn it on for everyone.'],
    teammate_off: [
      `${tool} is turned off for the teammate this needs.`,
      `The owner can turn it on in that teammate’s Agent details, or ${who} can choose another teammate.`,
    ],
    plugin_off: [`The plugin behind ${tool} is off in this Pack.`, 'The owner can turn it on in the Pack’s plugins.'],
    owner_route: [
      `The owner has to choose ${tool} for ${who} by name.`,
      `They can send Chief or Latch: Open routes ${tool} for ${who} in Workshop`,
    ],
    not_connected: [
      `${tool} isn’t connected or set up yet.`,
      'The owner has to finish that sign-in or setup. For a remote integration, mcp.connect shows them the sign-in.',
    ],
    job_scope: [
      `This job isn’t allowed to use ${tool}, whatever ${who} may use elsewhere.`,
      'A teammate whose job allows it can take the step, or the owner can ask for it in a new message.',
    ],
    owner_hold: ['The owner limited this work, so nothing was changed.', 'Only the owner can lift that limit.'],
    lead_limit: [
      'The lead limited this job when handing it on, so nothing was changed.',
      'The lead can make the change, or hand the job on without the limit.',
    ],
    service: [
      `The other service refused the connected account when ${who} used ${tool}. Wolfpack’s own access is not the cause.`,
      'Whoever manages that account has to give it access there.',
    ],
    call: [
      `This wasn’t an access problem. ${tool} turned down the call itself.`,
      `${who} can fix it by changing the call the way the message says.`,
    ],
    temporary: [`${tool} was busy or timed out.`, `${who} can try again shortly.`],
    unconfirmed: [
      `${tool} may have worked, but the result was never confirmed.`,
      `${who} has to look at the destination before trying again.`,
    ],
    bug: [`${tool} failed inside Wolfpack.`, 'Workshop has to fix it.'],
  }
  const [reason, next] = said[code]
  return { reason, next }
}

export function recordRefusal(p: Pack, invocation: string, refusal: Refusal | undefined, kind: string) {
  p.run(
    'insert or replace into toolkit_refusals values(?,?,?)',
    invocation,
    refusal?.code ?? refusalFromKind(kind),
    refusal?.resource ?? null,
  )
}

/** The triggers catch a new switch-off. This also counts one the owner repeats while it is already off. */
export function recordSwitchOff(p: Pack, resource: string, member?: string) {
  p.run('insert or replace into kit_switch_offs values(?,?,?)', resource, member ?? '', Date.now())
}

/** When the owner last turned this off for any of these agents, or for everyone. */
export function switchedOffAt(p: Pack, resource: string, members: readonly string[]): number {
  return Number(
    (
      p.one(
        "select coalesce(max(at),0) at from kit_switch_offs where resource=? and (member='' or member in (select value from json_each(?)))",
        resource,
        JSON.stringify(members),
      ) as Row
    ).at,
  )
}
