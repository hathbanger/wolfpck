import { withoutAgentBackground } from '../order-background.ts'
import { chainBriefs, readingLimitedBy } from '../lead-brief.ts'
import { otherRoutineText, sideOfJob } from '../side-origin.ts'
import type { Pack } from '../store.ts'
import { answerStands } from '../taught-lessons.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import type { Row } from '../toolkit/contracts.ts'
import { decisionLifetime, type OwnerSaid, type ShownCard } from './reader.ts'

// Finds the owner's own words behind a job, through every handoff. Code decides who said what and where. What the
// words mean is left to the reader.

// Wolfpack also files briefs in the owner's name. Those quote agents and documents, so they never give permission.
const written = `json_extract(e.body,'$.firstAssignment') is null and json_extract(e.body,'$.composed') is null`
const typed = `json_extract(e.body,'$.ownerHandoff') is null and ${written}`

// Wolfpack for Chrome adds the page the owner shared, title included, after this marker. It is always last,
// and a website's words can neither approve an action nor hold one.
const sharedPage = /^(?:The text between these markers[^\n]*\n)?--- shared from Chrome [\w-]+ ---$/m
export const ownText = (text: string) => withoutAgentBackground(text.split(sharedPage)[0]).trim()

const shownLength = 1500
const elsewhereLength = 30_000

function composedTask(p: Pack, task: string) {
  return ['library_garden_runs', 'library_runs', 'live_message_actions'].some(
    (table) =>
      p.rows("select 1 from sqlite_master where type='table' and name=?", table).length > 0 &&
      p.rows(`select 1 from ${table} where task=?`, task).length > 0,
  )
}

// What a lead told a teammate: the brief, and anything recorded beside it. Every part can hold the action back.
const besideBrief: ((p: Pack, child: string) => string[])[] = [
  (p, child) =>
    p
      .rows(
        "select json_extract(body,'$.note') note from events where task=? and kind='lead_note' order by rowid",
        child,
      )
      .map(({ note }) => String(note ?? '')),
]
const passedOn = (p: Pack, link: Row) =>
  [String(link.input), ...besideBrief.flatMap((read) => read(p, String(link.id)))].filter(Boolean).join('\n\n')

function handoffAbove(p: Pack, task: Row) {
  // A lead resumes in a new task after a teammate replies. It is still the same request.
  const resumed = p.rows(
    `select lead.* from consultations c join tasks child on child.id=c.child join tasks lead on lead.id=child.parent
      where c.continuation=? and lead.id!=c.continuation and lead.owner=? and lead.root=?`,
    task.id,
    task.owner,
    task.root,
  )[0]
  if (resumed) return { above: resumed }
  // A side session works on the request of the job that started it. Its goal is the agent's own text.
  const side = sideOfJob(p, task)
  if (side)
    return {
      above: p.rows('select * from tasks where id=?', side.origin)[0],
      step: {
        id: String(side.id),
        text: [side.goal, side.brief].filter(Boolean).join('\n\n'),
        position: Number(side.forked_at),
      },
      side,
    }
  if (!task.parent) return
  const link = p.rows(
    `select child.id,child.input,coalesce((select min(x.rowid) from events x where x.task=child.id),e.rowid) position from work_handoffs w join tasks child on child.id=w.child and child.input=w.question
      join tasks lead on lead.id=child.parent and lead.root=child.root
      join events e on e.id=w.request and e.task=lead.id
      where child.id=? and not exists(select 1 from hidden_messages where event=e.id)
        and not exists(select 1 from kit_disabled where tool='team.consult')
        and not exists(select 1 from kit_denials where member in (lead.owner,child.owner) and resource='team.consult')
        and not exists(select 1 from public_issue_handoffs h where h.child=child.id)
        and not exists(select 1 from model_evaluation_workers where task=child.id)`,
    task.id,
  )[0]
  const above = link && p.rows('select * from tasks where id=?', task.parent)[0]
  return { above, step: link && { id: String(link.id), text: passedOn(p, link), position: Number(link.position) } }
}

/** The teammate who passed this step on. */
export const leadOf = (p: Pack, task: string) =>
  String(
    p.rows(
      'select a.name from tasks t join tasks lead on lead.id=t.parent join agents a on a.id=lead.owner where t.id=?',
      task,
    )[0]?.name ?? 'The lead',
  )

type Asked = {
  /** The owner wrote the message that opened this job. Otherwise only their answers on its cards give permission. */
  opened: boolean
  /** They answered a card on it. */
  answered: boolean
  lead: Row
  /** A teammate passed this work on for reading only. What their words hold back is left to the reader. */
  readOnly: boolean
  /** The teammate who set that limit. */
  limitedBy?: string
  said: OwnerSaid[]
  /** Answers a lesson gave and still stands behind. Each counts only for the action on its own card, so nothing that reads `said` sees them. */
  taught: OwnerSaid[]
}

/**
 * Rebuilt from stored events on every use, so cancelling, hiding or steering the original request also ends what each
 * delegate may do. `about` is the item number. Words about it in the owner's other chats are always included.
 */
export function ownerRequest(
  p: Pack,
  task: Row,
  { about, handedOver = false }: { about?: number; handedOver?: boolean } = {},
): Asked | undefined {
  const steps: { id: string; text: string; position: number }[] = []
  const sides: string[] = []
  const chain = [String(task.id)]
  // Callers may hold only part of the task.
  const job = p.one('select * from tasks where id=?', task.id)
  let current = job
  for (let hops = 0; hops < 12; hops++) {
    const link = handoffAbove(p, current)
    if (!link) break
    if (!link.above) return
    if (link.step) steps.push(link.step)
    if (link.side) sides.push(String(link.side.thread))
    current = link.above
    chain.push(String(current.id))
  }
  if (telegramTaskScope(p, current.root)) return
  const composed = composedTask(p, current.id)
  const opening =
    !composed &&
    p.rows(
      `select e.id,e.rowid position,e.at,e.body from tasks t join roots r on r.id=t.root and r.cancelled=0
      join active_agents a on a.id=t.owner
      join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
      join events e on e.task=t.id and e.thread=h.id and e.author='owner' and e.kind='text'
      where t.id=? and t.parent is null and t.state!='cancelled' and json_extract(e.body,'$.text')=t.input
        and r.read_only_scope is null and not context_expired(t.id)
        and not exists(select 1 from groups where id=h.id)
        and (json_extract(e.body,'$.slackOwnerDM')=1 or not exists(select 1 from slack_conversations where thread=h.id))
        and not exists(select 1 from hidden_messages where event=e.id)
        and ${handedOver ? written : typed}
      order by e.rowid limit 1`,
      current.id,
    )[0]
  const begun = opening ? Number(opening.position) : openedByWolfpack(p, current, composed)
  if (begun === undefined) return
  const addedOrTaught = p.rows(
    `select e.id,e.rowid position,e.at,e.body,e.thread,null card,null version,null scope from conversation_instructions i join events e on e.id=i.event
        where i.task=? and ? and e.author='owner' and not exists(select 1 from hidden_messages where event=e.id)
      union all select e.id,e.rowid,e.at,e.body,e.thread,c.id,c.version,c.scope
        from events e join cards c on c.id=json_extract(e.body,'$.request') and c.task=e.task
        where e.task in (select value from json_each(?)) and e.author='owner' and e.kind='text'
          and not exists(select 1 from hidden_messages where event=e.id)
      union all select e.id,e.rowid,e.at,e.body,e.thread,null,null,null from events e
        where ? and e.thread in (select value from json_each(?)) and e.author='owner' and e.kind='text'
          and json_extract(e.body,'$.request') is null and ${typed}
          and not exists(select 1 from hidden_messages where event=e.id)
      order by position`,
    current.id,
    opening ? 1 : 0,
    JSON.stringify(chain),
    opening ? 1 : 0,
    JSON.stringify(sides),
  )

  const byLesson = (row: Row) => typeof JSON.parse(row.body).lesson === 'string'
  const added = addedOrTaught.filter((row) => !byLesson(row))
  const own = new Set([...(opening ? [opening.id] : []), ...added.map((row) => row.id)])
  // Hiding a message takes its permission away. It does not take back a hold, so these include hidden ones.
  const later = p
    .rows(
      `select e.id,e.rowid position,e.at,e.body,e.thread,c.id card,c.version,c.scope from events e join threads h on h.id=e.thread and h.peer is null
      left join cards c on c.id=json_extract(e.body,'$.request')
      where e.rowid>? and e.author='owner' and e.kind='text' and ${typed} and not ${otherRoutineText(p, job.root)}
        and (e.thread=? or ((json_extract(e.body,'$.slackOwnerDM')=1 or not exists(select 1 from slack_conversations where thread=h.id))
          and not exists(select 1 from groups where id=h.id) and not exists(select 1 from telegram_owner_chats where thread=h.id)))
      order by e.rowid`,
      begun,
      current.thread,
    )
    .filter((row) => !own.has(row.id) && !byLesson(row))
  const elsewhere = later.filter((row) => row.thread !== current.thread)
  const names = new RegExp(`(?<!\\d)${about ?? ''}(?!\\d)`)
  let room = elsewhereLength
  const kept = new Set(
    elsewhere
      .toReversed()
      .filter(({ body }) => {
        const { text } = JSON.parse(body)
        room -= String(text).length
        return room >= 0 || (about !== undefined && names.test(String(text)))
      })
      .map((row) => row.id),
  )
  const message = (row: Row, limitsOnly?: OwnerSaid['limitsOnly']) => {
    const body = JSON.parse(row.body)
    const shown = limitsOnly || row.card ? undefined : shownBefore(p, row, body)
    return {
      position: Number(row.position),
      one: {
        id: String(row.id),
        text: ownText(String(body.text)),
        at: Number(row.at),
        ...(row.card && { asked: shownCard(row) }),
        ...(shown && { shown }),
        ...(typeof body.appContext?.url === 'string' && { selected: body.appContext.url }),
        ...(Array.isArray(body.slackFiles) && body.slackFiles.length && { attachments: body.slackFiles.length }),
        ...(limitsOnly && { limitsOnly }),
      } satisfies OwnerSaid,
    }
  }
  const said = [
    ...(opening
      ? [message({ ...opening, thread: current.thread })]
      : [
          {
            position: begun,
            one: {
              id: String(current.id),
              text: ownText(String(current.input)),
              limitsOnly: 'the job Wolfpack opened',
            } satisfies OwnerSaid,
          },
        ]),
    ...added.map((row) => message(row)),
    ...later
      .filter((row) => row.thread === current.thread || kept.has(row.id))
      .map((row) => message(row, row.thread === current.thread ? 'later in this chat' : 'in another chat')),
    ...steps.map(({ id, text, position }) => ({
      // A brief comes after the message it passes on, and before anything the owner wrote later.
      position: position + 0.5,
      one: { id, text, limitsOnly: 'a teammate passing the work on' } satisfies OwnerSaid,
    })),
  ]
    .sort((a, b) => a.position - b.position)
    .map(({ one }) => one)
  const limitedBy = readingLimitedBy(chainBriefs(p, String(task.id)))
  return {
    opened: !!opening,
    answered: added.some((row) => row.card),
    lead: current,
    readOnly: !!limitedBy,
    limitedBy,
    said,
    taught: addedOrTaught.filter((row) => byLesson(row) && answerStands(p, row.card)).map((row) => message(row).one),
  }
}

// A job the owner did not open themselves. Its opening approves nothing, but their own answer on its card does. The
// limits on where a request may come from are the same. Returns where the job starts in the order of events.
function openedByWolfpack(p: Pack, task: Row, composed: boolean) {
  const [begun] = p.rows(
    `select e.rowid position,e.author,exists(select 1 from hidden_messages where event=e.id) hidden,json_extract(e.body,'$.text')=? and ${typed} own
      from events e where e.task=? and e.kind='text' and e.author in ('owner','system') order by e.rowid limit 1`,
    task.input,
    task.id,
  )
  // Their own opening counts as their own request, or not at all.
  if (begun?.hidden || (begun?.author === 'owner' && begun.own && !composed)) return
  const open = p.rows(
    `select coalesce((select min(rowid) from events where task=t.id),(select max(rowid) from events),0) position from tasks t join roots r on r.id=t.root and r.cancelled=0 and r.read_only_scope is null
        join active_agents a on a.id=t.owner
        join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
        where t.id=? and t.parent is null and t.state!='cancelled' and not context_expired(t.id)
          and not exists(select 1 from groups where id=h.id)
          and not exists(select 1 from slack_conversations where thread=h.id)
          and not exists(select 1 from public_issue_handoffs where child=t.id)`,
    task.id,
  )[0]
  return open && Number(begun?.position ?? open.position)
}

export function shownCard(row: Row): ShownCard {
  const { question, context, nextStep, answers, answerLabels } = JSON.parse(row.scope)
  return {
    card: String(row.card),
    version: Number(row.version),
    question: String(question ?? ''),
    ...(context && { context: String(context) }),
    ...(nextStep && { nextStep: String(nextStep) }),
    ...(Array.isArray(answers) && {
      options: answers.map((answer, at) => (answerLabels?.[at] ? `${answerLabels[at]}: ${answer}` : String(answer))),
    }),
  }
}

/** Whether a job may ask at all. A routine repeats by itself, so it needs an answer on one of its cards first. */
export const mayAskToMerge = (request: Asked | undefined, routine: boolean) =>
  !!request && (!routine || request.answered)

/** What the owner was replying to: the message they quoted, or the last one the agent had sent. */
function shownBefore(p: Pack, row: Row, body: Row) {
  const quote = typeof body.quote === 'string' ? body.quote : body.quote?.text
  if (typeof quote === 'string' && quote.trim()) return quote.slice(-shownLength)
  const text = p.rows(
    `select json_extract(e.body,'$.text') text from events e where e.thread=? and e.rowid<? and e.at>=? and e.kind='text'
      and e.author not in ('owner','system') and not exists(select 1 from hidden_messages where event=e.id)
      order by e.rowid desc limit 1`,
    row.thread,
    row.position,
    Number(row.at) - decisionLifetime,
  )[0]?.text
  return typeof text === 'string' && text.trim() ? text.slice(-shownLength) : undefined
}
