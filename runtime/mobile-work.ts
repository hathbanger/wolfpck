import type { DeckItem } from './deck.ts'
import type { Pack } from './store.ts'
import { scrub, type Row } from './toolkit/contracts.ts'

type Decision = {
  id: string
  pack: string
  packName: string
  agent: string
  task: string
  thread: string
  event?: string
  title: string
  detail: string
  at: number
  state: string
  epoch?: number
  question?: { id: string; version: number }
  canStopQuestion?: boolean
  approval?: string
}

const visibleChat = `not exists(select 1 from group_archive g where g.thread=t.thread)
  and not exists(select 1 from councils c join councils s on s.id=coalesce(json_extract(c.config,'$.series'),c.id)
    where c.id=t.thread and json_extract(s.config,'$.archivedAt') is not null)`

const finishedShown = 30
const finishedQuery = `select t.id,t.rowid seq,t.thread,coalesce(e.id,req.id) event,
    max(coalesce(e.at,req.at),coalesce((select max(log.at) from conversation_work_events log where log.task=t.id),0)) at, a.name agent,coalesce(nullif(w.title,''),t.input) title,json_extract(e.body,'$.text') result
  from tasks t join active_threads h on h.id=t.thread join active_agents a on a.id=t.owner
  left join conversation_work w on w.task=t.id
  join events req on req.rowid=(select src.rowid from events src where src.task=t.id and src.thread=t.thread and src.author='owner' and src.kind='text'
    and not context_expired(json_extract(src.body,'$.segment')) and not exists(select 1 from hidden_messages m where m.event=src.id) order by src.rowid limit 1)
  left join events e on e.rowid=(select ev.rowid from events ev where ev.task=t.id and ev.author=t.owner and ev.thread=t.thread
    and (ev.kind='upload' or ev.kind='text' and trim(json_extract(ev.body,'$.text'))!='') and coalesce(json_extract(ev.body,'$.lane'),'')<>'operator'
    and not context_expired(json_extract(ev.body,'$.segment'))
    and not exists(select 1 from hidden_messages m where m.event=ev.id) order by ev.rowid desc limit 1)
  where t.id in (select value from json_each(?)) and not expired_task(t.id) and ${visibleChat}
  order by at desc,t.rowid desc limit 30`

// Reading every finished task's reply is slow in a busy Pack. The time of its last event can only be later than the time
// it is listed under, so read tasks newest first and stop once no unread one could still make the list.
function latestFinished(p: Pack) {
  const candidates = p.rows(`select t.id,max(coalesce((select max(ev.at) from events ev where ev.task=t.id),0),
      coalesce((select max(log.at) from conversation_work_events log where log.task=t.id),0)) latest
    from tasks t join active_threads h on h.id=t.thread where t.parent is null and t.state='completed' order by latest desc,t.rowid desc`)
  const found: Row[] = []
  for (let start = 0; start < candidates.length; start += finishedShown * 2) {
    const batch = candidates.slice(start, start + finishedShown * 2)
    found.push(...p.rows(finishedQuery, JSON.stringify(batch.map((row) => row.id))))
    found.sort((x, y) => y.at - x.at || y.seq - x.seq)
    const next = candidates[start + batch.length]
    if (!next || (found.length >= finishedShown && found[finishedShown - 1].at > next.latest)) break
  }
  return found.slice(0, finishedShown)
}

export function mobileWork(projects: readonly Pack[], deck: (DeckItem & { pack: string; packName: string })[]) {
  const decisions: Decision[] = []
  const byPack = new Map(projects.map((p) => [p.id, p]))
  for (const item of deck) {
    if (item.kind !== 'question' && item.kind !== 'decide') continue
    const p = byPack.get(item.pack)
    const source = p?.rows(
      `select t.epoch,t.parent,t.state,t.thread, c.id card,c.task questionTask,c.version,c.scope,
      (select e.id from events e where e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
       and not exists(select 1 from hidden_messages m where m.event=e.id) order by e.rowid limit 1) event,
      (select e.id from events e where e.task=t.id and e.thread=? and (e.kind in ('error','upload')
         or e.kind='text' and trim(json_extract(e.body,'$.text'))!='')
       and coalesce(json_extract(e.body,'$.lane'),'')<>'operator' and not context_expired(json_extract(e.body,'$.segment'))
       and not exists(select 1 from hidden_messages m where m.event=e.id) order by e.rowid desc limit 1) latest
      from tasks t left join cards c on c.id=? and c.state='pending' where t.id=? and not expired_task(t.id) and ${visibleChat}`,
      item.thread,
      item.question?.card ?? null,
      item.task,
    )[0]
    if (
      !source ||
      source.state !== item.state ||
      source.epoch !== item.epoch ||
      (item.question && (!source.card || source.version !== item.question.version))
    )
      continue
    const question = item.question && { id: item.question.card, version: item.question.version }
    const scope = JSON.parse(source.scope ?? '{}')
    decisions.push({
      id: item.root,
      pack: item.pack,
      packName: item.packName,
      agent: item.agent.name,
      task: item.task,
      thread: item.thread,
      // Stopped work has no card to open: land where it stopped, or the chat opens at an unrelated unread message.
      event:
        item.event ??
        (item.question ? undefined : source.latest) ??
        (item.thread === source.thread ? source.event : undefined),
      title: item.question?.text || item.ask || 'Review assignment',
      detail: item.question?.context || item.reason,
      at: item.at,
      state: item.state,
      epoch:
        source.parent == null && item.thread === source.thread && (!question || source.questionTask === item.task)
          ? source.epoch
          : undefined,
      question,
      canStopQuestion: !!question && scope.assignmentQuestion === true && scope.behaviorDecision !== true,
    })
  }
  const finished = projects.flatMap((p) => {
    const packName = String(p.one('select name from pack').name)
    const approvals = p.rows(`select o.id,o.task,t.thread,t.epoch,e.id event,e.at,a.name agent,
      json_extract(o.args,'$.question') title,json_extract(o.args,'$.criteria') detail
      from operations o join tasks t on t.id=o.task join active_threads h on h.id=t.thread join active_agents a on a.id=t.owner
      join events e on e.rowid=(select ev.rowid from events ev where ev.task=t.id and ev.thread=t.thread and ev.kind='approval'
        and json_extract(ev.body,'$.id')=o.id and not exists(select 1 from hidden_messages m where m.event=ev.id) order by ev.rowid desc limit 1)
      where o.kind='team.assignment' and o.state='pending' and t.state='waiting_for_approval' and not expired_task(t.id) and ${visibleChat}`)
    for (const row of approvals)
      decisions.push({
        id: row.id,
        approval: row.id,
        task: row.task,
        pack: p.id,
        packName,
        agent: row.agent,
        thread: row.thread,
        event: row.event,
        at: row.at,
        title: scrub(row.title || 'Review assignment'),
        detail: scrub(row.detail || ''),
        state: 'waiting_for_approval',
      })
    return latestFinished(p).map((row) => ({
      id: String(row.id),
      thread: String(row.thread),
      event: String(row.event),
      at: Number(row.at),
      pack: p.id,
      packName,
      agent: String(row.agent),
      title: scrub(String(row.title ?? ''))
        .replace(/\s+/g, ' ')
        .slice(0, 160),
      result: scrub(String(row.result ?? '')).slice(0, 3000),
    }))
  })
  return {
    decisions: decisions.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)),
    finished: finished.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).slice(0, 30),
  }
}
