// A wolf rewrites its own profile while the owner watches it happen in the profile panel. The draft lives here, so the
// wolf, the panel and the chat card all show the same text. It changes nothing until the owner presses the button, and
// the button names the version they were looking at.
//   open     the wolf is working on it
//   ready    the wolf says it is done and why
//   used     the owner took it, and it is the wolf's profile
//   undone   the owner took it back
//   dropped  nobody took it
export const tuningSchema = `
create table profile_tunings(id text primary key, member text not null references agents on delete cascade, thread text not null,
  task text not null, state text not null check(state in ('open','ready','used','undone','dropped')), version integer not null default 1,
  base text not null, draft text not null, notebook text not null, field text, why text not null default '', created integer not null, updated integer not null);
create unique index profile_tunings_live on profile_tunings(member) where state in ('open','ready');
create index profile_tunings_member on profile_tunings(member,updated)`

export const tunedFields = ['role', 'description', 'ownership', 'dayToDay'] as const
export type TunedField = (typeof tunedFields)[number]
export type Tuned = Record<TunedField, string>
export const fieldLimit = (field: TunedField) => (field === 'role' ? 4000 : 360)
