import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { trackConversationWork, z, type Pack } from 'wolfpack/extension'
import { visaEnrollmentCli } from './cli.ts'

export const visaEnrollmentMigration = `
  create table if not exists visa_enrollments (
    member text primary key references agents(id), task text not null references tasks(id),
    state text not null, next integer not null, name text not null, url text,
    setup_id text, expires_at text, agent_id text, installation_id text, origin text
  );
`

const stepSchema = z.union([
  z.object({ state: z.literal('approval'), url: z.url(), setupId: z.uuid(), expiresAt: z.iso.datetime(), origin: z.url() }),
  z.object({ state: z.literal('connected'), agentId: z.uuid(), installationId: z.uuid(), origin: z.url() }),
  z.object({ state: z.literal('ended'), reason: z.enum(['declined', 'expired', 'closed']) }),
  z.object({ state: z.enum(['finishing', 'capacity', 'setup_required', 'update_required', 'rc_access_required', 'key_store', 'inactive', 'anchor_changed', 'unverified', 'identity_in_use']) }),
])

function message(state: string, url?: string | null, reason?: string) {
  switch (state) {
    case 'approval': return `My Visa enrollment is ready for you. [Approve in Visa](${url}) using the account you want me to join. I’ll confirm here when I’m connected.`
    case 'finishing': return 'Visa is finishing my enrollment. I’ll confirm here when it’s ready.'
    case 'connected': return 'I’m connected to Visa CLI with my own agent profile.'
    case 'capacity': return 'The Visa account has no room for another agent right now. I’ve queued my enrollment and will bring the approval back here when there’s room.'
    case 'ended': {
      if (reason==='declined') return 'My Visa enrollment was declined. Ask me to connect again if you want a fresh approval.'
      if (reason==='expired') return 'My Visa enrollment expired. Ask me to connect again for a fresh approval.'
      return 'Visa closed my enrollment request. Ask me to connect again for a fresh approval.'
    }
    case 'setup_required': return 'Install Visa CLI on the Wolfpack host, then ask me to connect again.'
    case 'update_required': return 'Visa needs a newer CLI. Update it on the Wolfpack host, then ask me to connect again.'
    case 'rc_access_required': return 'Visa CLI needs its access code on the Wolfpack host. Once it’s set, ask me to connect again.'
    case 'key_store': return 'Visa couldn’t access the key store on the Wolfpack host. Check that the host’s key store is available, then ask me to connect again.'
    case 'inactive': return 'Visa reported an inactive connection. Check the linked agent in Visa Console before retrying.'
    case 'anchor_changed': return 'Choose a Visa server supported by this Wolfpack host, then ask me to connect again.'
    case 'identity_in_use': return 'Visa returned a profile already linked to another Wolfpack agent. Check the profiles in Visa Console before retrying.'
    case 'unverified': return 'I couldn’t verify my Visa enrollment yet. I’ll retry the same request and report here.'
    default: return 'I’ll start my Visa enrollment and bring the approval back here.'
  }
}

export function visaMemberHome(p: Pick<Pack,'id'|'dir'>, member: string) {
  return join(p.dir, '..', '..', 'server', 'visa-profiles', z.uuid().parse(p.id), z.uuid().parse(member))
}

export function enrolledVisaAgent(p: Pack, member: string) {
  const row = p.rows("select agent_id,origin from visa_enrollments where member=? and state='connected'",member)[0]
  return row ? { agent: String(row.agent_id), origin: String(row.origin), home: visaMemberHome(p, member) } : undefined
}

export function requestVisaEnrollment(p: Pack, thread: string, key: string, text: string) {
  const selected = p.rows(`select a.id,a.name from active_threads t join active_agents a on a.id=t.owner
    where t.id=? and t.peer is null and not exists(select 1 from groups where id=t.id)`, thread)[0]
  if (!selected) return undefined
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, text)
  // The confirmation belongs to this chat even if the agent has unrelated work running.
  const task = p.task(root, selected.id, thread, text, 'completed')
  const origin = p.event(thread, task, 'owner', 'text', { text, requestKey: key })
  trackConversationWork(p, thread, task, text, origin)
  const prior = p.rows('select * from visa_enrollments where member=?',selected.id)[0]
  const approvalExpired = prior?.expires_at && Date.parse(prior.expires_at) <= Date.now()
  const waiting = prior && !approvalExpired && ['approval','queued','finishing','capacity','unverified'].includes(prior.state)
  if (waiting || prior?.state === 'connected') {
    p.run('update visa_enrollments set task=?,next=? where member=?', task, Date.now(), selected.id)
    if (waiting && prior.state !== 'queued') {
      p.event(thread, task, selected.id, 'text', { text: message(prior.state, prior.url) })
      return { task, origin }
    }
  } else {
    p.run(`insert into visa_enrollments(member,task,state,next,name) values(?,?,'queued',?,?)
      on conflict(member) do update set task=excluded.task,state='queued',next=excluded.next,
        name=excluded.name,url=null,setup_id=null,expires_at=null,agent_id=null,installation_id=null,origin=null`,
      selected.id,task,Date.now(),`${selected.name} · ${p.one('select name from pack').name}`.slice(0,64))
  }
  p.event(thread, task, selected.id, 'text', { text: message('queued') })
  return { task, origin }
}

export function visaEnrollmentWorker(source: ReadonlySet<Pack> | (() => ReadonlySet<Pack>), invoke = visaEnrollmentCli) {
  const current = () => typeof source === 'function' ? source() : source
  let busy = false
  let closed = false
  async function tick() {
    if (busy || closed) return
    const jobs = [...current()].flatMap(p => p.rows(`select r.* from visa_enrollments r
      join tasks t on t.id=r.task join active_threads th on th.id=t.thread join active_agents a on a.id=r.member
      where r.state in ('queued','approval','finishing','capacity','unverified','connected') and r.next<=?
        and not exists(select 1 from pack where paused=1)`, Date.now())
      .map(row => ({ p, row }))).sort((a,b) => a.row.next-b.row.next)
    const job = jobs[0]
    if (!job) return
    busy = true
    const { p, row } = job
    try {
      const response = await invoke({
        home: visaMemberHome(p,row.member), origin: row.origin ?? undefined,
        setupId: row.setup_id ?? undefined, agent: row.agent_id ?? undefined,
      })
      const parsed = stepSchema.safeParse(response)
      const result = parsed.success ? parsed.data : { state: 'unverified' as const }
      if (closed || !current().has(p)) return
      p.tx(() => {
        const latest = p.rows(`select r.*,t.thread from visa_enrollments r join tasks t on t.id=r.task
          join active_threads th on th.id=t.thread join active_agents a on a.id=r.member where r.member=?`,row.member)[0]
        if (!latest || latest.setup_id !== row.setup_id) return
        const duplicate = result.state==='connected' && [...current()].some(other =>
          other.rows(`select member from visa_enrollments where agent_id=? and origin=?`,
            result.agentId,result.origin).some(match => other!==p || match.member!==row.member))
        const step = duplicate ? {state:'identity_in_use' as const} : result
        let next = 9_000_000_000_000_000
        if (step.state === 'approval' || step.state==='finishing') next = Date.now()+5000
        if (step.state === 'capacity' || step.state === 'unverified') next = Date.now()+30_000
        const url = step.state === 'approval' ? step.url : latest.url
        const changed = step.state !== latest.state || step.state === 'approval' && latest.setup_id !== step.setupId
        p.run(`update visa_enrollments set state=?,next=?,url=?,setup_id=?,expires_at=?,agent_id=?,installation_id=?,origin=? where member=?`,
          step.state,next,url ?? null,step.state==='approval' ? step.setupId : latest.setup_id,
          step.state==='approval' ? step.expiresAt : latest.expires_at,
          step.state==='connected' ? step.agentId : latest.agent_id,
          step.state==='connected' ? step.installationId : latest.installation_id,
          step.state==='approval' || step.state==='connected' ? step.origin : latest.origin,row.member)
        if (changed || step.state === 'connected') p.event(latest.thread,latest.task,row.member,'text',{
          text: message(step.state,url,step.state==='ended' ? step.reason : undefined),
        })
      })
    } finally { busy = false }
  }
  return {
    tick,
    close() { closed = true },
    get inFlight() { return Number(busy) },
  }
}
