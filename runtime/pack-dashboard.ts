import type { Pack } from './store.ts'
import type { Engine } from './engine.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { toolCallActivity } from './toolkit/schema.ts'
import { dashboardSentryPrReviews } from './sentry-pr-reviews.ts'
import { dashboardOutcomes } from './pack-outcomes.ts'

const shippedVerbs: Record<string, string> = {
  add: 'Added', allow: 'Allowed', fix: 'Fixed', improve: 'Improved',
  remove: 'Removed', update: 'Updated', restore: 'Restored', support: 'Added support for',
}

type WinCredit = { member: string } | { name: string }
type Win = { url: string; title: string; source: string; at: number; credit: WinCredit | null }

function winUpdate(value: unknown) {
  const title = typeof value === 'string'
    ? value.trim().replace(/\s+/g, ' ')
    : ''
  // Use only what the observed title says. Drop conventional commit labels,
  // not arbitrary text before a colon (which may be part of the change).
  const update = title.replace(/^(?:build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(?:\([^()]+\))?!?:\s*/i, '')
  if (!update) return 'A pull request merged.'
  // Recast unambiguous change verbs. Keep descriptive wording as observed;
  // the title alone does not establish additional impact or release status.
  const sentence = update.replace(/^(add|allow|fix|improve|remove|update|restore|support)(?=\s+\S)/i,
    verb => shippedVerbs[verb.toLowerCase()])
  const text = sentence.charAt(0).toUpperCase() + sentence.slice(1)
  const headline = /[.!?…]$/u.test(text) ? text : text + '.'
  const characters = Array.from(headline)
  if (characters.length <= 280) return headline
  const preview = characters.slice(0, 279).join('')
  const lastSpace = preview.lastIndexOf(' ')
  return (lastSpace >= 240 ? preview.slice(0, lastSpace) : preview.trimEnd()) + '…'
}

export function dashboardWins(p: Pick<Pack, 'rows'>) {
  // A persisted GitHub observation is evidence; a successful tool call or merge request isn't.
  const rows = p.rows(`select w.url, w.repository, w.number, w.checked,
      json_extract(w.snapshot,'$.title') title, json_extract(w.snapshot,'$.author.login') login,
      (select case when count(distinct coalesce(alias.builder,t.owner))=1
          then min(coalesce(alias.builder,t.owner)) end
        from issue_build_checkpoints c join tasks t on t.id=c.task
        left join issue_build_members alias on alias.member=t.owner
        join roster_agents a on a.id=coalesce(alias.builder,t.owner)
        where c.stage='published' and c.repository=w.repository collate nocase
          and c.base=json_extract(w.snapshot,'$.baseBranch')
          and c.head=json_extract(w.snapshot,'$.head')) member
    from github_watches w where w.status='finished' and w.checked > 0
    and json_extract(w.snapshot,'$.kind')='pull_request' and json_extract(w.snapshot,'$.state')='MERGED'
    order by w.checked desc, w.url, w.id`)
  const wins = new Map<string, Win>()
  for (const row of rows) {
    const pr = githubItemLink(row.url)
    if (
      pr?.kind !== 'PR' ||
      pr.repo !== row.repository.toLowerCase() ||
      pr.number !== row.number ||
      wins.has(pr.url) ||
      !Number.isSafeInteger(row.checked) ||
      row.checked > 8.64e15
    ) continue
    wins.set(pr.url, {
      url: pr.url,
      title: winUpdate(row.title),
      source: `${pr.repo} #${pr.number}`,
      at: row.checked,
      credit: row.member ? { member: row.member } :
        typeof row.login === 'string' && row.login.trim() ? { name: row.login.trim() } : null,
    })
    if (wins.size === 5) break
  }
  return [...wins.values()]
}

// Passive observation only. Opening this page must never start a peer or send an envelope.
export async function packDashboard(p: Pack, engine: Pick<Engine, 'peers'>) {
  const peers = await Promise.all(
    p
      .rows(`select a.id,a.name,a.peer,
        (select h.id from app_threads h where h.owner=a.id and h.peer is null
          and not exists(select 1 from groups g where g.id=h.id) limit 1) thread
        from roster_agents a order by a.portrait_index`)
      .map(async (a) => {
        const connection = await engine.peers
          .get(p.id + a.id)
          ?.catch(() => undefined)
        return {
          id: a.id,
          name: a.name,
          identity: a.peer,
          thread: a.thread as string | null,
          port: connection?.alive() ? connection.port : null,
        }
      }),
  )
  const flow =
    p.rows(`select state,json_extract(body,'$.kind') kind,count(*) n,sum(max(tries-1,0)) retries
    from outbox group by state,kind`)
  const traffic =
    p.rows(`select o.id, o.state, o.tries, o.queued_at queued, o.confirmed_at confirmed,
    json_extract(o.body,'$.kind') kind, a.id senderId, b.id recipientId, a.name sender, b.name recipient, h.id thread
    from outbox o left join agents a on a.id=json_extract(o.body,'$.from')
    left join agents b on b.id=json_extract(o.body,'$.to')
    left join active_threads h on h.id=json_extract(o.body,'$.thread') order by o.rowid desc limit 60`)
  const metrics =
    p.one(`select (select count(*) from tasks where state='completed') completed,
    (select count(*) from tasks where state='running') running,
    (select count(*) from kit_files) files,(select count(*) from kit_memory where visibility='shared') memories,
    (select count(*) from kit_activity k where ${toolCallActivity}) tools,(select coalesce(sum(requests),0) from roots) calls,
    (select count(*) from inbox) received,(select coalesce(sum(count),0) from rejection) rejected`)
  const week =
    p.rows(`with recursive days(day) as (select date('now','localtime','-6 days') union all
    select date(day,'+1 day') from days where day < date('now','localtime')),
    activity as (select date(at/1000,'unixepoch','localtime') day,count(*) messages from events
    where kind='text' and at>=unixepoch('now','-8 days')*1000 group by 1)
    select days.day,coalesce(messages,0) messages from days left join activity using(day) order by day`)
  const routes =
    p.rows(`select a.id senderId,b.id recipientId,a.name sender,b.name recipient,count(*) messages,sum(o.state='persisted') confirmed
    from outbox o join agents a on a.id=json_extract(o.body,'$.from') join agents b on b.id=json_extract(o.body,'$.to')
    where json_extract(o.body,'$.kind')!='receipt' group by a.id,b.id order by messages desc,a.name,b.name limit 8`)
  const work =
    p.rows(`with builds as (
      select i.worker task,s.builder from issue_batch_items i join serial_issue_batches s on s.batch=i.batch
      union select i.task,s.builder from issue_build_attempts i join serial_issue_batches s on s.batch=i.batch
    ), ownership as (
      select t.id,t.state,coalesce((select b.builder from builds b where b.task=t.id limit 1),t.owner) member from tasks t
    )
    select a.id, a.name, count(t.id) runs,
      coalesce(sum(t.state='completed'),0) completed,
      coalesce(sum(t.state='running'),0) running,
      coalesce(sum(t.state='queued'),0) queued,
      coalesce(sum(t.state in ('waiting_for_input','waiting_for_approval')),0) needsInput,
      coalesce(sum(t.state='waiting_for_teammate'),0) waiting
    from roster_agents a left join ownership t on t.member=a.id
    group by a.id order by running desc, needsInput desc, queued desc, runs desc, a.name`)
  return {
    wins: dashboardWins(p),
    outcomes: dashboardOutcomes(p),
    sentryPrReviews: dashboardSentryPrReviews(p),
    peers,
    flow,
    traffic,
    metrics,
    week,
    routes,
    work,
    checked: Date.now(),
  }
}
