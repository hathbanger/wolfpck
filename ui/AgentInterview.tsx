import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronLeft,
  MessageCircle,
  X,
} from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { Dialog, Face } from './Chrome'
import type { InterviewDraft } from '../runtime/agent-interview'
import './agent-interview.css'

type State = {
  revision: string
  draft: InterviewDraft
  binding: { model: string }
}
type Turn = { role: 'owner' | 'agent'; text: string }
const fields = [
  {
    key: 'role',
    label: 'Operating instructions',
    scope: 'Used across this agent’s assignments.',
    limit: 4000,
  },
  {
    key: 'memory',
    label: 'Private notebook',
    scope: 'Context for personal conversations with this agent.',
    limit: 8000,
  },
] as const

function errorText(error: unknown) {
  const text = (error as Error).message
  return text === 'Unavailable operation'
    ? 'Reopen Wolfpack to use agent interviews.'
    : text
}

export function AgentInterview({
  pack,
  agent,
  examples,
  unsaved,
}: {
  pack: string
  agent: Row
  examples: Row[]
  unsaved: boolean
}) {
  const [open, setOpen] = useState(false)
  const [base, setBase] = useState<State | null>(null)
  const [draft, setDraft] = useState<InterviewDraft | null>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<'loading' | 'answering' | 'saving' | null>(
    null,
  )
  const [error, setError] = useState('')
  const [reviewFields, setReviewFields] = useState<Array<
    keyof InterviewDraft
  > | null>(null)
  const review = reviewFields !== null
  const [saved, setSaved] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const changed = fields.filter(
    (f) => base && draft && draft[f.key] !== base.draft[f.key],
  )
  useEffect(() => {
    if (open && !review && turns.length)
      end.current?.scrollIntoView({ block: 'nearest' })
  }, [open, review, turns, busy])

  async function start() {
    setOpen(true)
    setError('')
    setBusy('loading')
    try {
      const state: State = await api.command('agentInterviewState', {
        pack,
        member: agent.id,
      })
      setBase(state)
      setDraft(state.draft)
      setTurns([])
      setText('')
      setSaved(false)
      setReviewFields(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }
  function discard() {
    setOpen(false)
    setBase(null)
    setDraft(null)
    setTurns([])
    setText('')
    setReviewFields(null)
    setError('')
  }
  async function send() {
    const message = text.trim()
    if (busy || !base || !draft || !message) return
    const messages: Turn[] = [...turns, { role: 'owner', text: message }]
    setBusy('answering')
    setError('')
    setTurns(messages)
    setText('')
    try {
      const answer = await api.command('agentInterviewTurn', {
        pack,
        member: agent.id,
        revision: base.revision,
        draft,
        messages: messages.slice(-23),
      })
      setDraft(answer.draft)
      setTurns([...messages, { role: 'agent', text: answer.reply }])
    } catch (e) {
      setTurns(turns)
      setText(message)
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }
  async function apply() {
    if (!base || !draft || busy || !changed.length || !draft.role.trim()) return
    setBusy('saving')
    setError('')
    try {
      await api.command('agentInterviewApply', {
        pack,
        member: agent.id,
        revision: base.revision,
        draft,
      })
      setBase(null)
      setDraft(null)
      setReviewFields(null)
      setOpen(false)
      setSaved(true)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }
  const pending = busy === 'answering'
  return (
    <>
      <button
        type="button"
        className="interview-entry"
        disabled={unsaved}
        onClick={() => (base || busy ? setOpen(true) : void start())}
      >
        <MessageCircle size={18} />
        <span>
          <strong>Interview {agent.name}</strong>
          <small>
            {unsaved
              ? 'Save your profile edits to start an interview.'
              : 'Talk through behavior and tune instructions.'}
          </small>
        </span>
        <ArrowRight size={15} />
      </button>
      {saved && (
        <p className="interview-saved" role="status">
          <Check size={14} /> Changes saved for the next run.
        </p>
      )}
      {open && (
        <Dialog
          className="agent-interview"
          label={'Interview ' + agent.name}
          close={() => setOpen(false)}
        >
          <div className="interview-shell">
            <div className="interview-header">
              <Face agent={agent} />
              <div>
                <h2>Interview {agent.name}</h2>
                <small>{base?.binding.model}</small>
              </div>
              <button
                type="button"
                className="interview-close"
                aria-label="Close interview"
                onClick={() => setOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="interview-content">
              {review && draft && base ? (
                <>
                  <h3>Review changes</h3>
                  {fields
                    .filter((f) => reviewFields?.includes(f.key))
                    .map((f) => (
                      <div key={f.key} className="interview-field">
                        <label>
                          <strong>{f.label}</strong>
                          <small>{f.scope}</small>
                          <textarea
                            rows={f.key === 'role' ? 7 : 4}
                            maxLength={f.limit}
                            value={draft[f.key]}
                            onChange={(e) =>
                              setDraft({ ...draft, [f.key]: e.target.value })
                            }
                          />
                        </label>
                        <details>
                          <summary>Previously saved</summary>
                          <p>{base.draft[f.key] || 'Empty'}</p>
                        </details>
                      </div>
                    ))}
                </>
              ) : (
                <>
                  {!turns.length && base && (
                    <div className="interview-intro">
                      <h3>What would you like me to handle differently?</h3>
                      <p>
                        Describe a moment that missed the mark. We can look at
                        my instructions, notebook and tool access together.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setText(
                            'You paused and asked for permission when I expected you to proceed. Can we figure out why?',
                          )
                          composer.current?.focus()
                        }}
                      >
                        Discuss hesitation <ArrowRight size={13} />
                      </button>
                    </div>
                  )}
                  {turns.map((turn, i) => (
                    <div className={'interview-turn ' + turn.role} key={i}>
                      <strong>
                        {turn.role === 'owner' ? 'You' : agent.name}
                      </strong>
                      <p>{turn.text}</p>
                    </div>
                  ))}
                  {busy === 'loading' && (
                    <p role="status">Loading agent settings…</p>
                  )}
                  {pending && (
                    <p className="interview-pending" role="status">
                      {agent.name} is reviewing your message…
                    </p>
                  )}
                  <div ref={end} />
                </>
              )}
              {error && (
                <div className="interview-error" role="alert">
                  {error}
                  {(!base || error.includes('Start a new interview')) && (
                    <Button
                      type="button"
                      disabled={!!busy}
                      onClick={() => void start()}
                    >
                      {base ? 'Start new interview' : 'Try again'}
                    </Button>
                  )}
                </div>
              )}
            </div>
            {base && draft && (
              <div className="interview-footer">
                {review ? (
                  <div className="interview-actions">
                    <Button
                      type="button"
                      disabled={!!busy}
                      onClick={() => setReviewFields(null)}
                    >
                      <ChevronLeft size={14} /> Conversation
                    </Button>
                    <Button
                      variant="default"
                      disabled={!!busy || !changed.length || !draft.role.trim()}
                      onClick={() => void apply()}
                    >
                      {busy === 'saving' ? 'Applying…' : 'Apply changes'}
                    </Button>
                  </div>
                ) : (
                  <>
                    {changed.length > 0 && (
                      <button
                        type="button"
                        className="interview-review"
                        disabled={!!busy}
                        onClick={() => {
                          setReviewFields(changed.map((f) => f.key))
                        }}
                      >
                        Review proposed changes <ArrowRight size={15} />
                      </button>
                    )}
                    <div className="interview-tools">
                      {examples.length > 0 && (
                        <select
                          aria-label="Include a recent reply"
                          value=""
                          disabled={!!busy}
                          onChange={(e) => {
                            const item = examples.find(
                              (x) => x.id === e.target.value,
                            )
                            if (item) {
                              setText((s) =>
                                (
                                  s +
                                  '\n\nYour earlier reply:\n' +
                                  item.body.text
                                )
                                  .trim()
                                  .slice(0, 4000),
                              )
                              composer.current?.focus()
                            }
                          }}
                        >
                          <option value="">Include a recent reply…</option>
                          {examples.map((e) => (
                            <option key={e.id} value={e.id}>
                              {e.body.text.slice(0, 85)}
                            </option>
                          ))}
                        </select>
                      )}
                      {turns.length > 0 && (
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={discard}
                        >
                          Discard interview
                        </button>
                      )}
                    </div>
                    <form
                      className="interview-composer"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void send()
                      }}
                    >
                      <textarea
                        ref={composer}
                        rows={2}
                        aria-label="Interview message"
                        placeholder={'Message ' + agent.name + '…'}
                        value={text}
                        maxLength={4000}
                        disabled={!!busy}
                        onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Enter' &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing
                          ) {
                            e.preventDefault()
                            void send()
                          }
                        }}
                      />
                      <Button
                        variant="default"
                        type="submit"
                        aria-label="Send interview message"
                        disabled={!!busy || !text.trim()}
                      >
                        <ArrowUp size={16} />
                      </Button>
                    </form>
                  </>
                )}
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}
