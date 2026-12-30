import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { useEffect, useRef, useState } from 'react'
import { FileText, Paperclip, UploadCloud, X } from 'lucide-react'
import { Dialog } from './Chrome'
import { api, type Row } from './cards'
import { Button } from './Button'
import { conversationName } from './CommandPalette'
import { sidebarFileThread, sidebarFileTargetAfterLeave } from './sidebar-file-drop'
import { attachmentType, uploadLimits } from '../runtime/upload-types'

function size(n: number) {
  return n < 1024
    ? n + ' B'
    : n < 1048576
      ? Math.ceil(n / 1024) + ' KB'
      : (n / 1048576).toFixed(1) + ' MB'
}
function message(e: unknown) {
  return (e as Error).message
}
function encoded(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1])
    r.onerror = () => reject(Error('Could not read ' + file.name))
    r.readAsDataURL(file)
  })
}
export function attachmentProblem(files: File[]) {
  try {
    if (!files.length || files.length > uploadLimits.count)
      throw Error('Choose one to eight files.')
    files.forEach((f) => attachmentType(f.name))
    if (
      files.some((f) => f.size > uploadLimits.each) ||
      files.reduce((total, f) => total + f.size, 0) > uploadLimits.total
    )
      throw Error('Choose up to 5 MB per file and 12 MB per batch.')
    return ''
  } catch (e) {
    return message(e)
  }
}
export async function encodeAttachments(files: File[]) {
  return Promise.all(
    files.map(async (f) => ({ name: f.name, bytes: await encoded(f) })),
  )
}
function DraftThumbnail({ file }: { file: File }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!attachmentType(file.name).startsWith('image/')) return
    const reader = new FileReader()
    reader.onload = () => setSrc(String(reader.result))
    reader.readAsDataURL(file.slice(0, file.size, attachmentType(file.name)))
    return () => {
      reader.onload = null
      reader.abort()
    }
  }, [file])
  return src ? <img src={src} alt="" /> : <FileText aria-hidden="true" />
}
export function DraftAttachments({
  files,
  busy,
  remove,
}: {
  files: File[]
  busy: boolean
  remove: (index: number) => void
}) {
  return (
    <ul className="draft-files" aria-label="Draft attachments">
      {files.map((file, i) => (
        <li key={i + '-' + file.name + '-' + file.lastModified}>
          <span className="draft-thumbnail">
            <DraftThumbnail
              key={file.name + file.size + file.lastModified}
              file={file}
            />
          </span>
          <span className="draft-file-info" tabIndex={0} title={file.name}>
            <strong title={file.name}>{file.name}</strong>
            <small>{size(file.size)}</small>
          </span>
          <button
            type="button"
            disabled={busy}
            aria-label={'Remove ' + file.name}
            onClick={() => remove(i)}
          >
            <X />
          </button>
        </li>
      ))}
    </ul>
  )
}
export async function designFiles(files: File[]) {
  if (
    files.length < 2 ||
    files.length > 4 ||
    files.some(
      (f) => f.size > 2000000 || attachmentType(f.name) !== 'image/png',
    )
  )
    throw Error('Choose two to four PNGs, up to 2 MB each.')
  return Promise.all(
    files.map(async (f) => ({ name: f.name, png: await encoded(f) })),
  )
}
export function useFileDrop(
  onFiles: (files: File[], thread?: string) => void,
  fail: (error: string) => void,
  zone?: string,
) {
  const [over, setOver] = useState<false | 'files' | 'credential'>(false)
  const [fileTarget, setFileTarget] = useState<string>()
  const handlers = useRef({ onFiles, fail })
  handlers.current = { onFiles, fail }
  useEffect(() => {
    let depth = 0
    const has = (e: DragEvent) => e.dataTransfer?.types.includes('Files') && !(e.target as Element)?.closest?.('[data-agent-builder-drop]')
    const reset = () => {
      depth = 0
      setFileTarget(undefined)
      setOver(false)
    }
    const target = (e: DragEvent) =>
      (e.target as Element)?.closest?.('[data-secret-drop]')
        ? 'credential'
        : 'files'
    const localOwnsDrop = (e: DragEvent) =>
      zone
        ? !(e.target as Element)?.closest?.(zone)
        : (e.target as Element)?.closest?.('[data-quick-agent-drop], [data-agent-builder-drop], [data-side-drop]')
    function indicate(e: DragEvent) {
      if (localOwnsDrop(e)) {
        reset()
        return
      }
      setOver(target(e))
      setFileTarget(sidebarFileThread(e.target))
    }
    function enter(e: DragEvent) {
      if (has(e)) {
        e.preventDefault()
        depth++
        indicate(e)
      }
    }
    function hover(e: DragEvent) {
      if (has(e)) {
        e.preventDefault()
        indicate(e)
        e.dataTransfer!.dropEffect = 'copy'
      }
    }
    function leave(e: DragEvent) {
      if (!has(e)) return
      if (--depth <= 0) reset()
      else setFileTarget(current => sidebarFileTargetAfterLeave(current, e.target, e.relatedTarget))
    }
    function drop(e: DragEvent) {
      reset()
      if (!has(e) || localOwnsDrop(e)) return
      e.preventDefault()
      const transfer = e.dataTransfer!,
        files = Array.from(transfer.files)
      if (
        Array.from(transfer.items).some(
          (i) => i.webkitGetAsEntry?.()?.isDirectory,
        )
      ) {
        handlers.current.fail(
          'Drop individual files. To index a folder, add a source in Toolkit.',
        )
        return
      }
      const secure = (e.target as Element)?.closest?.('[data-secret-drop]')
      if (secure) {
        const field = secure.querySelector<HTMLInputElement>('input[type=file]')
        if (
          !field ||
          field.disabled ||
          files.length !== 1 ||
          files[0].size > 65536
        ) {
          handlers.current.fail(
            'Choose one credential file up to 64 KiB in the Secrets card.',
          )
          return
        }
        field.files = transfer.files
        field.dispatchEvent(new Event('change', { bubbles: true }))
        return
      }
      if (document.querySelector('dialog[aria-label="Attach files"][open]'))
        return
      if (files.length) handlers.current.onFiles(files, sidebarFileThread(e.target))
    }
    window.addEventListener('dragenter', enter, true)
    window.addEventListener('dragover', hover, true)
    window.addEventListener('dragleave', leave, true)
    window.addEventListener('drop', drop, true)
    window.addEventListener('blur', reset)
    window.addEventListener('dragend', reset)
    return () => {
      window.removeEventListener('dragenter', enter, true)
      window.removeEventListener('dragover', hover, true)
      window.removeEventListener('dragleave', leave, true)
      window.removeEventListener('drop', drop, true)
      window.removeEventListener('blur', reset)
      window.removeEventListener('dragend', reset)
    }
  }, [])
  return { dropping: over, fileTarget }
}
export function DropHint({
  inline = false,
  credential = false,
}: {
  inline?: boolean
  credential?: boolean
}) {
  return (
    <div className={inline ? 'composer-drop-hint' : 'drop-hint'} role="status">
      <span>
        <UploadCloud />{' '}
        {inline
          ? 'Drop into this message'
          : credential
            ? 'Drop credential file'
            : 'Drop files here'}
      </span>
    </div>
  )
}
export function UploadSheet({
  files: initial,
  pack,
  data,
  thread,
  done,
  close,
}: {
  files: File[]
  pack: string
  data: PackSnapshotView
  thread: string
  done: (id: string) => void
  close: () => void
}) {
  const [files, setFiles] = useState(initial),
    [target, setTarget] = useState(thread || data.threads[0]?.id || ''),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  const lock = useRef(false),
    [key] = useState(() => crypto.randomUUID())
  const problem = attachmentProblem(files)
  async function save(variants: boolean) {
    if (lock.current || problem || !target) return
    lock.current = true
    setBusy(true)
    fail('')
    try {
      if (variants)
        await api.command('importDesigns', {
          pack,
          thread: target,
          files: await designFiles(files),
        })
      else
        await api.command('attachFiles', {
          pack,
          thread: target,
          key,
          files: await encodeAttachments(files),
        })
      done(target)
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  return (
    <Dialog
      label="Attach files"
      close={() => {
        if (!lock.current) close()
      }}
    >
      <div className="modal upload-sheet">
        <h2>Attach files</h2>
        <label>
          Conversation
          <select
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            disabled={busy}
          >
            {data.threads.map((t: Row) => (
              <option key={t.id} value={t.id}>
                {conversationName(t, data)}
              </option>
            ))}
          </select>
        </label>
        <ul className="file-list">
          {files.map((f, i) => (
            <li key={i}>
              <FileText />
              <span>
                {f.name}
                <small>{size(f.size)}</small>
              </span>
              <button
                aria-label={'Remove ' + f.name}
                disabled={busy}
                onClick={() => {
                  setFiles(files.filter((_, n) => n !== i))
                  fail('')
                }}
              >
                <X size={15} />
              </button>
            </li>
          ))}
        </ul>
        {(error || problem) && (
          <p className="failure" role="alert">
            {error || problem}
          </p>
        )}
        <div className="actions">
          <Button
            variant="default"
            disabled={busy || !!problem || !target}
            onClick={() => save(false)}
          >
            {busy ? 'Saving…' : 'Attach files'}
          </Button>
          {files.length >= 2 &&
            files.length <= 4 &&
            files.every((f) => /\.png$/i.test(f.name) && f.size <= 2000000) && (
              <Button disabled={busy || !!problem} onClick={() => save(true)}>
                Review as variants
              </Button>
            )}
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
function SentImage({ pack, event, hash, name }: { pack: string; event: Row; hash: string; name: string }) {
  const [src, setSrc] = useState('')
  const { id, thread } = event
  useEffect(() => {
    let active = true
    api
      .command('readAttachment', { pack, thread, event: id, hash })
      .then((file) => {
        if (active && file.type.startsWith('image/'))
          setSrc(`data:${file.type};base64,${file.bytes}`)
      })
      .catch(() => {
        // The filename button still opens the attachment dialog.
      })
    return () => {
      active = false
    }
  }, [pack, thread, id, hash])
  return src ? (
    <img src={src} alt={name} onError={() => setSrc('')} />
  ) : (
    <Paperclip size={17} />
  )
}

export function ChatAttachments({
  event,
  pack,
  addText,
  sendStored,
  sendToChief,
}: {
  event: Row
  pack: string
  addText?: (text: string) => void
  sendStored?: () => Promise<unknown>
  sendToChief?: () => void
}) {
  const [selected, select] = useState<Row | null>(null),
    [loaded, load] = useState<Row | null>(null),
    [sending, setSending] = useState(false),
    [error, fail] = useState('')
  useEffect(() => {
    let active = true
    if (selected)
      api
        .command('readAttachment', {
          pack,
          thread: event.thread,
          event: event.id,
          hash: selected.hash,
        })
        .then((f) => {
          if (active) load(f)
        })
        .catch((e) => {
          if (active) fail(message(e))
        })
    return () => {
      active = false
    }
  }, [pack, event.thread, event.id, selected])
  const text =
    loaded?.type.startsWith('text/') || loaded?.type === 'application/json'
      ? new TextDecoder()
          .decode(
            Uint8Array.from(atob(loaded!.bytes.slice(0, 32768)), (c) =>
              c.charCodeAt(0),
            ),
          )
          .slice(0, 6000)
      : null
  const isImage = (f: Row) => !!f.type?.startsWith('image/')
  const images = event.body.files.filter(isImage).length
  const file = (f: Row, i: number) => (
    <button
      key={`${pack}:${event.id}:${f.hash}:${i}`}
      className={isImage(f) ? 'sent-image-file' : undefined}
      onClick={() => {
        load(null)
        fail('')
        select(f)
      }}
    >
      {isImage(f) ? (
        <SentImage pack={pack} event={event} hash={f.hash} name={f.name} />
      ) : (
        <Paperclip size={17} />
      )}
      <span>
        {f.name}
        <small>{size(f.size)}</small>
      </span>
    </button>
  )
  return (
    <div className="attachments">
      {images > 1 && (
        <div className="sent-images" data-remainder={images % 3}>
          {event.body.files.map((f: Row, i: number) => isImage(f) && file(f, i))}
        </div>
      )}
      {event.body.files.map((f: Row, i: number) => !(images > 1 && isImage(f)) && file(f, i))}
      {sendStored && !event.task && !event.body.captionEvent && (
        <button disabled={sending} onClick={async () => {
          setSending(true)
          try { await sendStored() } finally { setSending(false) }
        }}>{sending ? 'Sending…' : 'Send to agent'}</button>
      )}
      {sendToChief && !event.task && !event.body.captionEvent && <button type="button" onClick={sendToChief}>Send to Chief</button>}
      {selected && (
        <Dialog label="Attachment preview" close={() => select(null)}>
          <div className="modal attachment-preview">
            <h2>{selected.name}</h2>
            <small>
              {size(selected.size)} · {selected.type}
            </small>
            {error && (
              <p role="alert" className="failure">
                {error}
              </p>
            )}
            {!loaded && !error && <p role="status">Opening file…</p>}
            {loaded?.type.startsWith('image/') && (
              <img
                alt={selected.name}
                src={'data:' + loaded.type + ';base64,' + loaded.bytes}
              />
            )}
            {text !== null && <pre>{text}</pre>}
            {text !== null && text.length === 6000 && (
              <small>Showing the first 6,000 characters.</small>
            )}
            <div className="actions">
              {text && addText && (
                <Button
                  onClick={() => {
                    select(null)
                    addText(text)
                  }}
                >
                  Add preview to message
                </Button>
              )}
              <Button
                onClick={() =>
                  api
                    .command('saveAttachment', {
                      pack,
                      thread: event.thread,
                      event: event.id,
                      hash: selected.hash,
                    })
                    .catch((e) => fail(message(e)))
                }
              >
                Save file…
              </Button>
              <Button onClick={() => select(null)}>Close</Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
