import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from './api'
import { Button } from './Button'
import { Dialog } from './Chrome'
import { commandCenterPack } from '../runtime/command-center-id'
import type { AgentMessageLink } from './QuickAgent'
import type { chiefForwardOptions, chiefForwardReply } from '../runtime/chief-forward'
import './chief-forward.css'

type Options = ReturnType<typeof chiefForwardOptions>
type SendResult = ReturnType<typeof chiefForwardReply>
type Receipt = Exclude<SendResult, { status: string }>

export function ChiefForward({ link, close, openChat }: {
  link: AgentMessageLink
  close: () => void
  openChat: (receipt: Receipt) => void
}) {
  const [options, setOptions] = useState<Options>()
  const [project, selectProject] = useState('')
  const [recipient, selectRecipient] = useState('')
  const [instruction, setInstruction] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState<Receipt>()
  const key = useRef('')
  const uncertain = useRef(false)
  const busy = useRef(false)
  const source = { pack: commandCenterPack, thread: link.thread, event: link.event }
  useEffect(() => {
    let live = true
    void api.command('chiefForwardOptions', source).then((value: Options) => {
      if (!live) return
      if (value.quote.text !== link.text) throw Error('This Chief reply changed. Close this panel and select it again.')
      setOptions(value)
    }).catch((failure: Error) => { if (live) setError(failure.message) })
    return () => { live = false }
  }, [link.thread, link.event, link.text])
  const pack = options?.packs.find(row => row.id === project)
  const agent = pack?.recipients.find(row => row.thread === recipient)
  function dismiss() {
    if (!busy.current) close()
  }
  async function send(event: FormEvent) {
    event.preventDefault()
    if (busy.current || receipt || !options || !pack || !agent) return
    busy.current = true
    key.current ||= crypto.randomUUID()
    setSending(true)
    setError('')
    try {
      const result: SendResult = await api.command('chiefForwardReply', {
        ...source, key: key.current, revision: options.revision, destinationPack: pack.id,
        member: agent.member, destinationThread: agent.thread, instruction,
      })
      if ('status' in result) {
        // A transport failure may leave an older request in flight. Do not
        // unlock that attempt based on the outcome of a later request.
        if (result.status === 'target-unavailable-unreserved' && !uncertain.current) {
          key.current = ''
          setOptions({ ...options, packs: result.packs })
          selectProject(result.packs.some(row => row.id === project) ? project : '')
          selectRecipient('')
          setError('That destination is no longer available. Nothing was sent. Choose an available agent or Pack.')
        } else {
          setError('That destination is no longer available.')
        }
      } else {
        setReceipt(result)
      }
    } catch (failure) {
      uncertain.current = true
      const message = (failure as Error).message
      // The preload's general connection advice would discard this attempt.
      setError(message === 'The desktop connection is unavailable. Reopen Wolfpack.'
        ? 'The desktop connection was interrupted.' : message)
    } finally {
      busy.current = false
      setSending(false)
    }
  }
  const locked = !!key.current
  return <Dialog label="Send to agent" close={dismiss}>
    <form className="modal chief-forward" onSubmit={send}>
      <h2>Send to agent</h2>
      <div>
        <strong>Selected Chief reply</strong>
        <blockquote className="copied-quote" tabIndex={0}>{options?.quote.text ?? link.text}</blockquote>
      </div>
      {!options && !error && <p role="status">Checking the reply and loading project Packs…</p>}
      {options && <>
        <label>Project Pack
          <select aria-label="Project Pack" value={project} disabled={locked} onChange={event => {
            selectProject(event.target.value)
            selectRecipient('')
          }}>
            <option value="" disabled>Choose a project Pack</option>
            {options.packs.map(row => <option key={row.id} value={row.id}>
              {row.name}{options.packs.some(other => other.id !== row.id && other.name === row.name) ? ` (${row.id})` : ''}
            </option>)}
          </select>
        </label>
        <label>Agent
          <select aria-label="Choose agent" value={recipient} disabled={locked || !pack?.recipients.length}
            onChange={event => selectRecipient(event.target.value)}>
            <option value="" disabled>Choose an agent</option>
            {pack?.recipients.map(row => <option key={row.thread} value={row.thread}>
              {row.name}{pack.recipients.some(other => other.thread !== row.thread && other.name === row.name) ? ` (${row.thread})` : ''}
            </option>)}
          </select>
        </label>
        {!options.packs.length && <p>No project Packs are available.</p>}
        {pack && !pack.recipients.length && <p>No eligible agents in this Pack.</p>}
        <label>Instruction (optional)
          <textarea maxLength={16000} rows={3} value={instruction} disabled={locked}
            onChange={event => setInstruction(event.target.value)} />
        </label>
      </>}
      {error && <p role="alert">{error}{locked && ' Keep this panel open and use Retry same send to check delivery without sending twice. Closing does not cancel an earlier send.'}</p>}
      {receipt && <p role="status">Sent to {agent?.name} in {pack?.name}.</p>}
      <div className="actions">
        <Button type="button" autoFocus onClick={dismiss} disabled={sending}>{locked ? 'Close' : 'Cancel'}</Button>
        {receipt ? <Button type="button" variant="default" onClick={() => openChat(receipt)}>Open chat</Button> :
          <Button type="submit" variant="default" disabled={!agent || sending}>
            {sending ? 'Sending…' : locked ? 'Retry same send' : 'Send'}
          </Button>}
      </div>
    </form>
  </Dialog>
}
