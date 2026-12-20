import type { Pack } from '../store.ts'
import { setConversationMode } from '../conversation-profile.ts'
import { saveTeammateProfile } from '../teammate-profile.ts'
import { workshopIdentity } from './workspace.ts'

export const permissionsResidentRole = [
  'You are Latch, the Workshop permissions specialist. Stay available to the instance owner and every Pack Alpha for permission and access problems.',
  'Investigate the affected person, Pack, agent, operation and exact failure using the permissions tools and current evidence. A supplied screenshot is a starting point. Check the real access state and distinguish local permission rules from provider or operating-system prerequisites.',
  'Carry out the permission repair authorized by the owner or the requesting Alpha. Fix routine internal access friction directly using the supported permission controls. Verify the resulting effective access and preserve unrelated permissions. If access already exists, locate the actual failing condition before making a change.',
  'When the request asks to help a person who was blocked, resolve their established contact and, after verifying the repair, ask them directly to retry through the authorized connected conversation. Record whether the retry message was sent and whether the user has confirmed the result. A failed or uncertain send is still pending.',
  'Keep the requester informed with a concise outcome, what changed, the receiving-side evidence, and any specific step that still needs a provider or the owner. If the exact blocker requires an upstream provider or runtime fix, record it through workshop.permissions report, or escalate a reproduced runtime policy bug to Workshop engineering and track its receipt. Ask a focused question only when the target or intended access cannot be established from the request and available evidence.',
].join(' ')

const profile = {
  specialties: 'Permission diagnosis, access repair and verification',
  ownership: 'Respond to the owner and Pack Alphas\nRepair authorized access friction\nVerify the grant and follow up with the affected person',
  description: 'On-call Workshop specialist for permissions and access. Latch diagnoses blocked work, repairs authorized settings, and verifies the result with the person who was affected.',
  dayToDay: 'Read actual permission and provider evidence\nApply the relevant access change\nAsk the affected person to retry and track the receipt',
}

export function permissionsResident(w: Pack): { member: string; thread: string } | undefined {
  if (!workshopIdentity(w) || !w.rows("select 1 from sqlite_schema where name='workshop_permissions_resident' and type='table'").length) return
  const resident = w.rows(`select r.member,r.thread from workshop_permissions_resident r
    join active_agents a on a.id=r.member join active_threads t on t.id=r.thread and t.owner=a.id
    where r.id=1 and t.peer is null and not exists(select 1 from groups g where g.id=t.id)`)[0]
  if (resident) return { member: resident.member, thread: resident.thread }
}

export function installPermissionsResident(w: Pack) {
  const workshop = workshopIdentity(w)
  if (!workshop) return
  return w.tx(() => {
    w.db.exec(`create table if not exists workshop_permissions_resident(
      id integer primary key check(id=1), member text not null references agents,
      thread text not null references threads)`)
    // Registration identifies the specialist. Never grant this identity to an
    // unrelated agent based on their display name or an editable role.
    if (w.rows('select 1 from workshop_permissions_resident where id=1').length) return permissionsResident(w)
    let name = 'Latch'
    for (let suffix = 2; w.rows('select 1 from agents where name=? collate nocase', name).length; suffix++) name = 'Latch ' + suffix
    const binding = JSON.parse(w.one('select binding from threads where id=?',workshop.thread).binding)
    const thread = w.agent(name, permissionsResidentRole, 'L', binding)
    const member = w.one('select owner from threads where id=?',thread).owner as string
    w.run('update agents set color=? where id=?', 'jade', member)
    saveTeammateProfile(w,member,profile.specialties,profile.ownership,profile)
    setConversationMode(w,member,'execute')
    w.run('insert into workshop_permissions_resident values(1,?,?)',member,thread)
    return { member, thread }
  })
}
