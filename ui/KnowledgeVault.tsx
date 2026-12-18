import { ownerInput, setOwnerInput } from './owner-inputs'
import { startVisibleRefresh } from './visible-interval'
import { PackGuide } from './PackGuide'
import { guideCitation, readGuideCitation } from '../runtime/guide-citation'
import type { GuideItem, packGuide } from '../runtime/knowledge-guide'
import { displayTime } from './display-time'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { linkedNote, noteFilename, wikiNoteLinks } from '../runtime/note-links'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  BookOpen,
  FileText,
  History,
  Plus,
  Search,
  SquarePen,
  SlidersHorizontal,
} from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import './knowledge.css'

type Draft = {
  name: string
  text: string
  base: string | null
  key: string
  creating: boolean
  resolves?: string
  compared?: string
  unavailable?: boolean
  captured?: string
}
const title = (name: string) => name.replace(/\.md$/, '')
const date = (time: number) =>
  displayTime(time)
const emptyIndex = {
  searchIndex: { state: 'off' } as Row,
  guide: null as ReturnType<typeof packGuide> | null,
  documents: [] as Row[],
  conflicts: [] as Row[],
}

export function KnowledgeVault({
  pack,
  initialId,
  paneVisible,
  go,
}: {
  pack: string
  initialId?: string
  paneVisible: boolean
  go: (page: string, section?: string) => void
}) {
  const storage = 'knowledge-draft:' + pack
  const [draft, setDraft] = useState<Draft | null>(() => {
    try {
      return JSON.parse(ownerInput(pack, storage) ?? 'null')
    } catch {
      return null
    }
  })
  const opening = useMemo(() => ({ pack, paneVisible }), [pack, paneVisible])
  const [snapshot, setSnapshot] = useState<{ opening: typeof opening; epoch: number; index: typeof emptyIndex }>()
  const index = snapshot?.index ?? emptyIndex
  const [guideEntry, focusGuide] = useState('')
  const [selected, select] = useState(initialId ?? '')
  const [doc, setDoc] = useState<Row | null>(null)
  const [query, search] = useState('')
  const [preferences, showPreferences] = useState(false)
  const [models, setModels] = useState<Row[] | null>(null)
  const [modelError, setModelError] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [catalogEpoch, reloadCatalog] = useState(0)
  const [resultQuery, setResultQuery] = useState('')
  const [hits, setHits] = useState<Row[]>([])
  const [revision, viewVersion] = useState('')
  const [history, showHistory] = useState(false)
  const [epoch, refresh] = useState(0)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { searchIndex } = index
  useEffect(() => {
    if (!paneVisible || !preferences) return
    let live = true
    setModels(null)
    setModelError('')
    api
      .command('embeddingModels', { pack })
      .then((options) => {
        if (live) setModels(options)
      })
      .catch(() => {
        if (live) {
          setModels([])
          setModelError('Cannot reach the local Ollama catalog.')
        }
      })
    return () => {
      live = false
    }
  }, [paneVisible, preferences, pack, catalogEpoch])
  async function configure(model: string | null, rebuild = false) {
    setChoosing(true)
    setModelError('')
    try {
      await api.command('configureSearch', { pack, model, rebuild })
      refresh((n) => n + 1)
    } catch (e) {
      setModelError((e as Error).message)
    } finally {
      setChoosing(false)
    }
  }
  const startupDraft = useRef(draft?.name)
  const saving = useRef(false)
  useEffect(() => {
    if (draft) setOwnerInput(pack, storage, JSON.stringify(draft))
    else setOwnerInput(pack, storage, null)
  }, [draft, storage])
  useEffect(() => {
    if (!paneVisible) return
    const searchTerm = query.trim()
    return startVisibleRefresh(async (isCurrent) => {
      try {
        const data = await api.command('knowledgeList', { pack })
        if (!isCurrent()) return
        setSnapshot({ opening, epoch, index: data })
        setReady(true)
        const resumed = startupDraft.current
        startupDraft.current = undefined
        select(old => data.documents.some((d: Row) => d.id === old) ? old : data.documents.find((d: Row) => d.name === resumed)?.id ?? '')
        const results = searchTerm
          ? await api.command('knowledgeSearch', { pack, query: searchTerm })
          : []
        if (!isCurrent()) return
        setHits(results)
        setResultQuery(searchTerm)
      } catch (e) {
        if (isCurrent()) setError((e as Error).message)
      }
    }, 2500, { pack, refreshOnWake: true, initialDelay: searchTerm ? 180 : 0 })
  }, [opening, paneVisible, pack, epoch, query])
  // Wait for this opening’s index before reading the selected note. Other notes can change its derived links.
  const hasCurrentIndex = snapshot?.opening === opening && snapshot.epoch === epoch
  const signature = index.documents.map((d) => d.id + d.name + d.head).join('/')
  useEffect(() => {
    if (!hasCurrentIndex) return
    let live = true
    if (!selected) {
      setDoc(null)
      return
    }
    api
      .command('knowledgeDetail', {
        pack,
        id: selected,
        revision: revision || undefined,
      })
      .then((v) => {
        if (live) setDoc(v)
      })
      .catch((e) => {
        if (live) setError(e.message)
      })
    return () => {
      live = false
    }
  }, [hasCurrentIndex, pack, selected, revision, signature])
  const visible =
    doc?.id === selected && doc?.version.id === (revision || doc?.head)
      ? doc
      : null
  const canEdit = hasCurrentIndex && index.documents.some((entry) => entry.id === selected && entry.head === visible?.head)
  const citation = visible && readGuideCitation(visible.version.body)
  const currentEntry = citation && index.guide?.entries.find(e => e.key === citation.key)
  function open(id: string) {
    select(id)
    viewVersion('')
    showHistory(false)
    setNotice('')
    setError('')
  }
  function draftFromEntry(entry: GuideItem) {
    const sources = entry.refs.map(f => f.path+' (indexed hash '+f.hash+')')
    if (entry.version) sources.push(entry.key+'@'+entry.version+' · '+entry.by)
    const name = title(entry.title).replace(/[^\w -]+/g, ' ').trim().slice(0,80) || 'Pack knowledge'
    setError('')
    setNotice('Review this snapshot before sharing it as a note.')
    setDraft({creating:true, key:crypto.randomUUID(), base:null, name,
      text:entry.text+'\n\nSources\n'+sources.map(s=>'- '+s).join('\n')+'\n\n'+guideCitation(entry.key,entry.stamp)})
  }
  function edit(change: Partial<Draft>) {
    setDraft((old) => old && { ...old, ...change, key: crypto.randomUUID() })
    setError('')
    setNotice('')
  }
  async function save() {
    if (!draft || saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    setNotice('')
    const name = draft.creating ? title(draft.name.trim()) + '.md' : draft.name
    try {
      if (!noteFilename.test(name))
        throw Error(
          'Use up to 80 letters, numbers, spaces, underscores or hyphens in the title.',
        )
      if (new TextEncoder().encode(draft.text).length > 131072)
        throw Error('This note exceeds 128 KiB.')
      const result = await api.command('knowledgeSave', {
        pack,
        key: draft.key,
        name,
        base: draft.base,
        text: draft.text,
        resolves: draft.resolves,
      })
      if (result.status === 'conflict') {
        setDraft(null)
        setNotice(
          'Your draft was kept. Review the current file and choose what to save.',
        )
      } else {
        setDraft(null)
        open(result.doc)
        setNotice('Saved')
      }
      refresh((n) => n + 1)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  async function review(conflict: Row) {
    setBusy(true)
    setError('')
    try {
      const { proposal, current, unavailable } = await api.command(
        'knowledgeConflict',
        { pack, id: conflict.id },
      )
      if (current) open(current.id)
      setDraft({
        key: crypto.randomUUID(),
        name: conflict.name,
        base: current?.head ?? null,
        creating: false,
        text: proposal.body,
        resolves: conflict.id,
        compared: current?.body,
        unavailable,
        captured: proposal.captured,
      })
      setNotice('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function keepCurrent(id: string) {
    setBusy(true)
    try {
      await api.command('knowledgeDismiss', { pack, id })
      setDraft(null)
      refresh((n) => n + 1)
      setNotice('Kept the current file')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const searching = !!query.trim() && resultQuery !== query.trim()
  const library = query.trim() ? (searching ? [] : hits) : index.documents
  function related(label: string, items: Row[]) {
    return (
      items.length > 0 && (
        <section className="kb-related">
          <h3>{label}</h3>
          {items.map((d) =>
            d.id ? (
              <button key={d.id} onClick={() => open(d.id)}>
                {title(d.name)}
              </button>
            ) : (
              <span key={d.name} title="File unavailable">
                {title(d.name)} · missing
              </span>
            ),
          )}
        </section>
      )
    )
  }
  return (
    <div className="knowledge">
      <nav aria-label="Shared notes" className="kb-library">
        <button className="kb-guide-nav" disabled={!!draft || busy} aria-current={!selected && !draft ? 'page' : undefined} onClick={()=>{focusGuide('');open('')}}><BookOpen size={17}/>Pack guide</button>
        <div className="kb-library-head">
          <h2>Shared notes</h2>
          <button
            className="kb-icon"
            aria-label="New note"
            disabled={!!draft || busy}
            onClick={() => {
              setNotice('')
              setError('')
              setDraft({
                creating: true,
                key: crypto.randomUUID(),
                base: null,
                name: '',
                text: '',
              })
            }}
          >
            <Plus size={17} />
          </button>
        </div>
        <div className="kb-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Search shared notes"
            maxLength={160}
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="Find a note"
          />
          <button
            className="kb-options"
            type="button"
            aria-label="Search settings"
            aria-expanded={preferences}
            onClick={() => showPreferences((v) => !v)}
          >
            <SlidersHorizontal size={14} />
          </button>
        </div>
        {preferences && (
          <section
            className="kb-preferences"
            aria-label="Shared note search settings"
          >
            <label>
              Search mode
              <select
                aria-label="Search mode"
                disabled={choosing}
                value={searchIndex.model ?? ''}
                onChange={(e) => void configure(e.target.value || null)}
              >
                <option value="">Keywords</option>
                {searchIndex.model &&
                  !models?.some((m) => m.model === searchIndex.model) && (
                    <option value={searchIndex.model}>
                      {searchIndex.model}
                    </option>
                  )}
                {models?.map((m) => (
                  <option key={m.model} value={m.model}>
                    {m.model}
                  </option>
                ))}
              </select>
            </label>
            <p>
              {models === null
                ? 'Checking local models…'
                : !models.length && !modelError
                  ? 'No local embedding models found in Ollama.'
                  : searchIndex.state === 'off'
                    ? 'Choose a local model to find related passages.'
                    : 'Shared notes · local Ollama'}
            </p>
            {modelError && <p role="alert">{modelError}</p>}
            <div className="kb-search-actions">
              <button
                onClick={() => reloadCatalog((n) => n + 1)}
                disabled={choosing}
              >
                Refresh models
              </button>
              {searchIndex.model && (
                <button
                  onClick={() => void configure(searchIndex.model, true)}
                  disabled={choosing}
                >
                  Rebuild index
                </button>
              )}
            </div>
          </section>
        )}
        {searchIndex.state === 'indexing' && (
          <p role="status">
            Indexing {searchIndex.indexed} of {searchIndex.total} notes ·
            keywords available
          </p>
        )}
        {searchIndex.state === 'unavailable' && (
          <p role="status">{searchIndex.error} Keyword search is available. {searchIndex.retryAt && 'Retrying ' + displayTime(searchIndex.retryAt) + '.'}</p>
        )}
        {preferences && searchIndex.state === 'ready' && (
          <p role="status">
            {searchIndex.indexed} {searchIndex.indexed === 1 ? 'note' : 'notes'}{' '}
            indexed locally
          </p>
        )}
        <div className="kb-files">
          {library.map((d) => (
            <button
              key={d.id}
              disabled={!!draft || busy}
              aria-current={selected === d.id ? 'page' : undefined}
              onClick={() => open(d.id)}
            >
              <FileText size={15} />
              <span>
                {title(d.name)}
                {d.match === 'semantic' && (
                  <small className="kb-excerpt">{d.text}</small>
                )}
              </span>
            </button>
          ))}
        </div>
        {ready && !query.trim() && !index.documents.length && <p>Notes you keep for the team appear here.</p>}
        {searching && <p role="status">Searching…</p>}
        {ready && !searching && query.trim() && !library.length && (
          <p>No matches</p>
        )}
        {index.conflicts.map((c) => (
          <button
            className="kb-conflict-link"
            disabled={!!draft || busy}
            key={c.id}
            onClick={() => void review(c)}
          >
            Review draft <strong>{title(c.name)}</strong>
          </button>
        ))}
      </nav>
      <article className="kb-document">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="kb-status">
            {notice}
          </p>
        )}
        {draft ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            {draft.creating ? (
              <label>
                Note title
                <input
                  autoFocus
                  required
                  maxLength={83}
                  value={draft.name}
                  onChange={(e) => edit({ name: e.target.value })}
                  placeholder="Untitled"
                />
              </label>
            ) : (
              <h2>{title(draft.name)}</h2>
            )}
            {draft.resolves && (
              <div className="kb-compare">
                <h3>Current file</h3>
                <pre>
                  {draft.compared ??
                    (draft.unavailable
                      ? 'This path is occupied by an unsupported or linked file. Move it before saving a resolution.'
                      : 'The file is no longer in this folder.')}
                </pre>
                {draft.captured != null && (
                  <>
                    <h3>Other edit recovered from disk</h3>
                    <pre>{draft.captured}</pre>
                  </>
                )}
              </div>
            )}
            <label>
              {draft.resolves ? 'Your resolution' : 'Markdown'}
              <textarea
                spellCheck={false}
                autoFocus={!draft.creating}
                value={draft.text}
                onChange={(e) => edit({ text: e.target.value })}
              />
            </label>
            <div className="actions">
              <Button
                type="submit"
                variant="default"
                disabled={
                  busy ||
                  draft.unavailable ||
                  (draft.creating && !draft.name.trim())
                }
              >
                {draft.resolves ? 'Save resolution' : 'Save note'}
              </Button>
              {draft.resolves && (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void keepCurrent(draft.resolves!)}
                >
                  Keep current file
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setDraft(null)
                  setError('')
                  setNotice('')
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : visible ? (
          <>
            <div className="kb-title">
              <div>
                <h2>{title(visible.name)}</h2>
                <p>
                  {visible.sharedFrom
                    ? 'Shared by the owner from ' +
                      visible.sharedFrom.name +
                      (visible.sharedFrom.kind === 'working'
                        ? '’s working note'
                        : '’s notebook')
                    : visible.version.author}{' '}
                  · {date(visible.version.at)}
                </p>
              </div>
              <div className="actions">
                <button
                  className="kb-icon"
                  aria-label="Version history"
                  aria-expanded={history}
                  onClick={() => showHistory(!history)}
                >
                  <History size={17} />
                </button>
                {!revision && (
                  <Button
                    disabled={!canEdit}
                    onClick={() => {
                      setNotice('')
                      setDraft({
                        creating: false,
                        key: crypto.randomUUID(),
                        base: visible.head,
                        name: visible.name,
                        text: visible.version.body,
                      })
                    }}
                  >
                    <SquarePen size={13} />
                    Edit note
                  </Button>
                )}
              </div>
            </div>
            {history && (
              <div className="kb-history" aria-label="Version history">
                {visible.history.map((v: Row, i: number) => (
                  <button
                    key={v.id}
                    aria-current={
                      (revision || visible.head) === v.id ? 'true' : undefined
                    }
                    onClick={() => viewVersion(i === 0 ? '' : v.id)}
                  >
                    {i === 0
                      ? 'Current'
                      : 'Version ' + (visible.history.length - i)}{' '}
                    · {v.author} · {date(v.at)}
                  </button>
                ))}
              </div>
            )}
            {revision && (
              <p className="kb-status">
                Earlier version{' '}
                <button onClick={() => viewVersion('')}>
                  Return to current
                </button>
              </p>
            )}
            {citation && <aside className="guide-note-status">
              <span>{currentEntry ? currentEntry.stamp===citation.version ? 'Guide sources match this snapshot.' : 'The guide has changed since this snapshot.' : 'This guide entry is currently unavailable.'}</span>
              {currentEntry && <button onClick={()=>{ focusGuide(citation.key);open('') }}>Open guide entry</button>}
            </aside>}
            <div className="markdown kb-preview">
              <Markdown
                remarkPlugins={[remarkGfm, wikiNoteLinks]}
                skipHtml
                components={{
                  img: ({ alt }) => <span>{alt}</span>,
                  a: ({ children, href }) => {
                    const name = linkedNote(href ?? '')
                    const target = index.documents.find((d) => d.name === name)
                    return target ? (
                      <button
                        className="kb-inline"
                        onClick={() => open(target.id)}
                      >
                        {children}
                      </button>
                    ) : (
                      <span>{children}</span>
                    )
                  },
                }}
              >
                {visible.version.body}
              </Markdown>
            </div>
            {!revision && (
              <footer>
                {related('Links', visible.links)}
                {related('Linked from', visible.backlinks)}
              </footer>
            )}
          </>
        ) : !selected && index.guide ? (
          <><Button onClick={() => go('Project library', 'docs/')}>Browse project docs</Button><PackGuide initialEntry={guideEntry} pack={pack} guide={index.guide} go={go} keep={draftFromEntry}/></>
        ) : (
          <p role="status">Opening knowledge…</p>
        )}
      </article>
    </div>
  )
}
