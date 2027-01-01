import React, { useState, useEffect } from 'react'
import { OwnerHandoff } from './OwnerHandoff'
import { TeachThis } from './TeachThis'
import { SettledQuestion } from './SettledQuestion'
import { ChatReply } from './ChatReply'
import { InlineText } from './InlineText'
import { Button } from './Button'
import { EnvKeys } from './EnvKeys'
import { Dialog } from './Chrome'
import { Check, Maximize2, X, Images } from 'lucide-react'
export type Row = Record<string, any>
import { api } from './api'
export { api }
type Props = {
  card: Row
  pack: string
  packName: string
  agent: string
  resume?: string
  maintenance?: boolean
  answerAssignment?: (args: Row) => Promise<string>
  act: (op: string, args: Row) => Promise<any>
  fail: (s: string) => void
}
export function Card({ card: c, pack, packName, agent, resume, maintenance, answerAssignment, act, fail }: Props) {
  const [answer, setAnswer] = useState(''),
    [other, setOther] = useState(''),
    [busy, setBusy] = useState(false),
    [images, setImages] = useState<Record<string, string>>({}),
    [zoom, setZoom] = useState(''),
    [keyStatus, setKeyStatus] = useState(''),
    [visible, show] = useState(c.state === 'pending')
  const input = React.useRef<HTMLInputElement>(null),
    file = React.useRef<HTMLInputElement>(null)
  const inputAction = React.useRef(false)
  const [answerNotice, setAnswerNotice] = useState('')
  const assignment = c.kind === 'input' && c.scope.assignmentQuestion && !c.scope.behaviorDecision
  async function resolveInput(operation: 'answerInput' | 'cancelCard', args: Row = {}) {
    const assignmentReply = operation === 'answerInput' && assignment
    if (inputAction.current || (assignmentReply && maintenance)) return
    inputAction.current = true
    setBusy(true)
    try {
      const input = { id: c.id, version: c.version, ...args }
      if (assignmentReply && answerAssignment) {
        setAnswerNotice('')
        setAnswerNotice(await answerAssignment(input))
      } else {
        await act(operation, input)
      }
    } finally {
      inputAction.current = false
      setBusy(false)
    }
  }
  async function submitAnswer(answer: string, typed?: boolean) {
    if (answer.trim()) await resolveInput('answerInput', { answer, ...(typed && { typed }) })
  }
  const pending = c.state === 'pending',
    s = c.scope
  useEffect(() => {
    let current = true
    if (c.kind === 'choice' && visible)
      Promise.all(
        s.options.map(async (o: Row) => [
          o.id,
          await api.command('artifact', { pack, id: o.id, version: o.version }),
        ]),
      )
        .then((rows) => {
          if (current) setImages(Object.fromEntries(rows))
        })
        .catch(() => fail('A referenced artifact version is unavailable.'))
    return () => {
      current = false
    }
  }, [pack, c.id, visible])
  async function enteredValue() {
    const f = file.current?.files?.[0]
    if (!f) return input.current?.value ?? ''
    if (f.size > 65536) throw Error('Maximum size is 64 KiB')
    return new TextDecoder('utf-8', { fatal: true }).decode(
      await f.arrayBuffer(),
    )
  }
  if (c.kind === 'secret')
    return (
      <section className="card" data-secret-drop>
        <span className="eyebrow">Secure Vault · {c.state}</span>
        <h3>Secrets</h3>
        <p>{s.purpose}</p>
        {s.operation === 'vercel-token-pass' && <p>Use an AI Gateway key restricted to Token Pass only.</p>}
        <small>
          {packName} / {agent} · {s.operation}
        </small>
        {pending &&
          ['openai', 'anthropic', 'openrouter', 'vercel-token-pass'].includes(s.operation) && (
            <EnvKeys key={c.id} pack={pack} scope={s.operation} card={c.id} />
          )}
        {pending && (
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (busy) return
              setBusy(true)
              try {
                await api.storeSecret(pack, c.id, await enteredValue())
                if (input.current) input.current.value = ''
                if (file.current) file.current.value = ''
              } catch (e) {
                fail((e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            <label>
              Credential
              <input
                ref={input}
                disabled={busy}
                onChange={() => setKeyStatus('')}
                type="password"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label>
              Or select a UTF-8 credential file
              <input
                ref={file}
                disabled={busy}
                onChange={() => setKeyStatus('')}
                type="file"
                accept=".txt,.key,.pem"
              />
            </label>
            {['openai', 'anthropic', 'openrouter', 'vercel-token-pass'].includes(s.operation) && (
              <div className="env-actions">
                <Button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      setKeyStatus(
                        await api.verifyKey(pack, c.id, await enteredValue()),
                      )
                    } catch {
                      setKeyStatus('Enter a provider API key to check.')
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  Check with provider
                </Button>
                <small role="status">{keyStatus}</small>
              </div>
            )}
            <Button variant="default" disabled={busy}>
              Save securely
            </Button>{' '}
            <Button
              type="button"
              onClick={() => act('cancelCard', { id: c.id })}
            >
              Cancel
            </Button>
          </form>
        )}
      </section>
    )
  const resumeText = s.nextStep || (s.behaviorDecision
    ? 'The babysitter will recheck the watched pull request using your decision.'
    : resume ? 'Continue “'+String(resume).replace(/^\/goal\s+/i,'').replace(/\s+/g,' ').slice(0,170)+'”.'
      : 'Your answer returns to this assignment.')
  if (assignment && c.state === 'replaced') return null
  if (assignment && c.state === 'screened')
    return <SettledQuestion key={c.id} name={s.askedBy || agent} question={s.question} screen={s.screen}
      choices={s.answers || []} labels={s.answerLabels} busy={busy} maintenance={maintenance}
      answerNotice={answerNotice} submit={submitAnswer} />
  if (assignment)
    return <OwnerHandoff key={c.id} name={s.askedBy || agent} question={s.question} next={resumeText}
      context={s.context && <ChatReply text={s.context} before={null} agentReply initiallyExpanded full
        pack={pack} sharedOnly onError={fail} />}
      choices={s.answers || []} labels={s.answerLabels} state={c.state} answer={c.answer?.answer} busy={busy} packMessageBody={s.packMessageBody === true}
      signIn={s.signIn} notice={s.notice} proposed={s.taught} fromLesson={!!c.answer?.lesson}
      teach={c.state === 'submitted' && c.answer?.signedIn && !c.answer.lesson && !s.signIn && !s.packMessageBody && !s.sourceBlocker && !s.grant && !s.standing &&
        <TeachThis pack={pack} card={c.id} name={agent} onError={fail} />}
      maintenance={maintenance} answerNotice={answerNotice} submit={submitAnswer} stop={() => resolveInput('cancelCard')} />
  if (c.kind === 'input')
    return (
      <section className="card">
        <span className="eyebrow">{s.behaviorDecision ? 'Babysitting decision' : s.assignmentQuestion ? s.askedBy+' asks' : 'Task clarification'} · {c.state}</span>
        <h3><InlineText text={s.question} /></h3>
        {pending && <p><strong>After you reply</strong><br />{resumeText}</p>}
        {pending ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submitAnswer(other)
            }}
          >
            {s.answers?.map((value: string) => (
              <Button key={value} type="button" disabled={busy} onClick={() => void submitAnswer(value)}>
                {value}
              </Button>
            ))}
            <label>
              {s.behaviorDecision ? 'What should the PR support?' : 'Response shared with the model'}
              <input
                value={other}
                data-chat-answer={!s.answers?.length && !s.behaviorDecision ? '' : undefined}
                required
                onChange={(e) => setOther(e.target.value)}
              />
            </label>
            <Button variant="default" disabled={busy}>{s.behaviorDecision ? 'Resume babysitting' : 'Submit response'}</Button>{' '}
            <Button
              type="button"
              disabled={busy}
              onClick={() => act('cancelCard', { id: c.id })}
            >
              {s.behaviorDecision ? 'Pause babysitting' : 'Cancel'}
            </Button>
          </form>
        ) : (
          <p>{c.answer?.answer}</p>
        )}
      </section>
    )
  if (c.kind !== 'choice') return null
  const chosen =
    c.answer && !c.answer.custom
      ? s.options.find((o: Row) => o.id === c.answer.answer)
      : undefined
  return (
    <div className="design-review">
      {visible && (
        <div className="design-previews">
          {s.options.map((o: Row) => (
            <button
              className="design-thumb"
              key={o.id}
              onClick={() => setZoom(o.id)}
              aria-label={'Enlarge ' + o.alt}
            >
              {images[o.id] && <img src={images[o.id]} alt={o.alt} />}
              <span className="thumb-key">{o.label}</span>
              <Maximize2 className="expand" />
            </button>
          ))}
        </div>
      )}
      <section className="decision-sheet">
        <h3><InlineText text={s.question} /></h3>
        {pending ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void act('choice', {
                id: c.id,
                version: c.version,
                custom: answer === 'other',
                answer: answer === 'other' ? other : answer,
              })
            }}
          >
            <fieldset>
              <legend className="sr-only">Choose a variant</legend>
              {[
                ...s.options,
                { id: 'other', label: 'E', alt: 'Custom response' },
              ].map((o: Row) => (
                <label className="choice-row" key={o.id}>
                  <input
                    aria-label={o.id === 'other' ? 'Other' : o.label}
                    type="radio"
                    name={c.id}
                    checked={answer === o.id}
                    onChange={() => setAnswer(o.id)}
                  />
                  <span className="letter">{o.label}</span>
                  <span>{o.alt}</span>
                  {s.recommended === o.label && <small>Recommended</small>}
                  {answer === o.id && <Check size={15} />}
                </label>
              ))}
            </fieldset>
            {answer === 'other' && (
              <label className="custom-answer">
                <span className="sr-only">Custom response</span>
                <input
                  autoFocus
                  value={other}
                  placeholder="Your response…"
                  onChange={(e) => setOther(e.target.value)}
                />
              </label>
            )}
            {s.recommended && s.reason && (
              <p className="rationale">{s.reason}</p>
            )}
            <div className="decision-actions">
              <Button
                variant="ghost"
                type="button"
                onClick={() => act('cancelCard', { id: c.id })}
              >
                Cancel
              </Button>
              <Button
                variant="default"
                disabled={!answer || (answer === 'other' && !other.trim())}
              >
                Submit decision
              </Button>
            </div>
          </form>
        ) : (
          <div className="decision-result">
            {c.answer ? (
              <>
                <span className="letter">{chosen?.label ?? 'E'}</span>
                <span aria-label={'Selected · ' + (chosen?.label ?? 'Other')}>
                  {chosen?.alt ?? c.answer.answer}
                </span>
              </>
            ) : (
              <span>{c.state}</span>
            )}
            {!visible && (
              <button data-reopen onClick={() => show(true)}>
                <Images size={13} />
                View again
              </button>
            )}
          </div>
        )}
      </section>
      {zoom && (
        <Dialog label="Design preview" close={() => setZoom('')}>
          <div className="preview-dialog">
            <img
              alt={s.options.find((o: Row) => o.id === zoom)?.alt}
              src={images[zoom]}
            />
            <div>
              <strong>{s.options.find((o: Row) => o.id === zoom)?.alt}</strong>
              <button aria-label="Close preview" onClick={() => setZoom('')}>
                <X size={17} />
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
