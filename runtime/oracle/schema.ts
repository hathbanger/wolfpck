import type { Migration } from '../migrations.ts'

/** Tables only an Oracle's store has. They are brought up to date each time it opens, like a Pack's own. */
export const oracleMigrations: Record<string, Migration> = {
  'oracle-conversation-sessions': {
    after: ['oracle-map'],
    up(p) {
      p.db.exec(`
        create table oracle_sessions(
          thread text primary key references threads(id), request text not null unique, source text references threads(id)
        );
        create table oracle_fork_events(
          thread text not null references oracle_sessions(thread) on delete cascade,
          event text not null references events(id) on delete cascade,
          primary key(thread,event)
        ) without rowid;
        create index oracle_fork_events_by_event on oracle_fork_events(event);`)
    },
  },
  'oracle-map': {
    up(p) {
      p.db.exec(`
        create table oracle(one integer primary key check(one=1), member text not null, thread text not null,
          is_on integer not null default 1, review integer not null default 0, created integer not null);
        create table oracle_goals(id text primary key, name text not null, meaning text not null, done_when text not null,
          state text not null check(state in ('draft','confirmed','retired')), created integer not null);
        create table oracle_ideas(id text primary key, name text not null, summary text not null,
          state text not null check(state in ('open','parked','killed','merged','made_real')), reason text,
          side text, merged_into text references oracle_ideas(id), revision integer not null default 1,
          created integer not null, updated integer not null);
        create table oracle_needs(idea text not null references oracle_ideas(id), goal text not null references oracle_goals(id),
          level text not null check(level in ('none','nice','helps','essential')), why text not null,
          by_owner integer not null, primary key(idea,goal));
        create table oracle_facts(id text primary key, idea text not null references oracle_ideas(id),
          kind text not null check(kind in ('benefit','pitfall','unlock','cost','assumption','test','today')),
          text text not null, source text, at integer not null);
        create index oracle_facts_idea on oracle_facts(idea);
        create table oracle_links(a text not null references oracle_ideas(id), b text not null references oracle_ideas(id),
          kind text not null check(kind in ('unlocks','needs','clashes','together')), why text not null, primary key(a,b,kind));
        create index oracle_links_b on oracle_links(b);
        create table oracle_changes(id integer primary key, idea text, goal text, author text not null, what text not null,
          why text, before text, at integer not null);
        create table oracle_opened(thread text not null, source text not null, at integer not null, primary key(thread,source));
        create index oracle_changes_idea on oracle_changes(idea,id);`)
    },
  },
}
