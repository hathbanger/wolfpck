import { shownState } from './answerable.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { commandCenterPack } from './command-center-id.ts'
import { rootId, type DeckItem } from './deck.ts'
import {
  asksToMerge,
  mergedPullRequests,
  mergeTimes,
  namedPullRequests,
  pullRequestsAsked,
  type Merged,
} from './pull-request-mentions.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

const day = 86_400_000
const trackedFor = 7 * day

// The howl_ tables keep the name of the page that first wrote them, because installed Packs already hold their rows.
const schema = `
  create table if not exists howl_actions(
    id text primary key, kind text not null, label text not null, title text not null,
    pack text not null, thread text not null, task text not null, created integer not null,
    state text not null default 'working', result text not null default '', settled integer, finished integer,
    source text not null default '', notified text not null default '', dismissed integer not null default 0
  );
`
const ready = new WeakSet<Pack>()
function prepare(ledger: Pack) {
  if (ready.has(ledger)) return
  ledger.db.exec(schema)
  ready.add(ledger)
}

export type OwnerItem = DeckItem & { pack: string; packName: string }
export type OwnerNotice = { event: string; title: string; body: string }

const clip = (value: string, limit: number) =>
  value.length > limit ? value.slice(0, limit - 1).trimEnd() + '…' : value
const line = (value: unknown, limit = 260) =>
  clip(
    scrub(String(value ?? ''))
      .replace(/\s+/gu, ' ')
      .trim(),
    limit,
  )

/** Work whose every linked pull request already landed or closed is history, not something to act on. */
const stillOpen = (item: OwnerItem) =>
  !item.refs.length || item.refs.some((ref) => !/^(merged|closed)$/iu.test(ref.state))

const alreadyMerged = (item: OwnerItem, merged: Merged) => {
  const asked = pullRequestsAsked(item.question!.text, item.question!.context)
  return asksToMerge(item.question!.text) && asked.length > 0 && asked.every((ref) => merged.has(ref))
}

/** Only repeated views of the same card share a decision. A PR number cannot identify a question. */
export function groupQuestions(items: OwnerItem[], merged: Merged = new Set()) {
  const cards = new Map<string, OwnerItem>()
  for (const item of items) {
    if ((item.kind !== 'question' && item.kind !== 'decide') || !item.question || !stillOpen(item)) continue
    const key = item.pack + '/' + item.question.card
    const previous = cards.get(key)
    if (!previous || previous.question!.version < item.question.version) cards.set(key, item)
  }
  return [...cards.values()].sort((a, b) => b.at - a.at).map((item) => ({ item, settled: alreadyMerged(item, merged) }))
}

/** Plain wording an earlier version saved for a question. Nothing writes these rows now. */
export function savedQuestionWords(ledger: Pack, card: string, version: number) {
  if (!ledger.rows("select 1 from sqlite_master where type='table' and name='howl_editions'").length) return
  const row = ledger.rows('select body from howl_editions order by at desc,rowid desc limit 1')[0]
  const words: Record<string, { headline: string; story: string } | undefined> = row ? JSON.parse(row.body).words : {}
  return words[`question:${card}:${version}`]
}

const busy = ['queued', 'claimed', 'running', 'waiting_for_teammate', 'review_pending']

/** The agent's own latest words. A permission notice is posted under the agent's name, but it is not their answer. */
function lastReply(p: Pack, task: string, since: number) {
  return p.rows(
    `select e.id,e.at,json_extract(e.body,'$.text') text from events e join tasks t on t.id=e.task
    where e.task=? and e.author=t.owner and e.kind='text' and e.at>=?
    and json_extract(e.body,'$.permissionCase') is null
    and not exists(select 1 from hidden_messages m where m.event=e.id) order by e.rowid desc limit 1`,
    task,
    since,
  )[0]
}

type ActionState = 'working' | 'waiting' | 'done' | 'reported' | 'stuck' | 'needs'
type Outcome = { state: ActionState; result: string }

const verdict = /^\W*(done|not done|needs you|waiting(?=\W*:))\b[\s:.*,–-]*/iu
const verdicts: Record<string, ActionState> = {
  done: 'done',
  'not done': 'stuck',
  'needs you': 'needs',
  waiting: 'waiting',
}
function verdictOf(words: string): ActionState | undefined {
  const said = verdict.exec(words)?.[1].toLowerCase()
  if (said) return verdicts[said]
  return /\?\W*$/u.test(words) ? 'needs' : undefined
}
/** Drops the machine-readable opening and a link the length limit cut in half. */
function plainResult(words: string) {
  const text = words.replace(verdict, '').replace(/\[([^\]]*)\]\([^)\s]*…$/u, '$1…')
  return text.replace(/^\W*\p{Ll}/u, (start) => start.toUpperCase())
}

function jobOutcome(p: Pack | undefined, row: Record<string, any>): Outcome {
  const task = p?.rows(`select ${shownState()} state from tasks t where t.id=?`, row.task)[0]
  if (!p || !task) return { state: 'stuck', result: 'This job is no longer available.' }
  if (busy.includes(task.state)) return { state: 'working', result: '' }
  const words = line(lastReply(p, row.task, row.created)?.text, 1200)
  if (task.state === 'completed')
    return { state: verdictOf(words) ?? 'reported', result: plainResult(words) || 'The job finished.' }
  // A job that stopped itself is never done, whatever it said.
  return {
    state: verdictOf(words) === 'needs' ? 'needs' : 'stuck',
    result: plainResult(words) || 'It stopped before finishing.',
  }
}

/** An answer that only asked for a merge is finished once those pull requests have merged. */
export function mergedSince(outcome: Outcome, merged: Merged): Outcome {
  const [ask, ...rest] = outcome.result.split(/(?<=[.!?])\s+/u)
  const asked = namedPullRequests(ask)
  if (outcome.state !== 'needs' || !asksToMerge(ask) || !asked.length || !asked.every((ref) => merged.has(ref)))
    return outcome
  return { state: 'done', result: [mergedList(asked) + ', so nothing is waiting on you.', ...rest].join(' ') }
}
function mergedList(refs: string[]) {
  const names = refs.map((ref) => '#' + ref.split('#')[1])
  const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]
  return `${list} ${names.length > 1 ? 'have' : 'has'} merged`
}

/** What it was waiting for may have merged after the reply. Say so, since the reply can no longer know. */
function sinceThen(p: Pack | undefined, row: Record<string, any>, next: Outcome, times: Map<string, number>) {
  if (!p || (next.state !== 'stuck' && next.state !== 'waiting')) return next
  const said = Number(lastReply(p, row.task, row.created)?.at ?? 0)
  const later = namedPullRequests(next.result).filter((ref) => said && (times.get(ref) ?? 0) > said)
  return later.length ? { ...next, result: `${mergedList(later)} since this reply. ${next.result}` } : next
}

const outcomeTitle: Record<Exclude<ActionState, 'working'>, string> = {
  done: 'Done: ',
  reported: 'Finished: ',
  needs: 'Needs you: ',
  waiting: 'Waiting: ',
  stuck: 'Couldn’t finish: ',
}

/** Follows every pressed button to its real result. Returns one notice per newly finished action. */
export function settleOwnerActions(ledger: Pack, packs: Iterable<Pack>, now = Date.now()): OwnerNotice[] {
  prepare(ledger)
  const byId = new Map([...packs].map((p) => [p.id, p]))
  const merged = mergedPullRequests([...byId.values()])
  const times = mergeTimes([...byId.values()])
  // Old requests to Chief stay out: Chief hands work on, so the end of that one task is not the result.
  return ledger
    .rows(
      `select * from howl_actions where state in ('working','waiting','stuck','needs') and dismissed=0 and created>?
      and pack!=?`,
      now - trackedFor,
      commandCenterPack,
    )
    .flatMap((row) => {
      const p = byId.get(row.pack)
      const next = sinceThen(p, row, mergedSince(jobOutcome(p, row), merged), times)
      if (next.state === 'working') {
        ledger.run("update howl_actions set state='working',result='',finished=null,settled=null where id=?", row.id)
        return []
      }
      if (next.state === row.state && next.result === row.result) return []
      ledger.run(
        'update howl_actions set state=?,result=?,finished=?,notified=? where id=?',
        next.state,
        next.result,
        now,
        next.state,
        row.id,
      )
      if (row.notified === next.state) return []
      return [{ event: randomUUID(), title: outcomeTitle[next.state] + row.title, body: next.result }]
    })
}

const shortLinks = (text: string) =>
  text
    .replace(/https?:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/(?:pull|issues)\/(\d+)\S*/giu, '$1 #$2')
    .replace(/https?:\/\/\S+/giu, '')
/** An order an agent was sent gets a plain name. Written headlines stay as they are. */
export const cardTitle = (title: string) =>
  /^(?:assignment from\b|\/goal\b)|https?:\/\//iu.test(title) ? jobTitle(line(shortLinks(title), 400)) : title

export function jobTitle(title: string) {
  title = title
    .replace(/^assignment from [^.\n]{1,120}\.\s*/iu, '')
    .replace(/(?:,?\s*\b(?:from|at|on))?,?\s*\b(?:commit|head|revision)\s+(?=[a-f\d]*\d)[a-f\d]{7,40}\b/giu, '')
    .replace(/\s+from\s+(?=[a-f\d]*\d)[a-f\d]{12,40}\b/giu, '')
    .replace(/^(?:owner:\s*|please\s+)+/iu, '')
    .replace(
      /\s*\b(?:(?:at|on)\s+)?(?:(?:the\s+)?exact\s+)?(?:commit|head|revision)?\s*\b(?=[a-f\d]*\d)[a-f\d]{12,40}\b/giu,
      '',
    )
    .replace(/^\p{Ll}/u, (start) => start.toUpperCase())
  const routine = /^(?:\/goal\s+)?(babysit|review|check)\b[^#]{0,60}?([\w.-]+) #(\d+)/iu.exec(title)
  if (routine)
    return `${{ babysit: 'Looking after', review: 'Reviewing', check: 'Checking' }[routine[1].toLowerCase()]} ${routine[2]} #${routine[3]}`
  return clip(title.replace(/^\/goal\s+/iu, '').split(/(?<=[.!?])\s/u)[0], 90) || 'Open work'
}

const doing: Record<string, string> = {
  running: 'is working on it',
  claimed: 'is starting',
  queued: 'will start soon',
  waiting_for_teammate: 'is waiting for a teammate',
  review_pending: 'is getting it reviewed',
  waiting_for_input: 'has a question for you',
  completed: 'finished their part',
}

/** What the agent is doing now, the last thing they said, and when anything last happened, tool calls included. */
function progress(p: Pack, row: Record<string, any>) {
  const task = p.rows(
    `select ${shownState()} state,max(coalesce((select max(at) from events where task=t.id),0),
      coalesce((select max(k.at) from segments s join kit_activity k on k.run=s.id where s.task=t.id),0),
      coalesce(t.started,0)) at
    from tasks t where t.id=?`,
    row.task,
  )[0]
  return (
    task && {
      does: doing[task.state] ?? 'stopped before finishing',
      said: task.state === 'completed' ? '' : line(lastReply(p, row.task, row.created)?.text, 220),
      at: Number(task.at),
    }
  )
}

export function trackOwnerAction(
  ledger: Pack,
  row: {
    key: string
    kind: string
    label: string
    title: string
    pack: string
    thread: string
    task: string
    source: string
  },
  now = Date.now(),
) {
  prepare(ledger)
  ledger.run(
    'insert or ignore into howl_actions(id,kind,label,title,pack,thread,task,created,source) values(?,?,?,?,?,?,?,?,?)',
    row.key,
    row.kind,
    row.label,
    line(row.title, 140),
    row.pack,
    row.thread,
    row.task,
    now,
    row.source,
  )
}

/** What the owner started from one Pack’s own page, newest first. Asking again replaces the earlier attempt. */
export function packActions(ledger: Pack, p: Pack, kind: string, now = Date.now()) {
  prepare(ledger)
  const shown: { row: Record<string, any>; ids: string[] }[] = []
  for (const row of ledger.rows(
    `select * from howl_actions where pack=? and kind=? and dismissed=0 and created>?
    order by coalesce(finished,created) desc,rowid desc limit 40`,
    p.id,
    kind,
    now - trackedFor,
  )) {
    // A rewritten headline is still the same problem, so its earlier attempts belong with the newest one.
    const seen = shown.find(
      (other) =>
        (other.row.state === 'working') === (row.state === 'working') &&
        (other.row.title === row.title ||
          (!!row.source && other.row.source === row.source) ||
          other.row.task === row.task),
    )
    if (seen) seen.ids.push(row.id)
    else shown.push({ row, ids: [row.id] })
  }
  return shown.map(({ row, ids }) => {
    const reply = lastReply(p, row.task, row.created)?.id
    const asked =
      !reply &&
      p.rows(
        "select id from events where task=? and author='owner' and kind='text' order by rowid limit 1",
        row.task,
      )[0]?.id
    return {
      id: row.id as string,
      ids,
      title: cardTitle(row.title),
      state: row.state as ActionState,
      result: plainResult(row.result),
      thread: row.thread as string,
      event: (reply || asked || undefined) as string | undefined,
      source: row.source as string,
      progress: row.state === 'working' ? progress(p, row) : undefined,
    }
  })
}

// Manual reports use the request UUID. recoverWorkshop stores auto:<slip digest>:<step>:<prior creation time>.
const fixId = z.union([z.uuid(), z.string().regex(/^auto:[0-9a-f]{20}:\d{1,16}:\d{1,16}$/)])

const ownerAction = z.discriminatedUnion('do', [
  z.object({
    do: z.literal('answer'),
    pack: z.uuid(),
    root: rootId,
    card: z.uuid(),
    version: z.number().int(),
    answer: z.string().trim().min(1).max(2000),
  }),
  z.object({ do: z.literal('dismiss'), ids: z.array(fixId).min(1).max(200) }),
])

/** Answers one question, or clears finished rows from the page. A repeated key does nothing. */
export async function ownerAct(
  ledger: Pack,
  input: unknown,
  key: string,
  items: OwnerItem[],
  run: (action: string, args: Record<string, unknown>) => Promise<unknown>,
  now = Date.now(),
) {
  prepare(ledger)
  const act = ownerAction.parse(input)
  if (act.do === 'dismiss') {
    ledger.run(
      "update howl_actions set dismissed=1 where state!='working' and id in (select value from json_each(?))",
      JSON.stringify(act.ids),
    )
    return true
  }
  if (ledger.rows('select 1 from howl_actions where id=?', key).length) return true
  const item = groupQuestions(items).find(
    ({ item }) => item.pack === act.pack && item.root === act.root && item.question!.card === act.card,
  )?.item
  if (!item?.question || item.question.version !== act.version)
    throw Error('This question changed. Read it again before answering.')
  await run('answerInput', {
    pack: act.pack,
    id: act.card,
    version: act.version,
    answer: act.answer,
    connectedOwner: true,
  })
  trackOwnerAction(
    ledger,
    {
      key,
      kind: 'answer',
      label: 'You said: ' + line(act.answer, 120),
      title: item.question.text,
      pack: act.pack,
      thread: item.thread,
      task: item.task,
      source: '',
    },
    now,
  )
  return true
}
