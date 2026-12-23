import type { Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { KitError, type Principal, type Row } from './toolkit/contracts.ts'

// The owner authorizes the named reviewer in their own message. A model's topic,
// a PR description, or an attachment cannot confer permission to publish.
export function requestsPublishedReview(input: string, member: string) {
  const text = input.replace(/"[^"]*"|“[^”]*”|`[^`]*`/gu, ' ')
  if (/\b(?:if|unless|until|never|don['’]t|do not|hold off|hypothetical|pretend|without posting|for example|instead of)\b/i.test(text)) return false
  const name = member.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('(?:^|[.!?,;]\\s*|\\b(?:please|then|and)\\s+)(?:(?:can|could|would|will) you\\s+)?(?:please\\s+)?(?:ask|have|get|tell|let)\\s+@?' + name +
    '(?:\\s+to|[:,])?\\s+(?:please\\s+)?(?:post|publish|submit|leave)\\s+(?:(?:a|the|their|your|formal|github|pr|pull request|code)\\s+)*review\\b','iu').test(text)
}

export function rememberReviewTarget(p: Pack, c: Principal, url: string, head: unknown, opened: boolean, homeRepo: boolean) {
  const target = githubItemLink(url)
  // A watch reading another pull request must not become able to hand off its review.
  if (c.care && target?.url !== githubItemLink(c.care.url)?.url) return
  if ((!c.privateAccess && !(c.workHandoff && opened && homeRepo)) || c.actor !== 'agent' || target?.kind !== 'PR' || typeof head !== 'string' || !/^[a-f0-9]{40}$/.test(head)) return
  p.run(`insert into consultation_pr_targets(task,url,head,opened,home_repo)
    select task,?,?,?,? from segments where id=? and thread=? and task is not null
    on conflict(task,url) do update set head=excluded.head,opened=max(opened,excluded.opened),home_repo=max(home_repo,excluded.home_repo)`,
    target.url,head,+opened,+homeRepo,c.run,c.session)
}

export function publishedReviewTarget(p: Pack, task: Row, member: string, selected?: string) {
  if (!requestsPublishedReview(task.input, member)) {
    if (selected) throw new KitError('denied','The owner must ask this specialist to publish a PR review.', undefined, 'approval-required')
    return
  }
  const named = Array.from(String(task.input).matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*(?!\d)/gi), m => m[0].toLowerCase())
  const numbers = Array.from(String(task.input).matchAll(/(?:^|\s)#([1-9]\d*)\b/g), m => Number(m[1]))
  const target = githubItemLink(selected)
  const matches = p.rows('select * from consultation_pr_targets where task=?',task.id).filter(row => {
    if (selected && target?.url !== row.url) return false
    if (named.length) return named.includes(row.url)
    if (numbers.length) return row.home_repo && numbers.includes(githubItemLink(row.url)!.number)
    return row.opened
  })
  if (matches.length !== 1) throw new KitError('failed',
    'Open the requested PR first, or inspect the owner-named PR using github.issue_update or github.pull_request on this turn. Select its URL as reviewTarget.')
  return matches[0] as {url:string;head:string}
}
