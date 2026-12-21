import { z } from 'zod'

// The same schema is installed for existing and newly created Packs.
export const denSchema = `
  create table if not exists dens(
    id text primary key, name text not null collate nocase unique, mission text not null,
    lead text not null references agents(id), thread text not null unique references threads(id),
    created integer not null
  );
  create table if not exists den_members(
    den text not null references dens(id), member text not null unique references agents(id),
    position integer not null check(position between 0 and 7), primary key(den,position)
  );
  create table if not exists den_proposals(
    code text primary key, task text not null unique references tasks(id) on delete cascade,
    alpha text not null references agents(id), thread text not null references threads(id),
    plan text not null, created integer not null, accepted text references dens(id)
  );
  create table if not exists den_routines(
    routine text primary key references chat_routines(id) on delete cascade, den text not null references dens(id)
  );`

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]+$/u)
export const denPlan = z.strictObject({
  name: line(60),
  mission: line(360),
  wolves: z.array(z.strictObject({
    name: line(60),
    member: z.uuid().optional().describe('Existing Pack member ID. Omit for a new wolf.'),
    role: line(360).optional().describe('Required for a new wolf. Leave out for an existing member.'),
  })).min(1).max(8).describe('Lead first. One wolf uses their own chat. Two or more get a work group.'),
})
export type DenPlan = z.infer<typeof denPlan>
