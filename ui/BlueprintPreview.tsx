import { useEffect, useRef, useState } from 'react'
import { Check, History, MessageCircle, Play, Square, Sparkles } from 'lucide-react'
import Markdown from 'react-markdown'
import type { recentDMs } from '../runtime/workshop/wolf-activity'
import { api } from './api'
import './blueprint-preview.css'

type Sample = ReturnType<typeof recentDMs>[number]
type Reply = { text: string; model: string }
type Pair = { saved?: Reply; draft?: Reply }
type Props = {
  pack: string
  source: string
  member: string
  revision: string
  name: string
  changes: Record<string, { base: string; value: string }>
  disabled: boolean
}
const ideas = [
  ['Advice', 'I’ve got 10 minutes. What would you prioritize and why?'],
  ['Push back', 'I want to ship today. What am I overlooking?'],
  ['Status', 'The build passed but we haven’t tested the fix on a phone. What should I tell the team?'],
]

function Bubble({ heading, answer }: { heading: string; answer?: Reply }) {
  return (
    <div className="bp-bubble">
      <strong>{heading}</strong>
      {answer ? (
        <>
          <div>
            <Markdown skipHtml disallowedElements={['img', 'a']} unwrapDisallowed>
              {answer.text}
            </Markdown>
          </div>
          <small>{answer.model}</small>
        </>
      ) : (
        <p>Waiting for a reply…</p>
      )}
    </div>
  )
}

export function BlueprintPreview({ pack, source, member, revision, name, changes, disabled }: Props) {
  const [history, showHistory] = useState(false)
  const [rows, setRows] = useState<Sample[]>()
  const [question, setQuestion] = useState('')
  const [index, select] = useState(0)
  const [results, setResults] = useState<Record<number, Pair>>({})
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const generation = useRef(0)
  const historyRequest = useRef(0)
  const [historyError, setHistoryError] = useState('')
  useEffect(
    () => () => {
      historyRequest.current++
    },
    [],
  )
  const signature = JSON.stringify(changes)
  const compare = Object.keys(changes).some((key) => key !== 'specialties')
  const selected = history ? rows?.[index] : undefined
  const current = results[history ? index : 0]
  const busy = !!progress
  function reset() {
    generation.current++
    setProgress('')
    setError('')
    setResults({})
  }
  useEffect(() => {
    reset()
    return () => {
      generation.current++
    }
  }, [signature, pack, source, member, revision])
  async function choose(recent: boolean) {
    reset()
    showHistory(recent)
    select(0)
    const token = ++historyRequest.current
    setHistoryError('')
    if (!recent) return
    setRows(undefined)
    try {
      const samples = await api.command('workshopBlueprintReplies', { pack, source, member, replay: true })
      if (token === historyRequest.current) setRows(samples)
    } catch {
      if (token === historyRequest.current)
        setHistoryError('Couldn’t load your messages. Select Recent DMs to try again.')
    }
  }
  async function run(all: boolean) {
    const token = ++generation.current
    const positions = all ? rows!.map((_, i) => i) : [history ? index : 0]
    if (all) {
      select(0)
      setResults({})
    }
    setError('')
    try {
      for (const [i, n] of positions.entries()) {
        const item = history ? rows![n] : undefined
        const sample = item ? { id: item.id, version: item.version } : { text: question.trim() }
        setResults((old) => ({ ...old, [n]: {} }))
        for (const side of compare ? (['saved', 'draft'] as const) : (['saved'] as const)) {
          if (token !== generation.current) return
          setProgress(
            (all ? `${i + 1} of ${positions.length} · ` : '') +
              (side === 'saved' ? 'Testing saved instructions…' : 'Testing draft…'),
          )
          const reply: Reply = await api.command('workshopBlueprintPreview', {
            pack,
            source,
            member,
            revision,
            sample,
            changes: side === 'draft' ? changes : {},
          })
          if (token !== generation.current) return
          setResults((old) => ({ ...old, [n]: { ...old[n], [side]: reply } }))
        }
      }
    } catch (e) {
      if (token === generation.current)
        setError(e instanceof Error ? e.message : 'Couldn’t test this message. Try again.')
    } finally {
      if (token === generation.current) setProgress('')
    }
  }
  const ready = !!(history ? selected : question.trim()) && !disabled
  const count = Object.values(results).filter((r) => (compare ? r.draft : r.saved)).length
  return (
    <section className="bp-preview" aria-label="DM preview">
      <header>
        <b>
          <MessageCircle size={16} /> DM preview
        </b>
        <div className="shop-switch" role="group" aria-label="Choose a test">
          <button aria-pressed={!history} onClick={() => void choose(false)}>
            New message
          </button>
          <button aria-pressed={history} onClick={() => void choose(true)}>
            <History size={13} /> Recent DMs
          </button>
        </div>
      </header>
      {history ? (
        <>
          {historyError && <p role="alert">{historyError}</p>}
          {!rows && !historyError && <span role="status">Finding your last 10 messages…</span>}
          {rows?.length === 0 && <p>No eligible DMs yet. Try a new message.</p>}
          {selected && (
            <>
              <div className="bp-samples" role="group" aria-label="Recent messages">
                {rows!.map((row, i) => (
                  <button
                    key={row.id}
                    aria-pressed={index === i}
                    aria-label={'Message ' + (i + 1)}
                    title={row.question.slice(0, 120)}
                    onClick={() => select(i)}
                  >
                    {i + 1}
                    {(compare ? results[i]?.draft : results[i]?.saved) && <Check size={12} />}
                  </button>
                ))}
              </div>
              <small>
                You · {new Date(selected.at).toLocaleString()} {selected.shortened && '· First 4,000 characters'}
              </small>
              <div className="bp-owner">{selected.question}</div>
            </>
          )}
        </>
      ) : (
        <>
          <div className="bp-ideas">
            {ideas.map(([label, q]) => (
              <button
                key={label}
                onClick={() => {
                  reset()
                  setQuestion(q)
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="bp-field">
            <textarea
              aria-label="Test message"
              placeholder={'Ask ' + name + ' something…'}
              value={question}
              maxLength={4000}
              rows={2}
              onChange={(e) => {
                reset()
                setQuestion(e.target.value)
              }}
            />
          </label>
        </>
      )}
      <div className="bp-test-actions">
        {busy ? (
          <button
            className="shop-plain"
            onClick={() => {
              generation.current++
              setProgress('')
            }}
          >
            <Square size={13} /> Stop preview
          </button>
        ) : (
          <>
            <button className="shop-go" disabled={!ready} onClick={() => void run(false)}>
              <Play size={14} />
              {compare ? 'Compare replies' : 'Test saved voice'}
            </button>
            {history && rows && rows.length > 1 && (
              <button className="shop-plain" disabled={!ready} onClick={() => void run(true)}>
                <Sparkles size={14} /> Replay last {rows.length}
              </button>
            )}
          </>
        )}
        <small role="status">
          {progress || (count ? count + ' tested' : compare ? 'Saved vs draft' : 'Edit the role above to compare')}
        </small>
      </div>
      {error && <p role="alert">{error}</p>}
      {current?.saved && (
        <div className="bp-compare">
          <Bubble heading="Saved instructions" answer={current.saved} />
          {compare && (current.draft || busy) && <Bubble heading="Your draft" answer={current.draft} />}
        </div>
      )}
      <small>
        Fresh replies use this wolf’s model, role and briefs. Each message runs separately and counts toward model usage
        {compare ? ' twice' : ''}. No tools, chat history or live actions. Nothing posts to chat.
        {changes.specialties && ' Specialties only affect the directory.'}
      </small>
    </section>
  )
}
