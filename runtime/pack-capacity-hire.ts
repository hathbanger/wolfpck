import { packAlphaContacts } from './command-center-home.ts'
import { saveTeammateProfile } from './teammate-profile.ts'
import type { Pack } from './store.ts'
import { toolGrantDenial } from './toolkit/access.ts'
import { KitError, type Principal } from './toolkit/contracts.ts'

export function capacityHiringEnabled(p: Pack, member: string): boolean {
  return p.rows('select 1 from pack_capacity_hiring where singleton=1 and member=?',member).length > 0
}

export function capacityHiringPolicy(p: Pack) {
  const alpha = packAlphaContacts(p).alpha
  return {alpha: alpha ? {member:alpha.member,name:alpha.name} : null,enabled: !!alpha && capacityHiringEnabled(p,alpha.member)}
}

export function setCapacityHiringPolicy(p: Pack, member: string, enabled: boolean) {
  return p.tx(() => {
    if (packAlphaContacts(p).alpha?.member !== member) throw Error('The Pack Alpha changed. Refresh the hiring policy.')
    p.run('delete from pack_capacity_hiring')
    if (enabled) {
      p.run('insert into pack_alpha(member,singleton) values(?,1) on conflict(singleton) do update set member=excluded.member',member)
      p.run('insert into pack_capacity_hiring(member,singleton) values(?,1)',member)
    }
    return capacityHiringPolicy(p)
  })
}

export function capacityHire(p: Pack, c: Principal, input: {skill:string;name:string;role:string}) {
  return p.tx(() => {
    c.guard()
    // Navigation can fall back to the only wolf in a Pack. That fallback cannot authorize a mutation.
    const configuredAlpha = p.rows('select member from pack_alpha where singleton=1')[0]?.member
    if (!c.packCapacityAlpha || configuredAlpha !== c.member || packAlphaContacts(p).alpha?.member !== c.member ||
        c.consultationScope && c.consultationScope.kind !== 'eligible')
      throw new KitError('denied','Only the current Pack Alpha can recruit against its verified capacity shortage.','context')
    if (!capacityHiringEnabled(p,c.member))
      throw new KitError('denied','Automatic recruitment is disabled by the owner for this Alpha. Report the shortage as a recommendation.','grant')
    const shortage = p.rows(`select r.child,r.root,t.owner template
      from consultation_capacity_routes r join tasks t on t.id=r.child
      where r.root=? and r.sender=? and r.skill=? and r.recommended=1 and r.reason='qualified_pool_busy'
      order by r.created desc limit 1`,c.root,c.member,input.skill)[0]
    if (!shortage)
      throw new KitError('denied','This assignment has no recorded sustained capacity shortage for that specialty. Use the capacity handoff receipt.','context')
    const prior = p.rows(`select h.member,a.name,thread.id thread from capacity_hires h join active_agents a on a.id=h.member
      join app_threads thread on thread.id=h.thread and thread.owner=a.id and thread.peer is null
      where h.shortage=? and not exists(select 1 from groups g where g.id=thread.id) limit 1`,shortage.child)[0]
    if (prior) return {member:String(prior.member),name:String(prior.name),thread:String(prior.thread),skill:input.skill,shortage:String(shortage.child),reused:true}
    if (p.rows('select 1 from capacity_hires where shortage=?',shortage.child).length)
      throw new KitError('conflict','This shortage already supplied a specialist who has since been archived. A later shortage can justify another hire.')
    const template = p.rows('select binding from roster_agents where id=?',shortage.template)[0]
    if (!template || !c.consultationMembers?.some(member=>member.id===shortage.template) ||
        toolGrantDenial(p,'team.consult',[c.member,shortage.template]))
      throw new KitError('denied','The selected specialty member is no longer available for a matching hire or teammate handoff.','grant')
    if (p.rows('select 1 from active_agents where name=? collate nocase',input.name).length)
      throw new KitError('conflict','That name is already in the Pack. Use the existing member or choose a unique name.')
    const thread = p.agent(input.name,input.role,input.name[0].toUpperCase(),JSON.parse(template.binding))
    const member = String(p.one('select owner from threads where id=?',thread).owner)
    p.run('insert or ignore into kit_denials(member,resource) select ?,resource from kit_denials where member in (?,?)',member,c.member,shortage.template)
    saveTeammateProfile(p,member,input.skill,input.role)
    p.run('insert into capacity_hires(shortage,member,thread,hired_by,skill,created) values(?,?,?,?,?,?)',shortage.child,member,thread,c.member,input.skill,Date.now())
    return {member,name:input.name,thread,skill:input.skill,shortage:String(shortage.child),reused:false}
  })
}
