import { useEffect, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  FileText,
  GitFork,
  Network,
  NotebookPen,
  Search,
} from 'lucide-react'
import type { GuideItem, GuideRef, packGuide } from '../runtime/knowledge-guide'
import { displayTime } from './display-time'
import { api } from './cards'

type Guide = ReturnType<typeof packGuide>
type Passage = {
  text: string
  line: number
  total: number
  next: number | null
}

function SourceExcerpt({ pack, refFile }: { pack: string; refFile: GuideRef }) {
  const [line, seek] = useState(1)
  const [passage, show] = useState<Passage>()
  const [error, fail] = useState('')
  useEffect(() => {
    let live = true
    show(undefined)
    fail('')
    api
      .command('knowledgeGuideSource', { pack, ...refFile, line })
      .then((data) => {
        if (live) show(data)
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [pack, refFile.source, refFile.path, refFile.hash, line])
  return (
    <div className="guide-passage">
      {error ? (
        <p role="alert">{error}</p>
      ) : !passage ? (
        <small role="status">Opening indexed source…</small>
      ) : (
        <>
          <small>
            Indexed copy · {refFile.hash.slice(0, 8)} · Lines {line}–
            {Math.min(line + 29, passage.total)} of {passage.total}
          </small>
          <pre>{passage.text}</pre>
          <div>
            {line > 1 && (
              <button onClick={() => seek(Math.max(1, line - 30))}>
                Previous lines
              </button>
            )}
            {passage.next && (
              <button onClick={() => seek(passage.next!)}>Next lines</button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export function PackGuide({
  guide,
  pack,
  go,
  keep,
  initialEntry,
}: {
  initialEntry?: string
  guide: Guide
  pack: string
  go: (page: string, section?: string) => void
  keep: (e: GuideItem) => void
}) {
  const [expanded, expand] = useState(initialEntry ?? '')
  const [selected, select] = useState('')
  const [query, search] = useState('')
  useEffect(() => {
    if (initialEntry)
      document
        .getElementById('guide-entry-' + initialEntry)
        ?.scrollIntoView({ block: 'nearest' })
  }, [initialEntry])
  const term = query.trim().toLowerCase()
  const entries = guide.entries.filter(
    (e) =>
      !term ||
      [e.title, e.text, e.group, e.by, ...e.refs.map((f) => f.path)]
        .join(' ')
        .toLowerCase()
        .includes(term),
  )
  const lead = guide.entries.find((e) => e.key === 'overview')
  const groups = [
    'Overview',
    'Team memory',
    'Reading list',
    'Code map',
  ] as const
  const setup = guide.state === 'unconfigured'
  const states: Record<string, string> = {
    unconfigured: 'Choose a homebase to build a project guide from its files.',
    queued: 'The homebase index is queued.',
    indexing:
      'Indexing the homebase. This guide updates as evidence becomes available.',
    stale: 'The homebase index needs a refresh.',
    excluded: 'Homebase indexing is turned off.',
    restricted: 'Homebase sources have limited sharing.',
    failed: 'The homebase index needs attention.',
  }
  function detail(e: GuideItem) {
    return (
      <div className="guide-detail">
        {e.key !== 'overview' && <p>{e.text}</p>}
        {e.by && (
          <small>
            {e.by} · Revision {e.version} · {displayTime(e.at)}
          </small>
        )}
        <div className="guide-actions">
          {e.refs.map((f) => (
            <button
              key={f.path}
              title={f.path}
              aria-expanded={selected === e.key + f.path}
              onClick={() =>
                select(selected === e.key + f.path ? '' : e.key + f.path)
              }
            >
              <FileText size={13} />
              {f.path}
            </button>
          ))}
          <button onClick={() => keep(e)}>
            <NotebookPen size={13} />
            Draft shared note
          </button>
        </div>
        {e.refs.map(
          (f) =>
            selected === e.key + f.path && (
              <SourceExcerpt
                key={f.source + f.path + f.hash}
                pack={pack}
                refFile={f}
              />
            ),
        )}
      </div>
    )
  }
  return (
    <section className="pack-guide" aria-label="Pack guide">
      <header className="guide-header">
        <div>
          <small>{guide.home || 'Pack knowledge'}</small>
          <h2>Pack guide</h2>
        </div>
        <button onClick={() => go('Toolkit', 'Graph')}>
          <Network size={15} /> Explore graph
        </button>
      </header>
      {lead && !term && (
        <section className="guide-intro" id="guide-entry-overview">
          <h3>{lead.title}</h3>
          <p>{lead.text}</p>
          {detail(lead)}
        </section>
      )}
      <div className="guide-coverage">
        {guide.indexed && (
          <span title={'Indexed ' + displayTime(guide.indexed)}>
            {guide.files.toLocaleString()} indexed files
          </span>
        )}
        {guide.imports !== null && (
          <span>{guide.imports.toLocaleString()} source imports</span>
        )}
        {guide.indexed && <small>Updated {displayTime(guide.indexed)}</small>}
      </div>
      {states[guide.state] && (
        <div className="guide-setup">
          <p>{states[guide.state]}</p>
          <button
            onClick={() => (setup ? go('Edit Pack') : go('Toolkit', 'Sources'))}
          >
            {setup ? 'Choose homebase' : 'View sources'}{' '}
            <ArrowRight size={14} />
          </button>
        </div>
      )}
      {!states[guide.state] && !guide.entries.length && (
        <p>
          This index has no guide entries yet. Browse the graph to explore the
          indexed files.
        </p>
      )}
      {guide.entries.length > 0 && (
        <label className="guide-search">
          <Search size={15} />
          <input
            aria-label="Filter Pack guide"
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="Find a topic, file, or decision"
          />
        </label>
      )}
      {groups.map((g) => {
        const rows = entries.filter(
          (e) => e.group === g && (term || e.key !== 'overview'),
        )
        if (!rows.length) return null
        const Icon =
          g === 'Code map'
            ? GitFork
            : g === 'Team memory'
              ? NotebookPen
              : BookOpen
        return (
          <section className="guide-section" key={g}>
            <h3>
              <Icon size={16} />
              {g === 'Overview' ? 'Working in this repo' : g}
            </h3>
            {rows.map((e) => (
              <div
                className="guide-row"
                key={e.key}
                id={'guide-entry-' + e.key}
              >
                <button
                  className="guide-toggle"
                  aria-expanded={expanded === e.key}
                  onClick={() => {
                    expand(expanded === e.key ? '' : e.key)
                    select('')
                  }}
                >
                  <span>
                    <strong>{e.title}</strong>
                    <small>
                      {e.group === 'Team memory'
                        ? e.by
                        : e.group === 'Code map'
                          ? e.text
                          : e.refs[0]?.path}
                    </small>
                  </span>
                  <ChevronDown size={15} />
                </button>
                {expanded === e.key && (
                  <>
                    {e.key === 'overview' && <p>{e.text}</p>}
                    {detail(e)}
                  </>
                )}
              </div>
            ))}
          </section>
        )
      })}
      {term && !entries.length && (
        <p role="status">No guide entries match “{query}”.</p>
      )}
    </section>
  )
}
