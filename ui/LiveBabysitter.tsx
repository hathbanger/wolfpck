import { ChevronDown, Radar } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ChatMergeRow } from '../runtime/github-watches'
import { api } from './cards'
import { displayTime } from './display-time'
import { EvidenceLink } from './EvidenceLink'
import './live-babysitter.css'

export function LiveBabysitter({ rows, pack, onError }: {
  rows: ChatMergeRow[]
  pack: string
  onError: (message: string) => void
}) {
  const finished = rows.filter(row => ['Complete','Finished','Stopped'].includes(row.monitoring))
  const active = rows.filter(row => !finished.includes(row)).sort((a,b) => b.checked - a.checked)
  const history = finished.sort((a,b) => b.checked - a.checked)
  return <section className="live-babysitter" aria-label="Live Babysitter status">
    <details className="babysitter-disclosure">
      <summary>
        <Radar size={15} aria-hidden="true" />
        <strong>Babysitter</strong>
        <span className="babysitter-counts">
          {active.length ? `${active.length} open` : (history.length ? `${history.length} finished` : '')}
        </span>
        {active.length === 1 && <span className="babysitter-preview">PR #{active[0].number} · {active[0].descriptions.at(-1)?.text ?? active[0].monitoring}</span>}
        <ChevronDown className="babysitter-chevron" size={14} aria-hidden="true" />
      </summary>
      {!!active.length && <ul className="babysitter-rows" aria-label="Open watches">
        {active.map(row => <BabysitterRow key={row.url} row={row} pack={pack} onError={onError} />)}
      </ul>}
      {!!history.length && <details className="babysitter-completed">
        <summary>Completed watches ({history.length})</summary>
        <ul className="babysitter-rows" aria-label="Completed watches">
          {history.map(row => <BabysitterRow key={row.url} row={row} pack={pack} onError={onError} />)}
        </ul>
      </details>}
    </details>
  </section>
}

function BabysitterRow({ row, pack, onError }: {
  row: ChatMergeRow
  pack: string
  onError: (message: string) => void
}) {
  const [playing, setPlaying] = useState(false)
  const [index, setIndex] = useState(0)
  const { descriptions } = row
  const count = descriptions.length
  const latest = descriptions[count - 1]
  const shown = playing && count ? descriptions[index % count] : latest
  useEffect(() => {
    if (!playing || count < 2) return
    const timer = window.setInterval(() => setIndex(i => (i + 1) % count), 7000)
    return () => window.clearInterval(timer)
  }, [playing, count])

  return <li>
    <div className="babysitter-row-heading">
      <EvidenceLink pack={pack} url={row.url} open={() => {
        void api.command('openEvidenceLink', { url: row.url }).catch(() => onError('Could not open this link.'))
      }}>PR #{row.number}</EvidenceLink>
      <span>{row.monitoring}</span>
      {row.base && <span>Target: <code>{row.base}</code></span>}
    </div>
    <small>Observed {displayTime(row.checked)}{latest && <> · Description updated {displayTime(latest.at)}</>}</small>
    <p>{playing && <strong>{shown?.id === latest?.id ? 'Latest' : 'History'} · {index % count + 1}/{count}: </strong>}{shown?.text}</p>
    {count > 1 && <div className="babysitter-history">
      <button type="button" className="followup-action" onClick={() => {
        setIndex(0)
        setPlaying(!playing)
      }}>{playing ? 'Show latest' : 'Cycle descriptions'}</button>
      <details onToggle={event => { if (event.currentTarget.open) setPlaying(false) }}>
        <summary>Read description history ({count})</summary>
        <ol>
          {descriptions.map(entry => <li key={entry.id}>
            <small>{entry.id === latest.id ? 'Latest' : 'History'} · {displayTime(entry.at)}</small>
            <p>{entry.text}</p>
          </li>)}
        </ol>
      </details>
    </div>}
  </li>
}
