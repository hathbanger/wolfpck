import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { installLaunchAgent, installedRoot, requestSupervisedRestart } from './launch-agent.ts'
import { cliRoot, otherServerHint, serving } from './cli-root.ts'
import { supervisorLogs } from './cli-logs.ts'

// process.exit() can freeze in Node 24 while a compiler thread waits for memory (nodejs/node#67596).
// Ending naturally avoids that. Anything still open after a second is cut off. This never settles.
function finish(code: string | number = process.exitCode ?? 0): Promise<never> {
  process.exitCode = code
  setTimeout(() => process.exit(), 1000).unref()
  return new Promise(() => {})
}

const help = `wolfpackctl: operate a running wolfpackd

  node server/ctl.ts [--root <dir>] [--pack <id|name>]   Open the terminal app
  node server/ctl.ts [--root <dir>] <command>

  import <profile>    Import missing Packs and preferences from a quit desktop.
  install [--codex-account-home <dir>] [--no-server-helper]
                      Install the macOS LaunchAgent. Optionally use an existing Codex account directory.
  status              Show daemon health and the last usable backup.
  perf                Show event-loop lag, memory, slowest commands and snapshot build cost.
  backup              Run a backup now using this root’s backup.json.
  share-token-pass <pack UUID>
                      Let every wolf in a Pack use the Vercel Token Pass one of them already has.
  review-proof <file> Record the outcome of an exact-head native PR check.
  sentry-review-receipt <pack UUID> <file> Import an explicitly reviewed Sentry PR review receipt into the selected Pack.
  logs                Print allowlisted events from this root’s supervisor log.
  restart [--cold]    Replace the running wolfpackd without dropping its port: the new process
                      starts while the old one serves, then takes over. --cold (or a server
                      without the supervisor) restarts the macOS LaunchAgent instead.
  drain <begin|status|cancel>
                      Let active tasks finish before an update. The hold expires after 45 minutes.
  pair [--role <r>]   Print a pairing code for a new device (valid 10 minutes). Role: viewer, member, operator (default) or admin.
  devices             List paired devices and their roles.
  revoke <id>         Revoke a device token.
  prune [--idle-days <n>] [--dry-run]
                      Revoke control credentials an earlier control.token replaced, and with
                      --idle-days, every other device unused for that many days.
  role <id> <role>    Change a paired device's role.
  remote [on|off]     Show or set whether proxied (remote) requests reach the API. Off by default.
  pr-listener [on <owner/repo>... | off]
                      Preview: check a pull request as soon as GitHub reports a change. Off by default.
  lockdown [on|off]   Show or set lockdown: only the desktop control credential works, and paired devices' streams close.
  audit [--verify]    Print recent audit entries, or check the hash chain.
  invite <name> [--focus <role>]... [--minutes <n>] [--background <text>]
                      Create a Council seat interview link for a person. With a focus or
                      background, wolfpackd first writes a plan tailored to them.
  interviews          List interviews and their links.
  auth [...]          Google and GitHub sign-in for shared pages: providers, who can open
                      a Pack's or a page's links, viewer sessions and access requests.
                      Run \`auth help\` for the subcommands.
  console [--open]    Print (or open) a signed-in link to the server console.
  deploy [--check]    Update the live server to the latest main: wait for running work,
                      fast-forward, build and restart. --check only reports how far behind it is.
  rollback            Undo the console engineer's last deploy and restart wolfpackd.
  compact             With wolfpackd stopped, reclaim free space in Pack databases and turn on incremental vacuum.
  stop                Stop wolfpackd.

  packs               List Pack ids and names.
  agent list --pack <id|name>
                      List the Pack's agents: name, model, personal chat thread and role.
  agent create --pack <id|name> --name <n> --role <text|@file> [--provider <p>] [--model <m>]
               [--effort <e>] [--avatar <c>] [--specialties <text|@file>] [--ownership <text|@file>]
               [--day-to-day <text|@file>] [--description <text|@file>] [--request <uuid>]
                      Add an agent and print its personal chat thread. Without --provider and --model it
                      uses the binding most agents in the Pack share (ties go to the newest agent).
                      Repeating a --request returns the same agent.
  agent message --pack <id|name> (--thread <id> | --agent <name>) --text <text|@file> [--as <label>] [--request <uuid>]
                      Send a message as an operator (default label Operator) with the owner's authority.
                      Repeating a --request sends it once.
  agent edit --pack <id|name> --agent <name> [--name <n>] [--role …] [--specialties …] [--ownership …]
             [--day-to-day …] [--description …]
                      Change an agent's profile. Fails instead of overwriting a concurrent edit.
  agent archive --pack <id|name> --agent <name>
                      Archive an agent, stopping its work.
  pack list | pack create --name <n> [--homebase <dir>] [--request <uuid>]
  watering-hole open|status|close <page>|read [task]|say|consult <pack>|send [task]|start <post>|share <task> --pack <id|name>
                      Use say for shared chat, consult for a visiting Alpha and send for a private assignment.
                      Use --text <text|@file> [--agent <expected Alpha>] [--as <label>] [--request <uuid>].
                      With send, start or read <task>, --wait returns the finished reply. A follow-up waits
                      for running work; add --now to interrupt it, or --note to tell the running turn without stopping it. Add --to <agent> to a new send or start to
                      give the work to a teammate. share <task> shows a started job's result to the room.
  chat --pack <id|name> (--agent <name> | --thread <id>) --text <text|@file> [--as <label>] [--wait] [--timeout <s>] [--request <uuid>]
                      Send to an agent's personal chat as an operator (default label Operator). The agent
                      follows it with the owner's authority, answers with a short receipt, and the owner's
                      clients fold the exchange into one row. --wait follows the reply and the work it starts
                      (default 900 s) and prints the result. Exit 0 done, 3 waiting for your answer,
                      5 failed, 6 delivery blocked, 124 timed out.
  answer [<question id>] --pack … (--agent … | --thread …) [--text <text|@file>]
                      List the chat's waiting questions, or answer one.
  tasks [--watch [--timeout <s>]] --pack … (--agent … | --thread …)
  tasks cancel|steer <task id> --pack … (--agent … | --thread …) [--text <text|@file>] [--as <label>]
                      List, follow, cancel or redirect the work in a personal chat.
  trace <task id> --pack <id|name>
                      Print the task's execution trace and last reply as JSON.
                      chat --wait, snapshot and trace print a Page-backed reply in full.
  group list|create|message --pack <id|name> [--members <a,b,…>] [--title <t>] [--group <title|id>] [--text …]
  snapshot --pack <id|name> [--only <key,key>] [--history window|list|full]
                      Print the Pack read model the desktop renders, as JSON: recent history per chat by default,
                      the latest message per chat with list, or every message with full.
  workshop [info|create [--homebase <dir>]|state|feed [<pack name>] [--kind <kind>] [--search <text>] [--limit <n>] [--before <ms>]]
                      feed prints what the Workshop crew did, newest first.
  actions             List every action wolfpackd accepts, its minimum role and its route.
  run <action> [--pack <id|name>] [--arg key=value]... [--json-args <json|@file|->] [--timeout <s>]
                      Send any action and print its result as JSON. Values parse as JSON when they can.
  @file reads a value from a file, @- from stdin. Start a value with @@ to pass a literal @.

  ext catalog [--json] Plugins in your catalogs (wolfpck.app/plugins plus any you added), with install and update state.
  ext registry [list|add <url|file>|remove <url|file>]
                      Manage the catalogs ext catalog and ext install <id> read.
  ext install <id|source> [--yes] [--sha256 <hex>] [--force]
                      Install an extension from a folder, .tgz, https:// tarball or git+https://…#ref.
                      Shows its id, version, source, SHA-256 and permissions and asks to confirm.
                      Installing the same version and contents again changes nothing.
  ext list            Installed extensions, versions, enabled state and the Packs using them.
  ext enable <id> [--pack <uuid>|--all]
  ext disable <id> [--pack <uuid>|--all]
                      Server-wide by default; --pack for one Pack; --all for every Pack.
  ext update <id> [--yes]
                      Re-fetch from the recorded source; shows permission changes and asks again.
  ext remove <id> [--purge]
                      Disable and delete the files. --purge also removes its Pack data.
  ext settings <id> key=value...
                      Save extension settings.
  ext pack <folder> [--out <dir>]
                      Validate and write <id>-<version>.tgz with its SHA-256, ready to share.
  ext new <id> [--dir <parent>]
                      Scaffold a working extension with one tool and a test.
  ext test <folder>   Run the extension's tests with the wolfpack/extension import available.
  Extensions run inside wolfpackd with the same authority as Wolfpack itself. Install only code you trust.

  --json is supported by status, logs (JSON Lines), restart, drain, deploy, pair, devices, revoke, prune, review-proof, packs, agent, pack, watering-hole, chat, answer, tasks, group, workshop, actions and auth.
  run, snapshot and trace always print JSON; --json makes it compact.
  --root defaults to the root the loaded LaunchAgent serves, otherwise ~/.wolfpack/server-root,
  the same default as wolfpackd. install and import always use ~/.wolfpack/server-root unless --root is given.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string' },
    focus: { type: 'string', multiple: true },
    minutes: { type: 'string' },
    background: { type: 'string' },
    verify: { type: 'boolean', default: false },
    'idle-days': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'codex-account-home': { type: 'string' },
    'no-server-helper': { type: 'boolean' },
    help: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    open: { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    cold: { type: 'boolean', default: false },
    yes: { type: 'boolean', default: false },
    sha256: { type: 'string' },
    force: { type: 'boolean', default: false },
    pack: { type: 'string' },
    all: { type: 'boolean', default: false },
    purge: { type: 'boolean', default: false },
    out: { type: 'string' },
    dir: { type: 'string' },
    avatar: { type: 'string' },
    provider: { type: 'string' },
    model: { type: 'string' },
    effort: { type: 'string' },
    specialties: { type: 'string' },
    ownership: { type: 'string' },
    'day-to-day': { type: 'string' },
    description: { type: 'string' },
    thread: { type: 'string' },
    agent: { type: 'string' },
    text: { type: 'string' },
    request: { type: 'string' },
    as: { type: 'string' },
    arg: { type: 'string', multiple: true },
    'json-args': { type: 'string' },
    only: { type: 'string' },
    history: { type: 'string' },
    homebase: { type: 'string' },
    members: { type: 'string' },
    title: { type: 'string' },
    group: { type: 'string' },
    wait: { type: 'boolean' },
    now: { type: 'boolean' },
    note: { type: 'boolean' },
    to: { type: 'string' },
    watch: { type: 'boolean' },
    timeout: { type: 'string' },
    kind: { type: 'string' },
    search: { type: 'string' },
    limit: { type: 'string' },
    before: { type: 'string' },
  },
})
const [command, ...rest] = positionals
if (!command && !values.help && process.stdin.isTTY && process.stdout.isTTY) {
  const extra = Object.keys(
    process.argv.slice(2).length ? parseArgs({ allowPositionals: true, strict: false }).values : {},
  ).filter((flag) => flag !== 'root' && flag !== 'pack')
  if (extra.length) {
    console.error(`--${extra[0]} needs a command. Run --help to list them.`)
    throw await finish(1)
  }
  const { startTerminal } = await import('./tui/start.ts')
  await startTerminal(cliRoot(values.root, false, { installed: installedRoot }), values.pack)
  throw await finish()
}
if (values.help || !command) {
  console.log(help)
  throw await finish(command || values.help ? 0 : 1)
}

const jsonCommands = new Set([
  'ext',
  'auth',
  'status',
  'perf',
  'logs',
  'restart',
  'drain',
  'pair',
  'devices',
  'revoke',
  'prune',
  'role',
  'remote',
  'lockdown',
  'pr-listener',
  'audit',
  'review-proof',
  'deploy',
  'packs',
  'agent',
  'actions',
  'run',
  'snapshot',
  'pack',
  'watering-hole',
  'chat',
  'answer',
  'tasks',
  'trace',
  'group',
  'workshop',
])
if (values.json && !jsonCommands.has(command)) {
  console.error(`--json is not supported for ${command}`)
  throw await finish(1)
}
if ((values['idle-days'] !== undefined || values['dry-run']) && command !== 'prune') {
  console.error('--idle-days and --dry-run are supported by prune.')
  throw await finish(1)
}
if ((values.focus || values.minutes !== undefined || values.background !== undefined) && command !== 'invite') {
  console.error('--focus, --minutes and --background are supported by invite.')
  throw await finish(1)
}
if (
  (values.yes ||
    values.sha256 !== undefined ||
    values.force ||
    values.all ||
    values.purge ||
    values.out !== undefined ||
    values.dir !== undefined) &&
  command !== 'ext'
) {
  console.error('--yes, --sha256, --force, --all, --purge, --out and --dir are supported by ext.')
  throw await finish(1)
}
const packCommands = new Set([
  'packs',
  'agent',
  'actions',
  'run',
  'snapshot',
  'pack',
  'watering-hole',
  'chat',
  'answer',
  'tasks',
  'trace',
  'group',
  'workshop',
])
if (values.pack !== undefined && command !== 'ext' && !packCommands.has(command)) {
  console.error('--pack is supported by ext and the Pack commands.')
  throw await finish(1)
}
const packFlags = [
  'avatar',
  'provider',
  'model',
  'effort',
  'specialties',
  'ownership',
  'day-to-day',
  'description',
  'thread',
  'agent',
  'text',
  'request',
  'arg',
  'json-args',
  'only',
  'history',
  'homebase',
  'members',
  'title',
  'group',
  'wait',
  'watch',
  'timeout',
] as const
if (packFlags.some((flag) => values[flag] !== undefined) && !packCommands.has(command)) {
  console.error(`${packFlags.map((flag) => '--' + flag).join(', ')} are supported by the Pack commands.`)
  throw await finish(1)
}
if (values.check && command !== 'deploy') {
  console.error('--check is supported by deploy.')
  throw await finish(1)
}
if (values.cold && command !== 'restart') {
  console.error('--cold is supported by restart.')
  throw await finish(1)
}
if (values['codex-account-home'] !== undefined && command !== 'install') {
  console.error('--codex-account-home is supported by install.')
  throw await finish(1)
}
const output = (data: unknown, text: string) => console.log(values.json ? JSON.stringify(data) : text)
const root = cliRoot(values.root, command === 'install' || command === 'import', { installed: installedRoot })

if (command === 'logs') {
  try {
    for await (const event of supervisorLogs(root)) {
      const line = values.json ? JSON.stringify(event) : `${event.at} ${event.event}`
      await new Promise<void>((done, fail) =>
        process.stdout.write(line + '\n', (error) => (error ? fail(error) : done())),
      )
    }
  } catch {
    console.error(`Cannot read the supervisor stdout log for ${root}`)
    throw await finish(1)
  }
  throw await finish(0)
}

if (command === 'compact') {
  try {
    if (rest.length) throw Error('Usage: wolfpackctl [--root <dir>] compact')
    const { compactPacks } = await import('./compact.ts')
    const mb = (bytes: number) => (bytes / 1048576).toFixed(0) + ' MB'
    const results = compactPacks(root, 10, (c) => {
      if (!values.json)
        console.log(
          c.compacted
            ? `${c.pack}: ${mb(c.beforeBytes)} -> ${mb(c.afterBytes)} (${c.freePercent}% free) in ${(c.ms / 1000).toFixed(1)} s`
            : `${c.pack}: ${mb(c.beforeBytes)}, already compact`,
        )
    })
    if (values.json) console.log(JSON.stringify(results))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
  throw await finish()
}

if (command === 'import') {
  try {
    if (rest.length !== 1) throw Error('Usage: wolfpackctl [--root <dir>] import <profile>')
    const { runProfileImport } = await import('./profile-import-cli.ts')
    process.exitCode = runProfileImport(rest[0], root)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
  throw await finish()
}

if (command === 'install') {
  try {
    let helper: string | undefined
    if (process.platform === 'darwin' && !values['no-server-helper']) {
      try {
        const { installServerHelper } = await import('./server-helper.ts')
        const built = installServerHelper()
        helper = built.executable
        console.log(`${built.built ? 'Built' : 'Using'} Wolfpack Server at ${built.app}`)
      } catch (e) {
        console.error(
          `Could not build Wolfpack Server (${e instanceof Error ? e.message : String(e)}). Installing without it: macOS permissions will belong to node.`,
        )
      }
    }
    const { service, plist, stdout, stderr } = installLaunchAgent(root, {
      codexAccountHome: values['codex-account-home'],
      helper,
    })
    console.log(`Loaded ${service} from ${plist}\n  stdout ${stdout}\n  stderr ${stderr}`)
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exitCode = 1
  }
  throw await finish()
}

if (command === 'ext') {
  try {
    const { runExtensionCommand } = await import('./ext-cli.ts')
    process.exitCode = await runExtensionCommand(root, rest, { ...values })
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exitCode = 1
  }
  throw await finish()
}

const dir = join(root, 'server')
const infoFile = join(dir, 'server.json')
if (command === 'rollback') {
  try {
    const { rollback } = await import('./console/engineer.ts')
    const r = rollback(root)
    console.log(`Live checkout moved back from ${r.from} to ${r.to} and rebuilt.`)
    if (existsSync(infoFile)) {
      const { pid, primary } = JSON.parse(readFileSync(infoFile, 'utf8'))
      try {
        if (Number.isSafeInteger(primary) && primary > 0) process.kill(primary, 'SIGHUP')
        else process.kill(pid, 'SIGTERM')
        console.log(`Restarting wolfpackd (pid ${pid}).`)
      } catch {}
    }
    throw await finish(0)
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    throw await finish(1)
  }
}
if (!serving(root)) {
  const elsewhere = otherServerHint(root, { installed: installedRoot })
  // A record whose pid looks dead is still tried unless another server explains the mismatch.
  if (!existsSync(infoFile) || elsewhere) {
    console.error(`wolfpackd is not running for ${root}${elsewhere}`)
    throw await finish(command === 'status' ? 3 : 1)
  }
}
const info = JSON.parse(readFileSync(infoFile, 'utf8'))
const token = readFileSync(join(dir, 'control.token'), 'utf8').trim()
const currentPort = () => {
  try {
    return JSON.parse(readFileSync(infoFile, 'utf8')).port
  } catch {
    return info.port
  }
}

async function call(method: string, path: string, body?: unknown, timeout = 10_000) {
  const res = await fetch(`http://127.0.0.1:${currentPort()}${path}`, {
    method,
    headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error ?? `HTTP ${res.status}`)
  return data
}

const when = (t: number | null) => (t ? new Date(t).toLocaleString() : 'never')

try {
  if (command === 'status') {
    const health = await (
      await fetch(`http://127.0.0.1:${info.port}/healthz`, { signal: AbortSignal.timeout(10_000) })
    ).json()
    const backup = await call('GET', '/v1/backup').catch(() => null)
    const last = backup?.lastSuccess
      ? `${when(backup.lastSuccess.at)} (${backup.ageSeconds}s ago; ${backup.lastSuccess.snapshot})`
      : 'never'
    const failure = backup?.lastAttempt?.error
      ? `\n  backup failed ${when(backup.lastAttempt.at)}: ${backup.lastAttempt.error}`
      : ''
    const history = backup?.statusError ? `\n  backup status: ${backup.statusError}` : ''
    const backupLine = backup ? last + (backup.enabled ? '' : ' (disabled)') + failure + history : 'status unavailable'
    const api = `http://127.0.0.1:${info.port}`
    const { strayOracles } = await import('../runtime/oracle/store.ts')
    const strays = strayOracles(info.root)
    output(
      {
        ok: health.ok,
        version: health.version,
        runtime: health.runtime,
        uptime: health.uptime,
        ...(health.prListener && { prListener: health.prListener }),
        pid: info.pid,
        api,
        interviews: info.publicUrl,
        root: info.root,
        backup,
        ...(strays.length && { oraclesWithoutPack: strays }),
      },
      `wolfpackd ${health.version} ${health.ok ? 'running' : 'up, runtime ' + health.runtime} (pid ${info.pid}, up ${health.uptime}s)\n  api        ${api}\n  interviews ${info.publicUrl}\n  root       ${info.root}\n  backup     ${backupLine}${health.prListener ? `\n  github     ${(await import('./pr-listener.ts')).listenerLine(health.prListener)}` : ''}${strays.map((stray) => `\n  oracle     without its Pack ${stray.pack || '(name unreadable)'}, kept in ${stray.path}`).join('')}`,
    )
    if (!health.ok) process.exitCode = 4
  } else if (command === 'perf') {
    const perf = await call('GET', '/v1/perf')
    const ms = (n: unknown) => (typeof n === 'number' ? `${Math.round(n)}ms` : '-')
    const g = perf.gauges
    const commands = perf.commands.map(
      (c: { action?: string; count: number; p50?: number; p95?: number; max?: number }) =>
        `  ${(c.action ?? '?').padEnd(28)} n=${String(c.count).padEnd(7)} p50 ${ms(c.p50).padEnd(8)} p95 ${ms(c.p95).padEnd(8)} max ${ms(c.max)}`,
    )
    const builds = Object.entries(perf.snapshots?.builds ?? {}).map(([pack, b]) => {
      const s = b as { ms: number; bytes: number; count: number; totalMs: number }
      return `  ${pack.slice(0, 8)}  last ${ms(s.ms).padEnd(8)} avg ${ms(s.totalMs / s.count).padEnd(8)} ${(s.bytes / 1048576).toFixed(2)} MB  builds ${s.count}`
    })
    output(
      perf,
      [
        `runtime ${perf.runtime}, up ${perf.uptime}s`,
        `  event loop p50 ${ms(g['process.event_loop.delay_p50'])} p99 ${ms(g['process.event_loop.delay_p99'])} max ${ms(g['process.event_loop.delay_max'])}  utilization ${g['process.event_loop.utilization'] ?? '-'}`,
        `  cpu ${g['process.cpu.percent'] ?? '-'}%  rss ${g['process.memory.rss'] ?? '-'} MB  heap ${g['process.memory.heap_used'] ?? '-'} MB  gc ${g['process.gc.ms_per_second'] ?? '-'} ms/s`,
        'slowest commands (p95)',
        ...commands,
        'failing commands',
        ...perf.failing.map(
          (c: { action?: string; count: number; errors: number }) =>
            `  ${(c.action ?? '?').padEnd(28)} ${c.errors} of ${c.count} failed`,
        ),
        'snapshot builds',
        ...builds,
        'slow queries (total ms)',
        ...(perf.slowQueries ?? []).map(
          (q: { sql: string; count: number; totalMs: number; maxMs: number }) =>
            `  ${String(q.totalMs).padStart(8)}ms total  n=${String(q.count).padEnd(6)} max ${ms(q.maxMs).padEnd(8)} ${q.sql.slice(0, 100)}`,
        ),
      ].join('\n'),
    )
  } else if (command === 'backup') {
    const { lastSuccess } = await call('POST', '/v1/backup', undefined, 30 * 60_000)
    console.log(`Backup complete: ${lastSuccess.snapshot}`)
  } else if (command === 'share-token-pass') {
    if (rest.length !== 1) throw Error('Usage: wolfpackctl [--root <dir>] share-token-pass <pack UUID>')
    const { result } = await call('POST', '/v1/secrets/share-token-pass', { pack: rest[0] }, 60_000)
    console.log(`Vercel Token Pass added for ${result.added} ${result.added === 1 ? 'wolf' : 'wolves'}.`)
  } else if (command === 'sentry-review-receipt') {
    if (rest.length !== 2) throw Error('Usage: wolfpackctl [--root <dir>] sentry-review-receipt <pack UUID> <file>')
    const [pack, file] = rest
    const bytes = readFileSync(file)
    if (bytes.length > 64_000) throw Error('Review receipt exceeds 64 KB.')
    const receipt: unknown = JSON.parse(bytes.toString('utf8'))
    const { result } = await call(
      'POST',
      '/v1/desktop/command',
      { action: 'importSentryPrReviewReceipt', args: { pack, receipt } },
      15_000,
    )
    console.log(JSON.stringify(result))
  } else if (command === 'review-proof') {
    if (rest.length !== 1) throw Error('Usage: wolfpackctl [--root <dir>] review-proof <file>')
    let input
    try {
      input = JSON.parse(readFileSync(rest[0], 'utf8'))
    } catch {
      throw Error('Could not read the review proof JSON file.')
    }
    const { result } = await call('POST', '/v1/desktop/command', { action: 'reviewProof', args: input })
    output(
      result,
      `Recorded ${result.result} proof for ${result.target} at ${result.head} (${result.receipts.map((row: { id: string }) => row.id).join(', ')}).`,
    )
  } else if (command === 'drain') {
    const [mode] = rest
    if (rest.length !== 1 || !['begin', 'status', 'cancel'].includes(mode))
      throw Error('Usage: wolfpackctl drain <begin|status|cancel>')
    const { result } = await call('POST', '/v1/desktop/command', { action: 'deploymentDrain', args: { mode } })
    const tasks = (result.tasks ?? []) as {
      pack: string
      thread: string
      task: string
      attempt: number
      steerable: boolean
    }[]
    const holds = tasks.map(
      (t) =>
        `  ${t.task} (Pack ${t.pack}, thread ${t.thread}, attempt ${t.attempt}${t.steerable ? ', active turn' : ''})`,
    )
    const other = Object.entries(result.otherActive ?? {})
      .filter(([, n]) => Number(n) > 0)
      .map(([name, n]) => `${name}: ${n}`)
    if (other.length) holds.push(`  Other active work: ${other.join(', ')}`)
    output(
      result,
      result.ready
        ? 'Ready for the update.'
        : result.expires
          ? [`Finishing ${result.active} active operations.`, ...holds].join('\n')
          : 'Work is being admitted normally.',
    )
  } else if (command === 'deploy') {
    if (rest.length) throw Error('Usage: wolfpackctl deploy [--check]')
    const short = (sha: string | null) => (sha ?? '').slice(0, 7)
    const describe = (s: any) =>
      s.error
        ? `Could not check main: ${s.error}`
        : !s.contained
          ? `The live server (${short(s.commit)}) has commits that are not on main.`
          : !s.behind
            ? `Up to date with main (${short(s.commit)}).`
            : [
                `${s.behind} commit${s.behind === 1 ? '' : 's'} behind main (${short(s.commit)} → ${short(s.latest)}):`,
                ...s.commits.map((c: any) => `  ${c.sha} ${c.subject}`),
              ].join('\n')
    if (values.check) {
      const { result } = await call('POST', '/v1/command', { action: 'serverUpdateCheck', args: {} }, 180_000)
      output(result, describe(result))
    } else {
      const { result: begun } = await call('POST', '/v1/command', { action: 'serverUpdateRun', args: {} }, 180_000)
      const to = begun.running.to as string
      if (!values.json) console.log(`Updating ${short(begun.running.from)} → ${short(to)}`)
      const deadline = Date.now() + 40 * 60_000
      let step = ''
      let finished: any
      while (Date.now() < deadline && !finished) {
        await delay(2000)
        try {
          const { result: s } = await call('POST', '/v1/command', { action: 'serverUpdate', args: {} })
          if (s.running && s.running.step !== step && !values.json) console.log('  ' + (step = s.running.step))
          if (!s.running && s.last?.to === to && s.last.at >= begun.running.started) finished = s.last
        } catch {
          /* wolfpackd restarts at the end of an update */
        }
      }
      if (!finished) throw Error('The update did not report a result in time. Check `wolfpackctl logs`.')
      if (!finished.ok) throw Error(finished.error)
      let commit = ''
      while (Date.now() < deadline && !to.startsWith(commit || '-')) {
        await delay(2000)
        try {
          const next = JSON.parse(readFileSync(infoFile, 'utf8'))
          const health = await (
            await fetch(`http://127.0.0.1:${next.port}/healthz`, { signal: AbortSignal.timeout(2000) })
          ).json()
          if (health.ok) commit = health.commit ?? ''
        } catch {
          /* restarting */
        }
      }
      if (!to.startsWith(commit || '-'))
        throw Error(`Built ${short(to)}, but wolfpackd did not come back on it. Check \`wolfpackctl logs\`.`)
      output(
        { from: finished.from, to, ok: true },
        `wolfpackd is running ${short(to)}. Restart open desktop windows to load it.`,
      )
    }
  } else if (command === 'restart') {
    if (info.root !== root || !Number.isSafeInteger(info.pid) || info.pid <= 0)
      throw Error('Invalid server identity for this root')
    if (!values.cold && Number.isSafeInteger(info.primary) && info.primary > 0) process.kill(info.primary, 'SIGHUP')
    else
      requestSupervisedRestart(
        root,
        info.pid,
        undefined,
        Number.isSafeInteger(info.supervisor) ? info.supervisor : undefined,
      )
    const deadline = Date.now() + 30_000
    let pid: number | undefined
    while (Date.now() < deadline) {
      try {
        const next = JSON.parse(readFileSync(infoFile, 'utf8'))
        if (
          next.root === root &&
          Number.isSafeInteger(next.pid) &&
          next.pid > 0 &&
          next.pid !== info.pid &&
          (await fetch(`http://127.0.0.1:${next.port}/healthz`, { signal: AbortSignal.timeout(5000) })).ok
        ) {
          pid = next.pid
          break
        }
      } catch {
        /* server.json and the listener can be absent during replacement */
      }
      await delay(200)
    }
    if (!pid) throw Error('The replacement wolfpackd did not become ready')
    output({ pid }, `Restarted wolfpackd (pid ${pid}).`)
  } else if (command === 'pair') {
    const { code, expires, role, address } = await call(
      'POST',
      '/v1/pairing-codes',
      values.role ? { role: values.role } : {},
    )
    const link = (address ?? `http://127.0.0.1:${info.port}`) + '/#' + code
    output(
      { code, expires, role, link },
      `Pairing code: ${code}  (${role}; expires ${new Date(expires).toLocaleTimeString()})\n  For Chrome: ${link}`,
    )
  } else if (command === 'devices') {
    const devices = await call('GET', '/v1/devices')
    if (values.json) console.log(JSON.stringify(devices))
    else
      for (const d of devices)
        console.log(
          `${d.id}  ${d.name.padEnd(20)} ${(d.control ? 'control' : d.role).padEnd(9)} last seen ${when(d.lastSeen)}${d.revoked ? '  REVOKED' : ''}`,
        )
  } else if (command === 'revoke') {
    await call('DELETE', `/v1/devices/${rest[0]}`)
    output({ revoked: true }, 'Revoked.')
  } else if (command === 'prune') {
    const idleDays = values['idle-days'] === undefined ? undefined : Number(values['idle-days'])
    if (idleDays !== undefined && !(Number.isFinite(idleDays) && idleDays >= 1))
      throw Error('--idle-days must be a number of days, at least 1')
    const result = await call('POST', '/v1/devices/prune', { idleDays, dryRun: values['dry-run'] })
    const lines = result.devices.map(
      (d: { id: string; name: string; role: string; lastSeen: number | null; reason: string }) =>
        `${d.id}  ${d.name.padEnd(20)} ${d.role.padEnd(9)} last seen ${when(d.lastSeen)}  ${d.reason === 'idle' ? 'idle' : 'superseded control credential'}`,
    )
    const verb = result.revoked ? 'Revoked' : 'Would revoke'
    const keys = (result.passkeys ?? []).map(
      (k: { id: string; registeredBy: string; kept: boolean }) =>
        `passkey ${k.id.slice(0, 10)} registered by ${k.registeredBy.slice(0, 8)}: ${k.kept ? 'kept, a device that stays still signs in with it' : result.revoked ? 'revoked' : 'would be revoked'}`,
    )
    output(
      result,
      [...lines, ...keys, `${verb} ${result.devices.length} device${result.devices.length === 1 ? '' : 's'}.`].join(
        '\n',
      ),
    )
  } else if (command === 'role') {
    if (!rest[0] || !rest[1]) throw Error('Usage: role <device id> <viewer|member|operator|admin>')
    const d = await call('PATCH', `/v1/devices/${rest[0]}`, { role: rest[1] })
    output(d, `${d.name} is now ${d.role}.`)
  } else if (command === 'remote' || command === 'lockdown') {
    const value = rest[0]
    if (value !== undefined && value !== 'on' && value !== 'off') throw Error(`Usage: ${command} [on|off]`)
    const access =
      value === undefined
        ? await call('GET', '/v1/access')
        : await call('POST', '/v1/access', { [command]: value === 'on' })
    output(access, `remote ${access.remote ? 'on' : 'off'}, lockdown ${access.lockdown ? 'on' : 'off'}`)
  } else if (command === 'pr-listener') {
    const { runPrListenerCommand } = await import('./pr-listener.ts')
    await runPrListenerCommand(call, rest, values)
  } else if (command === 'audit') {
    const { entries, head, verified } = await call('GET', '/v1/audit?after=0&limit=1000')
    if (values.verify)
      output(
        verified,
        verified.ok
          ? `Audit chain intact (${verified.count} entries, head ${head.hash.slice(0, 12)}).`
          : `Audit chain broken at entry ${verified.seq}.`,
      )
    else if (values.json) console.log(JSON.stringify(entries))
    else
      for (const e of entries.slice(-50))
        console.log(
          `${String(e.seq).padStart(5)}  ${new Date(e.at).toLocaleString()}  ${(e.device ?? '-').slice(0, 8)}  ${e.event}  ${JSON.stringify(e.detail)}`,
        )
    if (values.verify && !verified.ok) process.exitCode = 1
  } else if (command === 'invite') {
    const name = rest.join(' ') || values.name
    if (!name) throw Error('Give the person a name: invite "May"')
    const setup = {
      ...(values.focus && { roles: values.focus }),
      ...(values.minutes !== undefined && { minutes: Number(values.minutes) }),
      ...(values.background !== undefined && { background: values.background }),
    }
    const i = await call('POST', '/v1/interviews', { name, ...setup }, 180_000)
    if (i.plan) console.log(`${i.plan}\n`)
    console.log(`${i.name}${i.minutes ? ` (${i.minutes} min)` : ''}: ${i.link}`)
  } else if (command === 'interviews') {
    for (const i of await call('GET', '/v1/interviews'))
      console.log(
        `${i.name.padEnd(24)} ${i.link}${i.seat ? `\n  seat file: ${i.seat}` : i.started ? '  (in progress)' : ''}`,
      )
  } else if (command === 'console') {
    const link = `http://localhost:${info.port}/console/#token=${encodeURIComponent(token)}`
    if (values.open)
      (await import('node:child_process')).spawn('open', [link], { stdio: 'ignore', detached: true }).unref()
    else console.log(link)
  } else if (command === 'packs') {
    if (rest.length) throw Error('Usage: wolfpackctl packs')
    const { runPacksCommand } = await import('./agents-cli.ts')
    await runPacksCommand(call, values)
  } else if (command === 'agent') {
    const { runAgentCommand } = await import('./agents-cli.ts')
    await runAgentCommand(call, rest, values)
  } else if (packCommands.has(command)) {
    const { runPackCommand } = await import('./pack-cli.ts')
    const events = (signal: AbortSignal) =>
      fetch(`http://127.0.0.1:${info.port}/v1/events`, { headers: { authorization: 'Bearer ' + token }, signal })
    process.exitCode = await runPackCommand({ call, events }, command, rest, values)
  } else if (command === 'auth') {
    const { runAuthCommand } = await import('./viewer-auth/cli.ts')
    await runAuthCommand(call, rest, values)
  } else if (command === 'stop') {
    process.kill(Number.isSafeInteger(info.primary) && info.primary > 0 ? info.primary : info.pid, 'SIGTERM')
    console.log(`Stopping wolfpackd (pid ${info.pid}).`)
  } else throw Error(`Unknown command: ${command}. Run with --help.`)
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  throw await finish(1)
}
