import type { Pack } from './store.ts'
import type { Row } from './toolkit/contracts.ts'

// Who ended a watch, and when. It outlives the watch being started again, because only the owner takes back a stop of
// theirs: by starting the watch, or by approving that pull request's merge later than the stop.

export type StoppedBy = { by: 'owner' | 'wolfpack' } | { by: 'agent'; root: string }
export const byOwner: StoppedBy = { by: 'owner' }

/** Call after its status changed. What an agent or Wolfpack ends later never replaces a stop by the owner. */
export function recordStop(p: Pack, watch: string, who: StoppedBy, now = Date.now()) {
  const root = 'root' in who ? who.root : null
  p.run(
    `insert into watch_stops(watch,generation,by,root,at) select id,generation,?1,?2,?3 from github_watches
        where id=?4 and status in ('stopped','paused')
      on conflict(watch) do update set generation=excluded.generation,
        by=case when kept then by else excluded.by end,
        root=case when kept then root else excluded.root end,
        at=case when kept then at else excluded.at end`.replaceAll(
      'kept',
      "excluded.by!='owner' and watch_stops.by in ('owner','unknown')",
    ),
    who.by,
    root,
    now,
    watch,
  )
}

/** An agent started its watch again. That takes back an agent's stop and no other. */
export const forgetAgentStop = (p: Pack, watch: string) =>
  p.run("delete from watch_stops where watch=? and by in ('agent','wolfpack')", watch)

const ofPull = 'number=? and repository=? collate nocase'

/** The owner started the watch, or approved the merge after the stop. */
export const takeBackStops = (p: Pack, repo: string, number: number) =>
  p.run(`delete from watch_stops where watch in (select id from github_watches where ${ofPull})`, number, repo)

export function ownerTakesBackStop(p: Pack, watch: string) {
  const w = p.rows('select repository,number from github_watches where id=?', watch)[0]
  if (w) takeBackStops(p, w.repository, w.number)
}

/** The watch of a pull request nobody follows any more. */
export const offWatch = (p: Pack, repo: string, number: number): Row | undefined =>
  p.rows(
    `select * from github_watches where ${ofPull} and status in ('stopped','paused') and not exists(
      select 1 from github_watches x where x.number=?3 and x.repository=?4 collate nocase and x.status='watching')
      order by checked desc,rowid desc limit 1`,
    number,
    repo,
    number,
    repo,
  )[0]

/** One stop. Without a time, the run of the watch it ended tells it from others. */
export type Stop = { watch: string; generation: number; at: number | null }

/** The owner stopped watching this pull request and has not taken that back. An unknown author counts as them. */
export const ownerStopped = (p: Pack, repo: string, number: number) =>
  p.rows(
    `select 1 from watch_stops s join github_watches w on w.id=s.watch
      where w.number=? and w.repository=? collate nocase and s.by in ('owner','unknown') limit 1`,
    number,
    repo,
  ).length > 0

/** The card that asked the owner about this stop. */
export const restartCard = (p: Pack, { watch, generation, at }: Stop): Row | undefined =>
  p.rows(
    `select * from cards where kind='input' and json_extract(scope,'$.restart.watch')=?1 and json_extract(scope,'$.restart.at') is ?2
      and (?2 is not null or json_extract(scope,'$.restart.generation')=?3) order by rowid desc limit 1`,
    watch,
    at,
    generation,
  )[0]

/** The owner approved after that card had told them about the stop, on the card or in a message. So its time no longer matters. */
function approvedKnowing(p: Pack, stop: Stop, approval: string) {
  const card = restartCard(p, stop)
  return (
    !!card &&
    p.rows(
      `select 1 from events e where e.id=? and e.rowid>(select min(shown.rowid) from events shown
        where shown.task=? and shown.kind='card' and json_extract(shown.body,'$.id')=?)`,
      approval,
      card.task,
      card.id,
    ).length > 0
  )
}

/**
 * The stop that still stands against an approval given in the owner's message or answer `approval`. A stop with no recorded author counts as the
 * owner's, and so does an agent's in other work, because the owner may have asked for it there. An answer a lesson gave takes back
 * no stop, whenever that was.
 */
export function standingStop(
  p: Pack,
  repo: string,
  number: number,
  approval: string,
  roots: string[] = [],
): Stop | undefined {
  const given = p.one("select at,json_extract(body,'$.lesson') lesson from events where id=?", approval)
  const approved = given.lesson ? 0 : given.at
  const open = (stop: Stop) => (!given.lesson && approvedKnowing(p, stop, approval) ? undefined : stop)
  const off = offWatch(p, repo, number)
  const stops = p.rows(
    `select s.watch,s.generation,s.by,s.root,s.at from watch_stops s join github_watches w on w.id=s.watch where w.number=? and w.repository=? collate nocase
      order by s.at desc`,
    number,
    repo,
  )
  // A record of another generation is not about this stop. An older version wrote none.
  if (off && !off.error && !stops.some(({ watch, generation }) => watch === off.id && generation === off.generation))
    return open({ watch: off.id, generation: off.generation, at: null })
  return stops
    .filter(({ by, root, at }) => by !== 'wolfpack' && !(by === 'agent' && roots.includes(root)) && at >= approved)
    .map(({ watch, generation, at }) => open({ watch, generation, at }))
    .find((stop) => stop)
}
