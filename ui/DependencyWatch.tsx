import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Shield, X } from 'lucide-react'
import type { DependencyScan, DependencyWatchState } from '../runtime/workshop/dependency-watches'
import { Button } from './Button'
import { api } from './cards'
import { message } from './agent-apps/useAgentApps'
import { RightSidebar } from './RightSidebar'
import { startVisibleInterval } from './visible-interval'

type Page = { items: DependencyScan['items']; total: number }

export function DependencyWatch({ pack, thread, close }: { pack: string; thread: string; close: () => void }) {
  const [state, setState] = useState<DependencyWatchState>()
  const [page, setPage] = useState<Page>()
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState('')
  const [sourcePack, setSourcePack] = useState('')
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState('')
  const command = useCallback((action: string, args = {}) => api.command(action, { pack, thread, ...args }), [pack, thread])
  useEffect(() => {
    let live = true
    let busy = false
    async function refresh() {
      if (busy) return
      busy = true
      try {
        const [status, inventory] = await Promise.all([
          command('workshopDependencyState'),
          command('workshopDependencyItems', { query, offset }),
        ])
        if (live) { setState(status); setPage(inventory); setError('') }
      } catch (error) {
        if (live) setError(message(error))
      } finally { busy = false }
    }
    void refresh()
    const stop = startVisibleInterval(refresh, 10_000, { allPacks: true })
    return () => { live = false; stop() }
  }, [command, query, offset])

  return <RightSidebar label="Dependency intelligence" className="homebase-audit-sidebar" defaultWidth={450} close={close}>
    <header className="audit-sidebar-head">
      <h2>Dependency intelligence</h2>
      <Button variant="ghost" aria-label="Close dependency intelligence" onClick={close}><X size={17} /></Button>
    </header>
    <section className="homebase-audit">
      <div className="audit-hero">
        <header><span className="audit-emblem"><Shield size={23} /></span>
          <div><p>{state?.checked ? new Date(state.checked).toLocaleString() : 'Awaiting the first scan'}</p></div>
          <Button variant="default" disabled={!state || state.scanning || state.paused} onClick={() => {
            void command('workshopDependencyScan').then(setState).catch(error => setError(message(error)))
          }}><RefreshCw size={15} /> {state?.scanning ? 'Scanning…' : 'Scan now'}</Button>
        </header>
        {state && <dl>
          <div><dt>Tracked inputs</dt><dd>{state.counts.dependencies}</dd></div>
          <div><dt>Advisories</dt><dd>{state.counts.advisories}</dd></div>
          <div><dt>Coverage gaps</dt><dd>{state.counts.unknown}</dd></div>
        </dl>}
      </div>
      {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
      {state?.paused && <p>Workshop is paused.</p>}
      <div className="audit-homes">
        {state?.coverage.map(item => <article key={item.pack + item.home} className="audit-home">
          <h3>{item.name}</h3>
          <p>{item.locks} lockfiles · {item.dependencies} dependencies</p>
          {item.issue && <p>{item.issue}</p>}
        </article>)}
      </div>
      <h3>Watched sources</h3>
      {state?.subjects.map(subject => <article key={subject.id} className="audit-home">
        <h4>{subject.label}</h4>
        <p>{subject.url}</p>
        <Button onClick={() => void command('workshopDependencySourceRemove', { id: subject.id }).then(setState).catch(error => setError(message(error)))}>Remove</Button>
      </article>)}
      {!!state?.coverage.length && <form onSubmit={event => {
        event.preventDefault()
        const target = sourcePack || state.coverage.find(item => item.pack !== 'runtime')?.pack
        if (!target) return
        void command('workshopDependencySourceSave', { source: target, label, url }).then(next => {
          setState(next); setLabel(''); setUrl('')
        }).catch(error => setError(message(error)))
      }}>
        <label>Pack <select value={sourcePack || state.coverage.find(item => item.pack !== 'runtime')?.pack || ''} onChange={event => setSourcePack(event.target.value)}>
          {state.coverage.filter(item => item.pack !== 'runtime').map(item => <option key={item.pack} value={item.pack}>{item.name}</option>)}
        </select></label>
        <label>Topic <input required value={label} onChange={event => setLabel(event.target.value)} placeholder="Source or topic" /></label>
        <label>Public source <input required type="url" value={url} onChange={event => setUrl(event.target.value)} placeholder="https://…" /></label>
        <Button disabled={!label.trim() || !url.trim()} type="submit">Add source</Button>
      </form>}
      <h3>Inventory</h3>
      <input aria-label="Search dependencies or Packs" placeholder="Search inventory" value={query} onChange={event => {
        setQuery(event.target.value); setOffset(0)
      }} />
      <div className="audit-homes">
        {page?.items.map(item => <article key={item.key} className="audit-home">
          <h4>{item.title}</h4>
          <p>{item.packs.join(' · ')}</p>
          {item.issue && <p>{item.issue}</p>}
          {item.evidence && (/^https:\/\//.test(item.evidence) ? <a href={item.evidence} target="_blank" rel="noreferrer">Evidence</a> : <small>{item.evidence}</small>)}
          {item.state !== null && <details><summary>Observed state</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(item.state, null, 2)}</pre></details>}
        </article>)}
      </div>
      {page && <div>
        <Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</Button>
        <span> {page.total ? offset + 1 : 0}–{Math.min(offset + 50, page.total)} of {page.total} </span>
        <Button disabled={offset + 50 >= page.total} onClick={() => setOffset(offset + 50)}>Next</Button>
      </div>}
    </section>
  </RightSidebar>
}
