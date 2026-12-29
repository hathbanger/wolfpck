import { commandOrigins, homeRepository, recordAsk, shellWords } from './outside-asks.ts'
import type { Pack } from './store.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { scrub, type Row } from './toolkit/contracts.ts'

// Observation only. Nothing here blocks, delays or warns: it records which work read text written by
// people or systems outside the Pack, and what that work changed afterwards.

type Source = 'github' | 'mail' | 'calendar' | 'files' | 'web' | 'social' | 'chat' | 'monitoring' | 'plugin' | 'guest'

const readers: Record<string, Source> = {
  'github.issues': 'github',
  'github.issue_update': 'github',
  'gog.mail': 'mail',
  'agentmail.read': 'mail',
  'gog.calendar': 'calendar',
  'gog.drive': 'files',
  'bird.posts': 'social',
  'bird.search': 'web',
  'skills.discover_public': 'web',
  'coding.context7': 'web',
  'computer.chrome': 'web',
  'desktop.app': 'social',
  'slack.read': 'chat',
  'slack.channels': 'chat',
  'slack.channel': 'chat',
  'connections.send': 'chat',
  'sentry.issues': 'monitoring',
  'sentry.mcp': 'monitoring',
  'diagnostics.issues': 'monitoring',
}
const readActions: Record<string, string[]> = {
  'github.issue_update': ['inspect', 'diff'],
  'connections.send': ['context'],
  'slack.channel': ['latest_alert'],
  'sentry.mcp': ['call', 'evidence'],
}
const fetches = /(?:^|[\s;&|("'`/])(?:curl|wget|gh|lynx|xh|httpie?)\s/
// A command kept in a variable is a fetch when a link or a fetch program appears with it.
const variableCommand = /(?:^|[;&|(\n]|-c)\s*\$\{?\w/
const linkOrProgram = /https?:\/\/|\b(?:curl|wget|lynx|xh|httpie?)\b/
const isFetch = (command: string) =>
  fetches.test(command) || (variableCommand.test(command) && linkOrProgram.test(command))

export function outsideSource(tool: string, input: Row, plugin = false): Source | undefined {
  if (plugin) return 'plugin'
  if (tool === 'computer.run' || tool === 'computer.terminal')
    return isFetch(shellWords([input.command, ...(input.args ?? []), ''].join(' '))) ? 'web' : undefined
  const allowed = readActions[tool]
  return !allowed || allowed.includes(input.action) ? readers[tool] : undefined
}

const always: Record<string, string> = {
  'agentmail.send': 'send',
  'slack.dm': 'send',
  'slack.edit': 'send',
  'slack.delete': 'send',
  'slack.reply': 'send',
  'slack.react': 'send',
  'slack.upload': 'send',
  'slack.post': 'send',
  'owner.notify': 'send',
  'people.invite': 'send',
  'github.create_issue': 'publish',
  'pages.publish': 'publish',
  'workspace.push': 'publish',
  'github.run_workflow': 'publish',
  'workspace.edit': 'edit',
  'memory.write': 'remember',
  'memory.update': 'remember',
  'skills.propose': 'remember',
  'workshop.permissions': 'access',
  'mcp.connect': 'access',
  'team.hire': 'access',
  'telegram.guest_access': 'access',
  'computer.run': 'command',
  'computer.terminal': 'command',
}
const byAction: Record<string, Record<string, string>> = {
  'connections.send': { send: 'send' },
  'pages.access': { approve: 'access' },
  'desktop.app': { send: 'send', press: 'interact', fill: 'interact' },
  'computer.chrome': { click: 'interact', type: 'interact', key: 'interact' },
  'computer.window': { press: 'interact', type: 'interact', key: 'interact', click: 'interact' },
  'github.pull_request': { open: 'publish', update: 'publish' },
  'github.watch': { merge_when_ready: 'publish', rerun_failed: 'publish' },
  'github.issue_update': {
    comment: 'publish',
    review: 'publish',
    line_comment: 'publish',
    resolve_thread: 'publish',
    close: 'publish',
    edit_pr_description: 'publish',
    retire_draft: 'publish',
  },
}
export function effectOf(tool: string, input: Row) {
  return always[tool] ?? byAction[tool]?.[input.action]
}

function origin(tool: string, refs: string[]) {
  for (const ref of refs) {
    const item = githubItemLink(ref)
    if (item) return item.url
    try {
      const url = new URL(ref)
      if (url.protocol === 'https:') return scrub(url.origin + url.pathname).slice(0, 200)
    } catch {
      /* Not a link. */
    }
  }
  return tool
}

export function recordOutside(p: Pack, task: string, source: Source, from: string, at = Date.now()) {
  p.run('insert or ignore into outside_content(task,source,origin,at) values(?,?,?,?)', task, source, from, at)
}

/** Work that receives a brief or a reply also receives whatever outside content shaped it. */
export function inheritOutside(p: Pack, from: string[], task: string, at = Date.now()) {
  if (from.length)
    p.run(
      `insert or ignore into outside_content(task,source,origin,via,at) select ?,source,origin,coalesce(via,task),? from outside_content
      where task in (select value from json_each(?)) and task!=? order by rowid`,
      task,
      at,
      JSON.stringify(from),
      task,
    )
}

/** The call already finished, so a failed measurement is logged and never reaches the caller. */
function measure(step: () => void) {
  try {
    step()
    return true
  } catch (error) {
    console.error('Could not measure outside text:', error instanceof Error ? error.message : 'unknown error')
    return false
  }
}

export function observeCall(p: Pack, run: string, call: Parameters<typeof observe>[2]) {
  measure(() => observe(p, run, call))
}

function observe(
  p: Pack,
  run: string,
  call: {
    id: string
    tool: string
    input: Row
    outcome: string
    refs: string[]
    plugin?: boolean
    effect?: string
    guest?: boolean
    unsandboxed?: () => boolean
    scheduled?: boolean
    at?: number
  },
) {
  const {
    id,
    tool,
    input,
    outcome,
    refs,
    plugin,
    guest,
    unsandboxed = () => false,
    scheduled = false,
    at = Date.now(),
  } = call
  if (!['ok', 'partial', 'unknown'].includes(outcome)) return
  const task = p.rows('select task from segments where id=?', run)[0]?.task
  // A poll only compares states. The work it wakes records what it reads itself.
  if (!task || p.rows('select 1 from github_watch_checks where task=?', task).length) return
  if (guest) measure(() => recordOutside(p, task, 'guest', 'conversation', at))
  const effect = call.effect ?? effectOf(tool, input)
  if (effect) {
    measure(() =>
      p.run(
        `insert or ignore into outside_effects(invocation,task,effect,sources,direct) select ?,?,?,json_group_array(source),coalesce(max(direct),0) from
      (select source,max(via is null) direct from outside_content where task=? group by source order by source)`,
        id,
        task,
        effect,
        task,
      ),
    )
    measure(() => recordAsk(p, { id, tool, input, task, effect, unsandboxed: unsandboxed(), scheduled, at }))
  }
  const source = outsideSource(tool, input, plugin)
  if (!source || outcome === 'unknown') return
  if (tool !== 'computer.run' && tool !== 'computer.terminal') {
    recordOutside(p, task, source, origin(tool, refs), at)
    return
  }
  const recorded = measure(() => {
    for (const from of commandOrigins(input, homeRepository(p)))
      recordOutside(p, task, source, from === 'command' ? tool : scrub(from).slice(0, 200), at)
  })
  // An unknown address counts as outside.
  if (!recorded) measure(() => recordOutside(p, task, source, tool, at))
}
