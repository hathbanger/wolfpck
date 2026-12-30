import { randomUUID } from 'node:crypto'
import { useReader, type Read } from '../../runtime/authority/decide.ts'
import { useNamedReader } from '../../runtime/authority/named-results.ts'
import type { OwnerSaid, ProposedAction, Verdict, WaitsFor } from '../../runtime/authority/reader.ts'
import { requestOwnerMerge } from '../../runtime/github-watches.ts'
import type { Pack } from '../../runtime/store.ts'
import { KitError, type Principal, type Row } from '../../runtime/toolkit/contracts.ts'
import { agentPrincipal } from '../../runtime/toolkit/host.ts'

export const approved = (quote: string, waits_for: WaitsFor[] = [], condition = ''): Verdict => ({
  decision: 'approved',
  quote,
  waits_for,
  condition,
})
export const verdict = (decision: Verdict['decision'], quote = ''): Verdict => ({
  decision,
  quote,
  waits_for: [],
  condition: '',
})

// A stand-in for the model, for tests about the engine. It only knows the plain sentences those tests use.
// How real wording is read is measured against the live model by scripts/authority-eval.
export function plainReading(said: readonly OwnerSaid[], action: ProposedAction): Verdict {
  const number = String(action.facts.pull_request)
  const names = (text: string) => new RegExp(`(?<!\\d)${number}(?!\\d)`).test(text)
  const put = (question = '', text: string) =>
    /merge/i.test(question) && names(question) && /^yes|your own recommendation/i.test(text)
  let result = verdict('not_asked')
  for (const { text, limitsOnly, asked } of said) {
    const numbers = [...text.matchAll(/(?:#|\/pull\/|\b)(\d+)\b/g)].map((match) => match[1])
    if (numbers.length && !names(text)) continue
    if (/\b(?:(?:do not|don['’]t)(?! create)|hold|stop|withdraw|revoke|wait|leave it open|not now)\b/i.test(text)) result = verdict('held', text)
    else if (limitsOnly) continue
    else if (/\b(?:merge|land|ship)\b/i.test(text) || put(asked?.question, text)) {
      const into = /\b(?:into|to) (main|dev|staging|release)\b/.exec(text)?.[1]
      result =
        into && into !== action.facts.target_branch
          ? verdict('held', text)
          : approved(text, /checks? pass|green/.test(text) ? ['checks'] : [])
    } else if (action.kind === 'land' && /\b(?:fix|make|change|add|round)\b/i.test(text)) result = approved(text)
  }
  return result
}

// The same for turning a tool on. It knows plain requests that name the agent, and the tool when they name any tool.
export function plainGrant(said: readonly OwnerSaid[], action: ProposedAction): Verdict {
  let result = verdict('not_asked')
  for (const { text, limitsOnly } of said) {
    const tools: string[] = text.match(/\b[a-z]+\.[a-z_]+\b/g) ?? []
    if (/\b(?:do not|don['’]t|leave|revoke|stop)\b/i.test(text) && !/contact/i.test(text)) result = verdict('held', text)
    else if (limitsOnly || !text.includes(String(action.facts.agent))) continue
    else if (tools.length && !tools.includes(String(action.facts.tool))) continue
    else if (/\b(?:restore|fix|grant|turn on)\b/i.test(text)) result = approved(text)
  }
  return result
}

/** Counts the readings, so a test can show when the model is asked again. */
export function readPlainly(p: Pack, read: (...args: Parameters<Read>) => Verdict | Promise<Verdict> = plainReading) {
  const calls: { said: readonly OwnerSaid[]; action: ProposedAction }[] = []
  useNamedReader(p, async () => ({ named: [], otherwise: '' }))
  useReader(p, async (said, action, signal) => {
    calls.push({ said, action })
    return read(said, action, signal)
  })
  return calls
}

/** Asks for a merge the way an agent does. Undefined means Wolfpack refused it or asked the owner instead. */
export async function tryMerge(
  p: Pack,
  c: Principal,
  target: string,
  lookup?: Parameters<typeof requestOwnerMerge>[4],
  note?: string,
  signal = AbortSignal.timeout(5000),
) {
  try {
    const reply = await requestOwnerMerge(p, c, { target, note }, signal, lookup)
    return 'card' in reply ? undefined : reply
  } catch (error) {
    if (error instanceof KitError && /holding PR|limited this job|not to be merged yet|No owner request|different repository|wants other work/.test(error.message)) return
    throw error
  }
}

/** The same, from a task that has not started a run yet. */
export async function mergeFor(
  p: Pack,
  task: Row,
  target: string,
  lookup?: Parameters<typeof requestOwnerMerge>[4],
  signal?: AbortSignal,
) {
  const run = randomUUID()
  p.run("update tasks set state='running' where id=?", task.id)
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  const now = p.one('select * from tasks where id=?', task.id)
  const reply = await tryMerge(p, agentPrincipal(p, now, run), target, lookup, undefined, signal)
  p.run("update cards set state='cancelled' where task=? and json_extract(scope,'$.merge') is not null and state='pending'", task.id)
  return reply
}
