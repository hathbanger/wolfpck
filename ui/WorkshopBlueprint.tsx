import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  BookOpen,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Lightbulb,
  Paperclip,
  FileText,
  History,
  Layers,
  LayoutGrid,
  List,
  Minus,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Users,
} from 'lucide-react'
import type { BlueprintProfile, BlueprintState, BlueprintWolf, Indicators } from '../runtime/workshop/blueprint'
import { BlueprintPreview } from './BlueprintPreview'
import { WorkshopFitting } from './WorkshopFitting'
import { EditReview, ReplyReviews, type ReviewScope } from './WolfReviews'
import { WolfGrid, WolfPulse, UpgradeList, TunerGuide } from './WorkshopWolfGrid'
import { keyOf, upgrades } from './wolf-tuner'
import { traits } from './blueprint-traits'
import { Face } from './Chrome'
import { api } from './api'
import { startVisibleRefresh } from './visible-interval'
import './workshop-blueprint.css'

const fields = {
  name: 'Name',
  role: 'Role instructions',
  description: 'Description',
  ownership: 'Ownership',
  dayToDay: 'Day to day',
  specialties: 'Specialties',
}
type Field = keyof typeof fields
const keys = Object.keys(fields) as Field[]
const max = (field: Field) => (field === 'role' ? 4000 : field === 'name' ? 60 : 360)
const date = (at: number) =>
  new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const fmt = (n: number) => n.toLocaleString()
const why = (e: unknown) => (e instanceof Error ? e.message : 'Couldn’t load the blueprint.')
const signals = {
  early: 'Collecting data',
  up: 'Improved',
  down: 'Declined',
  mixed: 'Mixed',
  flat: 'Unchanged',
  changed: 'Context changed',
}
type Signal = keyof typeof signals
type HistoryEntry = BlueprintState['history'][number]
const changed = (a: BlueprintProfile, b: BlueprintProfile) => keys.filter((f) => a[f] !== b[f])
const jobTotal = (s: Indicators) => s.completed + s.stopped
function SignalBadge({ value }: { value: Signal }) {
  const Icon =
    value === 'up'
      ? TrendingUp
      : value === 'down'
        ? TrendingDown
        : value === 'flat'
          ? Minus
          : value === 'early'
            ? History
            : CircleAlert
  return (
    <span className={'bp-signal bp-' + value}>
      <Icon size={15} />
      {signals[value]}
    </span>
  )
}
function Diff({ a, b }: { a: BlueprintProfile; b: BlueprintProfile }) {
  return (
    <div className="bp-diff">
      {changed(a, b).map((f) => (
        <div key={f}>
          <b>{fields[f]}</b>
          <div>
            <small>Before</small>
            <p>{a[f] || 'Blank'}</p>
          </div>
          <div>
            <small>After</small>
            <p>{b[f] || 'Blank'}</p>
          </div>
        </div>
      ))}
    </div>
  )
}
function Comparison({
  label,
  before,
  after,
  minimum,
}: {
  label: string
  before: [number, number]
  after: [number, number]
  minimum: number
}) {
  const enough = before[1] >= minimum && after[1] >= minimum
  const pct = ([n, total]: [number, number]) => (total ? (100 * n) / total : 0)
  const diff = pct(after) - pct(before)
  return (
    <div className="bp-rate">
      <b>{label}</b>
      {([before, after] as const).map((pair, i) => (
        <span key={i}>
          <span className="bp-meter">
            <i style={{ width: pct(pair) + '%' }} />
          </span>
          {pair[1] ? pair.join(' / ') : 'No data'}
        </span>
      ))}
      <strong className={enough ? (diff > 0 ? 'bp-up' : diff < 0 ? 'bp-down' : '') : ''}>
        {!enough
          ? 'Too few'
          : !diff
            ? 'Flat'
            : (diff > 0 ? '+' : '−') + (Math.abs(diff) < 0.1 ? '<0.1' : Number(Math.abs(diff).toFixed(1))) + ' pp'}
      </strong>
    </div>
  )
}
function Change({
  entry: e,
  scope,
  minimum,
  now,
  restore,
  profile,
}: {
  entry: HistoryEntry
  scope: ReviewScope
  minimum: number
  now: number
  restore: (e: HistoryEntry) => void
  profile: BlueprintProfile
}) {
  const a = e.prior,
    b = e.after
  return (
    <article className="bp-change">
      <div className="bp-line">
        <span className="bp-label">
          {date(e.at)} ·{' '}
          {changed(e.before, e.profile)
            .map((f) => fields[f])
            .join(', ')}
        </span>
        <SignalBadge value={e.signal} />
      </div>
      <h3>{e.reason}</h3>
      {e.review !== undefined && <EditReview scope={scope} edit={e.id} review={e.review} />}
      {e.signal === 'changed' && (
        <p>
          The saved profile, model or linked instructions changed outside this edit. Treat the comparison as
          inconclusive.
        </p>
      )}
      <div className="bp-rate bp-columns">
        <span>Observed</span>
        <span>Before</span>
        <span>After</span>
        <span>Change</span>
      </div>
      <Comparison
        label="Jobs completed"
        before={[a.completed, jobTotal(a)]}
        after={[b.completed, jobTotal(b)]}
        minimum={minimum}
      />
      <Comparison
        label="Rated “Nailed it”"
        before={[a.positive, a.rated]}
        after={[b.positive, b.rated]}
        minimum={minimum}
      />
      <p className="bp-note">
        Stopped jobs {a.stopped} → {b.stopped} · {date(e.start)} to {date(e.at)} vs.{' '}
        {e.end > now ? 'since then' : 'through ' + date(e.end)}
      </p>
      <details>
        <summary>See exact changes</summary>
        <Diff a={e.before} b={e.profile} />
        {changed(e.before, e.profile).some((f) => profile[f] !== e.before[f]) && (
          <button className="shop-plain" onClick={() => restore(e)}>
            Review restoring previous values
          </button>
        )}
      </details>
    </article>
  )
}
function HistoryList({
  state,
  restore,
  scope,
}: {
  scope: ReviewScope
  state: BlueprintState
  restore: (e: HistoryEntry) => void
}) {
  return (
    <div className="bp-history">
      <p>
        Up to seven days on each side of a Blueprint edit, split at the next edit. A rate needs at least {state.minimum}{' '}
        samples on each side. Other changes may also affect results.
      </p>
      <details className="bp-method">
        <summary>How the comparison works</summary>
        <p>
          Each job counts once if all its recorded events fall inside the window. We compare completed jobs with
          completed, blocked, failed and interrupted jobs. Cancelled and ongoing jobs are excluded. Ratings count
          “Nailed it” among visible replies with explicit feedback, by reply date. Changes are in percentage points
          (pp). Opposite directions show as mixed. A higher completion rate alone says nothing about answer quality.
        </p>
      </details>
      {state.history.length === 0 && (
        <div className="bp-empty">
          <History />
          <strong>No Blueprint edits yet</strong>
          <p>Saving your first change captures a baseline here.</p>
        </div>
      )}
      {state.history.map((e) => (
        <Change
          key={e.id}
          entry={e}
          scope={scope}
          minimum={state.minimum}
          now={state.now}
          restore={restore}
          profile={state.profile}
        />
      ))}
      {state.history.length === 20 && <p>Showing the latest 20 edits.</p>}
    </div>
  )
}

type Mode = 'overview' | 'edit' | 'review' | 'history' | 'replies'
function Inspector({
  review,
  pack,
  wolf,
  onSaved,
  lock,
  turn,
  stale,
  feedbackUpdated,
}: {
  stale: boolean
  review?: boolean
  feedbackUpdated: () => void
  turn: number
  pack: string
  wolf: BlueprintWolf
  onSaved: () => void
  lock: (value: boolean) => void
}) {
  const [state, setState] = useState<BlueprintState>()
  const [mode, setMode] = useState<Mode>(review ? 'replies' : 'overview')
  const [draft, setDraft] = useState<BlueprintProfile>()
  const [group, setGroup] = useState('Voice')
  const [reason, setReason] = useState('')
  const [offline, setOffline] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [saved, setSaved] = useState(false)
  const request = useRef('')
  const editing = mode === 'edit' || mode === 'review'
  const { source, id: member } = wolf
  const scope = { pack, source, member, updated: feedbackUpdated }
  useEffect(() => {
    if (editing) return
    return startVisibleRefresh(
      async (alive) => {
        try {
          const next = await api.command('workshopBlueprint', { pack, source, member })
          if (alive()) {
            setState(next)
            setOffline('')
          }
        } catch (e) {
          if (alive()) setOffline(why(e))
        }
      },
      30000,
      { refreshOnWake: true },
    )
  }, [pack, source, member, editing, reload, turn])
  function open(next: Mode) {
    setMode(next)
    lock(next === 'edit' || next === 'review')
    setError('')
    setSaved(false)
  }
  if (!state) return <p role="status">{offline || 'Reading the blueprint…'}</p>
  const { profile, history, revision } = state
  const values = draft ?? profile
  const next = Object.fromEntries(
    keys.map((f) => [f, values[f] === profile[f] ? values[f] : values[f].trim()]),
  ) as BlueprintProfile
  const edits = changed(profile, next)
  const changes = Object.fromEntries(edits.map((f) => [f, { base: profile[f], value: next[f] }]))
  const start = (entry?: HistoryEntry) => {
    const updated = { ...profile }
    if (entry) for (const f of changed(entry.before, entry.profile)) updated[f] = entry.before[f]
    setDraft(updated)
    setReason(entry ? 'Restore values from before ' + date(entry.at) : '')
    request.current = crypto.randomUUID()
    open(entry ? 'review' : 'edit')
  }
  async function save() {
    if (!edits.length || busy) return
    setBusy(true)
    setError('')
    try {
      await api.command('workshopBlueprintSave', {
        pack,
        source,
        member,
        revision,
        changes,
        reason: reason.trim(),
        key: request.current,
      })
      setDraft(undefined)
      setState(undefined)
      setReload((t) => t + 1)
      open('history')
      setSaved(true)
      onSaved()
    } catch (e) {
      setError(why(e))
    } finally {
      setBusy(false)
    }
  }
  const meta = [
    wolf.oracle ? 'Oracle' : wolf.session ? 'Build session' : wolf.alpha ? 'Alpha' : wolf.second ? 'Second' : 'Member',
    wolf.council ? 'Council' : '',
    state.source?.engineer ? 'Workshop engineer' : '',
  ].filter(Boolean)
  const room = 4000 - profile.role.length
  const blank = keys.slice(2).filter((f) => !profile[f])
  const tip = !state.source
    ? 'Check the missing instruction source in Pack settings before revising this role.'
    : room <= 400
      ? 'Review the role for repeated instructions. Keep decisions specific to ' +
        profile.name +
        ' here and put team-wide conventions in the Pack brief.'
      : blank.includes('ownership')
        ? 'Define what ' + profile.name + ' owns, what a finished job looks like and when to hand off.'
        : blank.length
          ? 'Fill in ' +
            fields[blank[0]].toLowerCase() +
            ' so teammates can tell when to bring ' +
            profile.name +
            ' in.'
          : 'Try one change at a time. In the change note, name the behavior you expect to see.'
  return (
    <>
      <div className="bp-head">
        <Face agent={wolf} />
        <div>
          <div className="bp-label">
            {wolf.packName} · {meta.join(' · ')}
          </div>
          <h2>{profile.name}</h2>
        </div>
        {!editing && (
          <button className="shop-go" disabled={!!offline} onClick={() => start()}>
            <PenLine size={15} />
            Edit wolf
          </button>
        )}
      </div>
      {!editing && (
        <div className="shop-switch" role="group" aria-label="Blueprint view">
          <button aria-pressed={mode === 'overview'} onClick={() => open('overview')}>
            Blueprint
          </button>
          <button aria-pressed={mode === 'history'} onClick={() => open('history')}>
            Changes {history.length || ''}
          </button>
          {state.source && (
            <button
              onClick={() => {
                start()
                requestAnimationFrame(() => document.querySelector('.bp-preview')?.scrollIntoView({ block: 'center' }))
              }}
            >
              Test DMs
            </button>
          )}
          {wolf.activity && (
            <button aria-pressed={mode === 'replies'} onClick={() => open('replies')}>
              Review replies
            </button>
          )}
        </div>
      )}
      {saved && (
        <p role="status" className="bp-up">
          Saved. New runs can use these instructions.
        </p>
      )}
      {offline && <p role="alert">{offline} Reconnecting…</p>}
      {mode === 'overview' && (
        <>
          {wolf.activity && <WolfPulse wolf={wolf} stale={stale || !!offline} />}
          {history.length > 0 && (
            <button className="bp-latest" onClick={() => open('history')}>
              <SignalBadge value={history[0].signal} />
              <span>{history[0].reason}</span>
              <History size={16} />
            </button>
          )}
          <div className="bp-line">
            <strong>
              <FileText size={16} />
              Role instructions
            </strong>
            <span>{fmt(profile.role.length)} / 4,000</span>
          </div>
          <span className="bp-meter">
            <i className={room <= 400 ? 'bp-high' : ''} style={{ width: profile.role.length / 40 + '%' }} />
          </span>
          <p className="bp-note">{fmt(room)} characters available</p>
          <div className="bp-audit">
            <div>
              <h3>Teammate profile</h3>
              {keys.slice(2).map((f) => (
                <div key={f} className="bp-line">
                  <span>
                    {profile[f] ? <CircleCheck className="bp-up" size={15} /> : <CircleDashed size={15} />}
                    {fields[f]}
                  </span>
                  <b>{profile[f] ? fmt(profile[f].length) + ' / 360' : 'Blank'}</b>
                </div>
              ))}
            </div>
            <div>
              <h3>Instruction sources</h3>
              {state.source ? (
                <>
                  <div className="bp-line">
                    <span>
                      <BookOpen size={15} />
                      Pack brief
                    </span>
                    <b>{state.source.mode === 'inline' ? 'Inline' : state.source.mode === 'file' ? 'File' : 'None'}</b>
                  </div>
                  <div className="bp-line">
                    <span>
                      <Paperclip size={15} />
                      Member files
                    </span>
                    <b>{wolf.linked}</b>
                  </div>
                  <div className="bp-line">
                    <span>
                      <Layers size={15} />
                      Combined briefs
                    </span>
                    <b>{fmt(state.source.bytes)} B</b>
                  </div>
                  <div className="bp-line">
                    <span>
                      <FileText size={15} />
                      Brief limit
                    </span>
                    <b>49,152 B</b>
                  </div>
                </>
              ) : (
                <p role="alert">A linked source is unavailable.</p>
              )}
            </div>
          </div>
          {wolf.activity && state.source ? (
            <UpgradeList
              wolf={wolf}
              profile={profile}
              choose={(idea) => {
                if (idea.target === 'history' || idea.target === 'replies') return open(idea.target)
                start()
                if (idea.rule) {
                  setDraft({ ...profile, role: [profile.role.trimEnd(), idea.rule].filter(Boolean).join('\n\n') })
                  setReason(idea.detail)
                }
                const field =
                  idea.target === 'directory' ? (blank.includes('ownership') ? 'ownership' : blank[0]) : 'role'
                if (field)
                  requestAnimationFrame(() => {
                    const area = document.querySelector<HTMLTextAreaElement>(
                      '.bp-field textarea[aria-label="' + fields[field] + '"]',
                    )
                    area?.focus()
                    if (area && idea.rule)
                      area.setSelectionRange(area.value.length - idea.rule.length, area.value.length)
                  })
              }}
            />
          ) : (
            <div className="bp-tip">
              <Lightbulb size={17} />
              <span>
                <b>Suggested next step</b>
                {tip}
              </span>
            </div>
          )}
          <details className="bp-full">
            <summary>Read role and profile</summary>
            <div className="bp-role">{profile.role}</div>
            <div className="bp-fields">
              {keys.slice(2).map((f) => (
                <div key={f}>
                  <b>{fields[f]}</b>
                  <p>{profile[f] || 'Blank'}</p>
                </div>
              ))}
            </div>
            {state.source?.files.map((file, i) => (
              <div className="bp-line bp-note" key={i}>
                <span>{file.name}</span>
                <span>{fmt(file.bytes)} B</span>
              </div>
            ))}
          </details>
          <p className="bp-note">
            Host rules, private notes and tool access stay separate.
            {wolf.oracle ? ' Oracle chat guidance also depends on the active idea.' : ''}
          </p>
        </>
      )}
      {mode === 'replies' && <ReplyReviews scope={scope} turn={turn} />}
      {mode === 'history' && <HistoryList scope={scope} state={state} restore={start} />}
      {mode === 'edit' && (
        <>
          <h3>Edit the profile</h3>
          <p>Changes apply to this wolf in {wolf.packName}. Shared files and tool permissions stay as they are.</p>
          {keys.map((f) => (
            <div key={f}>
              <label className="bp-field">
                <span>
                  {fields[f]}
                  <small>
                    {fmt(values[f].length)} / {fmt(max(f))}
                  </small>
                </span>
                <textarea
                  rows={f === 'role' ? 8 : f === 'name' ? 1 : 2}
                  aria-label={fields[f]}
                  maxLength={max(f)}
                  value={values[f]}
                  onChange={(e) => setDraft({ ...values, [f]: e.target.value })}
                />
              </label>
              {f === 'role' && (
                <details className="bp-traits">
                  <summary>
                    <Sparkles size={16} />
                    Add a working trait
                  </summary>
                  <p className="bp-note">Pick a trait to add its text to the role. You can edit it before saving.</p>
                  <div className="bp-groups" role="group" aria-label="Trait categories">
                    {Object.keys(traits).map((name) => (
                      <button type="button" key={name} aria-pressed={name === group} onClick={() => setGroup(name)}>
                        {name}
                      </button>
                    ))}
                  </div>
                  <div className="bp-options">
                    {traits[group].map(([label, rule]) => {
                      const role = values.role.trimEnd() + '\n\n' + rule
                      const exists = values.role.includes(rule)
                      return (
                        <button
                          key={label}
                          disabled={exists || role.length > 4000}
                          onClick={() => setDraft({ ...values, role })}
                        >
                          {exists ? <Check size={17} /> : <Plus size={17} />}
                          <span>
                            <b>
                              {label}
                              {!exists && role.length > 4000
                                ? ' · Shorten the role by ' + (role.length - 4000) + ' characters first'
                                : ''}
                            </b>
                            {rule}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </details>
              )}
              {f === 'role' && (
                <BlueprintPreview
                  key={JSON.stringify([pack, source, member, revision])}
                  pack={pack}
                  source={source}
                  member={member}
                  revision={revision}
                  name={next.name}
                  changes={changes}
                  disabled={stale || !!offline || !next.role || !next.name || !state.source}
                />
              )}
            </div>
          ))}
          <label className="bp-field">
            <span>What should improve?</span>
            <textarea
              rows={2}
              placeholder="For example, fewer repeat questions on release checks"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={280}
            />
          </label>
          <div className="bp-bottom">
            <button className="shop-plain" onClick={() => open('overview')}>
              Cancel
            </button>
            <button
              className="shop-go"
              disabled={!reason.trim() || !edits.length || !next.role || !next.name}
              onClick={() => {
                request.current = crypto.randomUUID()
                open('review')
              }}
            >
              Review changes
            </button>
          </div>
        </>
      )}
      {mode === 'review' && (
        <>
          <h3>Review changes</h3>
          <p>{reason}</p>
          {edits.includes('name') && (
            <p className="bp-warning">Renaming can change built-in instructions selected by name or alias.</p>
          )}
          <Diff a={profile} b={next} />
          <p className="bp-note">
            Workshop will compare job completion and owner ratings before and after this edit. Running jobs may keep
            their earlier instructions.
          </p>
          {error && <p role="alert">{error}</p>}
          <div className="bp-bottom">
            <button className="shop-plain" disabled={busy} onClick={() => open('edit')}>
              Back to edit
            </button>
            <button
              className="shop-plain"
              disabled={busy}
              onClick={() => {
                setState(undefined)
                open('overview')
              }}
            >
              Discard and reload
            </button>
            <button className="shop-go" disabled={busy || !edits.length} onClick={save}>
              {busy ? 'Saving…' : 'Save and monitor'}
            </button>
          </div>
        </>
      )}
    </>
  )
}

export function WorkshopBlueprint({
  pack,
  back,
  initialGrid = false,
  review,
}: {
  pack: string
  back: () => void
  initialGrid?: boolean
  review?: string
}) {
  const [grid, showGrid] = useState(initialGrid)
  const [order, sortBy] = useState('pack')
  const [subset, limitTo] = useState('all')
  const section = useRef<HTMLElement>(null)
  const [fitting, fit] = useState<string>()
  const [list, setList] = useState<BlueprintWolf[]>()
  const [expired, expire] = useState(false)
  useEffect(() => {
    if (!list) return
    expire(false)
    const timeout = setTimeout(() => expire(true), 65000)
    return () => clearTimeout(timeout)
  }, [list])
  const [selected, setSelected] = useState(review ?? '')
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [team, setTeam] = useState('')
  const [locked, setLocked] = useState(false)
  const [error, setError] = useState('')
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (locked || fitting !== undefined) return
    return startVisibleRefresh(
      async (alive) => {
        try {
          const wolves: BlueprintWolf[] = await api.command('workshopBlueprint', { pack })
          if (alive()) {
            setList(wolves)
            setError('')
          }
        } catch (e) {
          if (alive()) setError(why(e))
        }
      },
      30000,
      { refreshOnWake: true },
    )
  }, [pack, turn, locked, fitting])
  const all = list ?? []
  const packs = new Map(all.map((w) => [w.source, w.packName + (w.oracle ? ' · Oracle' : '')]))
  const groups = [
    { id: 'all', name: 'All wolves', icon: Users, rows: all },
    { id: 'size', name: 'Role ≥ 90% full', icon: Layers, rows: all.filter((w) => w.size >= 3600) },
    { id: 'edits', name: 'Edited', icon: History, rows: all.filter((w) => w.signal) },
    { id: 'up', name: 'Improved', icon: TrendingUp, rows: all.filter((w) => w.signal === 'up') },
    {
      id: 'watch',
      name: 'Needs a look',
      icon: CircleAlert,
      rows: all.filter((w) => w.signal === 'down' || w.signal === 'mixed' || w.signal === 'changed'),
    },
  ]
  const slices = [
    { id: 'regular', name: 'Regular wolves', rows: all.filter((w) => !w.oracle && !w.session) },
    { id: 'sessions', name: 'Build sessions', rows: all.filter((w) => w.session) },
    { id: 'oracles', name: 'Oracles', rows: all.filter((w) => w.oracle) },
    { id: 'pack', name: 'Pack brief', rows: all.filter((w) => w.brief !== 'none') },
    { id: 'member', name: 'Member files', rows: all.filter((w) => w.linked) },
  ]
  const filtered = [...groups, ...slices]
    .find((g) => g.id === filter)!
    .rows.filter(
      (w) =>
        (!team || team === w.source) &&
        [w.name, w.packName, w.alpha ? 'alpha' : '', w.session ? 'session' : '', w.oracle ? 'oracle' : '']
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
  const wolf = filtered.find((w) => keyOf(w) === selected) ?? filtered[0]
  function focus(w: BlueprintWolf) {
    setSelected(keyOf(w))
    showGrid(false)
    if (grid) requestAnimationFrame(() => section.current?.querySelector<HTMLElement>('.bp-inspector')?.focus())
  }
  const enabled = !!all[0]?.activity
  const inGrid = grid && enabled
  const search = (
    <div className="bp-search">
      <label>
        <Search size={16} />
        <input
          aria-label="Find a wolf"
          disabled={locked}
          placeholder="Find a wolf…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <select
        aria-label="Filter blueprints by Pack"
        disabled={locked}
        value={team}
        onChange={(e) => setTeam(e.target.value)}
      >
        <option value="">All Packs</option>
        {[...packs].map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </div>
  )
  const cards = inGrid
    ? filtered.filter((w) =>
        subset === 'input'
          ? w.activity.input > 0
          : subset === 'unrated'
            ? !w.activity.rated
            : subset === 'ideas'
              ? upgrades(w).length > 0
              : true,
      )
    : []
  if (order === 'jobs') cards.sort((a, b) => b.activity.completed - a.activity.completed)
  if (order === 'stopped') cards.sort((a, b) => b.activity.stopped - a.activity.stopped)
  if (order === 'name') cards.sort((a, b) => a.name.localeCompare(b.name))
  if (order === 'pack') cards.sort((a, b) => a.packName.localeCompare(b.packName))

  if (fitting !== undefined)
    return (
      <WorkshopFitting
        workshop={pack}
        initial={fitting}
        back={() => fit(undefined)}
        added={(w) => {
          setList((rows) => [...(rows ?? []).filter((r) => keyOf(r) !== keyOf(w)), w])
          setFilter('all')
          setTeam(w.source)
          setQuery('')
          focus(w)
          fit(undefined)
          setTurn((n) => n + 1)
        }}
      />
    )
  return (
    <section ref={section} className="shop bp" aria-label="Agent blueprints">
      <div className="shop-heading">
        <button className="shop-plain" onClick={back} disabled={locked}>
          <ArrowLeft size={16} /> Workshop
        </button>
        <h1>{inGrid ? 'Wolf tuner' : 'Agent blueprints'}</h1>
        {enabled && (
          <div className="shop-switch" role="group" aria-label="Roster view">
            <button
              disabled={locked}
              aria-pressed={inGrid}
              onClick={() => {
                showGrid(true)
                requestAnimationFrame(() =>
                  section.current?.querySelector<HTMLButtonElement>('.wt-card[data-current=true]')?.focus(),
                )
              }}
            >
              <LayoutGrid size={15} /> Grid
            </button>
            <button disabled={locked} aria-pressed={!inGrid} onClick={() => showGrid(false)}>
              <List size={15} /> Details
            </button>
          </div>
        )}
        <button
          className="shop-go"
          disabled={locked || !list}
          onClick={() => fit(team || (!wolf?.oracle && wolf?.source) || '')}
        >
          <Sparkles size={16} />
          Fit a new wolf
        </button>
        <button className="shop-plain" disabled={locked} onClick={() => setTurn((t) => t + 1)}>
          <RefreshCw size={15} />
          Refresh
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!list ? (
        <p role="status">Reading active wolves…</p>
      ) : (
        <>
          <div className="bp-filters">
            {groups.map((g) => (
              <button
                key={g.id}
                disabled={locked}
                aria-pressed={g.id === filter}
                onClick={() => {
                  setFilter(g.id)
                  setQuery('')
                  setTeam('')
                }}
              >
                <span>
                  <g.icon size={16} />
                  {g.name}
                </span>
                <b>{g.rows.length}</b>
              </button>
            ))}
          </div>
          <div className="bp-slices">
            {slices.map((g) => (
              <button
                key={g.id}
                disabled={locked}
                aria-pressed={g.id === filter}
                onClick={() => {
                  setFilter(filter === g.id ? 'all' : g.id)
                  setQuery('')
                  setTeam('')
                }}
              >
                {g.name} <strong>{g.rows.length}</strong>
              </button>
            ))}
          </div>
          {['watch', 'up', 'edits'].includes(filter) && (
            <p className="bp-note">
              Latest Blueprint edits · Needs a look includes declines, mixed results and changed context.
            </p>
          )}
          {inGrid ? (
            <>
              <div className="wt-tools">
                {search}
                <div className="bp-search">
                  <select aria-label="Filter wolf activity" value={subset} onChange={(e) => limitTo(e.target.value)}>
                    <option value="all">All activity</option>
                    <option value="input">Needs input</option>
                    <option value="unrated">No ratings</option>
                    <option value="ideas">Possible upgrades</option>
                  </select>
                  <select aria-label="Sort wolves" value={order} onChange={(e) => sortBy(e.target.value)}>
                    <option value="pack">By Pack</option>
                    <option value="jobs">Most jobs completed</option>
                    <option value="stopped">Most stopped</option>
                    <option value="name">By name</option>
                  </select>
                </div>
              </div>
              <div className="bp-line wt-summary">
                <span>
                  <b>
                    {cards.length} of {all.length} wolves
                  </b>{' '}
                  · Last 7 days · {error || expired ? 'Last read' : 'Updated'} {date(all[0].activity.at)}
                </span>
                <TunerGuide />
              </div>
              <WolfGrid selected={selected} wolves={cards} stale={!!error || expired} onSelect={focus} />
            </>
          ) : (
            <div className="bp-grid">
              <div className="bp-card bp-roster">
                {search}
                <div className="bp-label bp-line">
                  <span>{filtered.length} matching</span>
                  <span>Role size</span>
                </div>
                <div className="bp-list">
                  {filtered.map((w) => (
                    <button key={keyOf(w)} aria-pressed={w === wolf} disabled={locked} onClick={() => focus(w)}>
                      <Face agent={w} />
                      <span>
                        <b>{w.name}</b>
                        <small>
                          {w.packName}
                          {w.oracle ? ' · Oracle' : w.alpha ? ' · Alpha' : w.session ? ' · Session' : ''}
                        </small>
                        {w.signal && <SignalBadge value={w.signal} />}
                      </span>
                      <span className="bp-size">
                        {fmt(w.size)}
                        <span className="bp-meter">
                          <i className={w.size >= 3600 ? 'bp-high' : ''} style={{ width: w.size / 40 + '%' }} />
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              <section tabIndex={-1} className="bp-card bp-inspector" aria-label="Wolf details">
                {wolf ? (
                  <Inspector
                    review={review === keyOf(wolf)}
                    turn={turn}
                    stale={!!error || expired}
                    feedbackUpdated={() => setTurn((t) => t + 1)}
                    key={keyOf(wolf)}
                    pack={pack}
                    wolf={wolf}
                    lock={setLocked}
                    onSaved={() => {
                      setFilter('all')
                      setSelected(keyOf(wolf))
                      setQuery('')
                      setTeam('')
                      setTurn((t) => t + 1)
                    }}
                  />
                ) : (
                  <p>No matching wolves. Change the search or select All wolves.</p>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </section>
  )
}
