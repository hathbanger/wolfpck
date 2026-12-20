import { startVisibleInterval } from './visible-interval'
import { AgentCatalog, KitShelf, type CatalogTool } from './AgentCatalog'
import { CodingResult } from './CodingTools'
import { EvidenceLink } from './EvidenceLink'
import { displayTime } from './display-time'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url'
import { PackIntegrations } from './PackIntegrations'
import { useEffect, useState, useCallback, useRef } from 'react'
import {
  Plus,
  RefreshCw,
  ArrowUpRight,
  Settings2,
  FolderOpen,
  ChevronDown,
} from 'lucide-react'
import { api, type Row } from './cards'
import { browser } from './api'
import { Button } from './Button'
import { KnowledgeGraph } from './KnowledgeGraph'
import './toolkit.css'
import { toolIcons as icons, toolLabels as labels } from './tool-presentation'
const operationName = (id: string) => labels[id] ? `${labels[id]} (${id})` : id
function activityOutcomeLabel(outcome: string) {
  if (outcome === 'review_expired') return 'Review expired'
  if (outcome === 'unknown') return 'Unconfirmed'
  return outcome
}
const categories: Record<string, [string, string]> = {
  Apps: ['Agent apps', 'Build and use apps in this Pack.'],
  Coding: ['Coding tools','Explore symbols, review structural changes, check docs and scan the homebase.'],
  Integrations: ['Pack integrations','Use the external services connected to this Pack.'],
  Project: ['Project connections','Find the project website, Git remotes, environment and live issue tracker.'],
  Computer: ['Local commands','Run installed tools in the Pack homebase or on temporary inputs.'],
  Team: [
    'Teamwork',
    'Agents can schedule chat replies, consult specialists and leave messages.',
  ],
  Search: [
    'Pack search',
    'Find passages in the sources you share with the Pack.',
  ],
  Code: ['Code navigation', 'Follow definitions and references in your code.'],
  Docs: [
    'Project documentation',
    'Read the docs for your installed dependencies.',
  ],
  Memory: [
    'Memory',
    'Carry decisions and handoffs into the next conversation.',
  ],
  Diagnostics: [
    'Diagnostics',
    'Inspect agent runs, errors and connected services.',
  ],
  Browser: ['Browser checks', 'Exercise a local preview and collect evidence.'],
}

function evidenceLabel(tool: string, index: number, count: number) {
  if (tool !== 'desktop.verify') return index ? 'screenshot' : 'trace'
  if (!index) return 'desktop report'
  return count === 3 && index === 2 ? 'after screenshot' : 'baseline screenshot'
}
function categoryStatus(tools: Row[]) {
  const active = tools.filter((t) => t.enabled && t.allowed)
  if (!active.length) return tools.some((t) => t.enabled) ? 'Restricted' : 'Off'
  const main =
    active.find(
      (t) => t.id === 'knowledge.search' || t.id === 'diagnostics.query',
    ) ?? active[0]
  if (main.state === 'degraded' && main.id === 'knowledge.search')
    return 'Keyword search'
  if (main.state === 'setup required') return 'Set up'
  if (main.state === 'ready') return 'Ready'
  return main.state.charAt(0).toUpperCase() + main.state.slice(1)
}
const tabs = ['Tools', 'Graph', 'Sources', 'Memory', 'Activity', 'Settings']
const time = (at: number) => (at ? displayTime(at) : 'Pending')
const stamp = (s: string) => s?.slice(0, 10)
function Fields({
  tool,
  state,
  initial,
}: {
  tool: string
  state: Row
  initial: Row
}) {
  const options = state.sources.filter(
    (s: Row) =>
      s.allowed &&
      ['ready', 'degraded'].includes(s.state) &&
      (tool === 'source.read' || s.kind === 'disk'),
  )
  const suggestedSource = options.find((s: Row) =>
    tool === 'docs.lookup'
      ? state.defaults[s.id]?.packages?.length
      : tool === 'code.inspect'
        ? /\.[cm]?[tj]sx?$/.test(state.defaults[s.id]?.path ?? '')
        : state.defaults[s.id]?.path,
  )
  const [repoAction, setRepoAction] = useState<string>(initial.action ?? 'workflows')
  const [symbolAction, setSymbolAction] = useState(initial.action ?? 'overview')
  const [browserMode, setBrowserMode] = useState(initial.spec ? 'spec' : 'visit')
  const [chosenSource, setSource] = useState<string>()
  const source =
    chosenSource ??
    initial.source ??
    (tool === 'knowledge.search'
      ? ''
      : (suggestedSource?.id ?? options[0]?.id ?? ''))
  const suggestion = state.defaults[source] ?? {}
  const currentSource = state.sources.find((s: Row) => s.id === source)
  const [typedFile, setTypedFile] = useState<{ source: string; path: string }>()
  const filePath =
    typedFile && typedFile.source === source
      ? typedFile.path
      : ((initial.source === source ? initial.path : undefined) ??
        suggestion.path ??
        '')
  const pinnedFile = initial.source === source && initial.path === filePath
  const fileField = (label: string) => (
    <label key={source}>
      {label}
      <input
        name="path"
        list="kit-project-files"
        required
        value={filePath}
        onChange={(e) => setTypedFile({ source, path: e.target.value })}
      />
      <datalist id="kit-project-files">
        {suggestion.files?.map((path: string) => (
          <option key={path} value={path} />
        ))}
      </datalist>
    </label>
  )
  const text = (
    name: string,
    label: string,
    required = false,
    value?: string,
  ) => (
    <label key={source + name}>
      {label}
      <input
        name={name}
        required={required}
        defaultValue={initial[name] ?? value ?? ''}
      />
    </label>
  )
  const select = (name: string, label: string, options: string[]) => (
    <label>
      {label}
      <select name={name} aria-label={label} defaultValue={initial[name]}>
        {options.map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
    </label>
  )
  const mount = (optional = false) => (
    <label>
      Source
      <select
        name="source"
        aria-label="Source"
        value={source}
        onChange={(e) => setSource(e.target.value)}
        required={!optional}
      >
        <option value="">
          {optional ? 'All available sources' : 'Choose source'}
        </option>
        {state.sources
          .filter(
            (s: Row) =>
              s.allowed &&
              (optional || tool === 'source.read' || s.kind === 'disk'),
          )
          .map((s: Row) => (
            <option
              value={s.id}
              key={s.id}
              disabled={!['ready', 'degraded'].includes(s.state)}
            >
              {s.label}
              {!['ready', 'degraded'].includes(s.state) ? ' · ' + s.state : ''}
            </option>
          ))}
      </select>
    </label>
  )
  if (tool === 'toolkit.list')
    return <>{text('operation', 'Operation to inspect (optional)')}</>
  if (tool === 'coding.context7') return <>{text('library','Public package name',true)}{text('question','Public API question',true)}</>
  if (tool === 'coding.semgrep') return text('path','File or directory (leave empty for indexed source)')
  if (tool === 'coding.ast_grep') return <>
    {select('language','Language',['typescript','tsx','javascript','jsx','rust','python','go'])}
    {text('pattern','Code pattern',true)}{text('path','File or directory')}
    {text('rewrite','Replacement for a single file (optional)')}
  </>
  if (tool === 'coding.serena') return <>
    <label>Operation<select name="action" value={symbolAction} onChange={e=>setSymbolAction(e.target.value)}>
      <option value="overview">Symbol outline</option><option value="find">Find definition</option>
      <option value="references">Find references</option><option value="preview">Preview replacement</option>
    </select></label>
    {text('path','TypeScript or TSX file',true)}
    {symbolAction!=='overview' && text('symbol','Symbol name or name path',true)}
    {symbolAction==='preview' && <label>Replacement definition<textarea required name="replacement" rows={4}/></label>}
  </>
  if (tool === 'computer.tools')
    return <>{text('query', 'Command name (optional)')}{text('offset', 'Start at result (optional)')}</>
  if (tool === 'computer.run') {
    const temporary = state.tools.some((entry: Row) => entry.id === tool && entry.state === 'temporary inputs')
    return <>
      {temporary ? <><input type="hidden" name="location" value="inputs" /><small>Working directory · Temporary inputs</small></> :
        <label>Working directory<select name="location"><option value="">Automatic</option><option value="workspace">Pack homebase</option><option value="inputs">Temporary directory</option></select></label>}
      {text('command', 'Installed command', true)}
      <label>Arguments (one per line)<textarea name="args" /></label>
      <label>Standard input<textarea name="stdin" /></label>
    </>
  }
  if (tool === 'npm.trust') return text('directory', 'Package directory (relative to homebase)')
  if (tool === 'github.repository')
    return <>
      <label>Read<select name="action" value={repoAction} onChange={e => setRepoAction(e.target.value)}>
        <option value="workflows">Workflows</option><option value="runs">Run history</option><option value="jobs">Jobs in a run</option>
        <option value="environments">Deployment environments</option><option value="permissions">Actions settings</option><option value="files">Files and directories</option>
      </select></label>
      {text('directory','Project subdirectory (optional)')}
      {repoAction === 'files' && <>{text('path','Path (empty for repository root)')}{text('base','Branch (optional)')}{text('offset','Result offset (optional)')}</>}
      {repoAction === 'runs' && text('workflow','Workflow ID (optional)')}
      {repoAction === 'jobs' && text('run','Run ID',true)}
      {repoAction === 'environments' && text('environment','Environment name (empty to list all)')}
      {['runs','jobs','workflows','environments'].includes(repoAction) && text('page','Page (optional)')}
    </>
  if (tool === 'assignment.brief') return <>{text('offset','Start at character (optional)')}</>
  if (tool === 'project.context' || tool === 'github.issues') return <>{text('directory','Project subdirectory (optional)')}{tool==='github.issues' && <>{text('remote','Git remote (optional)')}{text('number','Issue or PR number (optional)')}{text('label','Issue label (optional)')}{text('cursor','Next page cursor (optional)')}</>}</>
  if (tool === 'sentry.issues' || tool === 'gog.drive' || tool === 'gog.mail') return <>{text('query', 'Search query (optional)')}</>
  if (tool === 'github.create_issue') return <small>Test checks the Pack’s issue tracker. Agents file issues from their personal chat.</small>
  if (tool === 'github.issue_update') return text('target','Issue or PR URL to inspect (optional)')
  if (tool === 'github.watch') return <>{select('action','Action',['list','start','stop'])}{text('target','GitHub URL or #number')}</>
  if (tool === 'github.pull_request') return <>{text('base','Base branch (optional)')}{text('path','File or directory to inspect (optional)')}</>
  if (tool === 'bird.posts' || tool === 'gog.calendar') return null
  if (tool === 'diagnostics.issues')
    return <>{text('deployment', 'Release (optional)')}</>
  if (tool === 'knowledge.guide') return text('entry','Guide entry key (optional)')
  if (tool === 'knowledge.search')
    return (
      <>
        {text('query', 'Find', true)}
        {mount(true)}
        {text('extension', 'File extension (optional)')}
      </>
    )
  if (tool === 'source.read')
    return (
      <>
        {mount()}
        {fileField('Path')}
        <input
          type="hidden"
          name="revision"
          value={
            (pinnedFile
              ? (initial.revision ?? (initial.hash ? '' : undefined))
              : undefined) ??
            currentSource?.revision ??
            ''
          }
        />
        {pinnedFile && initial.hash && (
          <input type="hidden" name="hash" value={initial.hash} />
        )}
        {text('line', 'Starting line', false, '1')}
      </>
    )
  if (tool === 'docs.lookup')
    return (
      <>
        {mount()}
        <label key={source}>
          Dependency
          <input
            list="kit-dependencies"
            name="package"
            required
            defaultValue={initial.package ?? suggestion.packages?.[0] ?? ''}
          />
          <datalist id="kit-dependencies">
            {suggestion.packages?.map((pkg: string) => (
              <option key={pkg} value={pkg} />
            ))}
          </datalist>
        </label>
        {text('query', 'Topic')}
        {text('version', 'Requested version (optional)')}
      </>
    )
  if (tool === 'code.inspect')
    return (
      <>
        {mount()}
        {fileField('File')}
        <div className="kit-fields">
          {text('line', 'Line', true, '1')}
          {text('column', 'Column', true, '1')}
        </div>
        {select('operation', 'Find', [
          'definition',
          'references',
          'type',
          'implementations',
          'callers',
          'dependencies',
        ])}
      </>
    )
  if (tool === 'memory.search')
    return (
      <>
        {text('query', 'Search decisions and experience')}
        <label>
          Visibility
          <select name="visibility">
            <option value="">Both scopes</option>
            <option>private</option>
            <option>shared</option>
          </select>
        </label>
      </>
    )
  if (tool === 'memory.write')
    return (
      <>
        {select('visibility', 'Visibility', ['private', 'shared'])}
        {select('kind', 'Kind', [
          'decision',
          'procedure',
          'constraint',
          'attempt',
          'handoff',
        ])}
        {text('title', 'Title', true)}
        <label>
          What should the next run know?
          <textarea name="body" required rows={3} />
        </label>
      </>
    )
  if (tool === 'memory.update')
    return (
      <>
        {text('id', 'Memory reference', true)}
        {text('version', 'Current version', true)}
        {select('action', 'Change', [
          'correct',
          'supersede',
          'archive',
          'promote',
        ])}
        {text('title', 'New title (optional)')}
        <label>
          Updated text
          <textarea name="body" rows={5} defaultValue={initial.body ?? ''} />
        </label>
      </>
    )
  if (tool === 'desktop.verify')
    return <>
      {text('baseline', 'Earlier desktop capture ID (optional)')}
      <details><summary>Test a different control</summary>
        <label>Buttons to click, one per line<textarea name="flowButtons" rows={3}/></label>
        {text('flowHeading','Expected heading')}
      </details>
    </>
  if (tool === 'browser.verify')
    return (
      <>
        <label>Check<select value={browserMode} onChange={e=>setBrowserMode(e.target.value)}>
          <option value="visit">Explore preview</option><option value="spec">Run maintained test</option>
        </select></label>
        {browserMode==='spec'?text('spec','Indexed spec path',true):<>
          {text('path', 'Preview path', true, '/')}
          {text('button', 'Button to click (optional)')}
        </>}
      </>
    )
  return (
    <>
      {text('run', 'Run or task (optional)')}
      {text('trace', 'Trace or event (optional)')}
      <label>
        Severity
        <select name="severity">
          <option value="">All</option>
          <option>error</option>
          <option>info</option>
        </select>
      </label>
    </>
  )
}
function ToolkitEvidence({ url,pack }: { url: string;pack:string }) {
  const [error,setError]=useState('')
  return <><EvidenceLink pack={pack} url={url} open={()=>void api.command('openEvidenceLink',{url}).catch(()=>setError('Could not open the evidence link.'))}>{url}</EvidenceLink>{error && <small role="alert">{error}</small>}</>
}
function presentation(pack:string, value: unknown, field=""): React.ReactNode {
  if (Array.isArray(value))
    return value.length ? (
      <div className="kit-results">
        {value.map((v, i) => (
          <div key={i}>{presentation(pack,v)}</div>
        ))}
      </div>
    ) : (
      <span>No entries</span>
    )
  if (value && typeof value === 'object')
    return (
      <dl className="kit-result">
        {Object.entries(value)
          .filter(([, v]) => v != null)
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{presentation(pack,v,k)}</dd>
            </div>
          ))}
      </dl>
    )
  if(typeof value==='number' && /^(at|created|updated|finished|expires|checked|scheduled|indexed|next_at|retryAt|createdAt|updatedAt)$/i.test(field) && value>1e11) return displayTime(value)
  if(typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/.test(value))return displayTime(value)
  return externalEvidenceUrl(value) ? <ToolkitEvidence pack={pack} url={value}/> : String(value ?? '')
}
export function AgentToolkit({
  pack,
  member,
  provider,
}: {
  pack: string
  member: string
  provider: string
}) {
  const [s, S] = useState<Row>(),
    [events, E] = useState<Row[]>([])
  const [shopping, browse] = useState(false)
  const [updating, update] = useState(false)
  const [catalogError, fail] = useState('')
  const [revision, refresh] = useState(0)
  const savingTool = useRef(false)
  const denied = (s?.tools ?? []).filter((t: Row) => !t.allowed).map((t: Row) => t.id) as string[]

  async function changeTools(next: string[]) {
    if (savingTool.current) return
    const tool = (s?.tools as CatalogTool[] | undefined)?.find(t => t.enabled && next.includes(t.id) !== denied.includes(t.id))
    if (!tool) return
    savingTool.current = true
    update(true)
    fail('')
    try {
      await api.command('toolkitAccess', { pack, member, resource: tool.id, enabled: !next.includes(tool.id) })
      S(await api.command('toolkitState', { pack, member }))
    } catch {
      fail('Couldn’t confirm the change. Refresh the kit to check access.')
    } finally {
      refresh(n => n + 1)
      savingTool.current = false
      update(false)
    }
  }
  useEffect(() => {
    let live = true
    const read = () =>
      void Promise.all([
        api.command('toolkitState', { pack, member }),
        api.command('toolkitActivity', { pack, member }),
      ])
        .then(([s, e]) => {
          if (live) {
            S(s)
            E(e)
          }
        })
        .catch(() => {})
    read()
    const stopPolling = startVisibleInterval(read, 4000, { pack })
    return () => {
      live = false
      stopPolling()
    }
  }, [pack, member, revision])
  return (
    <section>
      <h4>Pack Toolkit</h4>
      {s ? (
        <>
          <small>
            {s.matrix[provider] ??
              (['openai', 'anthropic', 'openrouter', 'vercel-token-pass', 'ollama'].includes(
                provider,
              )
                ? s.matrix.pi
                : 'Toolkit execution unavailable')}
          </small>
          <KitShelf tools={s.tools} excluded={denied} open={() => browse(true)} loading={false}/>
          {shopping && <AgentCatalog tab="tools" editingMember updating={updating} tools={s.tools} excluded={denied}
            changeTools={changeTools} loading={false} error={catalogError} retry={() => { fail(''); refresh(n => n + 1) }}
            close={() => browse(false)} />}
          <dl>
            {Object.keys(icons).map((cat) => {
              const all = s.tools.filter((x: Row) => x.category === cat)
              return (
                <div key={cat}>
                  <dt>{cat}</dt>
                  <dd>
                    <details>
                      <summary>
                        {all.filter((x: Row) => x.enabled && x.allowed).length}{' '}
                        of {all.length} permitted
                      </summary>
                      {all.map((op: Row) => (
                        <div key={op.id}>
                          {labels[op.id]} · {op.state}
                          {op.enabled && !op.allowed && ' · access denied'}
                        </div>
                      ))}
                    </details>
                  </dd>
                </div>
              )
            })}
          </dl>
          {events[0] && (
            <small>
              Latest · {labels[events[0].tool]} · {events[0].outcome}
            </small>
          )}
        </>
      ) : (
        <small>Loading tools…</small>
      )}
    </section>
  )
}
export function Toolkit({
  addAgent,
  configureCoding,
  initialTab,
  initialMember,
  openNote,
  pack,
  agents,
  threads,
  openChat,
}: {
  pack: string
  configureCoding: () => void
  initialMember?: string
  openNote: (id:string)=>void
  initialTab?: string
  addAgent: () => void
  agents: Row[]
  threads: Row[]
  openChat: (id: string, event?: string) => void
}) {
  const [tab, T] = useState(
      initialTab && tabs.includes(initialTab) ? initialTab : 'Tools',
    ),
    [member, M] = useState(initialMember ?? agents[0]?.id ?? ''),
    [s, S] = useState<Row>(),
    [tool, U] = useState(''),
    [initial, I] = useState<Row>({}),
    [err, E] = useState(''),
    [result, R] = useState<Row>(),
    [events, A] = useState<Row[]>([]),
    [filter, F] = useState(''),
    [outcome, O] = useState(''),
    [offset, P] = useState(0),
    [runFilter, RF] = useState(''),
    [period, Period] = useState(0),
    [busy, B] = useState(false),
    [models, Q] = useState<Row[]>([]),
    [evidence, V] = useState<Row>(),
    [allSources, Z] = useState<Row[]>([])
  const memberName = agents.find((a) => a.id === member)?.name
  const agentScope = memberName ? `Agent permission for ${memberName}` : 'Agent permission'
  const [settingsSection, setSettingsSection] = useState('')
  const settingsRoot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (tab !== 'Settings') return
    let active = true
    void api
      .command('embeddingModels', { pack })
      .then((items) => {
        if (active) Q(items)
      })
      .catch(() => {
        if (active) Q([])
      })
    return () => {
      active = false
    }
  }, [tab, pack])
  useEffect(() => {
    if (tab !== 'Settings' || !settingsSection) return
    const details = settingsRoot.current?.querySelector<HTMLDetailsElement>(
      '#' + settingsSection,
    )
    if (details) {
      details.open = true
      details.querySelector('summary')?.focus()
    }
  }, [tab, settingsSection])
  const writeKey = useRef({ body: '', id: '' })
  const selection = useRef(0)
  const selectMember = useCallback((id: string) => {
    selection.current++
    M(id)
    S(undefined)
    A([])
    U('')
    I({})
    R(undefined)
    V(undefined)
    E('')
    B(false)
    P(0)
    writeKey.current = { body: '', id: '' }
  }, [])
  useEffect(() => {
    if (!agents.some((a) => a.id === member)) {
      const next = agents[0]?.id ?? ''
      if (member !== next) selectMember(next)
    }
  }, [member, agents, selectMember])
  const panel = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (tool) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [tool])
  const command = useCallback(
    (action: string, args: Row = {}) => api.command(action, { pack, ...args }),
    [pack],
  )
  const refresh = useCallback(async () => {
    const token = selection.current
    const [state, activity, admin] = await Promise.all([
      command('toolkitState', { member: member || undefined }),
      command('toolkitActivity', {
        member: member || undefined,
        tool: filter || undefined,
        outcome: outcome || undefined,
        run: runFilter || undefined,
        since: period ? Date.now() - period : 0,
        offset,
      }),
      command('toolkitState'),
    ])
    if (selection.current === token) {
      S(state)
      A(activity)
      Z(admin.sources)
    }
  }, [member, filter, outcome, runFilter, period, offset, command])
  useEffect(() => {
    selection.current++
    B(false)
    const poll = () =>
      void refresh().catch(() => E('Toolkit unavailable. Reopen this Pack.'))
    poll()
    const stopPolling = startVisibleInterval(poll, 3000, { pack })
    return () => {
      selection.current++
      stopPolling()
    }
  }, [refresh, pack])
  async function act(action: string, args: Row = {}) {
    const token = selection.current
    E('')
    try {
      const r = await command(action, args)
      if (selection.current !== token) return null
      await refresh()
      return selection.current === token ? r : null
    } catch (e) {
      if (selection.current === token)
        E(String(e).replace(/^.*?Error: (?:Error: )?/, ''))
      return null
    }
  }
  async function test(id: string, input: Row) {
    const token = selection.current
    B(true)
    E('')
    try {
      const body = JSON.stringify([member, id, input])
      if (body !== writeKey.current.body)
        writeKey.current = { body, id: crypto.randomUUID() }
      const r = await command('toolkitTest', {
        tool: id,
        member,
        input,
        requestKey: writeKey.current.id,
      })
      if (selection.current === token) {
        R({ ...r, requested: id, input })
        await refresh()
      }
    } catch (e) {
      if (selection.current === token) E(String(e))
    } finally {
      if (selection.current === token) B(false)
    }
  }
  function choose(id: string, data: Row = {}) {
    writeKey.current = { body: '', id: '' }
    U(id)
    I(data)
    R(undefined)
    V(undefined)
  }
  async function editMemory(id: string) {
    const token = selection.current
    B(true)
    const result = await act('toolkitTest', { tool: 'memory.search', member, input: { id } })
    if (selection.current !== token) return
    B(false)
    const current = result?.outcome === 'ok' && result.data?.[0]
    if (current) choose('memory.update', current)
    else E('Could not read this memory. Refresh the list and check your access.')
  }
  const browse = () => {
    choose('memory.search')
    void test('memory.search', {})
  }
  const openMemory = useRef(initialTab === 'Memory')
  useEffect(() => {
    if (s && member && openMemory.current) {
      openMemory.current = false
      if (tab === 'Memory') browse()
    }
  }, [s, member, tab])
  const showEvidence = async (id: string, m = member) =>
    V((await act('toolkitEvidence', { id, member: m })) ?? undefined)
  if (!s)
    return (
      <section className="kit">
        <p>{err || 'Opening toolkit…'}</p>
      </section>
    )
  const indexingTool = s.tools.some(
    (entry: Row) => entry.id === tool && entry.state === 'indexing',
  )
  const form = tool && (
    <form
      ref={panel}
      className="kit-panel"
      key={tool + JSON.stringify(initial)}
      onSubmit={(e) => {
        e.preventDefault()
        const input: Row = Object.fromEntries(
          [...new FormData(e.currentTarget)].filter(([, v]) => v !== ''),
        )
        for (const k of [
          'line',
          'column', 'number', 'offset', 'workflow', 'run', 'page',
          ...(tool === 'memory.update' ? ['version'] : []),
        ])
          if (k in input) input[k] = Number(input[k])
        if (tool === 'computer.run' && typeof input.args === 'string') input.args = input.args.split(/\r?\n/)
        if (tool === 'desktop.verify' && (input.flowButtons || input.flowHeading)) {
          input.flow = {buttons:String(input.flowButtons ?? '').split(/\r?\n/).map(v=>v.trim()).filter(Boolean),heading:input.flowHeading}
          delete input.flowButtons
          delete input.flowHeading
        }
        if (input.button) {
          input.steps = [{ action: 'click', label: input.button }]
          delete input.button
        }
        void test(tool, input)
      }}
    >
      <header>
        <h3>{labels[tool]}</h3>
        <button type="button" onClick={() => choose('')}>
          Close
        </button>
      </header>
      {tool === 'memory.write' && <p>Private entries belong to {agents.find((a) => a.id === member)?.name}. Shared entries are available to the Pack.</p>}
      {s.tools.some((entry: Row) => entry.id === tool && entry.category === 'Project' && entry.state === 'setup required') && (
        <p>{!s.homebase ? 'Choose the project directory in Edit Pack, then retry this check.'
          : tool === 'npm.trust' ? <>Choose the directory of the published package. If npm asks for authentication, run <code>npm login --registry=https://registry.npmjs.org/</code> on this Mac with an account that can read its settings, then retry here.</>
          : 'Check the GitHub remote in the project directory and your local gh sign-in, then retry here.'}</p>
      )}
      <Fields tool={tool} state={s} initial={initial} />
      <Button disabled={busy || !member || indexingTool}>
        {indexingTool
          ? 'Indexing…'
          : busy
            ? 'Running…'
            : tool === 'memory.write'
              ? 'Save memory'
              : tool === 'memory.update'
                ? 'Save change'
                : 'Run as ' +
                  (agents.find((x) => x.id === member)?.name ?? 'agent')}
      </Button>
    </form>
  )
  const output = result && (
    <section className="kit-panel" role="status">
      <header>
        <h3>{result.summary}</h3>
        <small>{result.outcome}</small>
      </header>
      {result.data?.hits
        ? result.data.hits.map((h: Row) => (
            <button
              className="kit-hit"
              key={h.source + h.path + h.line}
              onClick={() => {
                choose('source.read', h)
                void test('source.read', {
                  source: h.source,
                  path: h.path,
                  line: h.line,
                  hash: h.hash,
                })
              }}
            >
              <b>
                {h.path} · {h.line}
              </b>
              <span>{h.snippet}</span>
            </button>
          ))
        : Array.isArray(result.data) && tool === 'memory.search'
          ? result.data.map((m: Row) => (
              <article key={m.id + m.version}>
                <small>
                  {m.visibility} · {m.kind} · v{m.version}
                </small>
                <h4>{m.title}</h4>
                <p>{m.body}</p>
                <button disabled={busy} onClick={() => void editMemory(m.id)}>
                  Edit memory
                </button>{' '}
                <button
                  onClick={() =>
                    void test('memory.search', { id: m.id, history: true })
                  }
                >
                  History
                </button>
              </article>
            ))
          : result.requested.startsWith('coding.') && result.artifacts.length ? <CodingResult pack={pack} member={member} id={result.id} label={result.data?.preview?'Review proposed patch':'Inspect result'}/> : result.data && presentation(pack,result.data)}
      {result.requested === 'browser.verify' && result.outcome === 'failed' && (
        <Button disabled={busy} onClick={() => void test(result.requested, result.input)}>Retry browser check</Button>
      )}
      {result.outcome === 'ok' &&
        ['source.read', 'docs.lookup'].includes(result.requested) &&
        ['disk', 'vault'].includes(
          s.sources.find((v: Row) => v.id === result.input?.source)?.kind,
        ) && (
          <button
            onClick={() =>
              act('toolkitReveal', {
                member,
                kind: result.requested === 'docs.lookup' ? 'docs' : 'file',
                source: result.input.source,
                path: result.data.path,
                package: result.input.package,
                hash: result.data.hash,
              })
            }
          >
            Show original in Finder <ArrowUpRight size={12} />
          </button>
        )}
      {result.requested === 'code.inspect' &&
        result.data?.results?.map((v: Row, i: number) => {
          const at = v.location ?? v.site ?? v
          return (
            at.path && (
              <button
                key={i}
                onClick={() => {
                  const args = {
                    source: result.data.source,
                    path: at.path,
                    line: at.line,
                    revision: result.data.revision,
                  }
                  choose('source.read', args)
                  void test('source.read', args)
                }}
              >
                {at.path} · {at.line}
              </button>
            )
          )
        })}
      {result.data?.length === 0 && <p>No memories in this scope yet.</p>}
      {!result.requested.startsWith('coding.') && result.artifacts.map((id: string, i: number) => (
        <Button key={id} onClick={() => showEvidence(id)}>
          Open {evidenceLabel(result.requested, i, result.artifacts.length)}
        </Button>
      ))}
    </section>
  )
  const changeTab = (next: string, memoryId?: string) => {
    T(next)
    choose('')
    E('')
    setSettingsSection('')
    if (next === 'Memory' && member) {
      if (memoryId) void test('memory.search', {id:memoryId})
      else browse()
    }
  }
  const sourceIssue = allSources.find((src) =>
    ['failed', 'stale'].includes(src.state),
  )
  const indexing = allSources.filter((src) =>
    ['indexing', 'running', 'queued'].includes(src.state),
  )
  const addHomebase = () =>
    act('toolkitHomebase', { expected: s.homebase.path })
  const offline =
    s.searchMode === 'auto' &&
    ['offline', 'no model'].includes(s.localSearchState)
  const searchDescription = offline
    ? s.localSearchState === 'offline'
      ? 'Ollama is offline. Keyword search is available.'
      : 'No local embedding model is installed. Keyword search is available.'
    : s.embedding.model
      ? 'Local search uses ' + s.embedding.model + '.'
      : s.searchMode === 'auto'
        ? 'Keyword search works while Wolfpack looks for an installed local embedding model.'
        : 'Keyword search is selected.'
  const searchModels = async () => Q((await act('embeddingModels')) ?? [])
  const suggestedOrigin = Object.values(s.defaults as Record<string, Row>).find(
    (d) => d.preview,
  )?.preview
  const grants = s.credentials.filter(
    (g: Row) => g.enabled && g.scope === 'toolkit.sentry',
  )
  return (
    <div className="kit" ref={settingsRoot}>
      <div className="kit-heading">
        <div>
          <h2>Pack toolkit</h2>
          <p>
            {!agents.length
              ? 'Tools are ready to configure before you add an agent.'
              : agents.length === 1
              ? 'Shared tools for ' + agents[0].name
              : 'Shared by ' + agents.length + ' Pack agents'}
          </p>
        </div>
        {agents.length > 0 && (
          <div className="kit-scope">
            <label>
              Viewing as{' '}
              <select
                aria-label="Agent scope"
                value={member}
                onChange={(e) => selectMember(e.target.value)}
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </div>
      <div className="kit-tabs" role="tablist">
        {tabs.map((x) => (
          <button
            role="tab"
            aria-selected={tab === x}
            key={x}
            onClick={() => changeTab(x)}
          >
            {x}
          </button>
        ))}
      </div>
      {err && <p role="alert">{err}</p>}
      {tab === 'Graph' && <KnowledgeGraph key={pack+member} pack={pack} member={member} openChat={openChat} openFile={ref=>{changeTab('Tools');choose('source.read',ref);void test('source.read',ref)}} openSources={()=>changeTab('Sources')} openNote={openNote} openMemory={id=>changeTab('Memory',id)}/>}
      {tab === 'Tools' && (
        <>
          <div className="kit-project-card">
            <span className="kit-project-icon">
              <FolderOpen size={23} strokeWidth={1.6} />
            </span>
            <div>
              <h3>
                {sourceIssue
                  ? sourceIssue.label
                  : (s.homebase?.label ?? 'Pack sources')}
              </h3>
              <p>
                {sourceIssue
                  ? (sourceIssue.issue ?? 'This source needs attention.')
                  : s.homebase && !s.homebase.mounted
                    ? (s.homebase.issue || 'Homebase indexing is off. Enable it for shared search and the knowledge graph.')
                    : s.homebase?.upstream
                      ? s.homebase.upstream + ' Update the checkout to index newer files.'
                    : indexing.length
                      ? 'Indexing ' +
                        indexing.map((x) => x.label).join(', ') +
                        '…'
                      : allSources.length +
                        (allSources.length === 1
                          ? ' source updates'
                          : ' sources update') +
                        ' automatically.'}
              </p>
            </div>
            {sourceIssue ? (
              <Button onClick={() => changeTab('Sources')}>
                Review source
              </Button>
            ) : s.homebase && !s.homebase.mounted ? (
              <Button onClick={addHomebase}>Index homebase</Button>
            ) : (
              <Button onClick={() => changeTab('Sources')}>
                Manage sources
              </Button>
            )}
          </div>
          <div className="kit-capabilities">
            {Object.entries(categories).map(
              ([category, [title, description]]) => {
                const Icon = icons[category],
                  tools = s.tools.filter((op: Row) => op.category === category)
                const status = categoryStatus(tools)
                return (
                  <details className="kit-capability" key={category}>
                    <summary>
                      <span className="kit-cap-icon">
                        <Icon size={19} strokeWidth={1.65} />
                      </span>
                      <span className="kit-cap-text">
                        <strong>{title}</strong>
                        <small>{description}</small>
                      </span>
                      <span className="kit-status" data-state={status}>
                        {status}
                      </span>
                      <ChevronDown className="kit-chevron" size={15} />
                    </summary>
                    <div className="kit-operations">
                      {category==='Coding' && <Button onClick={configureCoding}>Configure coding tools</Button>}
                      {tools.map((op: Row) => (
                        <div key={op.id} className="kit-row">
                          <div>
                            <b>{labels[op.id]}</b>
                            <small>
                              {op.provider} ·{' '}
                              {op.allowed
                                ? op.requiresAgentTask && op.state === 'ready' ? 'requires an agent task' : op.state
                                : 'access restricted'}
                            </small>
                          </div>
                          {op.id.startsWith('team.') || op.id === 'routine.chat' || op.id === 'chat.suggest_actions' ? (
                            op.state === 'needs teammate' ? (
                              <button onClick={addAgent}>Add agent</button>
                            ) : op.state === 'access limited' ? (
                              <button
                                onClick={() => {
                                  changeTab('Settings')
                                  setSettingsSection('kit-permissions')
                                }}
                              >
                                Manage access
                              </button>
                            ) : (
                              <small>Used in agent chat</small>
                            )
                          ) : op.state === 'setup required' ? (
                            <button
                              onClick={() => {
                                if (category === 'Coding') configureCoding()
                                else if (category === 'Project') choose(op.id)
                                else if (category === 'Code' || category === 'Docs')
                                  changeTab('Sources')
                                else {
                                  changeTab('Settings')
                                  setSettingsSection(
                                    category === 'Browser'
                                      ? 'kit-preview'
                                      : category === 'Integrations' ? 'kit-integrations' : 'kit-sentry',
                                  )
                                }
                              }}
                            >
                              Set up <ArrowUpRight size={12} />
                            </button>
                          ) : op.requiresAgentTask ? (
                            <small>Run from an agent task</small>
                          ) : (
                            <button
                              disabled={
                                !member ||
                                !op.enabled ||
                                !op.allowed ||
                                op.state === 'indexing'
                              }
                              aria-label={`Test ${operationName(op.id)} as owner${memberName ? ` for ${memberName}` : ''}`}
                              onClick={() => choose(op.id)}
                            >
                              Test <ArrowUpRight size={12} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                )
              },
            )}
          </div>
        </>
      )}
      {tab === 'Sources' && (
        <>
          <div className="kit-actions">
            {s.homebase && !s.homebase.mounted && (
              <Button onClick={addHomebase} title={s.homebase.path}>
                <FolderOpen size={14} />
                Index homebase
              </Button>
            )}
            {s.homebase?.needsApproval && (
              <Button
                onClick={() => act('toolkitHomebase', { expected: s.homebase.path, reapprove: true })}
                title={s.homebase.path}
              >
                <FolderOpen size={14} /> Reapprove homebase
              </Button>
            )}
            {s.homebase?.recovery?.cards.length > 0 && (
              <details>
                <summary>Review obsolete source questions</summary>
                <form onSubmit={event => {
                  event.preventDefault()
                  const cards = new FormData(event.currentTarget).getAll('card').map(String)
                  if (cards.length) act('toolkitHomebase', { expected: s.homebase.path, recovery: { identity: s.homebase.recovery.identity, cards } })
                }}>
                  <p>Select only questions about this approved homebase. This does not answer other questions or approve any external action.</p>
                  {s.homebase.recovery.cards.map((card: {id:string;version:number;task:string;question:string}) => (
                    <div key={`${card.id}:${card.version}`}>
                      <label><input type="checkbox" name="card" value={`${card.id}:${card.version}`} /> {card.task.slice(0,8)} · {card.question}</label>
                    </div>
                  ))}
                  <Button type="submit">Resume selected tasks</Button>
                </form>
              </details>
            )}
            <Button onClick={() => act('toolkitPick')}>
              <Plus size={14} /> Add source
            </Button>
            {!allSources.some((src) => src.kind === 'memory') && (
              <Button onClick={() => act('toolkitInclude', { kind: 'memory' })}>
                Include shared memory
              </Button>
            )}
            <select
              aria-label="Include personal history"
              value=""
              onChange={(e) =>
                e.target.value &&
                act('toolkitInclude', { kind: 'history', id: e.target.value })
              }
            >
              <option value="">Include personal history…</option>
              {threads
                .filter((h) => !h.peer && agents.some((a) => a.id === h.owner))
                .map((h) => (
                  <option key={h.id} value={h.id}>
                    {agents.find((a) => a.id === h.owner)?.name}
                  </option>
                ))}
            </select>
            <select
              aria-label="Include artifact"
              value=""
              onChange={(e) =>
                e.target.value &&
                act('toolkitInclude', { kind: 'artifact', id: e.target.value })
              }
            >
              <option value="">Include artifact label…</option>
              {s.artifacts.map((v: Row) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
          {allSources.map((src) => {
            const job = s.jobs.find((j: Row) => j.source === src.id)
            return (
              <section key={src.id} className="kit-panel">
                <header>
                  <h3>{src.label}</h3>
                  <small>{src.state}</small>
                </header>
                <small>
                  {src.indexed ? src.fileCount.toLocaleString()+' files indexed · '+time(src.indexed) : src.state==='failed' ? 'Index failed before completion' : src.state==='indexing' ? 'Building first index' : 'No completed index yet'}{src.revision && ' · '+stamp(src.revision)}
                </small>
                {src.graphIssue && <p>{src.graphIssue}</p>}
                {src.issue && <p>{src.issue}{src.state === 'degraded' && job?.state!=='running' && src.indexed ? ' Retrying ' + displayTime(src.indexed + 60000) + '.' : ''}</p>}
                {['running', 'queued'].includes(job?.state) ? (
                  <p>
                    {job.phase==='graph' ? 'Building repository relationships…' : job.phase==='embeddings' ? job.vector_done.toLocaleString()+' / '+job.vector_total.toLocaleString()+' chunks embedded' : job.phase==='scan' || !job.total ? 'Discovering files…' : job.done.toLocaleString()+' / '+job.total.toLocaleString()+' files'}{' '}
                    <button
                      onClick={() => act('toolkitCancel', { id: job.id })}
                    >
                      Cancel indexing
                    </button>
                  </p>
                ) : (
                  <div className="kit-actions">
                    <Button
                      onClick={() => act('toolkitReindex', { id: src.id })}
                    >
                      <RefreshCw size={12} /> Reindex
                    </Button>
                    {src.kind === 'disk' && !browser && (
                      <Button variant="ghost" onClick={() => act('toolkitMoveSource', { id: src.id })}>
                        Move source…
                      </Button>
                    )}
                    {src.kind !== 'vault' && (
                      <Button
                        variant="ghost"
                        onClick={() => act('toolkitRemove', { id: src.id })}
                      >
                        Remove source
                      </Button>
                    )}
                  </div>
                )}
              </section>
            )
          })}
        </>
      )}
      {tab === 'Memory' && (
        <div className="kit-actions">
          <Button onClick={() => choose('memory.write')} disabled={!member}>
            <Plus size={14} /> New memory
          </Button>
          <button disabled={!member} onClick={browse}>
            Browse memories
          </button>
        </div>
      )}
      {tab === 'Activity' && (
        <>
          <div className="kit-actions">
            <input
              aria-label="Filter by run"
              placeholder="Run reference"
              value={runFilter}
              onChange={(e) => {
                RF(e.target.value)
                P(0)
              }}
            />
            <select
              aria-label="Time range"
              value={period}
              onChange={(e) => {
                Period(Number(e.target.value))
                P(0)
              }}
            >
              <option value={0}>All time</option>
              <option value={3600000}>Last hour</option>
              <option value={86400000}>Last day</option>
            </select>
            <select
              aria-label="Filter by tool"
              value={filter}
              onChange={(e) => {
                F(e.target.value)
                P(0)
              }}
            >
              <option value="">All tools</option>
              {s.tools.map((t: Row) => (
                <option key={t.id} value={t.id}>
                  {labels[t.id] ?? t.id}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by outcome"
              value={outcome}
              onChange={(e) => {
                O(e.target.value)
                P(0)
              }}
            >
              <option value="">All outcomes</option>
              {[
                'ok',
                'failed',
                'denied',
                'cancelled',
                'review_expired',
                'conflict',
                'limited',
                'setup_required',
                'stale',
                'running',
                'interrupted',
                'unknown',
              ].map((v) => (
                <option key={v} value={v}>{activityOutcomeLabel(v)}</option>
              ))}
            </select>
          </div>
          {!events.length && <p>No calls in this scope.</p>}
          {events.map((v) => (
            <details key={v.id} className="kit-panel">
              <summary>
                {labels[v.tool] ?? v.tool} · {activityOutcomeLabel(v.outcome)} <small>{time(v.at)}</small>
              </summary>
              <p>
                {v.actor === 'owner' ? 'Owner test' : 'Agent run'} ·{' '}
                {v.provider} · configuration {v.config}
              </p>
              <small>
                Run {v.run} ·{' '}
                {v.finished ? v.finished - v.at + ' ms' : 'In progress'}
              </small>
              {JSON.parse(v.provenance ?? '[]').map((ref: string) => (
                <small key={ref}> · {externalEvidenceUrl(ref) ? <ToolkitEvidence pack={pack} url={ref}/> : ref} </small>
              ))}
              {v.actor === 'agent' && (
                <button onClick={() => openChat(v.session)}>Open chat</button>
              )}
              {['queued','running'].includes(v.outcome) && (
                <button onClick={() => act('toolkitCancel', { id: v.id })}>
                  Cancel
                </button>
              )}
              {v.tool.startsWith('coding.')?<CodingResult pack={pack} member={v.member} id={v.id} label="Inspect result"/>:JSON.parse(v.evidence).map((id: string, i: number) => (
                <button key={id} onClick={() => showEvidence(id, v.member)}>
                  Open {evidenceLabel(v.tool, i, JSON.parse(v.evidence).length)}
                </button>
              ))}
            </details>
          ))}
          <div className="kit-actions">
            <button
              disabled={!offset}
              onClick={() => P(Math.max(0, offset - 50))}
            >
              Previous
            </button>
            <button
              disabled={events.length < 50}
              onClick={() => P(offset + 50)}
            >
              Next
            </button>
          </div>
        </>
      )}
      {tab === 'Settings' && (
        <>
          <section className="kit-auto">
            <div>
              <h3>Local search</h3>
              <p>{searchDescription}</p>
            </div>
            <select
              aria-label="Search configuration"
              value={
                s.searchMode === 'auto'
                  ? 'auto'
                  : (s.embedding.model ?? 'keyword')
              }
              onChange={(e) => {
                const value = e.target.value
                if (value === 'auto') void act('toolkitAutoSearch')
                else
                  void act('configureSearch', {
                    model: value === 'keyword' ? null : value,
                  })
              }}
            >
              <option value="auto">Automatic</option>
              <option value="keyword">Keywords only</option>
              {[
                ...new Set(
                  [s.embedding.model, ...models.map((m) => m.model)].filter(
                    Boolean,
                  ),
                ),
              ].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <button onClick={searchModels}>Refresh models</button>
          </section>
          <details id="kit-preview" className="kit-setting-group">
            <summary>
              Browser &amp; usage limits <small>{s.settings.budget} calls per job · {s.settings.retention} days</small> <ChevronDown size={15} />
            </summary>
            <form
              className="kit-panel"
              key={s.settings.revision}
              onSubmit={(e) => {
                e.preventDefault()
                const v = new FormData(e.currentTarget)
                void act('toolkitSettings', {
                  settings: {
                    origin: v.get('origin'),
                    interactions: v.has('interactions'),
                    budget: Number(v.get('budget')),
                    retention: Number(v.get('retention')),
                  },
                })
              }}
            >
              <header>
                <Settings2 size={16} />
                <h3>Preview controls</h3>
              </header>
              <label>
                Dedicated local preview origin
                <input
                  name="origin"
                  placeholder="http://127.0.0.1:5173"
                  defaultValue={s.settings.origin}
                />
              </label>
              <label>
                <input
                  name="interactions"
                  type="checkbox"
                  defaultChecked={!!s.settings.interactions}
                />{' '}
                Allow button clicks and form submissions on this preview
              </label>
              <div className="kit-fields">
                <label>
                  Calls per root job
                  <input
                    type="number"
                    name="budget"
                    min="1"
                    max="256"
                    defaultValue={s.settings.budget}
                  />
                </label>
                <label>
                  Evidence retention (days)
                  <input
                    type="number"
                    name="retention"
                    min="1"
                    max="30"
                    defaultValue={s.settings.retention}
                  />
                </label>
              </div>
              {suggestedOrigin && !s.settings.origin && (
                <button
                  type="button"
                  className="kit-next"
                  onClick={(e) => {
                    const origin = e.currentTarget.form?.elements.namedItem(
                      'origin',
                    ) as HTMLInputElement
                    if (origin) {
                      origin.value = suggestedOrigin
                      origin.focus()
                    }
                  }}
                >
                  Use project preview · {suggestedOrigin}
                </button>
              )}
              <Button>Save settings</Button>
            </form>
          </details>
          <details id="kit-permissions" className="kit-setting-group">
            <summary>
              Agent permissions <small>{s.tools.filter((t:Row)=>t.enabled).length} tools enabled</small> <ChevronDown size={15} />
            </summary>
            <section className="kit-panel">
              {s.tools.map((t: Row) => (
                <div className="kit-row" key={t.id}>
                  <b>{labels[t.id]}</b>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`Pack permission: ${operationName(t.id)}`}
                      checked={t.enabled}
                      onChange={(e) =>
                        act('toolkitAccess', {
                          resource: t.id,
                          enabled: e.target.checked,
                        })
                      }
                    />{' '}
                    Pack
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      disabled={!member}
                      aria-label={`${agentScope}: ${operationName(t.id)}`}
                      checked={t.allowed}
                      onChange={(e) =>
                        act('toolkitAccess', {
                          resource: t.id,
                          member,
                          enabled: e.target.checked,
                        })
                      }
                    />{' '}
                    Agent
                  </label>
                </div>
              ))}
              {allSources
                .filter((x) => !x.owner || x.owner === member)
                .map((src) => (
                  <label key={src.id}>
                    <input
                      type="checkbox"
                      checked={!s.denied.includes(src.id)}
                      disabled={!member}
                      onChange={(e) =>
                        act('toolkitAccess', {
                          resource: src.id,
                          member,
                          enabled: e.target.checked,
                        })
                      }
                    />{' '}
                    {src.label}
                  </label>
                ))}
            </section>
          </details>
          <PackIntegrations key={pack} pack={pack} agents={agents}/>
          <details id="kit-sentry" className="kit-setting-group">
            <summary>
              Sentry API token (legacy) <ChevronDown size={15} />
            </summary>
            <form
              className="kit-panel"
              onSubmit={(e) => {
                e.preventDefault()
                void act(
                  'toolkitConnector',
                  Object.fromEntries(new FormData(e.currentTarget)),
                )
              }}
            >
              <h3>Sentry project</h3>
              <label>
                Organization
                <input name="org" required defaultValue={s.connector?.org} />
              </label>
              <label>
                Project
                <input
                  name="project"
                  required
                  defaultValue={s.connector?.project}
                />
              </label>
              <label>
                Pack-authorized credential
                <select
                  required
                  name="ref"
                  defaultValue={
                    s.connector?.ref ??
                    (grants.length === 1 ? grants[0].ref : '')
                  }
                >
                  <option value="">Select a saved grant</option>
                  {s.credentials
                    .filter(
                      (g: Row) => g.scope === 'toolkit.sentry' && g.enabled,
                    )
                    .map((g: Row) => (
                      <option key={g.ref} value={g.ref}>
                        {g.ref}
                      </option>
                    ))}
                </select>
              </label>
              <small>
                Request a toolkit.sentry credential from an agent’s Secrets
                card, then authorize project issue reads.
              </small>
              <div className="kit-actions">
                <Button>Connect project</Button>
                {s.connector && (
                  <button
                    type="button"
                    onClick={() => act('toolkitConnector', {})}
                  >
                    Disconnect
                  </button>
                )}
              </div>
            </form>
          </details>
          <details className="kit-setting-group">
            <summary>Railway stored token <ChevronDown size={15} /></summary>
            <form className="kit-panel" onSubmit={(e) => {
              e.preventDefault()
              void act('toolkitConnector', { provider: 'railway', ...Object.fromEntries(new FormData(e.currentTarget)) })
            }}>
              <h3>Railway project and environment</h3>
              <label>Project ID <input name="projectId" required defaultValue={s.railwayConnector?.org} /></label>
              <label>Environment ID <input name="environmentId" required defaultValue={s.railwayConnector?.project} /></label>
              <label>Pack-authorized Railway project token
                <select name="ref" required defaultValue={s.railwayConnector?.ref ?? ''}>
                  <option value="">Select a saved grant</option>
                  {s.credentials.filter((g: Row) => g.scope === 'toolkit.railway' && g.enabled).map((g: Row) => (
                    <option key={g.ref} value={g.ref}>{g.ref}</option>
                  ))}
                </select>
              </label>
              <small>Request a toolkit.railway credential from an agent’s Secrets card. Stored-token mode reads deployment metadata without using the local CLI.</small>
              <div className="kit-actions">
                <Button>Connect Railway project</Button>
                {s.railwayConnector && <button type="button" onClick={() => act('toolkitConnector', { provider: 'railway' })}>Use local Railway CLI mode</button>}
              </div>
            </form>
          </details>
          <details className="kit-setting-group">
            <summary>Runtime compatibility and usage</summary>
            {presentation(pack,s.matrix)}
            {presentation(pack,s.usage)}
            <h4>Vault references</h4>
            {presentation(pack,
              s.credentials.map((g: Row) => ({
                provider: g.scope,
                reference: g.ref,
                granted: !!g.enabled,
              })),
            )}
          </details>
        </>
      )}
      {form}
      {output}
      {evidence && (
        <section className="kit-panel">
          <header>
            <h3>{evidence.tool === 'desktop.verify' ? 'Desktop evidence' : 'Tool evidence'}</h3>
            <button onClick={() => V(undefined)}>Close</button>
          </header>
          {['image/png','image/jpeg','image/webp'].includes(evidence.kind) ? (
            <img
              alt={evidence.tool === 'desktop.verify' ? 'Wolfpack desktop screenshot' : 'Preview screenshot'}
              src={'data:'+evidence.kind+';base64,'+evidence.content}
            />
          ) : (
            presentation(pack,JSON.parse(evidence.content))
          )}
        </section>
      )}
    </div>
  )
}
