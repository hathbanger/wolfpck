import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from './api'
import { Button } from './Button'
import { Dialog } from './Chrome'

type Source = { conversation: string; message: string }
type Destination = { id: string; pack: string; thread: string; member: string; name: string; packName: string; kind: 'chief' | 'agent' }
type Options = {
  quote: { sender: string; text: string; channel: 'telegram'; direction: 'incoming' | 'outgoing'; delivery: 'confirmed' | 'unverified' }
  revision: string
  destinations: Destination[]
}
type Request = Source & { revision: string; key: string; destination: string; instruction: string }
type Receipt = { pack: string; thread: string; event: string; task: string }
type Result = Receipt | { status: 'target-unavailable-unreserved'; destinations: Destination[] }
export type ExternalForwardAttempt = { request: Request; options: Options; destination: Destination }

export function ExternalForward({ source, text, direction, pending, remember, close }: {
  source: Source
  text: string
  direction: Options['quote']['direction']
  pending?: ExternalForwardAttempt
  remember: (attempt?: ExternalForwardAttempt) => void
  close: () => void
}) {
  const [options, setOptions] = useState(pending?.options)
  const [destination, selectDestination] = useState(pending?.request.destination ?? '')
  const [instruction, setInstruction] = useState(pending?.request.instruction ?? '')
  const [attempt, setAttempt] = useState(pending)
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState<Receipt>()
  const [error, setError] = useState(pending ? 'The earlier send was not confirmed.' : '')
  const busy = useRef(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const submit = useRef<HTMLButtonElement>(null)
  const confirmation = useRef<HTMLParagraphElement>(null)
  const destinationSelect = useRef<HTMLSelectElement>(null)
  const moveFocus = useRef(false)
  const recipient = attempt?.destination ?? options?.destinations.find(row => row.id === destination)
  const { conversation, message } = source

  useEffect(() => {
    if (pending) return
    let live = true
    void api.command('externalForwardOptions', { conversation, message }).then((result: Options) => {
      if (!live) return
      if (result.quote.text !== text || result.quote.direction !== direction) {
        throw Error('This message changed. Close this panel and select it again.')
      }
      setOptions(result)
    }).catch((failure: Error) => { if (live) setError(failure.message) })
    return () => { live = false }
  }, [conversation, message, text, direction, pending])

  useEffect(() => {
    if (sending || !moveFocus.current) return
    moveFocus.current = false
    const target = receipt ? confirmation.current : attempt ? submit.current
      : !destinationSelect.current?.disabled ? destinationSelect.current : cancel.current
    target?.focus({ preventScroll: true })
  }, [sending, receipt, attempt])

  function dismiss() { if (!busy.current) close() }

  async function send(event: FormEvent) {
    event.preventDefault()
    if (busy.current || receipt || !options || !recipient) return
    const current = attempt ?? { options, destination: recipient, request: {
      conversation, message, revision: options.revision, key: crypto.randomUUID(), destination, instruction,
    } }
    busy.current = true
    moveFocus.current = true
    remember(current)
    setAttempt(current)
    setSending(true)
    setError('')
    try {
      const result: Result = await api.command('externalForwardSend', current.request)
      if ('status' in result) {
        if (result.status !== 'target-unavailable-unreserved' || !Array.isArray(result.destinations)) {
          throw Error('Unrecognized forwarding result.')
        }
        remember(undefined)
        setOptions({ ...options, destinations: result.destinations })
        selectDestination('')
        setAttempt(undefined)
        setError('That destination is no longer available. Nothing was sent. Choose another destination.')
      } else {
        if (!result.pack || !result.thread || !result.event || !result.task) throw Error('Missing forwarding receipt.')
        remember(undefined)
        setReceipt(result)
      }
    } catch (failure) {
      setError(`Wolfpack couldn’t confirm the send.${failure instanceof Error ? ` ${failure.message}` : ''}`)
    } finally {
      busy.current = false
      setSending(false)
    }
  }

  return <Dialog label="Forward message" className="external-forward-dialog" close={dismiss}>
    <form className="modal external-forward" onSubmit={send}>
      <h2>Forward message</h2>
      <p>Forward to a private Wolfpack chat.</p>
      {options ? <>
        <div>
          <strong>{options.quote.direction === 'outgoing' ? 'Reply' : 'Message'} from {options.quote.sender} · Telegram</strong>
          {options.quote.delivery === 'unverified' && <div>Delivery unverified</div>}
          <blockquote className="copied-quote" tabIndex={0}>{options.quote.text}</blockquote>
        </div>
        {!receipt && <>
          <label>Destination
            <select ref={destinationSelect} value={destination} disabled={!!attempt || !options.destinations.length}
              onChange={event => selectDestination(event.target.value)}>
              <option value="" disabled>Choose a private chat</option>
              {options.destinations.map(row => <option key={row.id} value={row.id}>
                {row.name}{row.kind === 'agent' && ' · Personal chat'} · {row.packName}
              </option>)}
            </select>
          </label>
          {!options.destinations.length && <p>No eligible private destinations.</p>}
          <label>Instruction (optional)
            <textarea rows={3} maxLength={16000} value={instruction} disabled={!!attempt} onChange={event => setInstruction(event.target.value)}/>
          </label>
        </>}
      </> : !error && <p role="status">Checking the message and loading destinations…</p>}
      {error && <p role="alert">{error}{attempt && ' Use Retry same send to check without changing the request. Closing this panel does not cancel the send.'}</p>}
      {receipt && <>
        <p ref={confirmation} tabIndex={-1} role="status">Forwarded to {recipient?.name} · {recipient?.packName}.</p>
        <details><summary>Receipt</summary><dl><dt>Event</dt><dd>{receipt.event}</dd><dt>Task</dt><dd>{receipt.task}</dd></dl></details>
      </>}
      <div className="actions">
        <Button type="button" ref={cancel} autoFocus onClick={dismiss} disabled={sending}>{receipt ? 'Done' : attempt ? 'Close' : 'Cancel'}</Button>
        {!receipt && <Button type="submit" ref={submit} variant="default" disabled={!recipient || sending}>
          {sending ? 'Forwarding…' : attempt ? 'Retry same send' : 'Forward'}
        </Button>}
      </div>
    </form>
  </Dialog>
}
