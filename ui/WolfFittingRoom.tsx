import { useEffect, useState } from 'react'
import { RefreshCw, ArrowLeft, ArrowRight, Check, ChevronDown, Scissors, Sparkles, WandSparkles } from 'lucide-react'
import type { TeamView } from '../runtime/team-audit'
import type { PackSnapshot } from '../runtime/pack-snapshot'
import { api } from './api'
import { Face } from './Chrome'
import { traits } from './blueprint-traits'
import { dress, designerFit, rules, shortlist, type Fitting, type Roster } from './wolf-fitting.ts'
import './wolf-fitting.css'

type PackChoice = { id: string; name: string }
type Context = {
  pack: string
  roster: Roster
  homebase: string
  initial: PackSnapshot['lastAgentModel']
  portraitIndex: number
  auditAvailable: boolean
}
export type Selection = Pick<Context, 'pack' | 'homebase' | 'portraitIndex' | 'initial'> & {
  label: string
  draft: Fitting['draft']
  requirements?: Fitting['requirements']
}
type Props = { initial: string; back: () => void; choose: (selection: Selection) => void; single?: boolean }

async function measurements(pack: string): Promise<Context> {
  const [s, audit]: [PackSnapshot, TeamView | null] = await Promise.all([
    api.command('snapshot', { pack, history: 'window' }),
    api.command('teamReview', { pack }).catch(() => null),
  ])
  if (!s?.pack || s.pack.id !== pack || !s.agents) throw Error('The Pack is unavailable. Try again after reconnecting.')
  const { report, brief } = audit ?? {}
  return {
    pack,
    homebase: s.pack.workspace.homebase,
    initial: s.lastAgentModel,
    portraitIndex: s.nextPortraitIndex,
    auditAvailable: !!report,
    roster: {
      name: s.pack.name,
      agents: s.agents.map(({ name, role, specialties, description, ownership }) => ({
        name,
        role,
        specialties,
        description,
        ownership,
      })),
      goal: brief?.goal || report?.description || '',
      stack: report?.stack ?? [],
      suggestions: report?.team ?? [],
      recruited: (audit?.recruits ?? []).filter((r) => !r.archived).map((r) => r.specialty),
    },
  }
}

// Pip's measuring tape, pin cushion and spectacles are drawn for this view.
function Pip() {
  return (
    <svg className="fit-pip" aria-hidden="true" viewBox="0 0 168 166" fill="none">
      <path fill="#E9CA8F" opacity=".19" d="M8 86a75 75 0 1 1 150 0 75 75 0 1 1-150 0" />
      <path fill="#784336" d="M26 166c6-40 24-55 59-55s54 15 58 55" />
      <path fill="#FBE0A6" d="m51 117 34 46 32-46" />
      <path stroke="#FFBE4A" strokeWidth="9" d="M48 164q2-52 35-48 38-4 40 48" />
      <path stroke="#704539" strokeWidth="4" strokeDasharray="1 6" d="M48 164q2-52 35-48 38-4 40 48" />
      <g className="fit-nod">
        <path
          fill="#BC5138"
          d="M24 80Q7 39 19 10q20 3 39 31l52 1q14-26 39-32 6 45-7 69l14 20-16-3 5 12q-23 23-61 24-42-2-63-24l5-12-15 4z"
        />
        <path fill="#552F3D" d="M30 64q-10-25-6-44 19 11 25 27zm108 0q11-25 6-44-18 12-24 28z" />
        <path fill="#EE9655" d="M25 79q5-43 50-45l-6-11 20 9 10-10 2 14q32 5 42 43l-1 23-90 11-27-15z" />
        <path fill="#FFF2D3" d="M22 84q30-8 61 19 28-28 62-19-4 26-35 40l-27 12-31-13Q27 110 22 84" />
        <path stroke="#73352C" strokeWidth="5" strokeLinecap="round" d="M45 62q8-11 19-4m41 1q10-8 18 2" />
        <g className="fit-blink" fill="#392436">
          <ellipse cx="57" cy="79" rx="6" ry="9" />
          <ellipse cx="113" cy="79" rx="6" ry="9" />
          <circle cx="59" cy="75" r="2" fill="white" />
          <circle cx="115" cy="75" r="2" fill="white" />
        </g>
        <path fill="#392436" d="M72 99q0-6 12-6t12 6q-3 9-12 10-9-2-12-10" />
        <path d="M80 111q11 11 24-4" stroke="#542839" strokeWidth="3" strokeLinecap="round" />
        <g stroke="#432738" strokeWidth="4">
          <circle cx="55" cy="83" r="19" />
          <circle cx="113" cy="83" r="19" />
          <path d="M74 82q10-8 20 0M36 80l-14-6m110 6 13-7" />
        </g>
        <path fill="#2B746C" d="M84 135q-32-22-25 4-6 18 25 3 29 16 24-3 7-25-24-4" />
        <circle cx="84" cy="139" r="6" fill="#F3BE6A" />
      </g>
      <g transform="rotate(18 132 137)">
        <path d="M125 144v-25m8 25 7-33m0 33 12-24" stroke="#744633" strokeWidth="2" />
        <circle fill="#F9C767" cx="125" cy="119" r="4" />
        <circle fill="#FE9983" cx="140" cy="111" r="4" />
        <circle fill="#50B2A6" cx="152" cy="120" r="4" />
        <rect x="114" y="133" width="43" height="24" rx="12" fill="#D95C59" />
      </g>
    </svg>
  )
}

export function WolfFittingRoom({ initial, back, choose, single = false }: Props) {
  const [choices, setChoices] = useState<PackChoice[]>([])
  const [pack, select] = useState(single ? initial : '')
  const [retry, reload] = useState(0)
  const [context, setContext] = useState<Context>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setError('')
    if (!pack) {
      api
        .command('packs', {})
        .then((packs: PackChoice[]) => {
          if (!live) return
          if (!packs.length) {
            setError('Create a Pack before adding a teammate.')
            return
          }
          setChoices(packs)
          select(packs.find((p) => p.id === initial)?.id ?? packs[0].id)
        })
        .catch((e: Error) => {
          if (live) setError(e.message)
        })
    } else
      measurements(pack)
        .then((c) => {
          if (live) setContext(c)
        })
        .catch((e: Error) => {
          if (live) setError(e.message)
        })
    return () => {
      live = false
    }
  }, [pack, initial, retry])
  return (
    <section className="fitting" aria-label="Wolf fitting room">
      <header>
        <button type="button" onClick={back}>
          <ArrowLeft size={16} />
          Back
        </button>
        <h1>
          <Scissors size={21} />
          The fitting room
        </h1>
        {!single && choices.length > 0 && (
          <select
            aria-label="Pack to fit"
            value={pack}
            onChange={(e) => {
              if (e.target.value !== pack) select(e.target.value)
            }}
          >
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </header>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => reload((v) => v + 1)}>
            Try again
          </button>
        </p>
      ) : context && context.pack === pack ? (
        <TryOn key={pack} context={context} choose={choose} />
      ) : (
        <p role="status">Taking the Pack’s measurements…</p>
      )}
    </section>
  )
}

const coats = ['violet', 'jade', 'coral', 'gold']
const glasses = ['round', 'none', 'aviator', 'square']
const patter: Record<string, string> = {
  Direct: 'Snip, snip. There goes the preamble.',
  Warm: 'There. A little cashmere in the lining.',
  Visual: 'A picture pocket! Terribly practical.',
  Teacher: 'I’ve sewn in a tiny blackboard.',
  Plainspoken: 'I unpicked three layers of jargon.',
  'Dry wit': 'A straight face. Very difficult to hem.',
  Skeptical: 'One raised eyebrow, made to measure.',
  'Evidence-led': 'Deep pockets for receipts, naturally.',
  'Quiet by default': 'Even the buttons are whispering.',
  Persistent: 'Double stitching. This one won’t quit.',
  Minimalist: 'One perfect pocket. I kept the rest.',
  'Good teammate': 'I made room for a second pair of paws.',
  'Finish the loop': 'Every loose thread gets tied.',
  Wildcard: 'Oh good. I rarely get to use the sequins.',
}
type Edit = { name: string; selected: string[] }
function TryOn({ context: c, choose }: { context: Context; choose: Props['choose'] }) {
  const { roster, pack } = c
  const [ask, setAsk] = useState('')
  const [pick, setPick] = useState('')
  const [custom, setCustom] = useState<Fitting>()
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const [remark, say] = useState('')
  const [page, show] = useState(0)
  const [category, setCategory] = useState('Voice')
  const [thinking, setThinking] = useState(false)
  const [error, setError] = useState('')
  const rack = shortlist(roster, ask, Infinity)
  const local = rack.slice(page * 3, page * 3 + 3)
  const options = custom && page === 0 ? [custom, ...local] : local
  const wolf = options.find((w) => w.id === pick) ?? options[0]
  const index = options.indexOf(wolf)
  const edit = edits[wolf.id] ?? { name: wolf.draft.name, selected: wolf.traits }
  const name = edit.name.trim()
  const duplicate = roster.agents.some((a) => a.name.trim().toLowerCase() === name.toLowerCase())
  const draft = dress({ ...wolf.draft, name }, edit.selected)
  const avatar = { name: name || wolf.draft.name, color: coats[index], glasses: glasses[index], id: 'fitting-' + index }
  function alter(patch: Partial<Edit>) {
    setEdits({ ...edits, [wolf.id]: { ...edit, ...patch } })
  }
  function toggle(trait: string) {
    say(
      edit.selected.includes(trait)
        ? 'Off it comes. I’ll keep it on the hanger.'
        : patter[trait] || 'A touch of ' + trait.toLowerCase() + '? Excellent choice.',
    )
    alter({
      selected: edit.selected.includes(trait) ? edit.selected.filter((k) => k !== trait) : [...edit.selected, trait],
    })
  }
  async function tailor() {
    if (!ask.trim() || thinking) return
    setThinking(true)
    setError('')
    try {
      const result = await api.command('agentDesign', {
        pack,
        files: [],
        messages: [
          {
            role: 'owner',
            text:
              'Choose a distinct role that complements this Pack. Explain how it fits my request, flag overlap with existing members and suggest one first assignment. My request follows.\n' +
              ask.trim(),
          },
        ],
        draft: { name: '', description: '', role: '', specialties: '', ownership: '', dayToDay: '' },
        excludedTools: ['desktop.verify'],
        provider: c.initial?.provider,
      })
      if (!result.draft.name.trim() || !result.draft.role.trim())
        throw Error('The designer needs a little more detail. Try naming a task and the result you want.')
      const id = crypto.randomUUID()
      setCustom(designerFit(roster, result, id))
      show(0)
      setPick(id)
      say('A one-off. I even stitched in your brief.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t reach the agent designer. Try a local fit below.')
    } finally {
      setThinking(false)
    }
  }
  return (
    <>
      <div className="fit-counter">
        <Pip />
        <div className="fit-welcome">
          <small>Pip · Pack tailor</small>
          <h2 aria-live="polite">
            {thinking
              ? 'Pins in. Hold very still…'
              : remark || (ask.trim() ? 'Let’s see who fits.' : 'What shall we try on?')}
          </h2>
          <p>
            {roster.name} · {roster.agents.length} {roster.agents.length === 1 ? 'teammate' : 'teammates'}
            {c.auditAvailable ? ' · Pack audit available' : ''}.{' '}
            {roster.agents.length
              ? 'I checked the roster. Matching coats are charming. Matching job descriptions? Less so.'
              : 'A brand-new Pack! We get to pick the first coat.'}
          </p>
          <div className="fit-bespoke">
            <input
              aria-label="Describe the job"
              maxLength={1800}
              placeholder="What do you wish someone would take off your plate?"
              value={ask}
              disabled={thinking}
              onChange={(e) => {
                setAsk(e.target.value)
                show(0)
                say('')
                setPick('')
                setCustom(undefined)
                setError('')
              }}
            />
            <button type="button" onClick={tailor} disabled={!ask.trim() || thinking}>
              <WandSparkles size={16} />
              {thinking ? 'Tailoring…' : 'Tailor with AI'}
            </button>
          </div>
          <span>
            Typing ranks local roles. Check tool access in review. Tailor with AI sends your brief and Pack context to
            the agent designer.
          </span>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="fit-row fit-rack-title">
        <b>Fits for {roster.name}</b>
        <button
          type="button"
          onClick={() => {
            show((page + 1) * 3 >= rack.length ? 0 : page + 1)
            setPick('')
            say(page === 0 ? 'Wait! I have just the thing in the back.' : 'A fresh rack, straight from the press.')
          }}
        >
          <RefreshCw size={14} />
          {(page + 1) * 3 >= rack.length ? 'Back to first picks' : 'Show more wolves'}
        </button>
      </div>
      <div className="fit-rack" role="group" aria-label="Suggested wolves">
        {options.map((w, i) => (
          <button
            type="button"
            key={w.id}
            aria-pressed={wolf.id === w.id}
            onClick={() => {
              setPick(w.id)
              say(
                i === 0
                  ? 'Oh, I was hoping you’d try this one.'
                  : i === 1
                    ? 'A little bolder. Turn around for me?'
                    : 'Now that’s a splendid silhouette.',
              )
            }}
          >
            <Face agent={{ id: 'fitting-' + i, color: coats[i], glasses: glasses[i] }} />
            <span>
              <small>{i === 0 && !page ? 'Pip’s pick' : 'Try on'}</small>
              <b>{edits[w.id]?.name || w.draft.name}</b>
              {w.title}
            </span>
          </button>
        ))}
      </div>
      <div className="fit-mirror">
        <div className="fit-look">
          <div className="fit-portrait" key={wolf.id}>
            <Sparkles size={21} />
            <Face agent={avatar} />
            <Sparkles size={15} />
          </div>
          <h2>{name || wolf.draft.name}</h2>
          <strong>{wolf.title}</strong>
          <p>{wolf.draft.description}</p>
          <div className="fit-reason" aria-live="polite">
            <b>Why this fit</b>
            {wolf.why}
          </div>
          {wolf.sample && wolf.sample !== wolf.draft.description && (
            <blockquote>{wolf.id.startsWith('audit:') ? wolf.sample : '“' + wolf.sample + '”'}</blockquote>
          )}
        </div>
        <div className="fit-tailor">
          <label>
            Wolf’s name
            <input value={edit.name} maxLength={60} onChange={(e) => alter({ name: e.target.value })} />
          </label>
          {duplicate && <span role="alert">This Pack already has a wolf with that name.</span>}
          <div className="fit-row">
            <h3>Try on a trait</h3>
            <select aria-label="Trait shelf" value={category} onChange={(e) => setCategory(e.target.value)}>
              {Object.keys(traits).map((group) => (
                <option key={group}>{group}</option>
              ))}
            </select>
          </div>
          <div className="fit-choices">
            {traits[category].map(([label, rule]) => (
              <button
                key={label}
                type="button"
                title={rule}
                aria-pressed={edit.selected.includes(label)}
                disabled={!edit.selected.includes(label) && !dress(wolf.draft, [...edit.selected, label])}
                onClick={() => toggle(label)}
              >
                {edit.selected.includes(label) && <Check size={14} />}
                {label}
              </button>
            ))}
          </div>
          <div className="fit-worn">
            {edit.selected.map((t) => (
              <button type="button" key={t} aria-label={'Remove ' + t} onClick={() => toggle(t)}>
                <span>
                  <b>{t}</b> {rules.get(t)}
                </span>
                <span>×</span>
              </button>
            ))}
          </div>
          <details>
            <summary>
              <ChevronDown size={16} />
              Inside the coat · {draft?.role.length ?? 0} / 4,000
            </summary>
            <p>{draft?.role}</p>
          </details>
          <button
            className="fit-next"
            type="button"
            disabled={!draft || !name || duplicate || thinking}
            onClick={() =>
              draft &&
              choose({
                pack,
                homebase: c.homebase,
                initial: c.initial,
                portraitIndex: c.portraitIndex,
                label: roster.name,
                draft,
                requirements: wolf.requirements,
              })
            }
          >
            Review {name || 'wolf'} in {roster.name}
            <ArrowRight size={16} />
          </button>
          <small>Next, edit the full profile, model and toolkit. Nothing has been added.</small>
        </div>
      </div>
    </>
  )
}
