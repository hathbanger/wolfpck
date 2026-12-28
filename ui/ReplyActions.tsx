import { useState, useRef, type FocusEvent } from 'react'
import {
  ArrowUpRight,
  Check,
  ArrowRight,
  ListChecks,
  MessageSquarePlus,
  Wrench,
} from 'lucide-react'
import { claimsSetupChange } from '../runtime/reply-actions'
import { githubItemLink } from '../runtime/toolkit/evidence-url'
import { api, type Row } from './cards'

/** Older agents sometimes left the requested review as a draft in their response. */
function pendingReview(text: string) {
  if (
    !/ready.to.post review|(?:review|comment) (?:isn[’']t|wasn[’']t|was not|is not) posted/i.test(
      text,
    )
  )
    return
  const firstParagraph = text.split(/\n\s*\n/)[0]
  const links = new Set(
    firstParagraph.match(
      /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\b/gi,
    ),
  )
  if (links.size === 1) return githubItemLink([...links][0])
}

async function messageKey(event: string, text: string) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(event + '\n' + text),
    ),
  )
  bytes[6] = (bytes[6] & 15) | 80
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes.slice(0, 16), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-')
}

function revealFocusedReply(event: FocusEvent<HTMLDivElement>) {
  const row = event.currentTarget
  const button = event.target
  if (
    !(button instanceof HTMLButtonElement) ||
    !row.matches('[data-desktop-renderer] .markdown > .chat-next-actions')
  )
    return

  // Run after Chromium's focus scroll. It can leave a partly visible chip clipped.
  requestAnimationFrame(() => {
    if (button !== row.ownerDocument.activeElement || !button.matches(':focus-visible')) return
    const bounds = row.getBoundingClientRect()
    const chip = button.getBoundingClientRect()
    const left = bounds.left + row.clientLeft
    const right = left + row.clientWidth
    const delta = chip.left < left ? chip.left - left : Math.max(0, chip.right - right)
    if (delta) row.scrollBy({ left: delta, behavior: 'instant' })
  })
}

export function ReplyActions({
  event,
  latest,
  send,
  openToolkit,
  openWorkspace,
  onError,
}: {
  event: Row
  latest: boolean
  openToolkit: () => void
  openWorkspace: () => void
  send: (text: string, key: string) => Promise<boolean>
  onError: (message: string) => void
}) {
  const [sent, setSent] = useState<string[]>([])
  const [sending, setSending] = useState('')
  const locked = useRef(false)
  const comments: string[] = (event.body.githubComments ?? []).filter(
    (url: string) =>
      githubItemLink(url) &&
      /#(?:issuecomment-|discussion_r|pullrequestreview-)\d+$/.test(url),
  )
  const pending = latest
    ? (githubItemLink(event.body.pendingReview) ??
      (!comments.length ? pendingReview(event.body.text) : undefined))
    : undefined
  const savedOptions: string[] = latest ? (event.body.replyOptions ?? []) : []
  const options = event.body.replyBlocked ? savedOptions.filter(text => !claimsSetupChange(text)) : savedOptions
  // Older replies did not carry a structured blocker. Keep recovery available on those conversations.
  const missingAccess = latest && (event.body.replyBlocked || /(?:I (?:need|require) (?:a |an )?(?:writable|connected|configured)|(?:current|this) (?:checkout|workspace|homebase|context) is read.only|(?:blocked|cannot proceed) (?:by|until|because))/i.test(event.body.text))
  if (!comments.length && !pending && !options.length && !missingAccess) return null

  async function choose(text: string) {
    if (locked.current || sent.includes(text)) return
    locked.current = true
    setSending(text)
    try {
      if (await send(text, await messageKey(event.id, text)))
        setSent((done) => [...done, text])
    } catch {
      onError('Could not send this choice. Try again.')
    } finally {
      locked.current = false
      setSending('')
    }
  }
  function action(label: string, text: string, icon: typeof Check, className?: string) {
    const Icon = sent.includes(text) ? Check : icon
    return (
      <button
        key={text}
        className={className}
        type="button"
        title={text}
        disabled={!!sending || sent.includes(text)}
        onClick={() => void choose(text)}
      >
        <Icon aria-hidden="true" size={14} />
        {sending === text ? 'Sending…' : label}
      </button>
    )
  }
  const items = new Map(
    comments.map((url) => [githubItemLink(url)!.url, githubItemLink(url)!]),
  )
  if (pending) items.set(pending.url, pending)
  return (
    <div
      className="chat-next-actions"
      aria-label="Reply actions"
      role="group"
      onFocus={revealFocusedReply}
    >
      {comments.map((url) => (
        <button
          key={url}
          type="button"
          title={url}
          onClick={() =>
            void api
              .command('openEvidenceLink', { url })
              .catch(() => onError('Could not open the GitHub comment.'))
          }
        >
          <ArrowUpRight size={14} aria-hidden="true" />
          {comments.length === 1
            ? 'Open comment'
            : 'Open comment on #' + githubItemLink(url)!.number}
        </button>
      ))}
      {pending &&
        action(
          'Post review',
          'Post our reviewed findings on ' +
            pending.url +
            '. Inspect the current head and recent comments once. Use the findings we already have, updating any that changed. Publish the concise note now and link it here. Treat any unverified detail as an open question. Skip a duplicate if our note is already posted.',
          MessageSquarePlus,
        )}
      {!options.length &&
        [...items.values()]
          .filter((item) => item.kind === 'PR')
          .map((item) => {
            const suffix = items.size > 1 ? ' #' + item.number : ''
            return (
              <span className="chat-pr-actions" key={item.url}>
                {action(
                  'Check CI' + suffix,
                  'Check the latest CI for ' +
                    item.url +
                    ' and tell me which checks still need our attention.',
                  ListChecks,
                )}
                {action(
                  'Work on findings' + suffix,
                  'Work through the outstanding review findings on ' +
                    item.url +
                    '. Check what our latest changes already cover, address the remaining findings and verify the result.',
                  Wrench,
                )}
              </span>
            )
          })}
      {missingAccess && !options.length && <>
        {action('Continue with current tools', 'Continue the unfinished assignment using the tools available now. Verify the result.', ArrowRight)}
        <button type="button" onClick={openToolkit}>Open toolkit</button>
        <button type="button" onClick={openWorkspace}>Edit homebase</button>
      </>}
      {options.map((text) => action(
        event.body.replyLabels?.[text] ?? (text.replace(/^(?:please |could you |would you )/i, '').replace(/\.$/, '') || text),
        text,
        ArrowRight,
        'suggested-reply',
      ))}
    </div>
  )
}
