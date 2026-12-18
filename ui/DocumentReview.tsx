import React, { useEffect, useState } from 'react'
import { startVisibleRefresh } from './visible-interval'
import { FilePenLine, ArrowUpRight } from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'

export function DocumentReview({
  pack,
  thread,
  operation,
  act,
  openNote,
}: {
  pack: string
  thread: string
  operation: Row
  act: (op: string, args: Row) => Promise<any>
  openNote: (id: string) => void
}) {
  const { id, args, state } = operation
  const [view, setView] = useState<Row | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<{
    base: string
    name: string
    text: string
  } | null>(null)
  const [epoch, refresh] = useState(0)
  useEffect(() => {
    if (state !== 'pending') return
    return startVisibleRefresh(async (isCurrent) => {
      try {
        const v = await api.command('documentReview', { pack, thread, id })
        if (isCurrent()) {
          setView(v)
          setError('')
        }
      } catch {
        if (isCurrent()) setError('Couldn’t open this review.')
      }
    }, 2000, { pack, refreshOnWake: true })
  }, [pack, thread, id, state, epoch])
  const current = view?.current
  const stale =
    !!draft && (current?.head !== draft.base || current?.name !== draft.name)
  function edit() {
    if (current)
      setDraft({
        base: current.head,
        name: current.name,
        text: view?.changed ? view.merged : view?.proposed,
      })
  }
  async function decide(dismiss = false) {
    if (busy) return
    setBusy(true)
    try {
      const result = await act(
        'decideDocument',
        dismiss
          ? { thread, id, dismiss: true }
          : {
              thread,
              id,
              key: crypto.randomUUID(),
              base: draft?.base ?? args.base,
              name: draft?.name ?? args.name,
              text: draft?.text ?? view?.proposed,
              reviewed: !!draft,
            },
      )
      if (result?.status === 'changed') {
        refresh((n) => n + 1)
        setError('The note changed. Review its latest version.')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card document-review" aria-label="Document edit">
      <header>
        <FilePenLine size={17} />
        <h3>{(current?.name ?? args.name).replace(/\.md$/i, '')}</h3>
        <button
          onClick={() => openNote(args.doc)}
          aria-label="Open shared note"
        >
          <ArrowUpRight size={16} />
        </button>
      </header>
      {state !== 'pending' ? (
        <small>
          {state === 'completed'
            ? 'Edit saved'
            : state === 'denied'
              ? 'Dismissed'
              : state}
        </small>
      ) : (
        <>
          {error && <p role="alert">{error}</p>}
          {view && (
            <>
              <small>
                {args.end < args.start
                  ? 'Insert before line ' + args.start
                  : args.start === args.end
                    ? 'Change to line ' + args.start
                    : 'Changes to lines ' + args.start + '–' + args.end}
              </small>
              <div className="document-patch" aria-label="Proposed changes">
                {args.end >= args.start && (
                  <pre aria-label="Removed lines">
                    <span aria-hidden="true">−</span>
                    {view.removed}
                  </pre>
                )}
                {args.replacement && (
                  <pre aria-label="Added lines">
                    <span aria-hidden="true">+</span>
                    {args.replacement}
                  </pre>
                )}
              </div>
              {!current ? (
                <p>The original note is unavailable.</p>
              ) : (
                view.changed && (
                  <p role="status">
                    This note changed after the request. Compare the current
                    text with the proposal.
                  </p>
                )
              )}
              {view.captured && (
                <details>
                  <summary>Concurrent file edit</summary>
                  <pre>{view.captured}</pre>
                </details>
              )}
              {draft && current && (
                <>
                  {view.changed && (
                    <details open>
                      <summary>Current Markdown</summary>
                      <pre>{current.body}</pre>
                    </details>
                  )}
                  <label>
                    Markdown to save
                    <textarea
                      value={draft.text}
                      onChange={(e) =>
                        setDraft({ ...draft, text: e.target.value })
                      }
                      rows={7}
                    />
                  </label>
                  {stale && (
                    <p role="status">
                      Another edit arrived. Your draft is still here.{' '}
                      <button
                        onClick={() =>
                          setDraft({
                            ...draft,
                            base: current.head,
                            name: current.name,
                          })
                        }
                      >
                        I’ve compared the latest text
                      </button>
                    </p>
                  )}
                </>
              )}
              <footer>
                {current && (draft || !view.changed) && (
                  <Button
                    variant="default"
                    disabled={busy || stale || draft?.text === current.body}
                    onClick={() => decide()}
                  >
                    {draft ? 'Save reviewed edit' : 'Accept edit'}
                  </Button>
                )}
                {current && !draft && (
                  <Button
                    variant={view.changed ? 'default' : 'outline'}
                    disabled={busy}
                    onClick={edit}
                  >
                    {view.changed ? 'Review changes' : 'Edit proposal'}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => decide(true)}
                >
                  Dismiss
                </Button>
              </footer>
            </>
          )}
          {!view && <small role="status">Opening review…</small>}
        </>
      )}
    </section>
  )
}
