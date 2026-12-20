import { z } from 'zod'
import { parseSeat, seatLimits } from './council-seat-file.ts'
import { notebook, saveMemory } from './private-memory.ts'
import { digest, type Pack } from './store.ts'
import { saveTeammateProfile } from './teammate-profile.ts'

export { parseSeat, seatProblems } from './council-seat-file.ts'

export const seatSchema = `
create table if not exists council_seats(
  member text primary key references agents,
  seat text not null,
  represents text not null,
  sha256 text not null,
  markdown text not null,
  at integer not null);
`

const seatInput = z.object({
  markdown: z.string().min(1),
  council: z.uuid().optional(),
})

export function loadSeat(p: Pack, input: unknown) {
  const a = seatInput.parse(input)
  const seat = parseSeat(a.markdown)
  return p.tx(() => {
    if (a.council) {
      p.one('select id from councils where id=?', a.council)
      if (p.rows("select 1 from council_sessions where council=? and phase in ('assessing','reporting')", a.council).length)
        throw Error('This Council is working on a proposal. Load the seat once it finishes.')
    }
    const existing = p.rows(
      'select a.id from active_agents a join council_seats s on s.member=a.id where lower(a.name)=lower(?)',
      seat.name,
    )[0]
    let member: string
    if (existing) {
      member = existing.id
      p.run('update agents set role=? where id=?', seat.role, member)
    } else {
      const binding =
        (a.council &&
          p.rows(
            "select a.binding from council_members m join active_agents a on a.id=m.id where m.council=? and m.chair=1",
            a.council,
          )[0]?.binding) ??
        p.rows('select binding from agents where id in (select id from active_agents) order by rowid desc limit 1')[0]?.binding
      if (!binding) throw Error('Add an agent to this Pack first so the seat can use its model.')
      const thread = p.agent(seat.name, seat.role, seat.name[0].toUpperCase(), JSON.parse(binding))
      member = p.one('select owner from threads where id=?', thread).owner
    }
    const note = notebook(p, member)
    if (note.body !== seat.memory) saveMemory(p, member, note.id, seat.memory)
    saveTeammateProfile(p, member, seat.profile.specialties, seat.profile.ownership, seat.profile)
    p.run(
      `insert into council_seats values(?,?,?,?,?,?) on conflict(member) do update set
        seat=excluded.seat,represents=excluded.represents,sha256=excluded.sha256,markdown=excluded.markdown,at=excluded.at`,
      member,
      seat.name,
      seat.represents,
      digest(Buffer.from(a.markdown)),
      a.markdown,
      Date.now(),
    )
    let seated = false
    if (a.council) {
      const already = p.rows('select 1 from council_members where council=? and id=?', a.council, member).length
      if (already)
        p.run('update council_members set lens=?,brief=? where council=? and id=?', seat.lens, seat.brief, a.council, member)
      else {
        const agents = p.one("select count(*) n from council_members where council=? and kind='agent'", a.council).n
        if (agents >= 8) throw Error('This Council already has 8 agent members. Remove one before seating another.')
        p.run(
          "insert into council_members(council,id,kind,name,lens,brief,chair) values(?,?,'agent',?,?,?,0)",
          a.council,
          member,
          seat.name,
          seat.lens,
          seat.brief,
        )
        const group: string[] = JSON.parse(p.one('select members from groups where id=?', a.council).members)
        p.run('update groups set members=? where id=?', JSON.stringify([...group, member]), a.council)
      }
      seated = true
      p.event(a.council, null, 'system', 'outcome', {
        text:
          `${existing ? 'Updated' : 'Seated'} ${seat.name}, the Council delegate for ${seat.represents}, with the lens ${JSON.stringify(seat.lens)}.` +
          (seat.omitted.length ? ` Its private notes left out ${seat.omitted.join(', ')} to stay under ${seatLimits.memory} characters.` : ''),
      })
    }
    return {
      member,
      name: seat.name,
      represents: seat.represents,
      lens: seat.lens,
      updated: !!existing,
      seated,
      relationship: seat.relationship,
      omitted: seat.omitted,
    }
  })
}
