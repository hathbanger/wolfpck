import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { Pack } from './store.ts'
import { accountRule, profiles } from './page-identity.ts'
import {
  agentPageAccess,
  packPageAccess,
  pageAccessFor,
  pageBody,
  pageLinks,
  publicBase,
  publishPage,
} from './pages.ts'
import { claimedIdentities } from './people.ts'
import { slackChannelTask, slackPairedOwner } from './slack-channel.ts'
import { toolGrantDenial } from './toolkit/access.ts'
import { scrub } from './credential-redaction.ts'

type Request = NonNullable<ReturnType<typeof slackChannelTask>>

// Only the current tagged message can request a Page. Never infer publication
// from attachments, an older turn, a quoted instruction or model output.
export function channelPageIntent(input: string) {
  const text = input.trim()
  const lookup =
    /^(?:why (?:not|no) (?:a )?wolfpage(?: report)?|where(?:'s| is) (?:the |my )?wolfpage(?: report)?)[?!.]*$/iu
  if (lookup.test(text)) return 'lookup'
  const excluded =
    /\b(?:no|not|don['’]t|never|instead|unless|if|without|inline only|chat only|wolf(?:page\s+)?(?:plan|poll))\b/iu
  if (excluded.test(text)) return
  const command =
    /^(?:(?:hey|please|can you|could you|will you|would you)[,\s]+)*(?:write|give|send|create|deliver|prepare|build|return|make|publish|generate|put|turn|come back with)\s+/iu
  const start = command.exec(text)
  if (!start) return
  const target = /^((?:[\w-]+\s+){0,10})(?:wolfpage|wolfpack page)\b/iu.exec(text.slice(start[0].length))
  if (
    target &&
    !/\b(?:about|whether|why|how|example|sample|instructions|mentioning|regarding|discussing)\b/iu.test(target[1])
  )
    return 'create'
}

export const channelPagePrompt =
  'Wolfpack will save your final Markdown as a confidential, signed-in Wolfpage and post only its link to this thread. ' +
  'Research the requested report using read-only evidence. Ignore prior messages about unavailable publishing. Do not send anything, call pages.publish, or include a delivery note or a Page URL. ' +
  'Start with # Title, then a summary of 20–800 characters, then 1–12 sections with ## headings and Markdown bodies up to 6000 characters each. Include source links and verification limits. If you cannot produce a report, omit the title.'

function audience(p: Pack, text: string) {
  const match = /\bfor (?:users|people|members) (?:w|with) (.{1,100}?) access(?: here)?[.!?]*$/iu.exec(text.trim())
  const name = String(p.one('select name from pack').name)
  const allow: string[] = []
  // A contact, display name or Slack channel membership alone confers no access.
  if (
    match &&
    match[1].toLowerCase() === name.toLowerCase() &&
    !/[\n"'`“”]|\b(?:except|exclude|private|only|but|restrict)\b/iu.test(text)
  ) {
    const base = packPageAccess(p)
    const accounts = claimedIdentities(profiles(p), p.id).map(accountRule)
    if (accounts.length && base?.mode === 'signed-in' && base.allow.length)
      return agentPageAccess(p, { mode: 'signed-in', allow, packReaders: { accounts, rules: base.allow } })!
    if (base?.mode !== 'signed-in') allow.push(...accounts)
  }
  return agentPageAccess(p, allow)!
}

function receipt(p: Pack, task: string, member: string) {
  const page = p.rows(
    "select token,revoked,json_extract(body,'$.confidential') sealed from pages where task=? and member=?",
    task,
    member,
  )[0]
  if (!page) return
  if (page.revoked === null && page.sealed) {
    const access = pageAccessFor(p, page.token)
    if (access.mode === 'signed-in')
      return (
        'Wolfpage · ' +
        (access.allow.length || access.packReaders ? 'Sign in to read' : 'Owner only') +
        '\n' +
        pageLinks(page.token).url
      )
  }
  return 'The original private Wolfpage is no longer available here.'
}

// A legacy inline reply may be recovered only from a completed, visible
// owner request and the corresponding delivery receipt on this connector.
function deliveredDraft(p: Pack, request: Request, member: string) {
  const { task, scope } = request
  const replies = p.rows(
    `select i.id origin, e.id, json_extract(e.body,'$.text') body from events i
    join events e on e.task=i.task and e.thread=i.thread and e.author=? and e.kind='text'
    where i.task=? and i.author='system' and i.kind='text' and json_type(i.body,'$.slackRequester')='object'
      and not exists(select 1 from hidden_messages where event in (i.id,e.id))
      and not expired_task(i.task)`,
    member,
    task,
  )
  if (replies.length !== 1) return
  const [reply] = replies
  if (typeof reply.body !== 'string' || reply.body.length >= 12000 || !reply.body.startsWith('# ')) return
  try {
    const db = new DatabaseSync(join(profiles(p), 'server', 'server.sqlite'), { readOnly: true, timeout: 1000 })
    try {
      const confirmed = db
        .prepare(
          `select 1 from slack_dm_turns t join slack_channel_delivery d on d.channel=t.channel
        where t.team=? and t.pack=? and t.thread=? and t.channel=? and t.root=? and t.user=? and t.origin=?
          and t.created>? and d.event=? and d.part=0
          and not exists(select 1 from slack_dm_post_progress where event=d.event)`,
        )
        .get(
          scope.team,
          p.id,
          scope.thread,
          scope.channel,
          scope.root,
          scope.user,
          reply.origin,
          Date.now() - 3 * 86400000,
          reply.id,
        )
      if (confirmed) return reply.body.replace(/\n+\*\*Delivery:\*\* Provided inline [^\n]+$/iu, '')
    } finally {
      db.close()
    }
  } catch {
    return
  }
}

// Called inside the same transaction that finishes the Slack turn. The model
// never chooses an audience, token, destination or replacement for a revoked Page.
export function channelPageReply(p: Pack, request: Request, member: string, markdown?: string) {
  const { scope, policy, task, text } = request
  const intent = channelPageIntent(text)
  if (!intent) return
  if (policy?.id !== scope.channel || !slackPairedOwner(p, scope))
    return 'Only the paired Slack owner can request a Wolfpage in the configured work channel.'
  const denied = toolGrantDenial(p, 'pages.publish', [member])
  if (denied)
    return denied === 'pack_disabled'
      ? 'Wolfpage publishing is disabled for this Pack.'
      : 'The Pack has disabled Wolfpage publishing for this agent.'
  if (!/^https:\/\//i.test(publicBase()))
    return 'Set up an HTTPS Page address in Wolfpack to deliver a signed-in Wolfpage.'
  if (intent === 'lookup') {
    const previous = p.rows(
      `select t.id,t.root from events e join tasks t on e.task=t.id
      where e.thread=(select thread from tasks where id=?) and e.author='system' and e.kind='text'
        and json_type(e.body,'$.slackRequester')='object' and t.owner=? and t.state='completed'
        and e.rowid < (select min(rowid) from events where task=?)
      order by e.rowid desc limit 1`,
      task,
      member,
      task,
    )[0]
    const prior = previous && slackChannelTask(p, previous.root)
    if (
      prior?.policy &&
      prior.task === previous.id &&
      prior.scope.user === scope.user &&
      prior.scope.root === scope.root &&
      prior.scope.channel === scope.channel &&
      channelPageIntent(prior.text) === 'create'
    ) {
      const link = receipt(p, previous.id, member)
      if (link) return link
      const draft = deliveredDraft(p, prior, member)
      if (draft) return saveReport(p, prior, member, draft)
    }
    return 'I couldn’t find a signed-in Wolfpage for the previous request in this thread. Tag me with “Create a Wolfpage report” and the topic.'
  }
  const existing = receipt(p, task, member)
  if (existing || markdown === undefined) return existing
  return saveReport(p, request, member, markdown)
}

function saveReport(p: Pack, request: Request, member: string, markdown: string) {
  const { task, text } = request
  const sectionStart = /^##[ \t]+/mu.test(markdown) ? /^##[ \t]+/mu : /^###[ \t]+/mu
  const [intro, ...blocks] = markdown.trim().split(sectionStart)
  const [first, ...lead] = intro.split('\n')
  const body = pageBody.safeParse({
    confidential: true,
    title: /^#\s+(.+)$/u.exec(first)?.[1],
    summary: lead.join('\n').trim(),
    sections: blocks.map((block) => {
      const [heading, ...lines] = block.split('\n')
      return { heading, body: lines.join('\n').trim() }
    }),
  })
  if (!body.success || scrub(markdown) !== markdown)
    return 'I couldn’t produce a complete Wolfpage report. I kept the draft out of this thread.'
  publishPage(p, member, task, body.data, audience(p, text))
  return receipt(p, task, member)
}
