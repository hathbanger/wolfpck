import { type CSSProperties, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { fittingExclusions } from './wolf-fitting.ts'
import { coatColor } from './Chrome'
import { wolfColors } from './wolf-shape'
import {
  ArrowUp,
  Check,
  ChevronDown,
  Cpu,
  Pencil,
  Settings2,
  MessageCircle,
  CheckCheck,
  LoaderCircle,
  CircleAlert,
  UserRoundPlus,
  Store,
} from 'lucide-react'
import { api, type Row } from './cards'
import { attachmentProblem, DraftAttachments, encodeAttachments } from './FileUploads'
import { designFileType, designTextLimit } from '../runtime/upload-types'
import { AgentInstructionPicker } from './AgentInstructionPicker'
import { AgentProfilePreview } from './AgentProfilePreview'
import { AgentCatalog, KitShelf, type CatalogTab, type CatalogTool } from './AgentCatalog'
import { toolLabels } from './tool-presentation'
import { ModelPicker, type ModelSelection } from './ModelPicker'
import { WolfFittingRoom, type Selection } from './WolfFittingRoom'
import { Button } from './Button'

const empty = {
  name: '',
  description: '',
  ownership: '',
  dayToDay: '',
  role: '',
  specialties: '',
}
type Draft = typeof empty
type Turn = { role: 'builder' | 'owner'; text: string }
export type BuilderPhase = 'empty' | 'draft' | 'working' | 'saving' | 'ready' | 'error'
const fields: {
  key: keyof Draft
  label: string
  placeholder: string
  limit: number
}[] = [
  { key: 'name', label: 'Name', placeholder: 'Agent name', limit: 60 },
  {
    key: 'description',
    label: 'Description',
    placeholder: 'What can you bring to this agent?',
    limit: 360,
  },
  {
    key: 'ownership',
    label: 'Responsibilities',
    placeholder: 'One responsibility per line',
    limit: 360,
  },
  {
    key: 'dayToDay',
    label: 'Day to day',
    placeholder: 'One typical activity per line',
    limit: 360,
  },
  {
    key: 'specialties',
    label: 'Ask me about',
    placeholder: 'Topics teammates can ask about',
    limit: 360,
  },
  {
    key: 'role',
    label: 'Operating instructions',
    placeholder: 'Any additional guidance for the agent',
    limit: 4000,
  },
]

function Elapsed({ start }: { start: number }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = setInterval(
      () => setSeconds(Math.floor((Date.now() - start) / 1000)),
      1000,
    )
    return () => clearInterval(timer)
  }, [start])
  return (
    <span aria-hidden="true" className="builder-elapsed">
      {seconds}s
    </span>
  )
}

export function NewAgent({
  pack,
  homebase,
  initial,
  portraitIndex,
  create,
  cancel,
  visible,
  background,
  onProgress,
  seed,
}: {
  seed?: Selection
  pack: string
  homebase: string
  initial: ModelSelection
  portraitIndex: number
  create: (op: string, args: Row) => Promise<unknown>
  cancel: () => void
  visible: boolean
  background: () => void
  onProgress: (pack: string, phase: BuilderPhase, name: string) => void
}) {
  const [trying,tryOn]=useState(false)
  const [draft, setDraft] = useState<Draft>(seed?.draft??empty)
  const [avatar, setAvatar] = useState(seed?.draft.name[0] || 'W')
  const [binding, bind] = useState(initial)
  const [picker, pick] = useState(false)
  const [panel, setPanel] = useState<'edit' | 'settings' | null>(null)
  const [messages, history] = useState<Turn[]>([])
  const [references, attach] = useState<File[]>([])
  const [text, write] = useState('')
  const [startedAt, setStartedAt] = useState(0)
  const thinking = startedAt > 0
  const [saving, save] = useState(false)
  const [error, fail] = useState('')
  const [profile, choose] = useState('')
  const [profiles, options] = useState<Row[]>([])
  const [catalogTab, browse] = useState<CatalogTab | null>(null)
  const [tools, setTools] = useState<CatalogTool[]>([])
  const [excluded, changeTools] = useState<string[]>(() => fittingExclusions(seed?.requirements))
  const [requirements, setRequirements] = useState<{requiredTools: string[]; missingCapabilities: string[]} | null>(seed?.requirements??null)
  const [catalogError, setCatalogError] = useState('')
  const [loading, setLoading] = useState(true)
  const [attempt, reload] = useState(0)
  const choseDesktop = useRef(false)
  const active = useRef(true)
  const log = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const shown = useRef(visible)
  const editorId = useId()
  const settingsId = useId()

  useLayoutEffect(() => {
    shown.current = visible
    if (visible && !catalogTab && !picker) composer.current?.focus({ preventScroll: true })
  }, [visible])

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [pack])

  useEffect(() => {
    let live = true
    setLoading(true)
    setCatalogError('')
    Promise.all([api.command('toolkitProfiles', { pack }), api.command('toolkitState', { pack, prospective: true })])
      .then(([choices, state]) => {
        if (!live) return
        options(choices)
        setTools(state.tools)
      })
      .catch(() => { if (live) setCatalogError('Couldn’t load the Pack catalog.') })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [pack, attempt])

  useEffect(() => {
    if (visible && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [visible, messages, thinking])

  function selectProfile(id: string) {
    const selected = profiles.find((p) => p.profile === id)
    choose(id)
    setRequirements(null)
    setDraft(
      selected
        ? {
            name: selected.name,
            role: selected.role,
            description: selected.description || '',
            specialties: selected.specialties || '',
            ownership: selected.ownership || '',
            dayToDay: selected.dayToDay || '',
          }
        : empty,
    )
    setAvatar(selected?.avatar || 'W')
    attach([])
    history([])
    write('')
    fail('')
  }

  async function ask(message = text.trim() || (references.length ? 'Design the agent using the attached references.' : '')) {
    if (!message.trim() || thinking || saving) return
    const user: Turn = { role: 'owner', text: message.trim() }
    const turns = [...messages, user]
    setStartedAt(Date.now())
    fail('')
    write('')
    history(turns)
    try {
      const result = await api.command('agentDesign', {
        pack,
        files: await encodeAttachments(references),
        messages: turns.slice(-20),
        draft, excludedTools: choseDesktop.current ? excluded : excluded.filter(id => id !== 'desktop.verify'), provider: binding.provider,
      })
      if (active.current) {
        attach([])
        history([...turns, { role: 'builder', text: result.reply }])
        setDraft(result.draft)
        if (!choseDesktop.current)
          changeTools(ids => result.requiredTools.includes('desktop.verify')
            ? ids.filter(id => id !== 'desktop.verify') : [...new Set([...ids,'desktop.verify'])])
        changeTools(ids => fittingExclusions(result, ids))
        setRequirements({ requiredTools: result.requiredTools, missingCapabilities: result.missingCapabilities })
        setPanel(null)
        scroll.current?.scrollTo({ top: 0 })
        if (shown.current) composer.current?.focus({ preventScroll: true })
      }
    } catch (e) {
      if (active.current) {
        write(user.text)
        history(messages)
        fail((e as Error).message)
      }
    } finally {
      if (active.current) setStartedAt(0)
    }
  }

  const busy = thinking || saving
  const ready = !!(
    draft.name.trim() &&
    (draft.description.trim() || draft.role.trim())
  )
  const missing = requirements?.missingCapabilities ?? []
  const gaps: string[] = []
  const required = requirements?.requiredTools ?? []
  for (const id of required) {
    const tool = tools.find(t => t.id === id)
    const name = toolLabels[id] ?? id
    if (!tool) gaps.push(name + ' · availability unknown')
    else if (excluded.includes(id)) gaps.push(name + ' · removed from this kit')
    else if (!tool.enabled || ['setup required', 'failed', 'disabled', 'needs teammate', 'access limited'].includes(tool.state))
      gaps.push(name + ' · ' + tool.state)
  }
  if (required.length && ['claude', 'gemini'].includes(binding.provider))
    gaps.push('The selected provider supports tool discovery only.')
  const hasGaps = gaps.length > 0 || missing.length > 0
  const unverified = required.filter(id => {
    const tool = tools.find(t => t.id === id)
    return tool?.enabled && !excluded.includes(id) && ['check connection', 'configured · test connection'].includes(tool.state)
  })
  const preview = {
    ...draft,
    avatar,
    id: 'agent-preview',
    portrait_index: portraitIndex,
    description:
      draft.description ||
      draft.role ||
      (thinking
        ? 'Preparing a description, responsibilities, and day-to-day work from your request.'
        : 'What would you like a new teammate to take off your hands?'),
  }

  const engaged = messages.length > 0 || !!error
  const phase = saving
    ? 'saving'
    : thinking
      ? 'working'
      : error
        ? 'error'
        : ready
          ? 'ready'
          : 'empty'
  const phaseText = {
    empty: '',
    working: ready ? 'Revising profile' : 'Drafting profile',
    ready: hasGaps ? 'Review tool access' : 'Ready to add',
    saving: 'Adding to your Pack',
    error: 'Needs attention',
  }[phase]
  const draftName = draft.name.trim()
  const hasDraft = engaged || !!text.trim() || Object.values(draft).some(value => value.trim()) ||
    avatar !== 'W' || binding !== initial || choseDesktop.current || panel === 'settings'
  const progress = phase === 'empty' && hasDraft ? 'draft' : phase
  useEffect(() => { onProgress(pack, progress, draftName) }, [onProgress, pack, progress, draftName])
  if(trying)return <WolfFittingRoom single initial={pack} back={()=>tryOn(false)} choose={({draft,requirements})=>{
    setDraft(draft)
    setAvatar(draft.name[0]||'W')
    setRequirements(requirements??null)
    changeTools(ids => fittingExclusions(requirements, ids))
    tryOn(false)
  }}/>
  return (
    <article
      className="agent-page"
      data-layout={engaged ? 'conversation' : 'start'}
      data-state={phase}
      style={{ '--coat': wolfColors[coatColor(preview)][0] } as CSSProperties}
    >
      {seed&&<div className="fit-target"><span>Review before adding to <strong>{seed.label}</strong></span>
       <button type="button" disabled={busy} onClick={cancel}>Back to fittings · Discard review edits</button></div>}
      <div className="agent-builder-scroll" ref={scroll}>
        <form
          aria-label="Add agent"
          className="agent-form"
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy || !ready) return
            const files = new FormData(e.currentTarget).getAll(
              'instructionFiles',
            )
            save(true)
            try {
              const member = {
                ...draft,
                role: draft.role.trim() || draft.description.trim(),
                avatar: avatar.trim() || 'W',
              }
              await create(profile ? 'toolkitReuse' : 'agent', {
                ...(profile ? { profile, overrides: member } : member),
                instructionFiles: files,
                excludedTools: excluded,
                desktopVerification: !excluded.includes('desktop.verify'),
                binding,
              })
            } catch (e) {
              if (active.current)
                fail((e as Error).message)
            } finally {
              if (active.current) save(false)
            }
          }}
        >
          <div className="builder-stage">
            <AgentProfilePreview
              agent={preview}
              title={
                draft.name ||
                (thinking ? 'Designing your agent' : 'Design your agent')
              }
              status={
                <div className="builder-status" role="status">
                  {phaseText && (
                    <span className="builder-status-pill">
                      {phase === 'working' || phase === 'saving' ? (
                        <LoaderCircle size={14} />
                      ) : phase === 'ready' ? (
                        <CheckCheck size={15} />
                      ) : (
                        <CircleAlert size={14} />
                      )}
                      {phaseText}
                      {thinking && <Elapsed start={startedAt} />}
                    </span>
                  )}
                </div>
              }
            >
              {excluded.includes('workspace.edit') && <p>Workspace editing tool excluded</p>}
              <KitShelf tools={tools} excluded={excluded} loading={loading} error={!!catalogError} open={() => browse('tools')} />
              {requirements && (
                <section className="builder-tool-fit" aria-label="Tools needed for this role">
                  <h3>Tools needed for this role</h3>
                  <p>{required.length ? required.map(id => toolLabels[id] ?? id).join(' · ') : 'No registered tools required by this draft.'}</p>
                  {unverified.length > 0 && <p>Connection unverified · {unverified.map(id => toolLabels[id] ?? id).join(' · ')}</p>}
                  {missing.length > 0 && <><h3>Capabilities without a tool</h3><ul>{missing.map((gap,i) => <li key={i}>{gap}</li>)}</ul></>}
                  {gaps.length > 0 && <><h3>Needs setup or access</h3><ul aria-label="Tool gaps">{gaps.map((gap,i) => <li key={i}>{gap}</li>)}</ul></>}
                </section>
              )}
              {ready && !requirements && (
                <button type="button" className="tool-fit-check" disabled={busy}
                  onClick={() => void ask('Check the tools needed for this profile. Keep the profile as written and identify any gaps.')}>Check tools for this role</button>
              )}
              {ready && (
                <Button
                  className="builder-add"
                  type="submit"
                  variant="default"
                  disabled={busy}
                >
                  <UserRoundPlus size={15} />
                  {saving ? 'Adding…' : hasGaps ? 'Add with tool gaps' : 'Add agent'}
                </Button>
              )}
              <div className="builder-controls">
                {!seed&&!hasDraft&&!busy&&<button type="button" onClick={()=>tryOn(true)}><Store size={14}/> Fit a new wolf</button>}
                <button type="button" disabled={busy} onClick={() => browse('profiles')}>
                  <Store size={14} /> Browse profiles
                </button>
                <button
                  type="button"
                  aria-expanded={panel === 'edit'}
                  aria-controls={editorId}
                  disabled={busy}
                  onClick={() => setPanel(panel === 'edit' ? null : 'edit')}
                >
                  <Pencil size={13} /> Edit profile
                </button>
                <button
                  type="button"
                  aria-expanded={panel === 'settings'}
                  aria-controls={settingsId}
                  disabled={busy}
                  onClick={() =>
                    setPanel(panel === 'settings' ? null : 'settings')
                  }
                >
                  <Settings2 size={14} /> Settings
                </button>
                {!seed&&progress !== 'empty' && <button type="button" onClick={background}>Run in background</button>}
                {!seed&&<button type="button" onClick={cancel} disabled={saving}>
                  Cancel
                </button>}
              </div>
            </AgentProfilePreview>
            <fieldset
              id={editorId}
              className="builder-fields"
              hidden={panel !== 'edit'}
              disabled={busy}
            >
              <legend>Profile details</legend>
              {profiles.length > 0 && (
                <label>
                  Start from a profile
                  <select
                    aria-label="Reuse agent profile"
                    value={profile}
                    onChange={(e) => selectProfile(e.target.value)}
                  >
                    <option value="">New profile</option>
                    {profiles.map((p) => (
                      <option key={p.profile} value={p.profile}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {fields.map(({ key, label, placeholder, limit }) => (
                <label key={key}>
                  {label}
                  {key === 'name' ? (
                    <input
                      name={key}
                      aria-label={label}
                      value={draft[key]}
                      placeholder={placeholder}
                      maxLength={limit}
                      onChange={(e) => {
                        setDraft({ ...draft, [key]: e.target.value })
                      }}
                    />
                  ) : (
                    <textarea
                      name={key}
                      aria-label={label}
                      rows={key === 'role' ? 3 : 2}
                      value={draft[key]}
                      placeholder={placeholder}
                      maxLength={limit}
                      onChange={(e) => {
                        setDraft({ ...draft, [key]: e.target.value })
                        setRequirements(null)
                      }}
                    />
                  )}
                </label>
              ))}
              <label>
                Avatar initials or emoji
                <input
                  name="avatar"
                  value={avatar}
                  maxLength={8}
                  onChange={(e) => setAvatar(e.target.value)}
                />
              </label>
              <Button type="button" onClick={() => setPanel(null)}>
                <Check size={14} /> Done editing
              </Button>
            </fieldset>
            <fieldset
              id={settingsId}
              className="builder-fields"
              hidden={panel !== 'settings'}
              disabled={busy}
            >
              <legend>Agent settings</legend>
              <label>
                Model
                <button
                  type="button"
                  className="agent-binding"
                  onClick={() => pick(true)}
                >
                  <Cpu size={16} />
                  {binding.model}
                  <ChevronDown size={14} />
                </button>
              </label>
              <AgentInstructionPicker pack={pack} project={homebase} />
            </fieldset>
          </div>
        </form>
      </div>
      <section className="builder-dock" aria-label="Builder chat" data-agent-builder-drop
        onDragOver={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = busy ? 'none' : 'copy'
        }}
        onDrop={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          if (busy) return
          if (Array.from(e.dataTransfer.items).some(i => i.webkitGetAsEntry?.()?.isDirectory))
            return fail('Drop individual reference files, not folders.')
          const next = [...references, ...Array.from(e.dataTransfer.files)]
          try {
            const problem = attachmentProblem(next)
            if (problem) throw Error(problem)
            if (next.reduce((n, f) => n + (designFileType(f.name).startsWith('image/') ? 0 : f.size), 0) > designTextLimit)
              throw Error('Keep text references at or below 24 KiB total.')
            attach(next)
            fail('')
          } catch (error) { fail((error as Error).message) }
        }}>
        {references.length > 0 && <DraftAttachments files={references} busy={busy} remove={i => attach(files => files.filter((_, index) => index !== i))} />}
        {engaged && (
          <header className="builder-chat-heading">
            <MessageCircle size={17} />
            <h3>Builder chat</h3>
          </header>
        )}
        <div
          className="builder-log"
          ref={log}
          role="log"
          aria-label="Builder conversation"
        >
          {messages.map((m, i) => (
            <p key={i} data-speaker={m.role}>
              <strong>{m.role === 'owner' ? 'You' : 'Builder'}</strong>
              {m.text}
            </p>
          ))}
          {thinking && (
            <div className="builder-typing" aria-label="Builder is working">
              <i />
              <i />
              <i />
            </div>
          )}
        </div>
        {error && (
          <p role="alert" className="failure">
            {error}
          </p>
        )}
        <form
          className="composer builder-composer"
          onSubmit={(e) => {
            e.preventDefault()
            void ask()
          }}
        >
          <textarea
            aria-label="Message the agent builder"
            ref={composer}
            rows={1}
            maxLength={3000}
            placeholder={
              thinking
                ? 'The builder is working…'
                : messages.length || ready
                  ? 'Ask the builder to refine this profile…'
                  : 'Describe your new agent or drop reference files…'
            }
            value={text}
            readOnly={thinking}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault()
                void ask()
              }
            }}
          />
          <span className="send">
            <Button
              type="submit"
              aria-label="Send to builder"
              disabled={busy || (!text.trim() && !references.length)}
            >
              <ArrowUp size={18} />
            </Button>
          </span>
        </form>
      </section>
      {visible && catalogTab && (
        <AgentCatalog tab={catalogTab} changeTab={browse} tools={tools} excluded={excluded} changeTools={ids => {
              if (ids.includes('desktop.verify') !== excluded.includes('desktop.verify')) choseDesktop.current = true
              changeTools(ids)
            }}
          profiles={profiles} selectProfile={id => { selectProfile(id); setPanel(null); browse(null) }}
          profileLocked={busy} close={() => browse(null)} error={catalogError} loading={loading} retry={() => reload(n => n + 1)} />
      )}
      {visible && picker && (
        <ModelPicker
          pack={pack}
          active={binding}
          grants={[]}
          creating
          close={() => pick(false)}
          apply={async (v) => {
            bind(v)
            pick(false)
          }}
          connect={async () => {}}
        />
      )}
    </article>
  )
}
