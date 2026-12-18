import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowUp,
  ArrowUpRight,
  ArrowDownRight,
  Sparkles,
  Eraser,
  Shuffle,
  X,
  ChevronDown,
  Compass,
  FileText,
  LibraryBig,
  MessagesSquare,
  Sprout,
  Network,
  Route,
} from 'lucide-react'
import type {
  LibraryEvidence,
  LibraryExchange,
  LibraryNext,
  LibraryQuestion,
  librarianDesk,
} from '../runtime/librarian'
import { api } from './cards'
import { Button } from './Button'
import { isProjectDocument } from '../runtime/project-doc-link'
import './librarian.css'

const topics = [
  { name: 'Get oriented', Icon: Compass },
  { name: 'How it works', Icon: Route },
  { name: 'Explore connections', Icon: Network },
  { name: 'Hunches', Icon: Sparkles },
] as const
const nextStyle: Record<LibraryNext['kind'], { label: string; Icon: typeof Compass }> = {
  deeper: { label: 'Deeper', Icon: ArrowDownRight },
  sideways: { label: 'Sideways', Icon: Shuffle },
  tidy: { label: 'Tidy up', Icon: Eraser },
  wild: { label: 'A hunch', Icon: Sparkles },
}
const message = (e: unknown) =>
  String(e instanceof Error ? e.message : e)

function Sources({
  sources,
  read,
}: {
  sources: LibraryEvidence[]
  read: (path: string) => void
}) {
  return (
    <div className="desk-sources">
      {sources.map((s) =>
        s.kind === 'document' ? (
          <button
            key={s.key}
            title={s.paths[0]}
            onClick={() => read(s.paths[0])}
          >
            <FileText size={13} />
            {s.title}
            {s.archived ? <small className="desk-source-age">archived</small> : s.updated ? <small className="desk-source-age" title={'Last updated ' + s.updated}>{s.updated}</small> : null}
            <ArrowUpRight size={12} />
          </button>
        ) : (
          <details key={s.key}>
            <summary>
              <Network size={13} />
              {s.title}
              <ChevronDown size={12} />
            </summary>
            <pre>{s.detail}</pre>
            {s.paths.filter(isProjectDocument).map((path) => (
              <button key={path} onClick={() => read(path)}>
                <FileText size={13} />
                {path}
              </button>
            ))}
          </details>
        ),
      )}
    </div>
  )
}

export function Librarian({
  pack,
  name,
  draft,
  setDraft,
  talking,
  show,
  close,
  returnToChief,
  subject,
  filtered,
  garden,
  question,
  read,
  edit,
}: {
  pack: string
  draft: string
  setDraft: (s: string) => void
  name: string
  talking: boolean
  show: () => void
  close: () => void
  returnToChief?: () => void
  subject: string
  garden: (id: string) => void
  question?: {
    id: string
    text: string
    path: string
    cleanup?: boolean
    folder?: string
  }
  filtered: boolean
  read: (path: string) => void
  edit: () => void
}) {
  const [desk, setDesk] = useState<Awaited<ReturnType<typeof librarianDesk>>>()
  const [chat, setChat] = useState<LibraryExchange[]>([])
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false)
  const [error, fail] = useState(''),
    [deckError, failDeck] = useState('')
  const [more, expand] = useState(false),
    [pick, setPick] = useState(false),
    [attempt, retry] = useState(0)
  const [generation, reload] = useState(0)
  const input = useRef<HTMLTextAreaElement>(null),
    end = useRef<HTMLDivElement>(null),
    lock = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const [offset, rotate] = useState(0)
  useEffect(() => {
    const panel = dialog.current
    if (talking && panel && !panel.open) {
      panel.showModal()
      input.current?.focus({ preventScroll: true })
      if (chat.length) end.current?.scrollIntoView({ block: 'nearest' })
    }
    if (!talking && panel?.open) panel.close()
  }, [talking])
  const scrollOnReply = useRef(false)
  useEffect(() => {
    let live = true
    let refreshing = false
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      if (refreshing) return
      refreshing = true
      clearTimeout(timer)
      try {
        const data: Awaited<ReturnType<typeof librarianDesk>> =
          await api.command('librarianDesk', { pack })
        if (!live) return
        setDesk(data)
        failDeck('')
        if (data.generating) {
          const questions = await api.command('librarianQuestions', { pack })
          if (live) setDesk({ ...data, questions, generating: false })
        }
        if (live && data.indexing) timer = setTimeout(load, 15000)
      } catch (e) {
        if (live) failDeck(message(e))
      } finally {
        refreshing = false
      }
    }
    void load()
    window.addEventListener('focus', load)
    return () => {
      live = false
      clearTimeout(timer)
      window.removeEventListener('focus', load)
    }
  }, [pack, generation])
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const saved: LibraryExchange[] = await api.command('librarianHistory', {
          pack,
        })
        if (!live || lock.current) return
        setChat(saved)
        setReady(true)
        const pending = saved.some((m) => m.pending)
        setBusy(pending)
        if (pending) timer = setTimeout(load, 1200)
      } catch (e) {
        if (live) fail(message(e))
      }
    }
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [pack, attempt])
  useEffect(() => {
    if (dialog.current?.open && scrollOnReply.current)
      end.current?.scrollIntoView({ block: 'nearest' })
  }, [chat])
  async function send(
    question: string,
    keys: string[] = [],
    id = crypto.randomUUID() as string,
    cleanup = false,
    folder = '',
  ) {
    question = question.trim()
    if (!question || lock.current || busy || !ready || !desk?.configured) return
    lock.current = true
    scrollOnReply.current = true
    setBusy(true)
    fail('')
    setDraft('')
    setPick(false)
    setChat((rows) => [
      ...rows.filter((r) => r.id !== id),
      { id, question, answer: '', notes: '', next: [], sources: [], pending: true },
    ])
    try {
      setChat(
        await api.command('librarianAsk', {
          pack,
          id,
          question,
          cleanup,
          folder,
          keys: [
            ...new Set([
              ...(!cleanup && subject ? ['doc/' + subject] : []),
              ...keys,
            ]),
          ].slice(0, 5),
        }),
      )
      return true
    } catch (e) {
      fail(message(e))
      setChat((rows) =>
        rows.map((r) => (r.id === id ? { ...r, pending: false } : r)),
      )
    } finally {
      lock.current = false
      setBusy(false)
      if (dialog.current?.open) input.current?.focus({ preventScroll: true })
    }
  }
  const started = chat.length > 0,
    disabled = busy || !ready || !desk?.configured
  const asked = useRef('')
  useEffect(() => {
    if (!talking || !question || disabled || asked.current === question.id)
      return
    asked.current = question.id
    if (question.cleanup) void reviewDocs(question.id, question)
    else void send(question.text, ['doc/' + question.path], question.id)
  }, [talking, question, disabled])
  async function reviewDocs(
    id = crypto.randomUUID() as string,
    fromGarden?: { text: string; folder?: string },
  ) {
    try {
      if (desk?.cleanup === 'enable') {
        await api.command('enableLibraryCleanup', { pack })
        setDesk({ ...desk, cleanup: 'ready' })
      }
      const saved = await send(
        fromGarden?.text ||
          'Which documentation overlaps, and what should we consolidate or keep?',
        [],
        id,
        true,
        fromGarden?.folder,
      )
      if (saved && fromGarden && dialog.current?.open) garden(id)
    } catch (e) {
      fail(message(e))
    }
  }
  const questions = desk?.questions ?? []
  const hasMore = topics.some(
    (t) => questions.filter((q) => q.topic === t.name).length > 3,
  )
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    void send(draft)
  }
  const grouped = [topics[1], topics[3], topics[2], topics[0]].map((t) =>
    questions.filter((q) => q.topic === t.name),
  )
  const queue = Array.from(
    { length: Math.max(0, ...grouped.map((g) => g.length)) },
    (_, i) => grouped.flatMap((g) => (g[i] ? [g[i]] : [])),
  ).flat()
  const featured = queue.length ? queue[offset % queue.length] : undefined
  return (
    <>
      {!filtered && (
        <article
          className="runbook-card librarian-card"
          onClick={(e) => {
            if (!(e.target as Element).closest('button')) show()
          }}
        >
          <div className="runbook-tab">
            <LibraryBig size={14} /> Librarian
          </div>
          <div className="runbook-sheet">
            <h2>
              <button
                onClick={() => {
                  show()
                  if (featured && !disabled)
                    void send(featured.text, featured.keys)
                }}
              >
                {featured?.text || 'Where would you like to start?'}
              </button>
            </h2>
            {featured && (
              <button
                className="desk-next"
                aria-label="Another question"
                onClick={() => rotate((n) => n + 1)}
              >
                <Shuffle size={14} /> Another question
              </button>
            )}
            <div className="runbook-foot">
              <button className="desk-card-open" onClick={show}>
                <MessagesSquare size={14} />{' '}
                {started ? 'Continue conversation' : 'Ask the Librarian'}
                <ArrowUpRight size={14} />
              </button>
            </div>
          </div>
        </article>
      )}
      <dialog
        className="librarian librarian-drawer"
        ref={dialog}
        aria-label="Librarian chat"
        onCancel={(e) => {
          e.preventDefault()
          close()
        }}
        onClick={(e) => {
          if (e.target === dialog.current) {
            const r = dialog.current!.getBoundingClientRect()
            if (
              e.clientX < r.left ||
              e.clientX > r.right ||
              e.clientY < r.top ||
              e.clientY > r.bottom
            )
              close()
          }
        }}
      >
        <header className="desk-bar">
          <div className="desk-identity">
            <span className="desk-mark">
              <LibraryBig size={20} />
            </span>
            <div>
              <strong>Librarian</strong>
              <small>{subject || name}</small>
            </div>
          </div>
          {returnToChief && <Button variant="ghost" onClick={returnToChief}>Return to Chief</Button>}
          <button
            className="desk-close"
            aria-label="Back to cards"
            onClick={close}
          >
            <X size={18} />
          </button>
        </header>
        <div className="desk-body">
          {started && (
            <div className="desk-thread" role="log" aria-label="Conversation">
              {chat.map((m) => (
                <article key={m.id} className="desk-exchange">
                  <div className="desk-owner">{m.question}</div>
                  <div className="desk-by">
                    <LibraryBig size={16} /> Librarian
                    {m.answer && (
                      <button
                        className="garden-answer"
                        onClick={() => garden(m.id)}
                      >
                        <Sprout size={14} />
                        Send to Pack
                      </button>
                    )}
                  </div>
                  {m.answer ? (
                    <>
                      <div className="desk-answer">
                        <Markdown
                          skipHtml
                          remarkPlugins={[remarkGfm]}
                          components={{
                            a: ({ children }) => <>{children}</>,
                            img: () => null,
                          }}
                        >
                          {m.answer}
                        </Markdown>
                      </div>
                      {m.notes && (
                        <details className="desk-notes">
                          <summary>
                            From the stacks <ChevronDown size={12} />
                          </summary>
                          <div className="desk-answer">
                            <Markdown
                              skipHtml
                              remarkPlugins={[remarkGfm]}
                              components={{
                                a: ({ children }) => <>{children}</>,
                                img: () => null,
                              }}
                            >
                              {m.notes}
                            </Markdown>
                          </div>
                        </details>
                      )}
                      <Sources sources={m.sources} read={read} />
                      {m.id === chat.at(-1)?.id && m.next.length > 0 && (
                        <div className="desk-next-questions" aria-label="Ask next">
                          {m.next.map((q) => {
                            const { label, Icon } = nextStyle[q.kind] ?? nextStyle.deeper
                            return (
                              <button
                                key={q.text}
                                className={'desk-next-' + q.kind}
                                disabled={disabled}
                                onClick={() => void send(q.text, q.keys ?? [])}
                              >
                                <small>
                                  <Icon size={12} /> {label}
                                </small>
                                {q.text}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </>
                  ) : m.pending ? (
                    <p className="desk-wait" role="status">
                      Reading the sources…
                    </p>
                  ) : (
                    <button
                      className="desk-retry"
                      disabled={disabled}
                      onClick={() => void send(m.question, [], m.id)}
                    >
                      Retry this question
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
          <div ref={end} />
          {desk && !desk.configured ? (
            <div className="desk-setup">
              <p>Choose a homebase to ask questions about its documents.</p>
              <button className="desk-browse" onClick={edit}>
                Edit Pack
              </button>
            </div>
          ) : (
            <form className="desk-compose" onSubmit={submit}>
              <textarea
                ref={input}
                aria-label="Ask the Librarian"
                placeholder={
                  subject
                    ? 'Ask about this document…'
                    : started
                      ? 'Ask a follow-up…'
                      : 'Ask about this project…'
                }
                value={draft}
                rows={2}
                maxLength={3000}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault()
                    void send(draft)
                  }
                }}
              />
              <div className="desk-compose-foot">
                <span>
                  <MessagesSquare size={14} />{' '}
                  {started ? 'Follow-up question' : 'Ask about this project'}
                </span>
                <button
                  type="submit"
                  aria-label="Send question"
                  disabled={disabled || !draft.trim()}
                >
                  <ArrowUp size={18} />
                </button>
              </div>
            </form>
          )}
          {error && (
            <div role="alert" className="library-error">
              {error}{' '}
              {!ready && (
                <button
                  onClick={() => {
                    fail('')
                    retry((n) => n + 1)
                  }}
                >
                  Retry
                </button>
              )}
            </div>
          )}
          {desk?.configured && desk.cleanup !== 'unavailable' && (
            <button
              className="desk-show"
              disabled={disabled}
              onClick={() => void reviewDocs()}
            >
              {desk.cleanup === 'enable'
                ? 'Enable cleanup skill for this Pack and review docs'
                : 'Review docs for overlap'}{' '}
              <ArrowUpRight size={14} />
            </button>
          )}
          {started && questions.length > 0 && (
            <button
              className="desk-show"
              aria-expanded={pick}
              onClick={() => setPick(!pick)}
            >
              {pick ? 'Hide suggested questions' : 'Suggested questions'}{' '}
              <ChevronDown size={14} />
            </button>
          )}
          {(!started || pick) && questions.length > 0 && (
            <div className="desk-discover">
              <div className="desk-discover-header">
                <h2>Questions to explore</h2>
                {hasMore && (
                  <button className="desk-show" onClick={() => expand(!more)}>
                    {more ? 'Show fewer' : 'Show all ' + questions.length}
                    <ChevronDown size={14} />
                  </button>
                )}
              </div>
              <div className="desk-groups">
                {topics.map(({ name: topic, Icon }, i) => {
                  const group = questions.filter((q) => q.topic === topic)
                  return (
                    !!group.length && (
                      <section
                        className={'desk-group desk-color-' + i}
                        key={topic}
                      >
                        <h3>
                          <Icon size={16} />
                          {topic}
                        </h3>
                        <div className="desk-chips">
                          {(more ? group : group.slice(0, 3)).map(
                            (q: LibraryQuestion) => (
                              <button
                                key={q.text}
                                disabled={disabled}
                                onClick={() => void send(q.text, q.keys)}
                              >
                                {q.text}
                                <ArrowUpRight size={13} />
                              </button>
                            ),
                          )}
                        </div>
                      </section>
                    )
                  )
                })}
              </div>
            </div>
          )}
          {desk?.configured && !questions.length && !started && (
            <p className="desk-wait">
              Suggested questions appear when the homebase has documents or
              indexed connections.
            </p>
          )}
          {deckError && (
            <div className="library-error" role="status">
              {questions.length ? 'Showing source-based questions. ' : ''}
              {deckError}{' '}
              <button onClick={() => reload((n) => n + 1)}>Retry</button>
            </div>
          )}
        </div>
      </dialog>
    </>
  )
}
