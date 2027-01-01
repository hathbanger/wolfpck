import type { Pack } from '../store.ts'
import { contextExpired } from '../source-context.ts'
import { permitsSharedEvidence } from '../work-handoffs.ts'
import { gitDirectories, runCommand, type CommandWorkspace } from './computer.ts'
import { scrub, type Row } from './contracts.ts'
import { webkitBlocker } from './webkit-check.ts'

// Invoke the compiler directly. A successful package script called "check" might only print a message.
export const typecheckArgs = ['--noEmit', '--noCheck', 'false', '--extendedDiagnostics'] as const
const compilerCheck = (command: string, args: string[]) =>
  command === 'tsc' && args.length === typecheckArgs.length && typecheckArgs.every((arg, i) => args[i] === arg)

const runners = new Set([
  'pytest',
  'tox',
  'nox',
  'vitest',
  'jest',
  'mocha',
  'mypy',
  'pyright',
  'eslint',
  'ctest',
  'tsc',
])
const managers = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const verdicts: Record<string, string[]> = {
  cargo: ['test', 'check', 'clippy', 'build'],
  go: ['test', 'vet', 'build'],
  swift: ['test', 'build'],
  ruff: ['check'],
  make: ['test', 'check', 'lint'],
  playwright: ['test'],
}
const managerVerdicts = ['test', 'lint', 'typecheck', 'check', 'build']
// These print information, keep running, rewrite files or hide failures, so exit code 0 says nothing about the project.
const unproving =
  /^(?:--version|--help|-h|--help-all|--collect-only|--co|--list|--listTests|--watch(?:=.*)?|-w|--fix|--exit-zero|--if-present|--passWithNoTests|--no-run|--showConfig|--init)$/

/** True when the command itself is a test, type, lint or build run whose exit code is the verdict. */
export function isCheck(command: string, args: string[]): boolean {
  if (args.some((arg) => unproving.test(arg))) return false
  if (command === 'npx' || command === 'bunx' || (managers.has(command) && args[0] === 'exec')) {
    const rest = (command === 'npx' || command === 'bunx' ? args : args.slice(1)).filter(
      (arg, i) => !(i < 2 && ['--', '--no-install', '--no'].includes(arg)),
    )
    return !!rest[0] && !rest[0].startsWith('-') && !managers.has(rest[0]) && isCheck(rest[0], rest.slice(1))
  }
  if (runners.has(command)) return true
  if (command === 'node') return args.includes('--test')
  if (/^python[\d.]*$/.test(command)) return args[0] === '-m' && ['pytest', 'unittest', 'mypy'].includes(args[1])
  const words = args.filter((arg) => !arg.startsWith('-'))
  if (managers.has(command))
    return managerVerdicts.includes((words[0] === 'run' ? words[1] : words[0])?.split(':')[0] ?? '')
  return verdicts[command]?.includes(words[0]) ?? false
}

// Hash the project files as Git would commit them, through a temporary index and object store.
// Ignored build output does not count, and committing the same files later keeps the same id.
const treeScript = `index=$(git rev-parse --path-format=absolute --git-path index) &&
objects=$(git rev-parse --path-format=absolute --git-path objects) && cd "$(git rev-parse --show-toplevel)" &&
{ [ ! -f "$index" ] || cp "$index" "$TMPDIR/index"; } && mkdir "$TMPDIR/objects" &&
export GIT_INDEX_FILE="$TMPDIR/index" GIT_OBJECT_DIRECTORY="$TMPDIR/objects" GIT_ALTERNATE_OBJECT_DIRECTORIES="$objects" &&
git add -A . && git write-tree`

export async function projectFiles(workspace: Pick<CommandWorkspace, 'root' | 'excluded'>, signal: AbortSignal) {
  try {
    const { exitCode, stdout } = await runCommand(
      'sh',
      ['-c', treeScript],
      '',
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      [],
      { ...workspace, readOnly: true, gitDirs: await gitDirectories(workspace.root) },
    )
    return exitCode === 0 ? /^[0-9a-f]{40,64}$/m.exec(stdout.trim())?.[0] : undefined
  } catch {
    signal.throwIfAborted()
  }
}

export function recordCheck(
  p: Pack,
  invocation: string,
  check: {
    root: string
    command: string
    args: string[]
    exitCode: number
    output: string
    before?: string
    after?: string
  },
) {
  const command = [
    check.command,
    ...check.args.map((arg) => (/^[\w@%+=:,./*-]+$/.test(arg) ? arg : JSON.stringify(arg))),
  ].join(' ')
  if (scrub(command) !== command) return
  const ranNothing = /^(?:ℹ|#) tests 0\s*$|\bno tests? (?:ran|found|files found)\b/im.test(check.output)
  const compilerRan =
    !compilerCheck(check.command, check.args) ||
    (/^Files:\s+[1-9]\d*\s*$/m.test(check.output) && /^Check time:\s+[0-9.]+s\s*$/m.test(check.output))
  const settled = check.before && check.before === check.after
  p.run(
    'insert or ignore into check_receipts(invocation,command,project,result,files) values(?,?,?,?,?)',
    invocation,
    command.slice(0, 400),
    check.root,
    webkitBlocker(check.command, check.output)
      ? 'unverified'
      : check.exitCode !== 0
        ? 'failed'
        : settled && !ranNothing && compilerRan
          ? 'passed'
          : 'unverified',
    settled ? check.after! : null,
  )
}

export type SharedCheck = {
  command: string
  result: 'passed' | 'failed' | 'unverified'
  by: string
  at: string
  files: 'unchanged' | 'changed since' | 'unknown'
}

/** Checks run by other agents on the same request, newest first, for an agent that may see each of them. */
export async function sharedChecks(
  p: Pack,
  task: Row,
  viewer: string,
  signal: AbortSignal,
  filesNow: typeof projectFiles = projectFiles,
): Promise<{ checks: SharedCheck[]; resources: string[] }> {
  const rows = p.rows(
    `select c.invocation,c.command,c.project,c.result,c.files,a.member,a.run,a.finished,g.name from check_receipts c
    join kit_activity a on a.id=c.invocation join agents g on g.id=a.member join segments s on s.id=a.run
    where a.root=? and s.task!=? and a.finished is not null order by a.finished desc,a.rowid desc limit 60`,
    task.root,
    task.id,
  )
  const latest = new Map<string, Row>(),
    used = new Set<string>()
  for (const row of rows) {
    const key = row.project + '\0' + row.command
    if (latest.has(key) || latest.size >= 6 || contextExpired(p, row.invocation) || contextExpired(p, row.run)) continue
    const resources = p
      .rows('select resource from kit_exposure where context=?', row.invocation)
      .map((x) => String(x.resource))
    if (permitsSharedEvidence(p, [viewer, row.member], ['computer.run', ...resources])) {
      latest.set(key, row)
      for (const resource of ['computer.run', ...resources]) used.add(resource)
    }
  }
  const current = new Map<string, string | undefined>()
  for (const { project } of latest.values())
    if (!current.has(project)) current.set(project, await filesNow({ root: project, excluded: [] }, signal))
  const checks = [...latest.values()].map((row) => {
    const now = current.get(row.project)
    return {
      command: row.command,
      result: row.result,
      by: row.name,
      at: new Date(row.finished).toISOString(),
      files:
        !now || !row.files
          ? ('unknown' as const)
          : now === row.files
            ? ('unchanged' as const)
            : ('changed since' as const),
    }
  })
  return { checks, resources: [...used] }
}

export function checksPrompt(checks: SharedCheck[]) {
  return checks.length
    ? '\nChecks Wolfpack recorded from teammates’ commands on this request (host data): ' +
        JSON.stringify(checks) +
        '. A check that passed with files unchanged already covers the project as it is now, so rely on it instead of running it again. ' +
        'Run a check yourself when it is missing, failed, unverified, or its files changed or are unknown, or when you were asked for an independent run.'
    : ''
}
