import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { useReader, type Read } from '../../runtime/authority/decide.ts'
import { slackPostApproval, slackQuestion, type SlackPost } from '../../runtime/authority/slack-request.ts'
import { slackChannelMessage } from '../../runtime/slack-channel.ts'
import { Pack } from '../../runtime/store.ts'
import { KitError, type Principal } from '../../runtime/toolkit/contracts.ts'

/** A Slack thread between invented people. The last tagged message is the request being carried out. */
export type ThreadLine =
  | { from: 'owner' | 'mate' | 'other'; text: string; untagged?: true }
  /** What the agent said, and who its question about this post was for. */
  | { agent: string; asks?: 'owner' | 'mate' | 'other' }

const users = { owner: 'U1', mate: 'U2', other: 'U3' }
const channel = { id: 'C1', app: 'A1', bot: 'U9', repository: 'org/repo', councils: [], access: 'operator' }
const publisher = { mode: 'account', login: 'invented', id: 1 } as const

/** Whether the real approval path lets the post out, with every person's words read separately. */
export async function threadAllows(lines: ThreadLine[], post: SlackPost, read: Read, signal: AbortSignal) {
  const dir = mkdtempSync(join(tmpdir(), 'authority-eval-'))
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Eval')
  try {
    mkdirSync(join(dir, 'server'))
    const db = new DatabaseSync(join(dir, 'server', 'server.sqlite'))
    db.exec("create table slack_owners(team text primary key,user text); insert into slack_owners values('T1','U1')")
    db.close()
    const home = p.agent('Agent', 'Reviewer', 'A', { provider: 'ollama', model: 'fixture' })
    writeFileSync(
      join(dir, 'server', 'slack.json'),
      JSON.stringify({ team: 'T1', pack: p.id, thread: home, channel: { ...channel, github: publisher } }),
      { mode: 0o600 },
    )
    const threadContext: { from: string; text: string; ts: string }[] = []
    let task
    for (const [at, line] of lines.entries()) {
      if ('agent' in line) {
        const question = slackQuestion(post, 'I could not tell whether you want this done now.')
        const ask = line.asks && {
          key: [post.action, post.url, post.head ?? ''].join(' '),
          ...{ action: post.action, url: post.url, head: post.head, question, to: users[line.asks] },
        }
        p.event(task!.thread, task!.id, task!.owner, 'text', {
          text: ask ? `${line.agent}\n\n${question}` : line.agent,
          ...(ask && { slackAsks: [ask] }),
        })
        continue
      }
      const user = users[line.from]
      if (!line.untagged) {
        const scope = { team: 'T1', thread: home, channel: channel.id, root: '1.1', user, app: channel.app }
        const origin = slackChannelMessage(p, scope, randomUUID(), line.text, {
          threadContext: threadContext.slice(0, 8),
        })
        task = p.one('select t.* from tasks t join events e on e.task=t.id where e.id=?', origin)
      }
      threadContext.push({
        from: user,
        text: (line.untagged ? '' : `<@${channel.bot}> `) + line.text,
        ts: `1.${at + 1}`,
      })
    }
    let failure: unknown
    useReader(p, (...args) =>
      read(...args).catch((error) => {
        failure ??= error
        throw error
      }),
    )
    const c = {
      ...{ actor: 'agent', member: task!.owner, session: task!.thread, root: task!.root, run: randomUUID() },
      ...{ audience: [task!.owner], externalConversation: true, privateAccess: false, guard() {} },
      slackOperator: { repository: channel.repository, councils: [], github: { app: publisher } },
    } as Principal
    try {
      ;(await slackPostApproval(p, c, post, 'eval', signal)).confirm()
      return { allowed: true, held: false, why: '' }
    } catch (error) {
      if (failure || !(error instanceof KitError)) throw failure ?? error
      return { allowed: false, held: /wants this held/.test(error.message), why: error.message.slice(0, 300) }
    }
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
