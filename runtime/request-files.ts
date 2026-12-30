import { wordingDigest } from './lead-brief.ts'
import { currentSlackOwnerChat } from './slack-dm.ts'
import { openedBy } from './side-origin.ts'
import type { Pack } from './store.ts'
import { currentTelegramOwner } from './telegram-guest-access.ts'
import { telegramTaskScope } from './telegram-owner.ts'
import type { Row } from './toolkit/contracts.ts'
import { handoffChain } from './toolkit/owner-chain.ts'

/** An upload on the owner's request. A handoff pins its event and a digest of its body, which holds the file hashes. */
export type RequestFile = { event: string; revision: string; names: string[] }
export type RequestFiles = { files: RequestFile[]; withdrawn: number }

// A run that already has the files keeps them when only the lead's sources moved on.
function ownerFiles(p: Pack, job: string, running: boolean): RequestFile[] {
  // A side session has the files of the request that started it, and what the owner sent it since.
  const lead = openedBy(p, p.one('select * from tasks where id=?', job)).id
  const rows = p.rows(
    `select u.id event,u.body,said.id origin,said.body said,t.thread,t.root from tasks lead
      join tasks t on t.owner=lead.owner and t.parent is null and (t.root=lead.root and t.thread=lead.thread or t.id=?)
      join active_threads h on h.id=t.thread
      join events u on u.task=t.id and u.thread=t.thread and u.author='owner' and u.kind='upload'
      join events said on said.id=json_extract(u.body,'$.captionEvent') and said.task=t.id and said.thread=t.thread
        and said.author='owner' and said.kind='text'
      where lead.id=? and lead.parent is null and (?=1 or not expired_task(t.id))
        and not exists(select 1 from hidden_messages where event in (said.id,u.id)) order by u.rowid`,
    job,
    lead,
    Number(running),
  )
  if (!rows.length) return []
  const telegram = telegramTaskScope(p, rows[0].root)
  if (telegram && !currentTelegramOwner(p, telegram)) return []
  return rows
    .map((row): Row => ({ ...row, upload: JSON.parse(row.body) }))
    .filter(
      ({ thread, origin, said, upload }) =>
        (telegram || !upload.telegram) && currentSlackOwnerChat(p, thread, origin, JSON.parse(said)),
    )
    .map(({ event, body, upload }) => ({
      event: String(event),
      revision: wordingDigest(body),
      names: upload.files.map((file: { name: string }) => file.name),
    }))
}

const pins = (p: Pack, task: string): Pick<RequestFile, 'event' | 'revision'>[] =>
  p
    .rows(
      `select f.value pin from events e join json_each(e.body,'$.files') f
        where e.task=? and e.kind='lead_note' and e.author='system' order by e.rowid,f.key`,
      task,
    )
    .map(({ pin }) => JSON.parse(pin))

/** The owner's files this task holds now. Every handoff back to the owner's message must still stand and have passed the file on. */
export function requestFiles(p: Pack, task: string, running = false): RequestFiles {
  if (!p.rows('select 1 from tasks where id=? and parent is not null', task).length)
    return { files: ownerFiles(p, task, running), withdrawn: 0 }
  const pinned = new Set(pins(p, task).map(({ event }) => event)).size
  if (!pinned) return { files: [], withdrawn: 0 }
  const chain = handoffChain(p, task, true)
  const passed = chain?.links.map((link) => pins(p, String(link.id))) ?? []
  const files = chain
    ? ownerFiles(p, chain.lead, running).filter(({ event, revision }) =>
        passed.every((held) => held.some((pin) => pin.event === event && pin.revision === revision)),
      )
    : []
  return { files, withdrawn: pinned - files.length }
}
