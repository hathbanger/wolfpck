import type { OwnerWords } from './authority/sharing.ts'
import { withoutAgentBackground } from './order-background.ts'
import { otherRoutineText } from './side-origin.ts'
import type { Pack } from './store.ts'
import { type Row, scrub } from './toolkit/contracts.ts'

/** The owner's messages behind a job. `ours` marks the ones about this job, which may travel with a handoff. */
export type JobWords = OwnerWords & { ours: boolean; source?: string }
type Origin = { id: string; text: string; ours: boolean }

const laterMessages = 30
// A message this short usually answers what was on screen, so it is read with that.
const shortReply = 80
const longestShown = 2000
const longestCarried = 12_000

function shownBefore(p: Pack, thread: string, position: number) {
  return p.rows(
    `select e.task,json_extract(e.body,'$.text') text from events e where e.thread=? and e.rowid<? and e.kind='text'
      and e.author not in ('owner','system') and not exists(select 1 from hidden_messages where event=e.id)
      and (e.task is null or not context_expired(e.task)) order by e.rowid desc limit 1`,
    thread,
    position,
  )[0]
}

/**
 * Everything the owner said on this job, oldest first, then what they wrote later in the same chat. A later message may
 * take a handoff back, so it is read even when it belongs to another job. An answer a lesson gave is not their word. Origins are owner messages stored elsewhere.
 */
export function jobWords(p: Pack, root: string, origins: Origin[] = [], thread?: string): JobWords[] {
  const rows = p.rows(
    `select e.rowid position,e.id,e.task,e.thread,e.body from events e join tasks t on t.id=e.task
      where t.root=? and t.parent is null and e.author='owner' and e.kind='text'
        and json_extract(e.body,'$.workingRequest') is null and json_extract(e.body,'$.lesson') is null
        and not exists(select 1 from hidden_messages where event=e.id) order by e.rowid`,
    root,
  )
  const chat = rows[0]?.thread ?? thread
  const start =
    rows[0]?.position ??
    p.rows('select min(rowid) n from events where task in (select id from tasks where root=?)', root)[0]?.n
  const seen = new Set(rows.map((row) => row.id))
  const later = p
    .rows(
      `select e.rowid position,e.id,e.task,e.thread,e.body from events e where e.thread=? and e.rowid>? and e.author='owner'
        and e.kind='text' and json_extract(e.body,'$.workingRequest') is null and json_extract(e.body,'$.lesson') is null and not ${otherRoutineText(p, root)}
        and not exists(select 1 from hidden_messages where event=e.id) order by e.rowid desc limit ?`,
      chat ?? '',
      start ?? 0,
      laterMessages,
    )
    .filter((row) => !seen.has(row.id))
  const word = (row: Row): JobWords | undefined => {
    const body = JSON.parse(row.body)
    const text = withoutAgentBackground(String(body.text ?? '')).trim()
    if (!text) return
    const card = body.request && p.rows("select task,scope from cards where id=? and kind='input'", body.request)[0]
    const asked = card && JSON.parse(card.scope)
    const shown = !asked && text.length <= shortReply ? shownBefore(p, row.thread, row.position) : undefined
    return {
      id: String(row.id),
      text,
      ours: seen.has(row.id),
      ...(asked && {
        asked: [asked.question, asked.context, asked.answers?.length && 'Choices: ' + asked.answers.join(' / ')]
          .filter(Boolean)
          .join('\n')
          .slice(0, longestShown),
        source: String(card.task),
      }),
      ...(shown?.text && {
        shown: String(shown.text).slice(-longestShown),
      }),
    }
  }
  return [
    ...origins.map(({ id, text, ours }) => ({ id, text: withoutAgentBackground(text).trim(), ours })),
    ...[...rows, ...later]
      .sort((a, b) => a.position - b.position)
      .map(word)
      .filter((one) => one !== undefined),
  ]
}

export type CarriedWords = { text: string; asked?: string }

/**
 * What one teammate receives. What the owner was reading stays behind: it is an earlier reply to the owner alone, and
 * only helps judge what they meant. A question card on this job goes along if the teammate may see what it was written from.
 */
export function carriedWords(words: readonly JobWords[], mayShare: (task: string) => boolean): CarriedWords[] {
  let room = longestCarried
  return words
    .filter(({ ours }) => ours)
    .map(({ text, asked, source }) => ({
      text: scrub(text),
      ...(asked && source && mayShare(source) && { asked: scrub(asked) }),
    }))
    .toReversed()
    .filter((one) => (room -= JSON.stringify(one).length) > 0)
    .toReversed()
}
