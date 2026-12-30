import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Camera, CircleArrowUp, Link2, MousePointer2, Paperclip, X } from 'lucide-react'
import { Button } from './Button'
import { Face } from './Chrome'
import { api, type Row } from './cards'
import { attachmentProblem, DraftAttachments, encodeAttachments } from './FileUploads'
import { attachmentType } from '../runtime/upload-types'
import { pointRecipientThread } from './point-recipient'
import type { PinnedWolfChat } from './pinned-wolves'
import { acceptsAvatarDrop } from './quick-drop'
import './quick-agent.css'

export type AgentMessageLink = {
  thread: string
  event: string
  sender: string
  text: string
  kind?: 'upload'
}
type Screenshot = { name: string; bytes: string }
type ChiefPreview = { revision: string; quote?: AgentMessageLink }
type ChiefReceipt = { pack: string; thread: string; event: string }
type ChiefRequest = { pack: string; key: string; revision: string; text?: string;
  linkedMessage?: { thread: string; event: string }; storedAttachment?: { thread: string; event: string };
  files?: { name: string; bytes: string }[] }
type ChiefAttempt = { request: ChiefRequest; quote?: AgentMessageLink }
type ChiefRecovery = { status: 'pending' | 'cancelled' } | { status: 'accepted'; receipt: ChiefReceipt }
const chiefRecipient = 'chief'
export type PointSelection = { id: string; pack: string; thread?: string } & (
  { item: { app: string; role: string; label: string }; picture?: never } |
  { picture: Screenshot; item?: never }
)
export function QuickAgent({
  pack,
  agents,
  threads,
  events,
  pinnedWolves,
  openPinnedChat,
  chat,
  link,
  discardLink,
  point,
  discardPoint,
  suspended,
  jump,
  openChief,
  sent,
}: {
  pack: string
  agents: Row[]
  threads: Row[]
  events: Row[]
  pinnedWolves?: readonly PinnedWolfChat[]
  openPinnedChat?: (thread: string) => void
  chat: boolean
  link?: AgentMessageLink
  discardLink?: () => void
  point?: PointSelection
  discardPoint?: () => void
  suspended?: boolean
  jump: (thread: string, event?: string) => void
  openChief?: (receipt: ChiefReceipt) => void
  sent: () => void
}) {
  const [open, setOpen] = useState(!!point)
  const [pointRecipient, setPointRecipient] = useState<string>()
  const [selected, setSelected] = useState(
    () =>
      localStorage.getItem('quick-agent:' + pack) ??
      agents.find((a) => a.name.toLowerCase() === 'dibs')?.id ??
      '',
  )
  const [draft, setDraft] = useState('')
  const [images, setImages] = useState<File[]>([])
  const [regionPreview, setRegionPreview] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const message = useRef<HTMLTextAreaElement>(null)
  const [capturing, setCapturing] = useState(false)
  const [sending, setSending] = useState(false)
  // A photo dropped on the avatar is saved to the chat at once; Send then sends that saved copy.
  const [upload, setUpload] = useState<{ key: string; thread: string; files: File[]; saved: boolean }>()
  const uploading = useRef(false)
  const [receipt, setReceipt] = useState('')
  const [error, setError] = useState('')
  const [previewDismissed, setPreviewDismissed] = useState(false)
  const [chiefPreview, setChiefPreview] = useState<ChiefPreview>()
  const [chiefAttempt, setChiefAttempt] = useState<ChiefAttempt>()
  const [chiefDelivered, setChiefDelivered] = useState<ChiefReceipt>()
  const [chiefRestored, setChiefRestored] = useState(false)
  const [chiefRestoreOpen, setChiefRestoreOpen] = useState(false)
  const [chiefReading, setChiefReading] = useState(true)
  const dispatching = useRef(false)
  const mounted = useRef(false)
  const choseChief = !!chiefAttempt || link?.kind === 'upload' || (point ? pointRecipient : selected) === chiefRecipient
  const sourceReference = link && { thread: link.thread, event: link.event }
  const linkedMessage = link?.kind !== 'upload' ? sourceReference : undefined
  const storedAttachment = link?.kind === 'upload' ? sourceReference : undefined
  const pointThread = point && pointRecipientThread(threads, point.thread, pointRecipient)
  const agent = point
    ? agents.find(a => a.id === pointThread?.owner)
    : agents.find(a => a.id === selected) ?? agents.find(a => a.name.toLowerCase() === 'dibs') ?? agents[0]
  const thread = point ? pointThread : threads.find(t => t.owner === agent?.id)
  function close() {
    if (sending || capturing) return
    setChiefRestoreOpen(false)
    if (point) discardPoint?.()
    else setOpen(false)
  }
  const latest = thread && events.findLast((event) =>
    event.thread === thread.id &&
    (event.author === 'owner' || event.author === agent?.id) &&
    !event.hidden && !event.body.heldReceipt &&
    !(event.body.draft && event.sent_task) &&
    ((event.kind === 'text' && typeof event.body.text === 'string' && event.body.text.trim()) ||
      (event.kind === 'upload' && !event.body.captionEvent)),
  )
  const preview = latest?.kind === 'upload' ? 'Attachment' : latest?.body.text.trim()
  useEffect(() => {
    if (link || point) {
      setOpen(true)
      setReceipt('')
      setError('')
      setRegionPreview(false)
    }
  }, [link, point])
  // Focus left on the linked message would let Backspace remove it from the chat.
  useEffect(() => { if (open && (link || point)) message.current?.focus() }, [open, link, point])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (!openChief || suspended) return
    let active = true
    setChiefReading(true)
    void (async () => {
      try {
        const saved: ChiefRequest | null = await api.command('chiefHandoffDraft', { action:'read', pack })
        if (!active || !saved) return
        setChiefAttempt({request:saved})
        setDraft(saved.text ?? '')
        setChiefRestored(true)
        setChiefRestoreOpen(true)
        const state: ChiefRecovery = await api.command('chiefIntakeStatus', {pack,key:saved.key})
        if (!active) return
        if (state.status === 'accepted') setChiefDelivered(state.receipt)
        if (state.status === 'cancelled') {
          await api.command('chiefHandoffDraft', {action:'finish',pack,key:saved.key})
          if (active) { setChiefAttempt(undefined); setChiefRestoreOpen(false); setChiefRestored(false); setDraft('') }
        }
      } catch (problem) {
        if (active) setError((problem as Error).message)
      } finally { if (active) setChiefReading(false) }
    })()
    return () => { active = false }
  }, [pack, !!openChief, suspended])
  useEffect(() => {
    setChiefPreview(undefined)
    if (!open || !openChief || chiefAttempt || (!link && !point)) return
    let active = true
    void api.command('chiefIntakeOptions', { pack, linkedMessage, storedAttachment }).then((preview: ChiefPreview | null) => {
      if (active) setChiefPreview(preview ?? undefined)
      if (active && storedAttachment && !preview) setError('Set up Chief in Command Center.')
    }).catch(error => { if (active && storedAttachment) setError(error.message) })
    return () => { active = false }
  }, [open, !!openChief, pack, link, point, chiefAttempt])
  useEffect(() => {
    if (suspended) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (!open && !chiefRestoreOpen) setPreviewDismissed(true)
      else close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [open, chiefRestoreOpen, sending, capturing, point, discardPoint, suspended])
  async function dropOnAvatar(files: File[]) {
    const busy = dispatching.current || uploading.current || capturing || !!chiefAttempt
    if (!agent || !thread || !acceptsAvatarDrop(files, busy)) return
    const next = [...images, ...files]
    setSelected(agent.id)
    setOpen(true)
    setReceipt('')
    setPreviewDismissed(true)
    const problem = attachmentProblem(next)
    if (problem) return setError(problem)
    const started = { key: crypto.randomUUID(), thread: thread.id, files: next }
    uploading.current = true
    setImages(next)
    setError('')
    setUpload({ ...started, saved: false })
    try {
      await api.command('attachFiles', {
        pack,
        thread: started.thread,
        key: started.key,
        files: await encodeAttachments(next),
      })
      setUpload({ ...started, saved: true })
      sent()
    } catch (error) {
      setUpload(undefined)
      setError((error as Error).message)
    } finally {
      uploading.current = false
    }
  }
  function addImages(files: File[]) {
    if (!files.length || sending || uploading.current || chiefAttempt) return
    const next = [...images, ...files]
    const problem = attachmentProblem(next)
    if (problem) return setError(problem)
    if (next.some((file) => !attachmentType(file.name).startsWith('image/')))
      return setError('Choose PNG, JPEG, WebP, or GIF images.')
    setImages(next)
    setError('')
    setReceipt('')
  }
  async function capture() {
    setCapturing(true)
    setError('')
    try {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
      const screenshot: Screenshot = await api.command('captureIntakeScreenshot')
      const bytes = Uint8Array.from(atob(screenshot.bytes), (char) => char.charCodeAt(0))
      addImages([new File([bytes], screenshot.name, { type: 'image/png' })])
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setCapturing(false)
    }
  }
  async function finishChief(key: string, accepted?: ChiefReceipt) {
    if (accepted && mounted.current)
      api.maintenanceStorage?.('saveNavigation', { pack:accepted.pack,thread:accepted.thread,page:'Chats',maintenance:false })
    await api.command('chiefHandoffDraft', { action:'finish',pack,key })
    if (!mounted.current) return
    setChiefAttempt(undefined)
    setChiefDelivered(undefined)
    setChiefRestored(false)
    setChiefRestoreOpen(false)
    setDraft('')
    setImages([])
    discardLink?.()
    discardPoint?.()
    setOpen(false)
    if (accepted) openChief?.(accepted)
  }
  async function recoverChief(discard: boolean) {
    if (!chiefAttempt || dispatching.current) return
    const {key} = chiefAttempt.request
    dispatching.current = true
    setSending(true)
    setError('')
    try {
      if (chiefDelivered) await finishChief(key,chiefDelivered)
      else if (discard) {
        const state: ChiefRecovery = await api.command('chiefIntakeCancel', {pack,key})
        if (state.status === 'accepted') setChiefDelivered(state.receipt)
        else if (state.status === 'cancelled') await finishChief(key)
      }
    } catch (problem) { setError((problem as Error).message) }
    finally { dispatching.current = false; setSending(false) }
  }
  async function send(event: FormEvent) {
    event.preventDefault()
    if (dispatching.current || uploading.current || chiefDelivered || (choseChief ? !openChief || chiefReading || !chiefPreview && !chiefAttempt : !agent || !thread) ||
        (!chiefAttempt && !draft.trim() && !images.length && !link && !point)) return
    dispatching.current = true
    setSending(true)
    setError('')
    const text =
      draft.trim() ||
      (point ? 'Help me understand the selected item.' : images.length
        ? 'Review the attached images and turn the visible feedback into an issue draft.'
        : 'Review the linked message and turn the feedback into an issue draft.')
    const args = {
      pack,
      thread: thread?.id,
      key: crypto.randomUUID(),
      linkedMessage,
    }
    try {
      const attachments = chiefAttempt ? [] : [...images]
      if (!chiefAttempt && point?.item) {
        const { app, role, label } = point.item
        attachments.push(new File([JSON.stringify({ app, role, label }, null, 2)], 'Desktop selection.txt', { type: 'text/plain' }))
      }
      if (!chiefAttempt && point?.picture) {
        const bytes = Uint8Array.from(atob(point.picture.bytes), char => char.charCodeAt(0))
        attachments.push(new File([bytes], point.picture.name, { type: 'image/png' }))
      }
      const problem = attachments.length && attachmentProblem(attachments)
      if (problem) throw Error(problem)
      if (choseChief && openChief) {
        const request: ChiefRequest = chiefAttempt?.request ?? {
          pack, linkedMessage, storedAttachment, key: args.key, revision: chiefPreview!.revision, text: draft.trim(),
          ...(attachments.length && { files: await encodeAttachments(attachments) }),
        }
        if (!chiefAttempt) {
          const saved: ChiefRequest = await api.command('chiefHandoffDraft', {action:'stage',pack,key:request.key,request})
          if (saved.key !== request.key) {
            setChiefAttempt({request:saved})
            setDraft(saved.text ?? '')
            setChiefRestored(true)
            setError('An earlier Chief forward is still pending. Check it before starting another.')
            return
          }
          setChiefAttempt({request, quote:chiefPreview?.quote ?? link})
        }
        const accepted: ChiefReceipt = await api.command('chiefIntakeSend', request)
        if (mounted.current) await finishChief(request.key,accepted)
        return
      }
      if (!linkedMessage && !point && upload?.saved && upload.files === images && upload.thread === thread!.id)
        await api.command('sendStoredAttachment', { pack, thread: upload.thread, event: upload.key, caption: text })
      else if (attachments.length)
        await api.command('attachFiles', {
          ...args,
          caption: text,
          files: await encodeAttachments(attachments),
          send: true,
        })
      else await api.command('message', { ...args, text })
      setDraft('')
      setImages([])
      setUpload(undefined)
      discardLink?.()
      discardPoint?.()
      setReceipt(thread!.id)
      if (point) { setOpen(false); jump(thread!.id) }
      sent()
    } catch (error) {
      setError((error as Error).message)
    } finally {
      dispatching.current = false
      setSending(false)
    }
  }
  const canShowPanel = !(chiefAttempt && !openChief) && (!!point || !!(agent && thread) || !!chiefPreview || !!chiefAttempt)
  const showPanel = canShowPanel && !capturing && (open || chiefRestoreOpen)
  const hasCorner = !window.wolfpack?.macWindowControls && !point
  const showPins = hasCorner && !showPanel && !capturing && !!pinnedWolves?.length
  if (!showPanel && !showPins && !(hasCorner && canShowPanel)) return null
  // Only windows with a launcher need to keep its gutter behind dialogs.
  if (suspended) return hasCorner ? <span className="quick-agent-space" hidden /> : null
  const selectedQuote = choseChief ? chiefAttempt ? chiefAttempt.quote : chiefPreview?.quote ?? link : link
  return (
    <aside
      className={'quick-agent' + (chat ? ' in-chat' : '')}
      aria-label={showPins ? 'Pinned wolves' : 'Quick agent'}
    >
      {showPanel && (
        <section
          className={'quick-agent-panel' + (point ? ' point-chat-panel' : '')}
          id="quick-agent-panel"
          aria-label={point ? 'Point & Chat' : undefined}
          data-quick-agent-drop
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return
            event.preventDefault()
            event.dataTransfer.dropEffect = sending ? 'none' : 'copy'
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return
            event.preventDefault()
            if (Array.from(event.dataTransfer.items).some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
              setError('Drop individual image files, not folders.')
              return
            }
            addImages(Array.from(event.dataTransfer.files))
          }}
        >
          <header>
            <label>
              {!choseChief && agent && <Face agent={agent} />}
              <select
                aria-label="Choose agent"
                value={choseChief ? chiefRecipient : agent?.id ?? ''}
                disabled={sending || !!chiefAttempt || !!storedAttachment}
                onChange={(event) => {
                  if (point) return setPointRecipient(event.target.value)
                  setSelected(event.target.value)
                  if (event.target.value !== chiefRecipient) localStorage.setItem(
                    'quick-agent:' + pack,
                    event.target.value,
                  )
                }}
              >
                {point && <option value="" disabled>Choose an agent</option>}
                {(chiefPreview || chiefAttempt || storedAttachment) && <option value={chiefRecipient}>Chief</option>}
                {!storedAttachment && agents.filter(a => !point || threads.some(t => t.owner === a.id)).map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              aria-label="Close quick agent"
              disabled={sending}
              onClick={close}
            >
              <X size={18} />
            </button>
          </header>
          <form onSubmit={send}>
            <textarea
              ref={message}
              aria-label="Quick message"
              placeholder={point ? 'What should the agent do with this?' : 'What did you notice?'}
              maxLength={16000}
              disabled={sending || !!chiefAttempt}
              value={chiefAttempt?.request.text ?? draft}
              onChange={(event) => {
                setDraft(event.target.value)
                setReceipt('')
              }}
            />
            {selectedQuote && (
              <div className="quick-agent-link">
                <Link2 size={15} />
                <span>
                  {selectedQuote.sender} · {selectedQuote.text}
                </span>
                <button
                  type="button"
                  onClick={discardLink}
                  disabled={sending || !!chiefAttempt}
                  aria-label="Remove linked message"
                >
                  <X size={14} />
                </button>
              </div>
            )}
            {point && !chiefRestored && <div className="quick-agent-link quick-agent-selection">
              {point.item ? <>
                <MousePointer2 size={16} aria-hidden="true" />
                <span title={point.item.label}><strong>{point.item.app}</strong> · {point.item.label}</span>
              </> : <button className="quick-agent-region" type="button" aria-expanded={regionPreview} onClick={() => setRegionPreview(open => !open)}>
                <img alt="Selected screen region" src={'data:image/png;base64,' + point.picture.bytes} />
                <span>Screen selection</span>
              </button>}
              <button type="button" disabled={sending || !!chiefAttempt} onClick={discardPoint} aria-label="Remove screen selection"><X size={14} /></button>
            </div>}
            {point?.picture && regionPreview && (
              <img className="quick-agent-region-preview" alt="Full selected screen region" src={'data:image/png;base64,' + point.picture.bytes} />
            )}
            {!!chiefAttempt?.request.files?.length && <p>
              {chiefAttempt.request.files.map(file=>file.name).join(', ')}
            </p>}
            {upload && upload.files === images && (
              <p role="status">{upload.saved ? 'Uploaded. Not sent yet.' : 'Uploading…'}</p>
            )}
            {!chiefAttempt && images.length > 0 && (
              <DraftAttachments
                files={images}
                busy={sending || upload?.saved === false || !!chiefAttempt}
                remove={(index) => {
                  setImages((files) => files.filter((_, i) => i !== index))
                  setError('')
                }}
              />
            )}
            {error && <p role="alert">{error}</p>}
            {chiefDelivered && <p role="status">Forwarded to Chief.</p>}
            {chiefRestored && !chiefDelivered && !error && <p role="status">Chief forward pending.</p>}
            {receipt && (
              <div className="quick-agent-receipt" role="status">
                Sent{' '}
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    jump(receipt)
                  }}
                >
                  Open chat
                </button>
              </div>
            )}
            <footer>
              {chiefDelivered ? <Button type="button" variant="default" disabled={sending} onClick={() => void recoverChief(false)}>Open in Chief</Button> : <>
              {chiefAttempt && <Button type="button" disabled={sending || chiefReading} onClick={() => void recoverChief(true)}>Discard forward</Button>}
              {!chiefAttempt && <>
              <input
                ref={picker}
                type="file"
                hidden
                multiple
                accept=".png,.jpg,.jpeg,.webp,.gif"
                aria-label="Choose images"
                onChange={(event) => {
                  addImages(Array.from(event.currentTarget.files ?? []))
                  event.currentTarget.value = ''
                }}
              />
              <Button type="button" disabled={sending || !!chiefAttempt} onClick={() => picker.current?.click()}>
                <Paperclip size={15} /> Add images
              </Button>
              {!point && <Button onClick={() => void capture()} disabled={sending || !!chiefAttempt} type="button">
                <Camera size={15} /> Capture screenshot
              </Button>}
              </>}
              <Button
                variant="default"
                type="submit"
                disabled={(choseChief ? !openChief || chiefReading || !chiefPreview && !chiefAttempt : !agent || !thread) || sending || upload?.saved === false ||
                  (!chiefAttempt && !draft.trim() && !images.length && !link && !point)}
              >
                <CircleArrowUp size={16} /> {sending ? 'Sending…' : chiefAttempt ? 'Retry same send' : 'Send'}
              </Button>
              </>}
            </footer>
          </form>
        </section>
      )}
      {showPins && (
        <div className="quick-agent-roster quick-agent-pins">
          {pinnedWolves?.map(({ agent: member, thread: destination }) => (
            <button
              key={member.id}
              className="quick-agent-trigger quick-agent-recipient"
              type="button"
              title={destination ? member.name : `${member.name} · Chat unavailable`}
              aria-label={destination ? `Open pinned chat with ${member.name}` : `${member.name} · Chat unavailable`}
              disabled={!destination}
              onClick={() => { if (destination) openPinnedChat?.(destination) }}
            >
              <Face agent={member} />
            </button>
          ))}
        </div>
      )}
      {hasCorner && !capturing && agent && (
        <div
          className="quick-agent-launcher"
          onPointerEnter={() => setPreviewDismissed(false)}
        >
          <button
            className="quick-agent-trigger"
            type="button"
            aria-expanded={open}
            aria-controls="quick-agent-panel"
            aria-describedby={!open && !previewDismissed ? 'quick-agent-preview' : undefined}
            data-quick-agent-drop
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault()
              if (Array.from(event.dataTransfer.items).some((item) => item.webkitGetAsEntry?.()?.isDirectory)) return
              void dropOnAvatar(Array.from(event.dataTransfer.files))
            }}
            onFocus={() => setPreviewDismissed(false)}
            onClick={() => {
              setPreviewDismissed(true)
              setOpen((value) => !value)
            }}
            aria-label={'Quick message to ' + agent.name}
          >
            <Face agent={agent} />
          </button>
          {!open && !previewDismissed && (
            <div id="quick-agent-preview" className="quick-agent-preview" role="tooltip">
              <div className="quick-agent-preview-bubble">
                <strong>{agent.name} · Latest chat</strong>
                <span>{preview ? (latest?.author === 'owner' ? 'You: ' : '') + preview : 'No messages yet'}</span>
              </div>
            </div>
          )}
          {!open && !showPins && !previewDismissed && (
            <div className="quick-agent-roster" role="group" aria-label="Quick message recipients">
              {agents.map((member) => (
                <button
                  key={member.id}
                  className="quick-agent-trigger quick-agent-recipient"
                  type="button"
                  title={member.name}
                  aria-label={'Choose ' + member.name + ' for quick message'}
                  onClick={() => {
                    setSelected(member.id)
                    localStorage.setItem('quick-agent:' + pack, member.id)
                    setReceipt('')
                    setError('')
                    setPreviewDismissed(true)
                    setOpen(true)
                  }}
                >
                  <Face agent={member} />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
