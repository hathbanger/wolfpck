import type { Pack } from '../store.ts'

/** Work that people or agents outside the Pack started or can read. The whole root counts, so a handoff cannot widen it. */
export const outsideReaders = (p: Pack, root: string) =>
  p.rows(
    `select 1 from tasks t where t.root=? and (
      exists(select 1 from slack_conversations s where s.thread=t.thread) or
      exists(select 1 from watering_jobs w where w.task=t.id) or
      exists(select 1 from watering_deliveries w where w.task=t.id) or
      exists(select 1 from page_work w where w.root=t.root) or
      exists(select 1 from group_guests g where g.thread=t.thread and g.state!='invited') or
      exists(select 1 from events e where e.thread=t.thread and e.author glob 'guest:*') or
      exists(select 1 from events e where e.task=t.id and e.author='owner' and
        (json_extract(e.body,'$.chiefConnector') is not null or json_extract(e.body,'$.connectedOwner')=1))) limit 1`,
    root,
  ).length > 0
