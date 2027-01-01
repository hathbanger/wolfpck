import { Check, ExternalLink } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from './Button'
import { api } from './api'
import { InlineText } from './InlineText'
import './owner-handoff.css'

const continueAnswer = 'Continue any useful work that does not require the missing detail. Leave blocked steps on hold and tell me what remains.'

export function OwnerHandoff({
  name,
  question,
  context,
  next,
  choices,
  labels,
  state,
  answer,
  busy,
  maintenance = false,
  answerNotice = '',
  packMessageBody = false,
  signIn,
  notice,
  proposed,
  fromLesson = false,
  teach,
  submit,
  stop,
}: {
  name: string
  question: string
  context?: ReactNode
  next?: string
  choices: string[]
  labels?: string[]
  state: string
  answer?: string
  busy: boolean
  maintenance?: boolean
  answerNotice?: string
  packMessageBody?: boolean
  signIn?: { url: string; host: string }
  notice?: string
  /** The answer this wolf would give from a lesson the owner corrected. */
  proposed?: { text: string; answer: string }
  fromLesson?: boolean
  teach?: ReactNode
  submit: (value: string, typed?: boolean) => Promise<void>
  stop: () => Promise<void>
}) {
  const [draft, edit] = useState('')
  const [showReply, setShowReply] = useState(packMessageBody)
  const replyInput = useRef<HTMLTextAreaElement>(null)
  const openingReply = useRef(false)
  useLayoutEffect(() => {
    if (!showReply || !openingReply.current) return
    openingReply.current = false
    replyInput.current?.focus()
  }, [showReply])
  const labeled = choices.length > 0 && labels?.length === choices.length
  const answerDisabled = busy || maintenance
  const reasonId = useId()
  const reason = state === 'pending' && maintenance ? reasonId : undefined

  return (
    <section className="card owner-handoff" aria-label={`Handoff from ${name}`} aria-describedby={reason}>
      <h3><InlineText text={question} /></h3>
      {state === 'pending' ? (
        <>
          <div role="status">
            {maintenance && <p id={reasonId}>Answers are paused during planned server maintenance. You can answer here after the server reconnects.</p>}
            {notice && <p>{notice}</p>}
            {answerNotice && <p>{answerNotice}</p>}
          </div>
          {proposed && <p className="handoff-next">You taught me: “{proposed.text}” Is the marked answer right?</p>}
          {signIn && (
            <Button variant="default" disabled={busy} onClick={() => void api.command('openDocumentLink', { url: signIn.url })
              .catch(() => window.open(signIn.url, '_blank', 'noopener,noreferrer'))}>
              Sign in to {signIn.host} <ExternalLink size={15} aria-hidden="true" />
            </Button>
          )}
          {choices.length ? (
            <div className="handoff-choices" role="group" aria-label="Answers" aria-describedby={reason}>
              {choices.map((value, index) => (
                <Button key={value} variant={proposed?.answer === value ? 'default' : undefined} disabled={answerDisabled} aria-describedby={reason} onClick={() => void submit(value)}>
                  {labeled ? labels[index] : value}
                </Button>
              ))}
            </div>
          ) : null}
          {showReply && (
            <form aria-describedby={reason} onSubmit={event => {
              event.preventDefault()
              if (!answerDisabled && draft.trim()) void submit(draft.trim(), true)
            }}>
              <label>
                Your reply to {name}
                <textarea ref={replyInput} data-chat-answer={packMessageBody && !choices.length ? '' : undefined} disabled={answerDisabled} aria-describedby={reason} maxLength={2000} value={draft}
                  onChange={event => edit(event.target.value)} />
              </label>
              <Button variant="default" disabled={answerDisabled || !draft.trim()} aria-describedby={reason}>
                {packMessageBody ? 'Send to Pack' : 'Send reply'}
              </Button>
            </form>
          )}
          <div className="handoff-actions">
            {!choices.length && !packMessageBody && (
              <Button type="button" variant="outline" disabled={answerDisabled} aria-describedby={reason} onClick={() => void submit(continueAnswer)}>
                Continue where possible
              </Button>
            )}
            {!showReply && (
              <Button type="button" variant="ghost" disabled={answerDisabled} aria-describedby={reason} onClick={() => { openingReply.current = true; setShowReply(true) }}>
                Write a reply
              </Button>
            )}
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void stop()}>
              {packMessageBody ? 'Cancel message' : 'Stop assignment'}
            </Button>
          </div>
          {context && !labeled && <div className="handoff-context">{context}</div>}
          <details>
            <summary>{labeled ? 'Decision details' : 'More details'}</summary>
            {context && labeled && <div className="handoff-context">{context}</div>}
            {labeled && (
              <ul>
                {choices.map((value, index) => (
                  <li key={value}><strong>{labels[index]}:</strong> {value}</li>
                ))}
              </ul>
            )}
            {next && <p className="handoff-next">{next}</p>}
          </details>
        </>
      ) : answer ? (
        <>
          <p className="handoff-answer"><Check size={15} aria-hidden="true" /> <span className="sr-only">{fromLesson ? 'From your lesson' : 'Your reply'}</span> {answer}</p>
          {fromLesson && <small>Answered from what you taught {name}</small>}
          {teach}
        </>
      ) : (
        <small>{state === 'cancelled' ? 'Assignment stopped' : 'Question closed'}</small>
      )}
    </section>
  )
}
