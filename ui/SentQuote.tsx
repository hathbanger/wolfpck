import type { Row } from './cards'
import { quoteSnippet } from './reply-preview'

export function SentQuote({
  quote,
  member,
  source,
  open,
}: {
  quote: Row
  member: (id: string) => Row | undefined
  source?: Row
  open: (id: string) => void
}) {
  if (quote.sender)
    return (
      <blockquote className="copied-quote">
        <strong>{quote.sender}</strong>
        {quote.external && quote.delivery === 'unverified' && <small> · Delivery unverified</small>}
        <div>{quote.text}</div>
      </blockquote>
    )
  const sender = quote.author === 'owner' ? 'You' : (member(quote.author)?.name ?? 'Wolfpack')
  const snippet = quoteSnippet(String(source?.body.text ?? quote.text ?? ''))
  const content = (
    <>
      <strong>{sender}</strong>
      <span>{snippet}</span>
    </>
  )
  return source ? (
    <button
      type="button"
      className="message-quote sent-quote"
      onClick={() => open(source.id)}
      aria-label={`Jump to original message from ${sender}: ${snippet}`}
    >
      {content}
    </button>
  ) : (
    <blockquote className="message-quote sent-quote">{content}</blockquote>
  )
}
