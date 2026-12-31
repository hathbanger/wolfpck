import { LibraryGarden } from './LibraryGarden'
import { Dialog } from './Chrome'
import { Appearance } from './Settings'
import type { LibraryChange, visitLibrary } from '../runtime/library-visits'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  BookOpenText,
  CheckCheck,
  ClipboardList,
  FileText,
  Folder,
  Layers,
  LibraryBig,
  ListFilter,
  Network,
  Search,
  ScrollText,
  Sprout,
  Terminal,
  Wrench,
  X,
} from 'lucide-react'
import type { DocumentCard, projectLibrary } from '../runtime/project-library'
import { api, type Row } from './cards'
import { Librarian } from './Librarian'
import { ProjectDocs } from './ProjectDocs'
import './project-library.css'

function appearance(path: string) {
  if (/readme/i.test(path)) return { Icon: BookOpen, color: 'sage' }
  if (/qa\/|test|review|progress/i.test(path))
    return { Icon: CheckCheck, color: 'lavender' }
  if (/architect|graph|reference/i.test(path))
    return { Icon: Network, color: 'rose' }
  if (/prompt|skill|coding/i.test(path))
    return { Icon: Terminal, color: 'slate' }
  if (/contribut|setup|build|toolkit/i.test(path))
    return { Icon: Wrench, color: 'apricot' }
  if (/agents?\.|prd|requirements/i.test(path))
    return { Icon: ClipboardList, color: 'corn' }
  return { Icon: FileText, color: 'sky' }
}
const directory = (path: string) => path.split('/').slice(0, -1).join('/')
const folderLabel = (folder: string) => folder || 'Project root'
function LibraryCard({
  card,
  open,
  ask,
  run,
  last,
}: {
  card: DocumentCard
  open: () => void
  ask: () => void
  run: () => void
  last?: string
}) {
  const { Icon, color } = appearance(card.path),
    dir = directory(card.path)
  return (
    <article
      className={'runbook-card paper-' + color}
      onClick={(event) => {
        if (!(event.target as Element).closest('button')) open()
      }}
    >
      <div className="runbook-tab">
        <Icon size={14} aria-hidden="true" />
        <span>{folderLabel(dir)}</span>
      </div>
      <div className="runbook-sheet">
        <h2>
          <button
            data-document={card.path}
            onClick={open}
            aria-label={'Open ' + card.path}
          >
            {card.title}
          </button>
        </h2>
        <ul>
          {card.bullets.map((bullet, i) => (
            <li key={i}>{bullet}</li>
          ))}
        </ul>
        {card.question && (
          <button className="card-question" onClick={ask}>
            <Network size={14} />
            <span>{card.question}</span>
            <ArrowUpRight size={13} />
          </button>
        )}
        {(card.procedural || last) && (
          <button className="card-run" onClick={run}>
            <ClipboardList size={14} />
            {last || 'Run with my Pack'}
          </button>
        )}
        <div className="runbook-foot">
          <span title={card.path}>
            <FileText size={12} />
            {card.path.split('/').at(-1)}
          </span>
          <ArrowUpRight size={15} />
        </div>
      </div>
    </article>
  )
}

export function ProjectLibrary({
  pack,
  name,
  homebase,
  section,
  agents,
  open,
  edit,
  cite,
  chat,
  runbooks,
  returnToChief,
}: {
  pack: string
  name: string
  homebase: string
  section: string
  agents: Row[]
  open: (section: string) => void
  edit: () => void
  chat: (thread: string, event?: string) => void
  cite: (id: string, path: string, text?: string) => void
  runbooks: (path?: string) => void
  returnToChief?: () => void
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof projectLibrary>>>()
  const [visit] = useState(() => crypto.randomUUID())
  const [changes, setChanges] = useState<LibraryChange[]>([])
  const [lastRuns, setLastRuns] = useState<Record<string, string>>({})
  const [moreChanges, setMoreChanges] = useState(false)
  const [showAppearance, setShowAppearance] = useState(false)
  const [appearanceError, setAppearanceError] = useState('')
  const [question, askCard] = useState<{
    cleanup?: boolean
    folder?: string
    text: string
    path: string
    id: string
  }>()
  const [draft, setDraft] = useState('')
  const [query, search] = useState(''),
    [folder, select] = useState('*'),
    [anchor, setAnchor] = useState('')
  const [error, fail] = useState(''),
    [attempt, retry] = useState(0),
    [editing, setEditing] = useState(false)
  const collection = useRef<HTMLDivElement>(null),
    saved = useRef({ scroll: 0, path: '' })
  const browsing = !section || section === 'docs/' || section === 'ask/'
  const [talking, setTalking] = useState(false)
  const [subject, setSubject] = useState('')
  const gardening =
    section === 'garden/' || /^garden\/[0-9a-f-]{36}$/.test(section)
  const gardenReturn = useRef('')
  const resumeChat = useRef(false)
  const showChat = talking || section === 'ask/'
  function closeChat() {
    setTalking(false)
    askCard(undefined)
    setSubject('')
    if (section === 'ask/') open('docs/')
  }
  useEffect(() => {
    if (!browsing) return
    let live = true,
      busy = false,
      failed = false
    async function load() {
      if (busy || failed) return
      busy = true
      try {
        const snapshot: Awaited<ReturnType<typeof visitLibrary>> =
          await api.command('projectLibrary', { pack, visit })
        if (!live) return
        setData(snapshot)
        setChanges(snapshot.changes)
        setLastRuns(snapshot.lastRuns)
        fail('')
        const missing = snapshot.cards.filter((c) => c.state === 'source')
        setEditing(missing.length > 0)
        for (let i = 0; live && i < missing.length; i += 6) {
          const cards: DocumentCard[] = await api.command(
            'summarizeDocuments',
            { pack, paths: missing.slice(i, i + 6).map((c) => c.path) },
          )
          if (!live) return
          const byPath = new Map(cards.map((c) => [c.path, c]))
          setData(
            (d) =>
              d && {
                ...d,
                cards: d.cards.map((c) => {
                  const next = byPath.get(c.path)
                  return next?.digest === c.digest ? next : c
                }),
              },
          )
        }
      } catch (e) {
        if (live) {
          failed = true
          fail(String(e instanceof Error ? e.message : e))
        }
      } finally {
        busy = false
        if (live) setEditing(false)
      }
    }
    void load()
    window.addEventListener('focus', load)
    return () => {
      live = false
      window.removeEventListener('focus', load)
    }
  }, [pack, homebase, browsing, attempt])
  useLayoutEffect(() => {
    const panel = collection.current?.closest('.panel')
    if (!panel) return
    panel.scrollTop = browsing ? saved.current.scroll : 0
    if (browsing && saved.current.path)
      collection.current
        ?.querySelector<HTMLButtonElement>(
          'button[data-document="' + CSS.escape(saved.current.path) + '"]',
        )
        ?.focus({ preventScroll: true })
  }, [section, browsing])
  function read(path: string, target = '') {
    if (browsing) {
      resumeChat.current = showChat
      setTalking(false)
    }
    if (browsing)
      saved.current = {
        scroll: collection.current?.closest('.panel')?.scrollTop || 0,
        path,
      }
    setAnchor(target)
    open(path)
  }
  const all = data?.cards ?? [],
    folders = [...new Set(all.map((c) => directory(c.path)))].sort()
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const visible = all.filter(
    (c) =>
      (folder === '*' || directory(c.path) === folder) &&
      terms.every((t) =>
        [c.path, c.title, ...c.bullets].join(' ').toLowerCase().includes(t),
      ),
  )
  function card(c: DocumentCard) {
    return (
      <LibraryCard
        key={c.path}
        card={c}
        open={() => read(c.path)}
        last={
          lastRuns[c.path] &&
          'Last run · ' + lastRuns[c.path].replaceAll('_', ' ')
        }
        run={() => runbooks(c.path)}
        ask={() => {
          setSubject(c.path)
          askCard({ text: c.question!, path: c.path, id: crypto.randomUUID() })
          setTalking(true)
        }}
      />
    )
  }
  return (
    <div className="runbook-library" ref={collection}>
      <button
        type="button"
        className="library-back library-appearance-trigger"
        onClick={() => {
          setAppearanceError('')
          setShowAppearance(true)
        }}
      >
        Appearance
      </button>
      {showAppearance && (
        <Dialog
          label="Appearance"
          className="library-appearance-dialog"
          close={() => setShowAppearance(false)}
        >
          <Appearance fail={setAppearanceError} />
          {appearanceError && <p role="alert">{appearanceError}</p>}
          <button
            type="button"
            className="library-back"
            onClick={() => setShowAppearance(false)}
          >
            Done
          </button>
        </Dialog>
      )}
      {gardening ? (
        <LibraryGarden
          key={pack + ':' + homebase + ':' + section}
          pack={pack}
          name={name}
          home={homebase}
          agents={agents}
          reviewId={section.slice(7)}
          choose={(id) => open('garden/' + id)}
          chat={chat}
          read={(path) => {
            gardenReturn.current = section
            read(path)
          }}
          back={() => open('docs/')}
          folders={folders}
          initialFolder={folder === '*' ? '' : folder}
          newReview={(scope) => {
            askCard({
              id: crypto.randomUUID(),
              path: '',
              text:
                'Which documents ' +
                (scope ? 'in ' + scope + ' ' : '') +
                'should we consolidate, cross-link, reorganize, or keep as they are?',
              cleanup: true,
              folder: scope,
            })
            setSubject('')
            setTalking(true)
            open('docs/')
          }}
        />
      ) : !browsing ? (
        <ProjectDocs
          key={pack + section}
          pack={pack}
          path={section}
          anchor={anchor}
          agents={agents}
          open={read}
          back={() => {
            setAnchor('')
            if (gardenReturn.current) {
              open(gardenReturn.current)
              gardenReturn.current = ''
              return
            }
            open('docs/')
            setTalking(resumeChat.current)
          }}
          ask={() => {
            setSubject(section)
            setTalking(true)
            open('docs/')
          }}
          cite={cite}
        />
      ) : (
        <>
          <div className="library-topbar">
            <header className="runbook-library-heading">
              <div className="library-mark" aria-hidden="true">
                <LibraryBig size={32} strokeWidth={1.65} />
              </div>
              <div>
                <div className="library-pack">
                  <Layers size={12} />
                  {name}
                </div>
                <h1>Project library</h1>
              </div>
            </header>
            <div className="library-tools">
              {homebase && (
                <button
                  className="garden-entry"
                  onClick={() => open('garden/')}
                >
                  <Sprout size={16} />
                  Library garden
                </button>
              )}
              {homebase && (
                <button className="garden-entry" onClick={() => runbooks()}>
                  <ScrollText size={16} />
                  Runbooks
                </button>
              )}
              <div className="library-search">
                <Search size={16} />
                <input
                  type="search"
                  aria-label="Search documents"
                  placeholder="Search titles, bullets, or files"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                {query && (
                  <button aria-label="Clear search" onClick={() => search('')}>
                    <X size={14} />
                  </button>
                )}
              </div>
              <label className="library-filter">
                <ListFilter size={15} />
                <select
                  aria-label="Filter by folder"
                  value={folder}
                  onChange={(e) => select(e.target.value)}
                >
                  <option value="*">All folders</option>
                  {folders.map((dir) => (
                    <option key={dir} value={dir}>
                      {folderLabel(dir)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          {!!changes.length && !query && folder === '*' && (
            <section className="library-changes">
              <h2>Since your last visit</h2>
              {(moreChanges ? changes : changes.slice(0, 3)).map((c) => (
                <button
                  key={c.path}
                  disabled={!c.line}
                  onClick={() => read(c.path, 'line/' + c.line)}
                >
                  <span>{c.kind}</span>
                  <strong>{c.path}</strong>
                  <span>{c.excerpt}</span>
                  {!!c.line && <ArrowUpRight size={14} />}
                </button>
              ))}
              {changes.length > 3 && (
                <button onClick={() => setMoreChanges((v) => !v)}>
                  {moreChanges
                    ? 'Show fewer'
                    : 'Show all ' + changes.length + ' changes'}
                </button>
              )}
            </section>
          )}
          {data && (
            <div className="library-count">
              <span>
                {visible.length === all.length
                  ? all.length
                  : visible.length + ' of ' + all.length}{' '}
                {all.length === 1 ? 'document' : 'documents'}
              </span>
              {(terms.length > 0 || folder !== '*') && (
                <button
                  className="desk-filter-ask"
                  onClick={() => setTalking(true)}
                >
                  <LibraryBig size={13} /> Ask the Librarian
                </button>
              )}
              {editing && (
                <span role="status" className="library-editing">
                  Writing card summaries…
                </span>
              )}
            </div>
          )}
          {error && (
            <div className="library-error" role="status">
              {data ? 'Showing source previews. ' : ''}
              {error} <button onClick={() => retry((a) => a + 1)}>Retry</button>
            </div>
          )}
          <div className="runbook-grid">
            {visible[0] && card(visible[0])}
            <Librarian
              pack={pack}
              name={name}
              garden={(id) => {
                closeChat()
                open('garden/' + id)
              }}
              draft={draft}
              setDraft={setDraft}
              read={read}
              edit={edit}
              talking={showChat}
              show={() => setTalking(true)}
              close={closeChat}
              returnToChief={returnToChief}
              subject={subject}
              question={question}
              filtered={!!terms.length || folder !== '*'}
            />
            {visible.slice(1).map(card)}
          </div>
          {!visible.length && (
            <div className="library-empty">
              <BookOpenText size={28} />
              <h2>
                {!data
                  ? error
                    ? 'Library unavailable'
                    : 'Opening library…'
                  : !data.configured
                    ? 'Choose a homebase'
                    : all.length
                      ? 'No matching documents'
                      : 'No documents yet'}
              </h2>
              {data && !data.configured ? (
                <button onClick={edit}>
                  <Folder size={15} /> Edit Pack
                </button>
              ) : data && all.length > 0 ? (
                <button
                  onClick={() => {
                    search('')
                    select('*')
                  }}
                >
                  Clear filters
                </button>
              ) : (
                data && (
                  <p>
                    Add a README or a runbook to the homebase to see it here.
                  </p>
                )
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
