import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy, Mic } from 'lucide-react'
import { Dialog } from './Chrome'
import { Button } from './Button'
import { copyText } from './clipboard'
import { api } from './cards'
import './council.css'
import './seat-interviews.css'

const presets = ['Architecture', 'Engineering delivery', 'Security & privacy', 'Legal & regulatory', 'Sourcing & org readiness', 'Product skeptic']
const lengths = [15, 30, 45, 60, 90]

type Interview = {
  id: string
  name: string
  created: number
  started: boolean
  seat: string | null
  link: string
  roles: string[]
  minutes: number | null
  plan: string | null
}
type Made = Pick<Interview, 'name' | 'link' | 'roles' | 'minutes' | 'plan'>

const day = (at: number) => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
const state = (i: Interview) => (i.seat ? 'Seat file saved' : i.started ? 'In progress' : 'Not started')
const summary = (i: Made) => [i.minutes ? `${i.minutes} min` : '', i.roles.join(', ')].filter(Boolean).join(' · ')

function CopyLink({ link, label = 'Copy link', variant }: { link: string; label?: string; variant?: 'default' | 'outline' }) {
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (status !== 'copied') return
    const timer = setTimeout(() => setStatus('idle'), 1800)
    return () => clearTimeout(timer)
  }, [status])
  return (
    <Button type="button" variant={variant} disabled={status === 'copying'} onClick={async () => {
      setStatus('copying')
      try {
        await copyText(link)
        setStatus('copied')
      } catch {
        setStatus('failed')
      }
    }}>
      {status === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      <span role="status">{status === 'copied' ? 'Copied' : status === 'failed' ? 'Couldn’t copy. Try again' : label}</span>
    </Button>
  )
}

function Result({ made, close }: { made: Made; close: () => void }) {
  return (
    <section className="seat-interview-result" aria-label={'Interview for ' + made.name}>
      <span className="eyebrow">Link for {made.name}{summary(made) ? ' · ' + summary(made) : ''}</span>
      <textarea readOnly value={made.link} rows={2} aria-label={'Interview link for ' + made.name} onFocus={(e) => e.target.select()} />
      <small>
        This link is for {made.name} only. Anyone who opens it can take the interview as {made.name}, so send it to them
        directly and nowhere else.
      </small>
      <div className="council-invite-actions">
        <CopyLink link={made.link} variant="default" />
        <Button variant="ghost" onClick={close}>Done</Button>
      </div>
      {made.plan ? (
        <details open>
          <summary>Interview plan the interviewer will follow</summary>
          <div className="seat-interview-plan">
            <Markdown remarkPlugins={[remarkGfm]} skipHtml>{made.plan}</Markdown>
          </div>
        </details>
      ) : null}
    </section>
  )
}

export function SeatInterviews({ close, canCreate }: { close: () => void; canCreate: boolean }) {
  const [interviews, setInterviews] = useState<Interview[]>()
  const [name, setName] = useState('')
  const [roles, setRoles] = useState<string[]>([])
  const [custom, setCustom] = useState('')
  const [background, setBackground] = useState('')
  const [minutes, setMinutes] = useState(45)
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<Made>()
  const [error, setError] = useState('')
  const load = () =>
    api.command('interviewList', {}).then(setInterviews).catch((e) => setError((e as Error).message))
  useEffect(() => {
    void load()
  }, [])
  const toggle = (role: string) => setRoles((r) => (r.includes(role) ? r.filter((x) => x !== role) : [...r, role]))
  const addCustom = () => {
    const role = custom.trim().slice(0, 60)
    if (role && !roles.includes(role)) setRoles([...roles, role])
    setCustom('')
  }
  const tailored = roles.length > 0 || !!background.trim()
  const create = async () => {
    setError('')
    setBusy(true)
    try {
      setMade(await api.command('interviewCreate', { name: name.trim(), roles, background: background.trim(), minutes }))
      setName('')
      setRoles([])
      setBackground('')
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const sorted = [...(interviews ?? [])].sort((a, b) => b.created - a.created)
  return (
    <Dialog label="Seat interviews" close={() => { if (!busy) close() }} className="council-invite-dialog">
      <div className="council-invite seat-interviews">
        <h2>
          <Mic size={18} aria-hidden="true" /> Seat interviews
        </h2>
        <p>
          Interview a person for a Council seat. wolfpackd hosts the interview on its public page and saves a seat file
          you can use to seat their delegate.
        </p>
        {made ? <Result made={made} close={() => setMade(undefined)} /> : canCreate ? (
          <form
            className="seat-interview-form"
            aria-label="New seat interview"
            aria-busy={busy}
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim() && !busy) void create()
            }}
          >
            <fieldset disabled={busy}>
              <div className="seat-interview-row">
                <label className="seat-interview-name">
                  Person
                  <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Their name, e.g. Matt Austin" />
                </label>
                <label>
                  Length
                  <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                    {lengths.map((m) => <option key={m} value={m}>{m} min</option>)}
                  </select>
                </label>
              </div>
              <div className="seat-interview-roles" role="group" aria-label="Roles">
                <span>Roles</span>
                {[...presets, ...roles.filter((r) => !presets.includes(r))].map((role) => (
                  <button key={role} type="button" aria-pressed={roles.includes(role)} onClick={() => toggle(role)}>
                    {role}
                  </button>
                ))}
                <input
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addCustom()
                    }
                  }}
                  onBlur={addCustom}
                  placeholder="Other role…"
                  aria-label="Other role"
                  maxLength={60}
                />
              </div>
              <label>
                Background
                <textarea
                  value={background}
                  onChange={(e) => setBackground(e.target.value)}
                  rows={3}
                  maxLength={4000}
                  placeholder="Optional: their title and team, what they own, recent reviews, what you want their delegate to catch. Leave out NDA terms, customer data and credentials."
                />
              </label>
            </fieldset>
            <div className="council-invite-actions">
              <Button type="submit" variant="default" disabled={!name.trim() || busy}>
                {busy ? (tailored ? 'Generating interview…' : 'Creating link…') : tailored ? 'Generate interview' : 'Create link'}
              </Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={close}>Close</Button>
            </div>
            <small role={busy ? 'status' : undefined}>
              {busy && tailored
                ? 'wolfpackd is writing a plan for this person. This usually takes about 20 seconds and can take up to a minute.'
                : tailored
                  ? 'wolfpackd writes a plan for this person before it makes the link.'
                  : 'Pick roles or add background to tailor the interview.'}
            </small>
          </form>
        ) : (
          <small>Your device's role can view interviews but not create them.</small>
        )}
        {error && <p role="alert">{error}</p>}
        <section aria-label="Past interviews">
          <span className="eyebrow">Interviews</span>
          {interviews === undefined ? (
            error ? null : <small>Loading…</small>
          ) : sorted.length === 0 ? (
            <small>No seat interviews yet.</small>
          ) : (
            <ul className="council-watch-list seat-interview-list">
              {sorted.map((i) => (
                <li key={i.id}>
                  <span>
                    <b>{i.name}</b>
                    <small>{[summary(i), state(i), day(i.created)].filter(Boolean).join(' · ')}</small>
                  </span>
                  <span className="seat-interview-actions">
                    {i.plan ? <Button disabled={busy} onClick={() => setMade(i)}>Plan</Button> : null}
                    <CopyLink link={i.link} label="Link" />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Dialog>
  )
}
