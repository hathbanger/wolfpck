import { pullRequestsAsked } from './pull-request-mentions.ts'
import type { Pack } from './store.ts'
import { githubRepositoryApi } from './toolkit/github-repository.ts'
import { openQuestions, withdrawQuestion } from './unanswered-questions.ts'

export type PullRequestEnd = { how: 'merged' | 'closed'; at: number }
type ReadEnd = (ref: string, signal: AbortSignal) => Promise<PullRequestEnd | undefined>

const recheck = 5 * 60_000
const readLimit = 12

const aboutThePullRequest =
  /\bmerg(?:e|ing)\b|\bready for review\b|\bmark\b[^.?!]*\bready\b|\b(?:post|leave)\b[^.?!]*\b(?:review|verdict|comment|hold)\b/iu
// The merge does not answer any of these, so a question that mentions one stays with the owner.
const asksForMore =
  /\b(?:npm|publish(?:ing)?|releas\w*|deploy(?:ing|ment)?|tags?|turn(?:ing)? (?:on|off)|enabl\w*|disabl\w*|delet\w*|remov\w*|spend\w*|pay\w*|budget|roll(?:ing)? ?back|revert\w*|instead|which)\b|\$\d|\b(?:after|since|now that)\b[^,?]*\bmerg/iu

export function overtakenBy(text: string, context?: string) {
  return aboutThePullRequest.test(text) && !asksForMore.test(text) ? pullRequestsAsked(text, context) : []
}

const readEnd: ReadEnd = async (ref, signal) => {
  const [repository, number] = ref.split('#')
  const pr = await (await githubRepositoryApi(repository, signal))('pulls/' + number)
  if (pr?.number !== Number(number) || pr.state !== 'closed') return
  const at = Date.parse(pr.merged_at ?? pr.closed_at)
  return Number.isFinite(at) ? { how: pr.merged_at ? 'merged' : 'closed', at } : undefined
}

function ended(refs: string[], ends: Map<string, PullRequestEnd>) {
  const say = (how: PullRequestEnd['how']) => {
    const names = refs.filter((ref) => ends.get(ref)!.how === how).map((ref) => '#' + ref.split('#')[1])
    if (!names.length) return []
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]
    return [
      `${list} ${names.length > 1 ? 'have' : 'has'} ${how === 'merged' ? 'merged' : 'been closed without merging'}`,
    ]
  }
  return [...say('merged'), ...say('closed')].join(', and ')
}

/** Closes a question once every pull request it asks about has merged or closed. This never counts as the owner’s answer. */
export class SettledQuestions {
  private readonly ends = new Map<string, PullRequestEnd>()
  private readonly checked = new Map<string, number>()
  private busy = false
  private readonly read: ReadEnd

  constructor(read: ReadEnd = readEnd) {
    this.read = read
  }

  async refresh(packs: Iterable<Pack>, now = Date.now()) {
    if (this.busy) return 0
    this.busy = true
    try {
      const all = [...packs]
      const known = new Set(
        all.flatMap((p) =>
          p
            .rows(
              'select lower(repository) name from pack_workspace union select lower(repository) from github_watches',
            )
            .map((row) => row.name as string),
        ),
      )
      const asked = all.flatMap((p) =>
        openQuestions(p).flatMap((card) => {
          const scope = JSON.parse(card.scope) as { question?: string; context?: string; originThread?: string }
          const refs = overtakenBy(scope.question ?? '', scope.context)
          return refs.length && refs.every((ref) => known.has(ref.split('#')[0]))
            ? [{ p, card, refs, thread: scope.originThread ?? (card.thread as string) }]
            : []
        }),
      )
      const due = [...new Set(asked.flatMap(({ refs }) => refs))].filter(
        (ref) => !this.ends.has(ref) && now - (this.checked.get(ref) ?? 0) >= recheck,
      )
      await Promise.all(
        due.slice(0, readLimit).map(async (ref) => {
          this.checked.set(ref, now)
          const end = await this.read(ref, AbortSignal.timeout(15_000)).catch(() => undefined)
          if (end) this.ends.set(ref, end)
        }),
      )
      let settled = 0
      for (const { p, card, refs, thread } of asked) {
        // A question asked after the merge is about what comes next.
        if (!refs.every((ref) => (this.ends.get(ref)?.at ?? 0) > card.at)) continue
        const what = ended(refs, this.ends)
        settled += p.tx(() => {
          const closed = withdrawQuestion(
            p,
            card,
            `${what}, so the question you asked the owner has been withdrawn. The owner did not answer it, and this approves nothing else. ` +
              'Check the current state, finish what is left, and do not ask this again. If a different decision is still needed, ask only for that.',
          )
          if (closed)
            p.event(thread, card.task, 'system', 'text', {
              text: `Question closed. ${what}, so you don’t need to answer it.`,
            })
          return closed
        })
      }
      return settled
    } finally {
      this.busy = false
    }
  }
}
