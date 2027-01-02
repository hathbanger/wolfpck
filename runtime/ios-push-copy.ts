import { scrub } from './credential-redaction.ts'

// These are display labels, not arbitrary event bodies. Reject markup, links,
// paths, tool identifiers, credential-like values, and multiline text entirely.
function label(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > 500) return
  const text = value.trim().replace(/ +/g, ' ')
  if (!text || scrub(text) !== text || !/^[\p{L}\p{M}\p{N} .,:!?"'’“”()&#%+–—-]+$/u.test(text)) return
  if (/\b[\p{L}\p{N}-]+\.[\p{L}][\p{L}\p{N}.-]*\b|[\p{L}\p{N}]{24,}/u.test(text)) return
  const chars = Array.from(text)
  return chars.length <= limit
    ? text
    : chars
        .slice(0, limit - 1)
        .join('')
        .trimEnd() + '…'
}

const pullStatus = (state: unknown) => {
  switch (state) {
    case 'merged':
      return 'Merged.'
    case 'approved':
      return 'Approved in review.'
    case 'feedback':
      return 'New review feedback. Open the PR update.'
    case 'passed':
      return 'Checks passed.'
    case 'new-commit':
      return 'A new commit was pushed.'
    case 'closed':
      return 'Closed without merging.'
    case 'ready':
      return 'Ready for your review.'
    case 'checks':
      return 'Checks failed. Open the PR update.'
    case 'conflict':
      return 'Merge conflicts need fixing.'
    case 'review':
      return 'Changes were requested.'
    case 'retry':
      return 'Couldn’t refresh this pull request.'
    case 'stopped':
      return 'Wolfpack stopped watching this pull request.'
    default:
      return 'There’s an update. Open Wolfpack to see what changed.'
  }
}

/** Owner device copy only. Never reuse desktop previews, chat text, or report excerpts here. */
export function iosPushCopy(context: unknown) {
  if (!context || typeof context !== 'object') return
  const { kind, topic, agent, prompt, number, state } = context as Record<string, unknown>
  const subject = label(topic, 52)
  const name = label(agent, 35)
  switch (kind) {
    case 'report':
      return subject ? { title: subject, body: 'Your report is ready to open.' } : undefined
    case 'question':
      return {
        title: subject ? `Question: ${subject}` : name ? `Question from ${name}` : 'Question for you',
        body: label(prompt, 95) ?? 'Open the chat to answer.',
      }
    case 'decision':
      return {
        title: subject ? `Decision: ${subject}` : 'Decision for you',
        body: 'Open Wolfpack to review your options.',
      }
    case 'approval':
      return {
        title: subject ? `Approval: ${subject}` : 'Approval needed',
        body: 'Open Wolfpack to approve or decline.',
      }
    case 'review':
      return {
        title: subject ? `Review: ${subject}` : 'Report to review',
        body: 'Open Wolfpack to review the proposed report.',
      }
    case 'page-access':
      return { title: 'Page access request', body: 'Open Wolfpack to approve or decline access.' }
    case 'completed':
      return { title: subject ? `Task: ${subject}` : 'Task finished', body: 'Finished. Open the chat for the result.' }
    case 'blocked':
      return {
        title: subject ? `Task: ${subject}` : 'Task blocked',
        body: 'Blocked. Open the chat to see what’s needed.',
      }
    case 'reply':
      return name ? { title: `Reply from ${name}`, body: 'Open the chat to read it.' } : undefined
    case 'pull-request':
      return typeof number === 'number' && Number.isSafeInteger(number) && number > 0
        ? { title: `PR #${number}${subject ? `: ${subject}` : ''}`, body: pullStatus(state) }
        : undefined
  }
}
