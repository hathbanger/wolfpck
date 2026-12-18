import { displayTime } from './display-time'
import { startVisibleInterval } from './visible-interval'
import React, { useEffect, useRef, useState } from 'react'
import { History, NotebookPen } from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { noteFilename } from '../runtime/note-links'

const when = (at: number) =>
  displayTime(at)
export function PrivateNotebook({
  pack,
  member,
  name,
  packName,
  head,
  working = false,
}: {
  pack: string
  member: string
  name: string
  head: string
  packName: string
  working?: boolean
}) {
  const label = working ? 'Working note' : 'Private note'
  const notebookTitle = working ? 'Working note' : 'Private notebook'
  const [note, read] = useState<Row | null>(null)
  const [mode, setMode] = useState<'view' | 'edit' | 'share'>('view')
  const [draft, write] = useState('')
  const [base, setBase] = useState('')
  const [compare, setCompare] = useState<Row | null>(null)
  const [history, showHistory] = useState(false)
  const [title, setTitle] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, status] = useState('')
  const [error, fail] = useState('')
  const viewing = useRef(true)
  viewing.current = mode === 'view' && (!note || note.version === note.head)
  useEffect(() => {
    if (!viewing.current) return
    let live = true,
      pending = false
    async function load() {
      if (!viewing.current || pending) return
      pending = true
      try {
        const v = await api.command('readMemory', { pack, id: member, working })
        if (live && viewing.current) read(v)
      } catch (e) {
        if (live) fail((e as Error).message)
      } finally {
        pending = false
      }
    }
    void load()
    const stopPolling = working ? startVisibleInterval(() => void load(), 3000, { pack }) : undefined
    return () => {
      live = false
      stopPolling?.()
    }
  }, [pack, member, head, mode, working])
  async function perform(fn: () => Promise<void>) {
    setBusy(true)
    fail('')
    status('')
    try {
      await fn()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  function edit() {
    setMode('edit')
    showHistory(false)
    setCompare(null)
    write(note!.text)
    setBase(note!.head)
    fail('')
    status('')
  }
  async function save(text: string, expected: string) {
    try {
      const updated = await api.command('saveMemory', {
        pack,
        id: member,
        working,
        base: expected,
        text,
      })
      read(updated)
      setMode('view')
      setCompare(null)
      status(text ? label + ' saved' : label + ' cleared for future turns')
    } catch (e) {
      const current = await api.command('readMemory', {
        pack,
        id: member,
        working,
      })
      if (current.head !== expected) {
        setCompare(current)
        setMode('edit')
        write(text)
        setBase(expected)
      }
      throw e
    }
  }
  const latest = note?.version === note?.head
  return (
    <section aria-label={notebookTitle} className="private-notebook">
      <div className="notebook-heading">
        <h4>
          <NotebookPen size={14} />
          {notebookTitle}
        </h4>
        {note && mode === 'view' && (
          <button
            className="kb-icon"
            aria-label={label + ' history'}
            aria-expanded={history}
            onClick={() => showHistory(!history)}
          >
            <History size={15} />
          </button>
        )}
      </div>
      {note && (
        <>
          {mode === 'view' && (
            <>
              {history && (
                <label>
                  Version
                  <select
                    aria-label={label + ' version'}
                    disabled={busy}
                    value={note.version}
                    onChange={(e) => {
                      const version = e.target.value
                      void perform(async () => {
                        read(
                          await api.command('readMemory', {
                            pack,
                            id: member,
                            working,
                            version,
                          }),
                        )
                      })
                    }}
                  >
                    {note.history.map((v: Row, i: number) => (
                      <option key={v.id} value={v.id}>
                        {i === 0
                          ? 'Current'
                          : 'Version ' + (note.history.length - i)}{' '}
                        · {v.empty ? 'Empty' : v.author} · {when(v.at)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {working && note.text && (
                <p className="notebook-credit">
                  {note.author} · {when(note.at)}
                  {note.stale ? ' · Source changed. Review before reuse.' : ''}
                </p>
              )}
              {note.text ? (
                <pre className="notebook-text">{note.text}</pre>
              ) : (
                <p>
                  {latest
                    ? working
                      ? name +
                        ' keeps task notes here. Use /note in your personal chat.'
                      : 'A note for your one-on-one chats with ' + name + '.'
                    : 'This version is empty.'}
                </p>
              )}
              <div className="actions">
                {latest && (
                  <Button disabled={busy} onClick={edit}>
                    {(note.text ? 'Edit ' : 'Add ') + label.toLowerCase()}
                  </Button>
                )}
                {latest && !!note.text.trim() && !note.stale && (
                  <Button
                    disabled={busy}
                    variant="ghost"
                    onClick={() => {
                      setTitle(
                        name
                          .replace(/[^\w -]/g, '')
                          .slice(0, 68)
                          .trim() + (working ? ' working note' : ' notes'),
                      )
                      setKey(crypto.randomUUID())
                      setMode('share')
                      showHistory(false)
                      status('')
                      fail('')
                    }}
                  >
                    Share a copy…
                  </Button>
                )}
                {!!note.text && !note.stale && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        if (
                          await api.command('exportMemory', {
                            pack,
                            id: member,
                            working,
                            version: note.version,
                          })
                        )
                          status('Exported Markdown')
                      })
                    }
                  >
                    Export…
                  </Button>
                )}
                {!latest && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void perform(async () =>
                        read(
                          await api.command('readMemory', {
                            pack,
                            id: member,
                            working,
                          }),
                        ),
                      )
                    }
                  >
                    Return to current
                  </Button>
                )}
              </div>
            </>
          )}
          {mode === 'edit' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void perform(() => save(draft, base))
              }}
            >
              <label>
                {label}
                <textarea
                  autoFocus
                  aria-label={label}
                  maxLength={working ? 2400 : 8000}
                  rows={5}
                  value={draft}
                  onChange={(e) => write(e.target.value)}
                />
              </label>
              <p>
                Changes apply to future one-on-one turns. Earlier versions stay
                in history.
              </p>
              {compare && (
                <div>
                  <strong>Current saved version</strong>
                  <pre className="notebook-text">{compare.text || 'Empty'}</pre>
                  <Button
                    type="button"
                    onClick={() => {
                      setBase(compare.head)
                      read(compare)
                      setCompare(null)
                      fail('')
                    }}
                  >
                    Use current version as base
                  </Button>
                </div>
              )}
              <div className="actions">
                <Button
                  type="submit"
                  variant="default"
                  disabled={
                    busy || !!compare || (draft === note.text && !note.stale)
                  }
                >
                  {'Save ' + label.toLowerCase()}
                </Button>
                {!!note.text && (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy || !!compare}
                    onClick={() => void perform(() => save('', base))}
                  >
                    Clear note
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    if (compare) read(compare)
                    setCompare(null)
                    setMode('view')
                    fail('')
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
          {mode === 'share' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void perform(async () => {
                  const file = title.trim() + '.md'
                  if (!noteFilename.test(file))
                    throw Error(
                      'Use letters, numbers, spaces, hyphens or underscores in the title.',
                    )
                  await api.command('shareMemory', {
                    pack,
                    id: member,
                    working,
                    version: note.version,
                    name: file,
                    key,
                  })
                  setMode('view')
                  status('Shared ' + file + ' in ' + packName)
                })
              }}
            >
              <p>
                Agents in {packName} can search this copy. Later private edits
                leave it as saved.
              </p>
              <pre className="notebook-text">{note.text}</pre>
              <label>
                Shared note title
                <input
                  required
                  maxLength={80}
                  autoFocus
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value)
                    setKey(crypto.randomUUID())
                  }}
                />
              </label>
              <div className="actions">
                <Button variant="default" disabled={busy}>
                  Create shared copy
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  variant="ghost"
                  onClick={() => {
                    setMode('view')
                    fail('')
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </>
      )}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  )
}
