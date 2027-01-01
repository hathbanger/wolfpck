import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { SubscriptionRecoverySetting } from './SubscriptionRecoverySetting'
import { ModelPlacementSetting } from './ModelPlacementSetting'
import { ConversationModelSetting } from './ConversationModelSetting'
import './agent-profile.css'
import { SharedExamples, TeammateFields } from './TeammateProfile'
import { TaughtLessons } from './TaughtLessons'
import { AgentInterview } from './AgentInterview'
import { AgentTherapy } from './AgentTherapy'
import { FirstAssignment } from './FirstAssignment'
import { LiveProfile } from './LiveProfile'
import { MemberInstructions } from './AgentInstructionPicker'
import { instructionLabel } from './PackWorkspace'
import type { PackWorkspace } from '../runtime/pack-config'
import { AgentToolkit } from './Toolkit'
import { PrivateNotebook } from './PrivateNotebook'
import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Settings2, X } from 'lucide-react'
import { ProfileActivity } from './ProfileActivity'
import { Face, coatColor } from './Chrome'
import { wolfColors, wolfStill } from './wolf-shape'
import {
  agentColors,
  agentGlasses,
  agentPatterns,
  type AgentColor,
} from '../runtime/agent-colors'
import { Button } from './Button'
import { RightSidebar } from './RightSidebar'
import { sourceName } from './ModelPicker'
import { api, type Row } from './cards'

export function AgentDetails({
  agent,
  pack,
  data,
  act,
  close,
  openChat,
  apps,
  openRoutine,
  suggest,
  canConfigureRecovery,
  tuning,
  closeTuning,
}: {
  agent: Row
  pack: string
  data: PackSnapshotView
  act: (action: string, args: Row) => Promise<any>
  close: () => void
  openChat: (id: string, event?: string) => void
  apps: () => void
  openRoutine: (id?: string) => void
  suggest: (source: string, recipient: string, question: string) => void
  canConfigureRecovery?: boolean
  /** The change this agent is making to itself, shown in place of the form. */
  tuning?: string
  closeTuning?: () => void
}) {
  const personal = data.threads.find(
    (t: Row) =>
      t.owner === agent.id &&
      !t.peer && !t.surface &&
      !data.groups.some((g: Row) => g.id === t.id),
  )
  const binding = JSON.parse(agent.binding),
    current = JSON.parse(personal?.binding ?? agent.binding)
  const backup = personal && data.activeBackups?.[personal.id]
  const running = backup && backup.until > Date.now() ? backup : undefined
  const assignment = data.firstAssignments?.find((a: Row) => a.member === agent.id)
  const remembered = data.events.filter(
    (e: Row) =>
      e.thread === personal?.id &&
      (e.teammate_topic || e.relay_label || e.profile_field),
  )
  const grants = data.grants.filter(
    (g: Row) => g.member === agent.id && g.enabled,
  )
  const pending = data.tasks.filter(
    (t: Row) =>
      t.owner === agent.id && !['cancelled', 'completed'].includes(t.state),
  )
  const pairs = data.threads.filter(
    (t: Row) => t.peer && (t.owner === agent.id || t.peer === agent.id),
  )
  const [unsavedRole, setUnsavedRole] = useState(false)
  const [tab, setTab] = useState<'Activity' | 'Library' | 'Edit' | 'Setup'>('Activity')
  const settings = tab === 'Edit' || tab === 'Setup'
  const tabs = settings ? (['Edit', 'Setup'] as const) : (['Activity', 'Library'] as const)
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0 }, [tab])
  // The profile opens first and then moves to the settings, so the owner can follow where the agent goes.
  useEffect(() => {
    if (!tuning) return
    const timer = window.setTimeout(() => setTab('Edit'), 700)
    return () => window.clearTimeout(timer)
  }, [tuning])
  const [busy, setBusy] = useState(false)
  const [skills,setSkills]=useState<Row[]>([])
  const [skillError,setSkillError]=useState('')
  const [saved, setSaved] = useState(false)
  const dismiss = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // When the agent opened this itself, the owner may be in the middle of a message.
    if (!tuning) dismiss.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => setUnsavedRole(false), [agent.role])
  async function color(value: AgentColor) {
    await act('agentColor', { id: agent.id, color: value })
  }
  return (
    <RightSidebar className="agent-details saved-agent-profile" label="Agent details" close={close} defaultWidth={320}>
      <header>
        <button type="button" aria-label="Agent settings" aria-pressed={settings}
          onClick={() => setTab(settings ? 'Activity' : 'Edit')}><Settings2 size={17} /></button>
        <h2 className="sr-only">Teammate profile</h2>
        <button ref={dismiss} onClick={close} aria-label="Close agent details"><X size={17} /></button>
      </header>
      <div className="agent-portrait">
        <Face agent={agent} />
        <h3>{agent.name}</h3>
        <small>{data.workshop?.permissions?.member===agent.id?'Permissions · Workshop':data.workshop?.dexter===agent.id?'Global agent · Workshop':data.resident?.member===agent.id?'Pack resident':data.pack.name}</small>
      </div>
      <div className="profile-tabs" role="tablist" aria-label={settings ? 'Agent settings' : 'Teammate profile'}>
        {tabs.map((name, i) => <button key={name} role="tab" id={'profile-tab-' + name}
          aria-selected={tab === name} aria-controls={'profile-' + name} tabIndex={tab === name ? 0 : -1}
          onClick={() => setTab(name)} onKeyDown={e => {
            const next = e.key === 'ArrowRight' || e.key === 'ArrowLeft' ? 1 - i : e.key === 'Home' ? 0 : e.key === 'End' ? 1 : -1
            if (next < 0) return
            e.preventDefault(); setTab(tabs[next]); document.getElementById('profile-tab-' + tabs[next])?.focus()
          }}>{name}</button>)}
      </div>
      <div className="details-scroll" ref={scroll}>
        <div role="tabpanel" tabIndex={0} id="profile-Activity" aria-labelledby="profile-tab-Activity" hidden={tab !== 'Activity'}>
          <ProfileActivity member={agent.id} pack={pack} data={data} personal={personal?.id}
            active={tab === 'Activity'} act={act} openRoutine={openRoutine} suggest={suggest} />
        </div>
        <div role="tabpanel" tabIndex={0} id="profile-Library" aria-labelledby="profile-tab-Library" hidden={tab !== 'Library'}>
        <p className="profile-intro">{agent.description || `Get to know ${agent.name} through an interview.`}</p>
        {([['Ask me about', agent.specialties], ['What I look after', agent.ownership], ['A day in my life', agent.dayToDay]] as const).map(([title, text]) =>
          text?.trim() && <section className="profile-story" key={title}><h4>{title}</h4><ul>{text.split(/\n/).map((line: string) => line.trim()).filter(Boolean).map((line: string, i: number) => <li key={i}>{line}</li>)}</ul></section>)}
        <TaughtLessons pack={pack} member={agent.id} name={agent.name} />
        <AgentInterview pack={pack} agent={agent} unsaved={unsavedRole}
          examples={data.events.filter((e: Row) => e.thread === personal?.id && e.author === agent.id && !e.hidden &&
            e.kind === 'text' && typeof e.body.text === 'string' && e.body.text.trim()).slice(-6).reverse()} />
        <AgentTherapy pack={pack} agent={agent} />
        {assignment && <section><h4>First assignment</h4><p>{assignment.objective}</p><FirstAssignment pack={pack} assignment={assignment} chat={openChat}/></section>}
        <SharedExamples pack={pack} member={agent.id} openChat={openChat} />
        {pending.length > 0 && (
          <section>
            <h4>Open work</h4>
            {pending.map((t: Row) => (
              <button
                className="details-link"
                key={t.id}
                onClick={() => openChat(t.thread)}
              >
                <span>
                  {t.input}
                  <small>{t.state.replaceAll('_', ' ')}</small>
                </span>
                <ArrowUpRight size={13} />
              </button>
            ))}
          </section>
        )}
        {pairs.length > 0 && (
          <section>
            <h4>Agent conversations</h4>
            {pairs.map((t: Row) => (
              <button
                className="details-link"
                key={t.id}
                onClick={() => openChat(t.id)}
              >
                <span>
                  {[t.peer, t.owner]
                    .map(
                      (id) => data.agents.find((a: Row) => a.id === id)?.name,
                    )
                    .join(' & ')}
                </span>
                <ArrowUpRight size={13} />
              </button>
            ))}
          </section>
        )}
        </div>
        <div role="tabpanel" tabIndex={0} id="profile-Edit" aria-labelledby="profile-tab-Edit" hidden={tab !== 'Edit'}>
        {tuning && tab === 'Edit' && <LiveProfile key={tuning} pack={pack} id={tuning} agent={agent} version={data}
          canDecide={!!canConfigureRecovery} act={act} close={() => closeTuning?.()} />}
        {/* The form stays underneath, so what the owner typed there and did not save is still there afterwards. */}
        <div style={{ display: tuning ? 'none' : 'contents' }}>
        <fieldset className="coat-picker">
          <legend>Icon color</legend>
          {agentColors.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={coatColor(agent) === c}
              title={c}
              onClick={() => color(c)}
              style={{ background: wolfColors[c][0] }}
            >
              {coatColor(agent) === c && <Check size={13} />}
            </button>
          ))}
        </fieldset>
        <fieldset className="pattern-picker">
          <legend>Coat pattern</legend>
          {agentPatterns.map((pattern) => (
            <button
              key={pattern}
              title={pattern}
              aria-label={pattern}
              aria-pressed={(agent.pattern ?? 'solid') === pattern}
              onClick={() => act('agentPattern', { id: agent.id, pattern })}
            >
              <img
                src={wolfStill('scout', coatColor(agent), pattern, agent.glasses)}
                width="27"
                height="27"
                alt=""
              />
              <span>{pattern}</span>
            </button>
          ))}
        </fieldset>
        <fieldset className="pattern-picker">
          <legend>Glasses</legend>
          {agentGlasses.map((glasses) => (
            <button
              key={glasses}
              type="button"
              aria-pressed={(agent.glasses ?? 'none') === glasses}
              onClick={() => act('agentGlasses', { id: agent.id, glasses })}
            >
              <img
                src={wolfStill('scout', coatColor(agent), agent.pattern, glasses)}
                width="27"
                height="27"
                alt=""
              />
              <span>{glasses[0].toUpperCase() + glasses.slice(1)}</span>
            </button>
          ))}
        </fieldset>
        <form
          key={agent.name}
          onChange={e => {
            setSaved(false)
            setUnsavedRole(new FormData(e.currentTarget).get('role') !== agent.role)
          }}
          onSubmit={async (e) => {
            e.preventDefault()
            const values = Object.fromEntries(new FormData(e.currentTarget))
            setBusy(true)
            try {
              if (await act('profile', { id: agent.id, ...values })) {
                setSaved(true)
                setUnsavedRole(false)
              }
            } finally {
              setBusy(false)
            }
          }}
        >
          <label>
            Name
            <input
              name="name"
              defaultValue={agent.name}
              required
              maxLength={60}
              autoComplete="off"
            />
          </label>
          <label>
            Description
            <textarea key={agent.description} name="description" defaultValue={agent.description} maxLength={360} rows={2} />
          </label>
          <label>
            Role
            <textarea
              key={agent.role}
              name="role"
              defaultValue={agent.role}
              required
              maxLength={4000}
              rows={2}
            />
          </label>
          <label>
            Avatar initials or emoji
            <input
              name="avatar"
              defaultValue={agent.avatar}
              required
              maxLength={8}
            />
          </label>
          <fieldset className="team-profile-fields">
            <legend>Teammate profile</legend>
            <small>Agents in this Pack use these details to choose whom to ask.</small>
            <TeammateFields specialties={agent.specialties} ownership={agent.ownership} />
            <label>
              Day to day
              <textarea key={agent.dayToDay} name="dayToDay" defaultValue={agent.dayToDay} maxLength={360} rows={3}
                placeholder="One typical activity per line" />
            </label>
          </fieldset>
          <Button disabled={busy} variant="default">
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
          {saved && (
            <span className="saved-profile" role="status">
              Saved
            </span>
          )}
        </form>
        </div>
        </div>
        <div role="tabpanel" tabIndex={0} id="profile-Setup" aria-labelledby="profile-tab-Setup" hidden={tab !== 'Setup'}>
        <details className="agent-skills" onToggle={e=>{if(e.currentTarget.open)api.command('agentSkills',{pack,member:agent.id}).then(setSkills).catch(e=>setSkillError(e.message))}}>
          <summary>Effective skills</summary>
          {skillError ? <p role="alert">{skillError}</p> : skills.length ? skills.map(k=><p key={k.id}><strong>{k.name}</strong> · {k.scope} · v{k.version}<br/>{k.description}{k.overrides.length>0&&<small>Overrides {k.overrides.map((x:Row)=>x.scope+' v'+x.version).join(', ')}</small>}</p>) : <p>No active skills available.</p>}
        </details>
        <section>
          <h4>Inherited from {data.pack.name}</h4>
          <dl>
            <dt>Homebase directory</dt>
            <dd>{data.pack.workspace.homebase || 'Session default'}</dd>
            <dt>Pack instructions</dt>
            <dd>
              {
                instructionLabel[
                  data.pack.workspace
                    .instructionMode as PackWorkspace['instructionMode']
                ]
              }
            </dd>
          </dl>
          {current.provider?.startsWith('codex-') && (
            <small>
              Codex uses this workspace for chat. Commands are limited to
              enabled Pack tools.
            </small>
          )}
        </section>
        <MemberInstructions
          pack={pack}
          project={data.pack.workspace.homebase}
          member={agent.id}
          files={data.memberInstructions
            .filter((row: Row) => row.member === agent.id)
            .map((row: Row) => row.path)}
          act={act}
        />
        <PrivateNotebook
          pack={pack}
          member={agent.id}
          head={agent.memory_version}
          name={agent.name}
          packName={data.pack.name}
        />
        <PrivateNotebook
          working
          pack={pack}
          member={agent.id}
          head={agent.working_version}
          name={agent.name}
          packName={data.pack.name}
        />
        <section><h4>Apps</h4><button className="details-link" onClick={apps}>Manage apps for this chat <ArrowUpRight size={13}/></button></section>
        <AgentToolkit
          pack={pack}
          member={agent.id}
          provider={current.provider}
        />
        <section>
          <h4>Model &amp; grants</h4>
          <dl>
            <dt>Personal chat</dt>
            <dd>
              {sourceName(current.provider)} · {current.model}
            </dd>
            {running && <>
              <dt>Running on now</dt>
              <dd>
                {sourceName(running.provider)} · {running.model} (backup until {new Date(running.until).toLocaleString()})
              </dd>
            </>}
            <dt>Agent default</dt>
            <dd>
              {sourceName(binding.provider)} · {binding.model}
            </dd>
            <dt>Credential grants</dt>
            <dd>
              {[...new Set(grants.map((g: Row) => g.scope))].join(', ') ||
                'None'}
            </dd>
          </dl>
        </section>
        <ConversationModelSetting pack={pack} member={agent.id} data={data}/>
        {canConfigureRecovery && <SubscriptionRecoverySetting pack={pack} agent={agent} current={current} data={data} act={act} />}
        {canConfigureRecovery && <ModelPlacementSetting key={`${agent.id}:${current.provider}:${current.model}:${current.effort??''}`} pack={pack} agent={agent} current={current} data={data} act={act} />}
        {remembered.length > 0 && (
          <section>
            <h4>Remembered in chat</h4>
            {remembered.map((e: Row) => (
              <div className="remembered-source" key={e.id}>
                <p>
                  {e.teammate_topic || e.profile_field
                    ? e.body.text
                    : e.relay_label}
                </p>
                <button
                  onClick={() =>
                    act('unshareRelay', { thread: personal!.id, id: e.id })
                  }
                >
                  {e.profile_field
                    ? 'Remove from profile'
                    : e.teammate_topic
                      ? 'Forget instruction'
                      : 'Stop sharing'}
                </button>
              </div>
            ))}
          </section>
        )}
        <details>
          <summary>Membership</summary>
          <code>{agent.id}</code>
        </details>
        </div>
      </div>
    </RightSidebar>
  )
}
