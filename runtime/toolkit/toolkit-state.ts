import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import { browserInstalled } from './browser.ts'
import { isCoding } from './coding/settings.ts'
import { commandSetupError } from './computer.ts'
import { packTools, sessionAllows, toolId, type Row } from './contracts.ts'
import { broker, connectorTarget, ownerPrincipal } from './host.ts'
import { connectionRecord, isExternal } from './integrations.ts'
import { toolCallActivity } from './schema.ts'
import { legacySourceCards } from './source-recovery.ts'
import { allowedSources, freshnessFact, knownFreshness, queue } from './sources.ts'

const nextModelCheck = new WeakMap<Pack, number>()
const checkingModels = new WeakSet<Pack>()
const localSearchState = new WeakMap<Pack, 'checking' | 'available' | 'no model' | 'offline'>()
/** Looks for a search model now instead of waiting for the next check. */
export function checkSearchNow(p: Pack) {
  nextModelCheck.delete(p)
  return updateAutomaticSearch(p)
}

export async function updateAutomaticSearch(p: Pack, now = Date.now()) {
  if (
    checkingModels.has(p) ||
    (nextModelCheck.get(p) ?? 0) > now ||
    p.one('select search_mode from kit_preferences').search_mode !== 'auto'
  )
    return
  checkingModels.add(p)
  nextModelCheck.set(p, now + 300000)
  localSearchState.set(p, 'checking')
  try {
    const changed = await p.semantic.selectInstalled()
    localSearchState.set(p, changed === null ? 'no model' : 'available')
    // Finding a search model changes nobody's access, so open app views and waiting approvals stay valid.
    if (changed) for (const source of p.rows('select id from kit_sources')) queue(p, source.id)
  } catch {
    localSearchState.set(p, 'offline')
  } finally {
    checkingModels.delete(p)
  }
}

export function summary(p: Pack, member?: string, prospective = false) {
  const settings = p.one('select * from kit_settings'),
    members = p.rows('select id,name,binding from roster_agents order by portrait_index')
  const c = member ? ownerPrincipal(p, member) : undefined
  const sources = c ? allowedSources(p, c) : p.rows('select * from kit_sources')
  const denied = member ? p.rows('select resource from kit_denials where member=?', member).map((x) => x.resource) : []
  const model = p.semantic.status().model
  const digest = p.semantic.status().digest ?? ''
  const fileKinds = p.rows(
    'select path from kit_files where source in (select value from json_each(?))',
    JSON.stringify(
      sources.filter((x) => x.kind === 'disk' && ['ready', 'degraded'].includes(x.state)).map((x) => x.id),
    ),
  )
  const coverage = p.one(
    'select count(*) total,count(case when model=? then 1 end) embedded from kit_chunks where source in(select value from json_each(?))',
    digest,
    JSON.stringify(sources.map((x) => x.id)),
  )
  const disabled = p.rows('select tool from kit_disabled').map((r) => r.tool)
  const tools = packTools(p).map(([id, t]) => {
    let state = 'ready'
    const terminalBlocked =
      id === 'computer.terminal' &&
      !!storedWorkspace(p).homebase &&
      (disabled.includes('workspace.edit') || denied.includes('workspace.edit'))
    if (disabled.includes(id)) state = 'disabled'
    else if (terminalBlocked) state = 'access limited'
    else if (isCoding(id) && id !== 'browser.verify')
      state = p.rows('select state from kit_coding where tool=?', id)[0]?.state ?? 'check connection'
    else if (id === 'desktop.verify') {
      const root = storedWorkspace(p).homebase
      const src = sources.find((s) => s.kind === 'disk' && s.location === root)
      const pkg = src && p.rows("select body from kit_files where source=? and path='package.json'", src.id)[0]
      if (!broker || process.platform !== 'darwin' || !src || !existsSync(join(root, 'dist/index.html')))
        state = 'setup required'
      else if (pkg) {
        try {
          if (JSON.parse(pkg.body).name !== 'wolfpack-desktop') state = 'setup required'
        } catch {
          state = 'setup required'
        }
      }
    } else if (
      id === 'workspace.edit' &&
      (process.platform !== 'darwin' ||
        !sources.some((s) => s.kind === 'disk' && s.location === storedWorkspace(p).homebase) ||
        disabled.includes('computer.run') ||
        denied.includes('computer.run') ||
        disabled.includes('source.read') ||
        denied.includes('source.read'))
    )
      state = 'setup required'
    else if (id === 'computer.run' && process.platform !== 'darwin')
      state = commandSetupError() ? 'setup required' : 'temporary inputs'
    else if (isExternal(id)) {
      const integration = p.rows('select health from kit_integrations where tool=?', id)[0]
      state = !integration
        ? 'setup required'
        : integration.health === 'ok'
          ? 'ready'
          : integration.health === 'failed'
            ? 'failed'
            : integration.health === 'setup_required'
              ? 'setup required'
              : 'configured · test connection'
    } else if (id === 'assignment.brief') {
      if (
        !p.rows('select 1 from first_assignments where (? is null or member=?) limit 1', member ?? null, member ?? null)
          .length
      )
        state = 'no assignment'
    } else if (t.category === 'Project' && id !== 'builders.list' && id !== 'builders.retry') {
      const check = connectionRecord(p.rows('select tool,health,detail from kit_integrations where tool=?', id)[0])
      state = !storedWorkspace(p).homebase
        ? id === 'github.issue_update'
          ? 'use a GitHub URL'
          : 'setup required'
        : id === 'project.context' || check?.health === 'ok'
          ? 'ready'
          : check?.health === 'failed'
            ? 'failed'
            : check?.health === 'setup_required'
              ? 'setup required'
              : 'check connection'
    } else if (
      t.category === 'Team' &&
      id !== 'team.den' &&
      id !== 'team.access' &&
      id !== 'routine.chat' &&
      id !== 'chat.suggest_actions' &&
      id !== 'profile.edit'
    ) {
      if (members.length < (prospective ? 1 : 2)) state = 'needs teammate'
      else if (
        (member || prospective) &&
        !p.rows(
          'select 1 from active_agents a where a.id is not ? and not exists(select 1 from kit_denials d where d.member=a.id and d.resource=?) limit 1',
          member ?? null,
          id,
        ).length
      )
        state = 'access limited'
    } else if (id === 'diagnostics.issues') {
      const connector = p.rows(
        "select 1 from kit_connector c join grants g on c.ref=g.ref and g.enabled=1 join active_agents a on g.member=a.id where c.id='sentry' and g.scope='toolkit.sentry'",
      )
      state = !connector.length
        ? 'setup required'
        : p.rows(
              "select 1 from kit_activity where tool=? and outcome='ok' and config=(select revision from kit_settings)",
              id,
            ).length
          ? 'ready'
          : 'configured · test connection'
    } else if (t.category === 'Browser' && (!settings.origin || !browserInstalled())) state = 'setup required'
    else if (t.category === 'Code' && !fileKinds.some((f) => /\.[cm]?[tj]sx?$/.test(f.path))) state = 'setup required'
    else if (t.category === 'Docs' && !fileKinds.some((f) => f.path === 'package.json')) state = 'setup required'
    else if (id === 'knowledge.search') {
      if (!sources.some((s) => ['ready', 'degraded'].includes(s.state)))
        state = sources.some((s) => s.state === 'failed') ? 'failed' : 'indexing'
      else if (
        p.semantic.status().state === 'unavailable' ||
        (p.one('select search_mode from kit_preferences').search_mode === 'auto' &&
          ['no model', 'offline'].includes(localSearchState.get(p) ?? '')) ||
        !model ||
        coverage.embedded === 0 ||
        coverage.total !== coverage.embedded ||
        sources.some((s) => s.state === 'degraded')
      )
        state = 'degraded'
    }
    if (state === 'setup required' && (t.category === 'Code' || t.category === 'Docs')) {
      const disk = sources.filter((s) => s.kind === 'disk')
      if (disk.some((s) => ['indexing', 'queued', 'running'].includes(s.state))) state = 'indexing'
      else if (disk.length && disk.every((s) => s.state === 'failed' || s.state === 'stale')) state = disk[0].state
    }
    return {
      id,
      ...Object.fromEntries(Object.entries(t).filter(([k]) => k !== 'input' && k !== 'output')),
      state,
      ...(c && { requiresAgentTask: !sessionAllows(c, toolId(id)) }),
      enabled:
        !disabled.includes(id) &&
        (!isExternal(id) || !!p.rows('select 1 from kit_integrations where tool=?', id).length),
      allowed: !denied.includes(id) && !terminalBlocked,
    }
  })
  const { homebase } = storedWorkspace(p)
  const mounted = homebase && p.rows("select * from kit_sources where kind='disk' and location=?", homebase)[0]
  const defaults: Record<string, Row> = {}
  for (const src of sources.filter((x) => c && ['ready', 'degraded'].includes(x.state))) {
    const files = p
      .rows(
        "select path from kit_files where source=? order by case when path glob '*.ts' or path glob '*.tsx' or path glob '*.js' then 0 else 1 end,length(path),path limit 32",
        src.id,
      )
      .map((f) => f.path)
    const manifest = p.rows("select body from kit_files where source=? and path='package.json'", src.id)[0]
    let packages: string[] = [],
      preview = ''
    try {
      const json = JSON.parse(manifest?.body ?? '{}')
      packages = Object.keys({ ...json.dependencies, ...json.devDependencies })
        .filter((n) => /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(n))
        .slice(0, 100)
      const port = String(json.scripts?.dev ?? '').match(/(?:^|\s)(?:--port(?:=|\s+)|-p\s+)(\d{1,5})(?=\s|$)/)?.[1]
      if (port && Number(port) > 0 && Number(port) < 65536) preview = 'http://127.0.0.1:' + port
    } catch {}
    defaults[src.id] = { path: files[0], files, packages, preview }
  }
  return {
    settings,
    localSearchState: localSearchState.get(p) ?? 'checking',
    searchMode: p.one('select search_mode from kit_preferences').search_mode,
    homebase: homebase
      ? {
          label: basename(homebase),
          path: homebase,
          mounted: !!mounted,
          needsApproval: !!mounted && mounted.issue?.startsWith('The mount was replaced.') === true,
          recovery: legacySourceCards(p),
          issue: p.rows('select issue from kit_homebase_index where path=?', homebase)[0]?.issue,
          upstream: mounted ? freshnessFact(knownFreshness(mounted)) || null : null,
        }
      : null,
    defaults,
    members,
    tools,
    artifacts: p.rows('select id,label,version from artifacts order by rowid desc limit 100'),
    sources: sources.map(({ location, ...s }) => ({
      ...s,
      graphIssue: p.rows('select issue from kit_graph_failures where source=?', s.id)[0]?.issue,
      fileCount: p.one('select count(*) n from kit_files where source=?', s.id).n,
      allowed: !denied.includes(s.id),
    })),
    denied,
    jobs: p.rows('select * from kit_jobs order by created desc limit 40'),
    embedding: p.semantic.status(),
    connector: connectorTarget(p, 'sentry') ?? null,
    railwayConnector: connectorTarget(p, 'railway') ?? null,
    credentials: p.rows('select ref,scope,member,enabled from grants'),
    usage: p.rows(
      `select root,count(*) calls from kit_activity k where at>? and ${toolCallActivity} group by root order by max(at) desc limit 20`,
      Date.now() - 86400000,
    ),
    matrix: {
      pi: 'Typed host tools',
      'codex-account': 'Constrained structured-output bridge',
      'codex-local': 'App-server dynamic tools · local Ollama',
      claude: 'Claude Code model · Wolfpack-managed tools',
      gemini: 'Discovery only',
    },
  }
}
