import { useId, useState } from 'react'
import { Button } from './Button'
import { InlineText } from './InlineText'
import './owner-handoff.css'

export type QuestionScreen = {
  decision: 'already_answered' | 'agent_can_settle'
  quote: string
  reason: string
  choice?: string
  answering?: string
}

/** A question the agent continued past without asking. The owner can still answer it. */
export function SettledQuestion({
  name,
  question,
  screen,
  choices,
  labels,
  busy,
  maintenance = false,
  answerNotice = '',
  submit,
}: {
  name: string
  question: string
  screen: QuestionScreen
  choices: string[]
  labels?: string[]
  busy: boolean
  maintenance?: boolean
  answerNotice?: string
  submit: (value: string) => Promise<void>
}) {
  const [changing, setChanging] = useState(false)
  const [draft, setDraft] = useState('')
  const form = useId()
  const disabled = busy || maintenance
  return (
    <section className="card owner-handoff settled-question" aria-label={`${name} settled a question without you`}>
      <small>Settled without you</small>
      <h3>
        <InlineText text={question} />
      </h3>
      {screen.decision === 'already_answered' ? (
        <p className="handoff-next">
          You already said: “{screen.quote}”{screen.answering && ` to “${screen.answering}”`}
        </p>
      ) : (
        <p className="handoff-next">{screen.choice ? `${name} chose: ${screen.choice}` : screen.reason}</p>
      )}
      <div role="status">
        {answerNotice && <p>{answerNotice}</p>}
        {changing && maintenance && <p>Answers are paused during planned server maintenance.</p>}
      </div>
      <Button
        type="button"
        variant="ghost"
        aria-expanded={changing}
        aria-controls={form}
        onClick={() => setChanging(!changing)}
      >
        {changing ? 'Keep it' : 'Change this'}
      </Button>
      <div id={form} hidden={!changing}>
        {choices.length > 0 && (
          <div className="handoff-choices" role="group" aria-label="Answers">
            {choices.map((value, index) => (
              <Button key={value} disabled={disabled} onClick={() => void submit(value)}>
                {labels?.length === choices.length ? labels[index] : value}
              </Button>
            ))}
          </div>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (!disabled && draft.trim()) void submit(draft.trim())
          }}
        >
          <label>
            Your answer to {name}
            <textarea
              disabled={disabled}
              maxLength={2000}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <Button variant="default" disabled={disabled || !draft.trim()}>
            Send answer
          </Button>
        </form>
      </div>
    </section>
  )
}
