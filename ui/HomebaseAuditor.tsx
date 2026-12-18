import { startVisibleInterval } from './visible-interval'
import { useCallback, useEffect, useState } from 'react'
import { ArrowUpRight, CircleCheck, Folder, RefreshCw, ScanSearch, X } from 'lucide-react'
import type { AuditState, AuditTarget } from '../runtime/workshop/homebase-audit'
import { Button } from './Button'
import { api } from './cards'
import { message } from './agent-apps/useAgentApps'
import { RightSidebar } from './RightSidebar'

type Home = AuditState['homes'][number]

function HomebaseResult({ item, draft }: {
  item: Home
  draft: (item: Home, target: AuditTarget) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [recipient, setRecipient] = useState('')
  const [sending, setSending] = useState(false)
  const findings = item.report?.findings
  const target = item.targets.find(t => t.thread === recipient) ?? item.targets[0]

  return <article className="audit-home">
    <header>
      <span className="audit-folder"><Folder size={19} aria-hidden="true" /></span>
      <div>
        <h3>{item.packs.join(' · ')}</h3>
        <p>{item.home}</p>
      </div>
      <span className="audit-result" data-clear={findings?.length === 0}>
        {findings?.length === 0 && <CircleCheck size={14} aria-hidden="true" />}
        {!item.report ? 'Scheduled' : !findings ? 'Unavailable' : findings.length === 0 ? 'Clear' :
          `${findings.length} ${findings.length === 1 ? 'opportunity' : 'opportunities'}`}
      </span>
    </header>
    {item.report && <footer>
      <span>{findings ? 'Checked' : 'Attempted'} <time dateTime={new Date(item.report.checked).toISOString()}>
        {new Date(item.report.checked).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'short'})}
      </time></span>
      {!!findings?.length && <Button variant="ghost" aria-expanded={open} aria-label={`Review findings for ${item.packs.join(' and ')}`} onClick={() => setOpen(!open)}>
        {open ? 'Hide findings' : 'Review findings'} <ArrowUpRight size={15} aria-hidden="true" />
      </Button>}
      {findings === null && <span>Check the homebase location or reconnect its drive.</span>}
    </footer>}
    {open && !!findings?.length && <div className="audit-findings">
      <ul>
        {findings.map(finding => <li key={finding.title}>
          <h4>{finding.title}</h4>
          <strong>{finding.evidence}</strong>
          <p>{finding.next}</p>
        </li>)}
      </ul>
      {target ? <div className="audit-handoff">
        <label>Review with
          <select aria-label={`Cleanup reviewer for ${item.packs.join(' and ')}`} value={target.thread} onChange={e => setRecipient(e.target.value)}>
            {item.targets.map(t => <option key={t.thread} value={t.thread}>{t.name} · {t.packName}</option>)}
          </select>
        </label>
        <Button variant="default" disabled={sending} onClick={() => {
          setSending(true)
          void draft(item, target).finally(() => setSending(false))
        }}>Prepare cleanup draft <ArrowUpRight size={15} aria-hidden="true" /></Button>
      </div> : <p>Add an agent to this Pack to prepare a cleanup draft.</p>}
    </div>}
  </article>
}

export function HomebaseAuditor({ pack, thread, close, openDraft }: {
  pack: string
  thread: string
  close: () => void
  openDraft: (target: AuditTarget, home: string, text: string) => Promise<void>
}) {
  const [state, setState] = useState<AuditState>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const command = useCallback((action: string, args = {}) => api.command(action, {pack, thread, ...args}), [pack, thread])
  useEffect(() => {
    let live = true
    let pending = false
    async function refresh() {
      if (pending) return
      pending = true
      try {
        const next = await command('workshopAuditState')
        if (live) setState(next)
      } catch (error) {
        if (live) setError(message(error))
      } finally { pending = false }
    }
    void refresh()
    const stopPolling = startVisibleInterval(refresh, 10_000, { allPacks: true })
    return () => { live = false; stopPolling() }
  }, [command])

  async function scan() {
    setBusy(true)
    setError('')
    try { setState(await command('workshopAuditScan')) }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function draft(item: Home, target: AuditTarget) {
    setError('')
    try {
      await openDraft(target, item.home, await command('workshopAuditBrief', {
        source:target.pack,recipient:target.thread,home:item.home,checked:item.report?.checked,
      }))
    } catch (error) { setError(message(error)) }
  }

  const homes = state?.homes ?? []
  const counts = homes.flatMap(item => item.report?.findings ? [item.report.findings.length] : [])
  const opportunities = counts.reduce((total, count) => total + count, 0)
  const clear = counts.filter(count => count === 0).length
  const scanning = busy || state?.scanning
  return <RightSidebar label="Homebase audit" className="homebase-audit-sidebar" defaultWidth={420} close={close}>
    <header className="audit-sidebar-head">
      <h2>Homebase audit</h2>
      <Button variant="ghost" aria-label="Close homebase audit" onClick={close}><X size={17} /></Button>
    </header>
    <section className="homebase-audit" aria-label="Homebase audit results">
    <div className="audit-hero">
      <header>
        <span className="audit-emblem"><ScanSearch size={23} aria-hidden="true" /></span>
        <div><p>Daily cleanup checks across your Pack homebases.</p></div>
        <Button variant="default" disabled={!state || !homes.length || scanning || state.paused} onClick={() => void scan()}>
          <RefreshCw size={15} aria-hidden="true" /> {scanning ? 'Scanning…' : 'Scan now'}
        </Button>
      </header>
      {state && <dl>
        <div><dt>Homebases checked</dt><dd>{counts.length}<span> / {homes.length}</span></dd></div>
        <div><dt>Cleanup opportunities</dt><dd>{opportunities}</dd></div>
        <div><dt>Clear on these checks</dt><dd>{clear}</dd></div>
      </dl>}
    </div>
    {error && <p role="alert">{error}</p>}
    {state?.paused && <p role="status">Workshop is paused. Resume it to scan again.</p>}
    {state && !homes.length && <p>Choose a homebase in a Pack to start auditing it.</p>}
    {!state && !error && <p role="status">Opening the audit…</p>}
    <div className="audit-homes">{homes.map(item => <HomebaseResult key={item.home} item={item} draft={draft} />)}</div>
    </section>
  </RightSidebar>
}
