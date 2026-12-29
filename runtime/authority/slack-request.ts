import { slackChannelTask, slackOwnerPairing, slackPairedOwner } from '../slack-channel.ts'
import type { SlackChannelInput } from '../slack-attachments.ts'
import type { Pack } from '../store.ts'
import { KitError, scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import { decide, storedDecision, type Decision } from './decide.ts'
import { decisionLifetime, type OwnerSaid, type ProposedAction, waitsEnd } from './reader.ts'

// What people allowed on GitHub from one Slack thread. The channel's policy lets anyone who tags the agent there ask
// for a post. Slack's user ID says whose words are whose, and each person's words are read on their own.

export type SlackPost = {
  action: 'review' | 'comment' | 'close'
  repo: string
  number: number
  url: string
  title: string
  /** The commit a review is about. */
  head?: string
}
/** A question Wolfpack added to the agent's reply. It names one exact action. */
type SlackAsk = { key: string; action: string; url: string; head?: string; question: string; to: string }

const pull = ({ repo, number }: Pick<SlackPost, 'repo' | 'number'>) => `pull request #${number} in ${repo}`
const issue = ({ repo, number }: Pick<SlackPost, 'repo' | 'number'>) => `issue #${number} in ${repo}`
type Named = Pick<SlackPost, 'repo' | 'number'>
const slackSummaries = {
  review: (target: Named) =>
    `Post a review comment on ${pull(target)}. ` +
    'Asking for a review of this pull request asks for this, unless they want the review kept in the chat, or want to see it first. ' +
    'Reading the changes and writing the review are part of this action, so they are not conditions',
  comment: (target: Named) =>
    `Post a comment on ${issue(target)}. ` +
    'Asking only to look into the issue, or to answer in the chat, is not asking for this. Working out what the comment says is part of this action, so it is not a condition',
  close: (target: Named) => `Close ${issue(target)}`,
}

export const slackAction = (post: SlackPost): ProposedAction => ({
  kind: 'slack_' + post.action,
  summary: slackSummaries[post.action](post) + waitsEnd,
  facts: {
    repository: post.repo,
    [post.action === 'review' ? 'pull_request' : 'issue']: post.number,
    ...(post.head && { head_commit: post.head }),
    title: scrub(post.title).slice(0, 160),
  },
})

// Slack escapes these, and a line that starts with > quotes someone.
const slackText = (text: unknown) =>
  String(text).replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')

const shownLength = 1500
const asksIn = (body: Row) => (Array.isArray(body.slackAsks) ? (body.slackAsks as SlackAsk[]) : [])

/** The agent's last message in the thread before this one. */
function agentBefore(p: Pack, thread: string, member: string, row: Row): Row | undefined {
  const before = p.rows(
    `select body from events e where thread=? and author=? and kind='text' and rowid<? and at>=?
      and not exists(select 1 from hidden_messages where event=e.id) order by rowid desc limit 1`,
    thread,
    member,
    row.position,
    Number(row.at) - decisionLifetime,
  )[0]
  return before && JSON.parse(before.body)
}

type SlackThread = NonNullable<ReturnType<typeof slackThread>>
/** Everyone's messages in this Slack thread. Undefined when the channel or the owner's pairing cannot be verified. */
function slackThread(p: Pack, root: string) {
  const request = slackChannelTask(p, root)
  if (!request?.policy) return
  const { scope, policy, task } = request
  const { thread, owner: member } = p.one('select thread,owner from tasks where id=?', task)
  const rows = p
    .rows(
      `select e.id,e.rowid position,e.at,e.body,r.cancelled or exists(select 1 from hidden_messages where event=e.id) withdrawn
        from events e join tasks t on t.id=e.task join roots r on r.id=t.root
        where e.thread=? and e.author='system' and e.kind='text' and json_type(e.body,'$.slackRequester')='object'
        order by e.rowid`,
      thread,
    )
    .map((row) => ({ ...row, body: JSON.parse(row.body) as Row }) as Row)
  const context = (body: Row) => (body.slackThreadContext ?? []) as NonNullable<SlackChannelInput['threadContext']>
  const users = new Set(
    rows.flatMap(({ body }) => [body.slackRequester.user, ...context(body).map(({ from }) => from)]),
  )
  const owner: string | undefined = [...users].find((user) => slackPairedOwner(p, { ...scope, user }))
  if (!owner && slackOwnerPairing(p, scope) === 'unavailable') return
  const teammates: string[] = policy.access === 'operator' ? [scope.user, rows[0].body.slackRequester.user] : []
  return {
    ...{ task, thread, member, scope, policy, rows, context, owner, requester: scope.user },
    /** Who can approve this request: the owner, the person who sent it, and the person who started the thread. */
    approvers: [...new Set([...(owner ? [owner] : []), ...teammates])],
  }
}

const answers = (person: string, ask: SlackAsk, owner?: string) => person === ask.to || person === owner

function shownBefore(p: Pack, { thread, member, owner }: SlackThread, row: Row) {
  const body = agentBefore(p, thread, member, row)
  if (!body) return {}
  const asks = asksIn(body)
  const words = asks.reduce((text, { question }) => text.replace(question, ''), String(body.text ?? '')).trim()
  const text = words.slice(-shownLength)
  const question = asks
    .filter((ask) => answers(row.body.slackRequester.user, ask, owner))
    .map((ask) => ask.question)
    .join('\n')
  return question ? { asked: { question, context: text } } : text ? { shown: text } : {}
}

/**
 * One person's messages in the thread, oldest first. The owner's are read beside a teammate's, because they can hold
 * the teammate's request back. Nobody else's are included. Messages up to `through` were already carried out, so they
 * can no longer approve anything.
 */
function saidBy(p: Pack, of: SlackThread, person: string, through: number): OwnerSaid[] {
  const { rows, context, owner, scope, policy } = of
  const mention = `<@${policy.bot}>`
  const seen = new Set<string>()
  const counts = (user: string) => user === person || user === owner
  const overruling = (user: string) =>
    user !== person && { limitsOnly: 'from the owner, who can overrule them' as const }
  return rows.flatMap((row) => {
    const { body } = row
    // Slack only delivers messages that tag the agent. The others in the thread were not written to it.
    const untagged = context(body).flatMap(({ from, text, ts }, at, all): OwnerSaid[] => {
      const bare = text.replaceAll(mention, '').trim()
      const delivered =
        text.includes(mention) &&
        rows.some((one) => one.body.slackRequester.user === from && String(one.body.text).startsWith(bare))
      const key = ts ?? from + text
      if (!counts(from) || !bare || delivered || seen.has(key)) return []
      seen.add(key)
      const before = all[at - 1]
      return [
        {
          id: `${row.id}/${key}`,
          text: slackText(bare),
          ...(before && before.from !== from && { shown: slackText(before.text.replaceAll(mention, '').trim()) }),
          limitsOnly: 'in this chat, to other people',
          ...overruling(from),
        },
      ]
    })
    const by = body.slackRequester
    if (!counts(by.user)) return untagged
    const current = by.app === scope.app && by.bot === scope.bot && by.repository === scope.repository
    const attachments = (body.slackFiles?.length ?? 0) + (body.slackForwards?.length ?? 0)
    const spent = row.withdrawn || !current || row.position <= through
    return [
      ...untagged,
      {
        id: String(row.id),
        text: slackText(body.text),
        at: Number(row.at),
        ...(spent
          ? { limitsOnly: 'already carried out or withdrawn' as const }
          : { ...shownBefore(p, of, row), ...overruling(by.user) }),
        ...(attachments && { attachments }),
      },
    ]
  })
}

/** The newest message that an earlier attempt on this item, from this thread, already used. */
function carriedOut(p: Pack, c: Principal, receipt: string) {
  return p
    .rows(
      `select coalesce(json_extract(k.result,'$.through'),
          (select max(e.rowid) from events e join tasks t on t.id=e.task where t.root=k.root and e.thread=k.session and e.author='system')) through
        from kit_receipts k where k.member=? and k.session=? and k.token=?`,
      c.member,
      c.session,
      receipt,
    )
    .reduce((latest, { through }) => Math.max(latest, Number(through ?? 0)), 0)
}

const confirmed = (p: Pack, c: Principal, receipt: string) =>
  p.rows(
    `select 1 from kit_receipts where member=? and session=? and token=?
      and (json_extract(result,'$.id') is not null or json_extract(result,'$.closed')=1)`,
    c.member,
    c.session,
    receipt,
  ).length > 0

/** Questions the thread has already seen, oldest first. */
const asked = (p: Pack, c: Principal, after: number, before = Number.MAX_SAFE_INTEGER) =>
  p
    .rows(
      `select body from events e where thread=? and author=? and kind='text' and at>? and rowid>? and rowid<? and json_type(body,'$.slackAsks')='array'
        and not exists(select 1 from hidden_messages where event=e.id) order by rowid`,
      c.session,
      c.member,
      Date.now() - decisionLifetime,
      after,
      before,
    )
    .flatMap(({ body }) => asksIn(JSON.parse(body)))

export const slackQuestion = ({ action, url, head }: SlackPost, why: string) => {
  const what = { review: 'post my review on', comment: 'comment on', close: 'close' }[action]
  return `${why} Should I ${what} ${url}${head ? ` at commit ${head.slice(0, 12)}` : ''}? Tag me in your answer.`
}

const askKey = ({ action, url, head = '' }: SlackPost) => [action, url, head].join(' ')

/** The question goes out with this turn's reply, so the thread sees exactly one, in Wolfpack's words. */
function askInThread({ p, c, post, receipt, of }: Attempt, why: string): never {
  const key = askKey(post)
  const item = post.action === 'review' ? 'pull request' : 'issue'
  if (asked(p, c, carriedOut(p, c, receipt)).some((ask) => ask.key === key && answers(of.requester, ask, of.owner)))
    throw new KitError(
      'denied',
      `Nothing was posted. ${why} The thread already has a question about this exact action, so do not ask again. Say in Slack what is still unclear.`,
      'context',
    )
  const ask: SlackAsk = {
    key,
    action: post.action,
    url: post.url,
    head: post.head,
    question: slackQuestion(post, why),
    to: of.requester,
  }
  p.run(
    `insert into kit_receipts values(?,?,?,?,?,'slack-ask',?) on conflict(member,session,root,token) do nothing`,
    c.member,
    c.session,
    c.root,
    'slack-ask/' + key,
    key,
    JSON.stringify(ask),
  )
  throw new KitError(
    'denied',
    `Nothing was posted. Wolfpack adds this question to your Slack reply: “${ask.question}” Do not ask it yourself. Give your findings on this ${item} in the reply.`,
    'context',
  )
}

/** Questions this run still has to put in its reply. */
export function slackAsks(p: Pack, root: string, thread: string): SlackAsk[] {
  return p
    .rows(
      "select result from kit_receipts where root=? and session=? and kind='slack-ask' order by rowid",
      root,
      thread,
    )
    .map(({ result }) => JSON.parse(result))
}

type Attempt = { p: Pack; c: Principal; post: SlackPost; receipt: string; of: SlackThread }
/** What a post's receipt keeps: the newest message it used up, and the message that approved it. */
export type SlackApproved = { through: number; approvedBy: string }

/**
 * Whether someone who may ask for it allowed this exact post in this thread. Anything else throws and says what to do.
 * Call `confirm` right before the write. It fails if they wrote again meanwhile. Its result goes in the receipt, so
 * the same words never pay for a second post.
 */
export async function slackPostApproval(
  p: Pack,
  c: Principal,
  post: SlackPost,
  receipt: string,
  signal: AbortSignal,
): Promise<{ confirm: () => SlackApproved }> {
  const action = slackAction(post)
  const of = slackThread(p, c.root!)
  if (!of)
    throw new KitError(
      'denied',
      'Nothing was posted. Wolfpack cannot verify the Slack owner for this channel.',
      'context',
    )
  const attempt = { p, c, post, receipt, of }
  const said = (person: string) => {
    const now = slackThread(p, c.root!)
    return now?.approvers.includes(person) ? saidBy(p, now, person, carriedOut(p, c, receipt)) : undefined
  }
  const before = JSON.stringify(of.approvers.map(said))
  const doubts: string[] = []
  for (const person of of.approvers) {
    const theirs = () => said(person)
    const scope = { root: c.root!, member: c.member!, task: of.task }
    const decision = await decide(p, { scope, said: theirs, action }, signal)
    if (decision.unread === 'changed')
      throw new KitError('conflict', 'Nothing was posted. Someone just wrote again. Call this once more.')
    if (decision.unread === 'unavailable')
      throw new KitError(
        'limited',
        'Nothing was posted. Wolfpack could not check the approval just now. Give your findings in Slack and say that in one line.',
      )
    const decides = person === of.owner || person === of.requester
    if (decision.decision === 'held' && decides)
      throw new KitError(
        'denied',
        'Nothing was posted. The owner or the person asking wants this held or kept off GitHub. Keep your findings in Slack and do not ask again.',
        'context',
      )
    const why = doubt(attempt, decision, person)
    if (!why)
      return {
        confirm() {
          const now = slackThread(p, c.root!)
          const stored = storedDecision(p, c.root!, theirs() ?? [], action)
          if (JSON.stringify(now?.approvers.map(said)) !== before || stored?.decision !== 'approved')
            throw new KitError(
              'conflict',
              'Nothing was posted. The messages in the thread changed. Read the thread and call again.',
            )
          p.run(
            "delete from kit_receipts where root=? and session=? and kind='slack-ask' and fingerprint=?",
            c.root,
            c.session,
            askKey(post),
          )
          return { through: newestTagged(p, c), approvedBy: decision.quoted! }
        },
      }
    // The owner's own condition is not a teammate's to waive.
    if (decision.decision === 'approved' && person === of.owner) askInThread(attempt, why)
    if (decision.decision !== 'not_asked') doubts.push(why)
  }
  if (confirmed(p, c, receipt))
    throw new KitError(
      'denied',
      `Wolfpack already did this from this thread: ${post.url}. Nobody has asked for it again, so nothing new was posted. Do not ask.`,
      'context',
    )
  askInThread(attempt, doubts.at(-1) ?? 'Nobody has asked me to do this yet.')
}

const newestTagged = (p: Pack, c: Principal) =>
  Number(
    p.one(
      "select max(rowid) position from events where thread=? and author='system' and json_type(body,'$.slackRequester')='object'",
      c.session,
    ).position,
  )

/** Why this reading does not settle it. Undefined means the post can go out. */
function doubt({ p, c, post, receipt, of }: Attempt, decision: Decision, person: string): string | undefined {
  if (decision.decision !== 'approved' || !decision.quoted)
    return decision.expired
      ? 'This was approved more than a day ago.'
      : 'I could not tell whether you want this done now.'
  // Their yes covers the commit the question named.
  const { position } = p.one('select rowid position from events where id=?', decision.quoted)
  const question = asked(p, c, carriedOut(p, c, receipt), position).findLast(
    (ask) => ask.url === post.url && ask.action === post.action && answers(person, ask, of.owner),
  )
  if (question && question.head !== post.head) return 'The pull request changed after I asked.'
  if (decision.waits_for.some((wait) => wait !== 'ready'))
    return `There is a condition I cannot check${decision.condition ? `: “${scrub(decision.condition).slice(0, 200)}”` : ''}.`
  // A teammate's message pays for one item when posts go out from a person's own GitHub account.
  const personal = 'mode' in (c.slackOperator?.github?.app ?? {})
  if (
    personal &&
    person !== of.owner &&
    p.rows(
      `select 1 from kit_receipts where member=? and session=? and token<>?
        and case when json_valid(result) then json_extract(result,'$.approvedBy') end=?`,
      c.member,
      c.session,
      receipt,
      decision.quoted,
    ).length
  )
    return 'That message already covered another item.'
}
