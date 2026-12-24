import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { ConversationModelSetting } from './ConversationModelSetting'
import { CodingTools } from './CodingTools'
import { AssistantConnection } from './Routines'
import { PackIntegrations } from './PackIntegrations'
import { useEffect, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  Boxes,
  Check,
  ChevronRight,
  Database,
  FolderGit2,
  History,
  KeyRound,
  ListChecks,
  Pencil,
  Pause,
  Play,
  Plus,
  RefreshCw,
  UsersRound,
} from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { PackIcon } from './PackIcon'
import { Face } from './Chrome'
import { WorkspaceFields } from './PackWorkspace'
import type { PackWorkspace } from '../runtime/pack-config'
import type { ProjectFact } from '../runtime/project-environment'

export type PackDraft = { name: string; workspace: PackWorkspace }
type Overview = {
  remotes: { name: string; url: string; github?: string }[]
  facts: ProjectFact[]
}
const cleanError = (e: unknown) =>
  String(e instanceof Error ? e.message : e)

function ProjectDetails({
  pack,
  homebase,
}: {
  pack: string
  homebase: string
}) {
  const [overview, setOverview] = useState<Overview>()
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let live = true
    setOverview(undefined)
    setError('')
    if (homebase)
      api
        .command('packProjectOverview', { pack })
        .then((data) => {
          if (live) setOverview(data)
        })
        .catch((e) => {
          if (live) setError(cleanError(e))
        })
    return () => {
      live = false
    }
  }, [homebase, pack, revision])
  if (!homebase) return null
  return (
    <section className="pack-management-card">
      <header>
        <h2>Project connections</h2>
        <button
          type="button"
          aria-label="Refresh project connections"
          title="Refresh project connections"
          onClick={() => refresh((v) => v + 1)}
        >
          <RefreshCw size={15} />
        </button>
      </header>
      <small className="pack-subpath">{homebase}</small>
      {error ? (
        <p role="alert">{error}</p>
      ) : !overview ? (
        <p role="status">Reading project settings…</p>
      ) : (
        <>
          {overview.remotes.map((r) => (
            <div className="pack-fact" key={r.name}>
              <FolderGit2 size={16} />
              <div>
                <strong>{r.github ?? r.url}</strong>
                <small>Git remote · {r.name}</small>
              </div>
              {r.github && (
                <Button
                  onClick={() =>
                    api
                      .command('openRepositoryLink', {
                        url: 'https://github.com/' + r.github + '/issues',
                      })
                      .catch((e) => setError(cleanError(e)))
                  }
                >
                  Issue tracker
                </Button>
              )}
            </div>
          ))}
          {!!overview.facts.length && (
            <details className="pack-facts">
              <summary>
                Project and environment details{' '}
                <span>{overview.facts.length}</span>
              </summary>
              <dl>
                {overview.facts.map((f, i) => (
                  <div key={i}>
                    <dt>{f.kind}</dt>
                    <dd>
                      {f.value}
                      <small>{f.source}</small>
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          {!overview.facts.length && !overview.remotes.length && (
            <p>No project connections discovered in this directory.</p>
          )}
        </>
      )}
    </section>
  )
}

function FinishPullRequests({ pack }: {pack:string}) {
  const [repository,setRepository] = useState<string|null>()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  useEffect(()=>{
    let live=true
    api.command('prFinishSettings',{pack}).then(value=>{if(live)setRepository(value?.repository ?? null)}).catch(e=>{if(live)setError(cleanError(e))})
    return ()=>{live=false}
  },[pack])
  async function save(enabled:boolean) {
    setBusy(true);setError('')
    try {setRepository((await api.command('prFinishSave',{pack,enabled}))?.repository ?? null)}
    catch (e) {setError(cleanError(e))} finally {setBusy(false)}
  }
  return <section className="pack-management-card">
    <header><h2>Finish pull requests automatically</h2></header>
    <p>When you ask an agent for a change, its pull request is watched, fixed and merged once the required checks pass. Sensitive code, such as sign-in, permissions and database changes, needs a teammate’s review first. Say “leave it for me to review” to keep one open.</p>
    {repository===undefined ? <p role="status">{error || 'Reading setting…'}</p> : <>
      <p role="status">{repository ? 'On for '+repository : 'Off'}</p>
      <footer><Button disabled={busy} onClick={()=>void save(!repository)}>{repository ? 'Turn off' : 'Turn on'}</Button></footer>
      {error && <p role="alert">{error}</p>}
    </>}
  </section>
}

type ReadySettings = {repository:string;preChecks:string[];postChecks:string[];advisoryChecks?:string[]}
function ReviewReadySettings({ pack }: {pack:string}) {
  const [policy,setPolicy] = useState<ReadySettings|null>()
  const [repository,setRepository] = useState('')
  const [pre,setPre] = useState('')
  const [post,setPost] = useState('')
  const [advisory,setAdvisory] = useState('')
  const [target,setTarget] = useState('')
  const [adopted,setAdopted] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  function display(value:ReadySettings|null) {
    setPolicy(value)
    setRepository(value?.repository ?? '')
    setPre(value?.preChecks.join('\n') ?? '')
    setPost(value?.postChecks.join('\n') ?? '')
    setAdvisory(value?.advisoryChecks?.join('\n') ?? '')
  }
  useEffect(()=>{
    let live=true
    api.command('reviewReadySettings',{pack}).then(value=>{if(live)display(value)}).catch(e=>{if(live)setError(cleanError(e))})
    return ()=>{live=false}
  },[pack])
  const lines=(value:string)=>value.split('\n').map(line=>line.trim()).filter(Boolean)
  async function save(enabled:boolean) {
    setBusy(true);setError('')
    try {
      display(await api.command('reviewReadySave',{pack,policy:enabled ? {repository:repository.trim(),preChecks:lines(pre),postChecks:lines(post),advisoryChecks:lines(advisory)} : null}))
    } catch (e) {setError(cleanError(e))} finally {setBusy(false)}
  }
  async function adopt() {
    setBusy(true);setError('');setAdopted('')
    try {const result=await api.command('reviewReadyAdopt',{pack,target:target.trim()});setAdopted('Added '+result.url+' to the review workflow.');setTarget('')}
    catch(e){setError(cleanError(e))}finally{setBusy(false)}
  }
  return <section className="pack-management-card">
    <header><h2>Fix PRs ready for review</h2></header>
    <p>Automatically babysit agent-published fixes, mark verified drafts ready, and request your review. Merging remains a separate decision.</p>
    {policy===undefined ? <p role="status">{error || 'Reading review policy…'}</p> : <>
      <p role="status">{policy ? 'Enabled for '+policy.repository : 'Off'}</p>
      <fieldset className="workspace-fields">
      <label>GitHub repository<input value={repository} placeholder="owner/repository" onChange={event=>setRepository(event.target.value)} disabled={busy}/></label>
      <label>Checks required before review (one exact name per line)<textarea value={pre} onChange={event=>setPre(event.target.value)} disabled={busy}/></label>
      <label>Checks triggered by Ready for review (one exact name per line)<textarea value={post} onChange={event=>setPost(event.target.value)} disabled={busy}/></label>
      <label>Advisory checks (optional, one exact name per line)<textarea value={advisory} onChange={event=>setAdvisory(event.target.value)} disabled={busy}/><small>These results stay visible. A required check always blocks readiness.</small></label>
      </fieldset>
      <footer>
        <Button disabled={busy || !repository.trim() || !lines(pre).length} onClick={()=>void save(true)}>{policy ? 'Save review policy' : 'Enable review workflow'}</Button>
        {policy && <Button disabled={busy} onClick={()=>void save(false)}>Turn off</Button>}
      </footer>
      {policy && <fieldset className="workspace-fields">
        <label>Existing managed PR URL<input value={target} onChange={event=>setTarget(event.target.value)} disabled={busy}/></label>
        <Button disabled={busy || !target.trim()} onClick={()=>void adopt()}>Add existing PR</Button>
        {adopted && <p role="status">{adopted}</p>}
      </fieldset>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>
}

export function EditPack({
  pack,
  data,
  showCoding,
  drafts,
  go,
  icon,
  inspect,
  addAgent,
  pause,
  save,
}: {
  pack: string
  data: PackSnapshotView
  showCoding?: boolean
  drafts: Map<string, PackDraft>
  go: (page: string, section?: string) => void
  icon: () => void
  inspect: (agent: Row) => void
  addAgent: () => void
  pause: () => Promise<unknown>
  save: (draft: PackDraft) => Promise<void>
}) {
  const [draft, setDraft] = useState<PackDraft | null>(
    () => drafts.get(pack) ?? null,
  )
  const [key, reset] = useState(0)
  const [saving, setSaving] = useState(false)
  const [pausing, setPausing] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  useEffect(()=>{if(showCoding)document.getElementById('pack-coding-tools')?.scrollIntoView({block:'start'})},[pack,showCoding])
  const current: PackDraft = {
    name: data.pack.name,
    workspace: data.pack.workspace,
  }
  const form = draft ?? current
  const dirty =
    !!draft &&
    (draft.name !== current.name ||
      Object.keys(current.workspace).some(
        (k) =>
          draft.workspace[k as keyof PackWorkspace] !==
          current.workspace[k as keyof PackWorkspace],
      ))
  function edit(next: PackDraft) {
    drafts.set(pack, next)
    setDraft(next)
    setError('')
    setSaved(false)
  }
  function discard() {
    drafts.delete(pack)
    setDraft(null)
    reset((v) => v + 1)
    setSaved(false)
    setError('')
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!dirty || saving) return
    setSaving(true)
    setError('')
    try {
      await save(form)
      discard()
      setSaved(true)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setSaving(false)
    }
  }
  const links = [
    ['Agent apps', 'Apps', '', Boxes],
    ['Tools & permissions', 'Toolkit', 'Settings', Boxes],
    ['Knowledge sources', 'Toolkit', 'Sources', Database],
    ['Credentials', 'Secrets', '', KeyRound],
    ['Tasks', 'Tasks', '', ListChecks],
    ['Tool activity', 'Toolkit', 'Activity', History],
  ] as const
  return (
    <article className="pack-management" aria-label="Edit Pack">
      <header className="pack-management-title">
        <button
          className="pack-icon-edit"
          title="Edit Pack icon"
          aria-label="Edit Pack icon"
          onClick={icon}
        >
          <PackIcon name={data.pack.icon} size={40} />
          <Pencil size={12} />
        </button>
        <div>
          <small>Edit Pack</small>
          <h1>{data.pack.name}</h1>
        </div>
        <Button
          disabled={pausing}
          onClick={async () => {
            setPausing(true)
            try {
              await pause()
            } finally {
              setPausing(false)
            }
          }}
        >
          {data.pack.paused ? <Play size={13} /> : <Pause size={13} />}{' '}
          {data.pack.paused ? 'Resume Pack' : 'Pause Pack'}
        </Button>
      </header>
      <div className="pack-management-grid">
        <div>
          <form
            className="pack-management-card"
            aria-label="Pack configuration"
            onSubmit={submit}
          >
            <header>
              <h2>Workspace</h2>
            </header>
            <fieldset disabled={saving}>
              <label>
                Pack name
                <input
                  name="name"
                  required
                  maxLength={80}
                  value={form.name}
                  onChange={(e) => edit({ ...form, name: e.target.value })}
                />
              </label>
              <WorkspaceFields
                key={key}
                pack={pack}
                initial={form.workspace}
                onEdit={(fields) =>
                  edit({ ...form, workspace: { ...form.workspace, ...fields } })
                }
              />
            </fieldset>
            {error && (
              <p className="failure" role="alert">
                {error}
              </p>
            )}
            <footer>
              <span role="status">
                {saved ? (
                  <>
                    <Check size={14} /> Changes saved
                  </>
                ) : dirty ? (
                  'Unsaved changes'
                ) : (
                  ''
                )}
              </span>
              {dirty && (
                <Button type="button" disabled={saving} onClick={discard}>
                  Discard
                </Button>
              )}
              <Button
                type="submit"
                variant="default"
                disabled={!dirty || saving}
              >
                {saving ? 'Saving…' : 'Save changes'}
              </Button>
            </footer>
          </form>
          <ConversationModelSetting key={pack+':conversation'} pack={pack} data={data}/>
          <CodingTools key={pack+':coding'} pack={pack}/>
          <PackIntegrations key={pack} pack={pack} agents={data.agents}/>
          <details className="pack-management-card connection-details"><summary>Connect an external assistant</summary><AssistantConnection key={pack+':assistant'} pack={pack}/></details>
          <FinishPullRequests key={pack+':pr-finish'} pack={pack}/>
          <ReviewReadySettings key={pack+':review-ready'} pack={pack}/>
          <ProjectDetails
            key={pack + current.workspace.homebase}
            pack={pack}
            homebase={current.workspace.homebase}
          />
        </div>
        <aside aria-label="Pack management actions">
          <section className="pack-management-card">
            <header>
              <h2>
                Team <span>{data.agents.length}</span>
              </h2>
              <button
                aria-label="Add Pack agent"
                title="Add agent"
                onClick={addAgent}
              >
                <Plus size={17} />
              </button>
            </header>
            {data.agents.slice(0, 5).map((a: Row) => (
              <button
                key={a.id}
                className="pack-person"
                onClick={() => inspect(a)}
              >
                <Face agent={a} />
                <span>
                  <strong>{a.name}</strong>
                  <small>{a.role}</small>
                </span>
                <ChevronRight size={14} />
              </button>
            ))}
            {!data.agents.length && (
              <p>Add an agent or build a team from your homebase.</p>
            )}
            <button className="pack-shortcut" onClick={() => go('Team')}>
              <UsersRound />
              Pack builder
              <ArrowRight />
            </button>
            {!!(data.agents.length > 5 || data.removed.length) && (
              <button
                className="pack-shortcut"
                onClick={() => go('Settings', 'Agents')}
              >
                Manage all agents
                <ChevronRight />
              </button>
            )}
          </section>
          <section className="pack-management-card">
            <header>
              <h2>Tools & access</h2>
            </header>
            {links.map(([title, page, section, Icon]) => (
              <button
                key={title}
                className="pack-shortcut"
                onClick={() => go(page, section)}
              >
                <Icon />
                {title}
                <ChevronRight />
              </button>
            ))}
          </section>
        </aside>
      </div>
    </article>
  )
}
