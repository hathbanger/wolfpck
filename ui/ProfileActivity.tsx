import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { useEffect, useState } from 'react'
import { ArrowUpRight, CalendarClock, Monitor, AudioLines } from 'lucide-react'
import { api, type Row } from './cards'
import { routineList, type Overview } from './Routines'
import { startVisibleInterval } from './visible-interval'
import { profileSuggestions, type Profile } from './profile-suggestions'

export function ProfileActivity({ member, pack, data, personal, active, act, openRoutine, suggest }: {
  member: string; pack: string; data: PackSnapshotView; personal?: string; active: boolean
  act: (action: string, args: Row) => Promise<unknown>
  openRoutine: (id?: string) => void
  suggest: (source: string, recipient: string, question: string) => void
}) {
  const [hidden, setHidden] = useState(false)
  const [overview, setOverview] = useState<Overview>()
  const [error, setError] = useState('')
  const [updating, setUpdating] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!active) return
    let live = true
    let request = 0
    const refresh = async () => {
      const current = ++request
      try {
        const result: Overview = await api.command('routineState', { pack, overview: true })
        if (live && request === current) { setOverview(result); setError(''); setUpdating(false) }
      } catch {
        if (live && request === current) { setError('Could not read routine state.'); setUpdating(false) }
      }
    }
    void refresh()
    const stop = startVisibleInterval(refresh, 10000, { pack })
    return () => { live = false; stop() }
  }, [active, pack, reload])
  const rows = overview ? routineList(overview).filter(item => !item.past &&
    (item.kind === 'chat' || item.kind === 'watch' ? !!personal && item.record.thread === personal : item.record.member === member)) : []
  const suggestions = personal ? profileSuggestions(member, data.agents as Profile[]) : []
  return <div className="saved-profile-activity">
    <section className="saved-profile-card" aria-label="Routines">
      <div className="profile-card-heading"><h4>Routines</h4><button type="button" onClick={() => openRoutine()}>Manage</button></div>
      {error && <small role="alert">{error}</small>}
      {!rows.length && !error && <small>{overview ? 'No current routines for this agent.' : 'Loading routines…'}</small>}
      {rows.map(item => <div key={item.id} className="profile-routine">
        <CalendarClock size={16} aria-hidden="true" />
        <button type="button" className="profile-routine-name" onClick={() => openRoutine(item.id)}>
          <strong title={item.title}>{item.title}</strong><small>{data.pack.paused ? 'Pack paused' : item.status ?? item.cadence}</small>
        </button>
        {item.kind !== 'chat' && item.kind !== 'watch' && <button type="button" className="profile-routine-switch" role="switch"
          aria-label={item.title} aria-checked={!!item.record.enabled} disabled={updating || !!error || (!item.record.enabled && !item.record.available)}
          onClick={async () => {
            setUpdating(true)
            try { await act('routinePause', { routine: item.kind, paused: !!item.record.enabled }) }
            finally { setReload(n => n + 1) }
          }}><span /></button>}
      </div>)}
    </section>
    {personal && suggestions.length > 0 && <section className="saved-profile-card" aria-label="Suggested">
      <div className="profile-card-heading"><h4>Suggested</h4><button type="button" aria-expanded={!hidden}
        aria-controls="profile-suggestion-list" onClick={() => setHidden(value => !value)}>{hidden ? 'Show' : 'Hide'}</button></div>
      <ul id="profile-suggestion-list" hidden={hidden}>
        {suggestions.map(item => <li key={item.recipient}>
          <button type="button" className="details-link" onClick={() => suggest(personal, item.recipient, item.question)}>
            <span>{item.label}</span><ArrowUpRight size={14} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </section>}
    <section className="saved-profile-card profile-integration" aria-label="Computer">
      <div><h4>Computer</h4><small>No live preview in this profile</small></div><Monitor size={22} aria-hidden="true" />
    </section>
    <section className="saved-profile-card profile-integration" aria-label="Voice chat">
      <div><h4>Voice chat</h4><small>Unavailable for agent chats</small></div><AudioLines size={22} aria-hidden="true" />
    </section>
  </div>
}
