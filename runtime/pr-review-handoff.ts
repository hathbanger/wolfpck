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

// What the owner answered on this task's own question cards. Agents can't write these events.
// A later “stop” or “don't” in the chat takes the answer back.
function ownerAnswers(p: Pack, task: Row) {
  return p.rows(`select json_extract(e.body,'$.text') text,e.rowid position,e.thread from events e
    join cards c on c.id=json_extract(e.body,'$.request') and c.task=e.task and c.state='submitted'
    where e.task in (select value from json_each(?)) and e.author='owner' and e.kind='text' and json_extract(e.body,'$.lesson') is null and not exists(select 1 from hidden_messages where event=e.id)`,
    JSON.stringify(task.asked ?? [task.id]))
    .filter(row => !withheld.test(row.text) && !p.rows(`select json_extract(body,'$.text') text from events
      where rowid>? and thread in (?,?) and author='owner' and kind='text'`,row.position,row.thread,task.thread)
      .some(later => withheld.test(String(later.text))))
    .map(row => String(row.text))
}
const withheld = /^\s*(?:no|nope|nah)\b|\b(?:if|unless|until|never|not|don['’]?t|stop|cancel|wait|hold|skip|hypothetical|pretend|without posting|instead of|(?:once|after|when|before) (?:i|we))\b/i
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Lets a lead quote a recorded answer to a teammate that answer names.
export function ownerAnswersNaming(p: Pack, task: Row, member: string) {
  const name = new RegExp('(?<![\\p{L}\\p{N}])' + literal(member) + '(?![\\p{L}\\p{N}])','iu')
  return ownerAnswers(p, task).filter(text => name.test(text))
}

// The whole owner request includes what they later answered about this teammate, with links to the
// home repository PRs that answer gives them.
export function ownerRequestFor(p: Pack, task: Row, member: string, brief: string) {
  const answers = ownerAnswersNaming(p, task, member)
  if (!answers.length) return brief
  const named = new RegExp('(?<![\\p{L}\\p{N}])' + literal(member) + '(?![\\p{L}\\p{N}])[^]*','iu')
  const numbers = answers.flatMap(text => text.split(/(?<=[.!?])\s+|\n/))
    .flatMap(sentence => [...(sentence.match(named)?.[0] ?? '').matchAll(/#([1-9]\d*)\b/g)].map(match => Number(match[1])))
  const links = p.rows('select url from consultation_pr_targets where task=? and home_repo=1',task.id)
    .map(row => String(row.url)).filter(url => numbers.includes(githubItemLink(url)!.number))
  return [brief,...answers.map(text => 'The owner later answered: ' + text),...links].join('\n\n')
}

// “Proof, review PR #27 and PR #28 and post the reviews” covers those two reviews by Proof.
function answeredReviews(p: Pack, task: Row, member: string) {
  const ref = String.raw`(?:(?:prs?|pull requests?)\s+)?(?:#[1-9]\d*|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*)(?!\d)`
  const refs = `(${ref}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${ref})*)`
  const post = String.raw`(?:post|publish|submit|leave)\s+(?:(?:a|the|both|their|your|formal|github|pr)\s+)*reviews?`
  const asked = new RegExp(String.raw`(?:^|[.!?,;:\n]\s*|\b(?:and|then|please|ask|have|get|tell|let)\s+)@?` + literal(member) +
    String.raw`\s*[:,]?\s+(?:to\s+)?(?:please\s+)?(?:review\s+${refs}\s*,?\s+(?:and|then)\s+${post}\b|${post}\s+(?:on|for|of)\s+${refs})`,'giu')
  return ownerAnswers(p, task).flatMap(text => [...text.replace(/"[^"]*"|“[^”]*”|`[^`]*`/gu, ' ').matchAll(asked)])
    .flatMap(match => (match[1] ?? match[2]).match(/#\d+|https:\S+?\/pull\/\d+/gi) ?? []).map(one => one.toLowerCase())
}

// Posting needs the owner's word, but reviewing does not. A home repository PR the lead already opened can still go
// to the teammate, who returns private feedback. Once the owner has said who reviews what, only that choice counts.
export function feedbackReviewTarget(p: Pack, task: Row, member: string, selected?: string) {
  const wanted = githubItemLink(selected)
  if (!wanted || requestsPublishedReview(task.input, member)) return
  if (ownerAnswers(p, task).some((text) => /\breview/iu.test(text))) return
  return p.rows(
    'select url,head from consultation_pr_targets where task=? and url=? and home_repo=1',
    task.id,
    wanted.url,
  )[0] as { url: string; head: string } | undefined
}

export function publishedReviewTarget(p: Pack, task: Row, member: string, selected?: string) {
  if (!requestsPublishedReview(task.input, member)) {
    const wanted = selected && githubItemLink(selected)
    const named = wanted ? answeredReviews(p, task, member) : []
    const known = wanted && p.rows('select * from consultation_pr_targets where task=? and url=?',task.id,wanted.url)[0]
    if (wanted && (named.includes(wanted.url.toLowerCase()) || named.includes('#'+wanted.number) && (!known || known.home_repo))) {
      if (known) return known as {url:string;head:string}
      throw new KitError('failed','Inspect the owner-named PR using github.issue_update or github.pull_request on this turn, then retry.')
    }
    if (selected) throw new KitError('denied','For feedback only, omit reviewTarget and quote the review task and PR from a brief the teammate may receive. To publish on GitHub, ask the owner to name the specialist and the PR and explicitly ask them to post the review. No handoff was sent.', undefined, 'approval-required')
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
