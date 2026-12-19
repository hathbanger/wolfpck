export const routinePageReportsSchema = `
  create index if not exists pages_routine_task on pages(task,member,published);
  create table if not exists routine_leadership_reports(
    routine text primary key references chat_routines(id),
    enabled integer not null check(enabled in (0,1)),
    first_slot integer not null
  );
  create table if not exists routine_leadership_deliveries(
    task text not null references tasks(id),
    role text not null check(role in ('alpha','chief')),
    pack text not null, thread text not null, event text not null,
    token text not null references pages(token),
    primary key(task,role)
  );
`
