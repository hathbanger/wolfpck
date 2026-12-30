import { promises as fs } from 'node:fs'
import { dirname, join, matchesGlob, relative, resolve } from 'node:path'
import { parse } from 'yaml'
import { safeJson } from './sources.ts'
import type { Row } from './contracts.ts'

/** One test command from the repository's own scripts. Files and patterns are relative to dir. */
export type TestCommand = { dir: string; program: 'node' | 'jest' | 'vitest'; loader: boolean; files: string[] }
type Package = { dir: string; name?: string; scripts: Record<string, string> }

const limit = 1024 * 1024
const readPackage = async (root: string, dir: string): Promise<Package | undefined> => {
  if (!(await fs.lstat(join(dir, 'package.json')).catch(() => null))) return
  const manifest = await safeJson(root, join(dir, 'package.json'), limit)
  return { dir, name: manifest.name, scripts: manifest.scripts ?? {} }
}

/** The package a file belongs to, or the root when no closer package.json exists. */
export async function packageOf(root: string, path: string) {
  for (let dir = dirname(join(root, path)); dir.startsWith(root + '/'); dir = dirname(dir)) {
    const found = await readPackage(root, dir)
    if (found) return found
  }
  return readPackage(root, root)
}

async function packageNamed(root: string, name: string) {
  const workspace = await fs.readFile(join(root, 'pnpm-workspace.yaml'), 'utf8').then(parse, () => null)
  const manifest = await safeJson(root, join(root, 'package.json'), limit)
  const patterns: string[] = workspace?.packages ?? manifest.workspaces?.packages ?? manifest.workspaces ?? []
  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || pattern.startsWith('!') || pattern.split('/').includes('..')) continue
    const parent = join(root, pattern.replace(/\/\*$/, ''))
    const dirs = pattern.endsWith('/*')
      ? (await fs.readdir(parent, { withFileTypes: true }).catch(() => []))
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(parent, entry.name))
      : [parent]
    for (const dir of dirs) {
      const found = await readPackage(root, dir)
      if (found?.name === name) return found
    }
  }
}

/** The test commands inside a script. Parts that are not tests are listed in rest. */
async function readScript(root: string, home: Package, script: string, depth = 0) {
  const commands: TestCommand[] = []
  const rest: string[] = []
  for (const part of script.split('&&').map((text) => text.trim())) {
    let words = part.split(/\s+/)
    let owner: Package | undefined = home
    // Quotes, variables and shell operators change what the words mean.
    if (/["'`$|;<>()\\]/.test(part)) words = []
    if (words[0] === 'pnpm' || words[0] === 'npm' || words[0] === 'yarn') {
      words = words.slice(1)
      if (words[0] === '--filter' || words[0] === '-F') {
        owner = await packageNamed(root, words[1] ?? '')
        words = words.slice(2)
      }
      if (words[0] === 'exec') words = words.slice(1)
      else {
        if (words[0] === 'run') words = words.slice(1)
        const next = owner?.scripts[words[0] ?? '']
        const inner = next && depth < 3 ? await readScript(root, owner!, next, depth + 1) : undefined
        if (inner?.commands.length) {
          commands.push(...inner.commands)
          rest.push(...inner.rest)
          continue
        }
        words = []
      }
    }
    const [program, ...args] = words
    const files = args.filter((word, i) => !word.startsWith('-') && args[i - 1] !== '--import' && word !== 'run')
    const inside = files.every((file) => !file.startsWith('/') && !file.split('/').includes('..'))
    const loader = program === 'tsx' || args.some((word, i) => word === 'tsx' && args[i - 1] === '--import')
    if (owner && inside && (program === 'jest' || program === 'vitest'))
      commands.push({ dir: owner.dir, program, loader: false, files: files.filter((file) => file.includes('/')) })
    else if (owner && inside && (program === 'node' || program === 'tsx') && args.includes('--test'))
      commands.push({ dir: owner.dir, program: 'node', loader, files })
    else rest.push(part)
  }
  return { commands, rest }
}

/** How the repository runs this Node test: the script that names it, or its package's other Node test scripts. */
export async function nodeTestCommand(root: string, path: string) {
  const packages = [await packageOf(root, path), await readPackage(root, root)].filter((one) => !!one)
  let sibling: TestCommand | undefined
  for (const home of packages.filter((one, i) => packages.findIndex((other) => other.dir === one.dir) === i))
    for (const script of Object.values(home.scripts)) {
      if (!script.includes('--test')) continue
      for (const command of (await readScript(root, home, script)).commands) {
        if (command.program !== 'node') continue
        const file = relative(command.dir, join(root, path))
        if (command.files.some((pattern) => matchesGlob(file, pattern))) return { ...command, named: true }
        if (home.dir !== root && (!sibling || command.loader)) sibling = command
      }
    }
  return sibling && { ...sibling, named: false }
}

/** A job whose packages are worked out while CI runs, so the file cannot name them. */
const computed = (job: Row) => JSON.stringify(job?.strategy?.matrix ?? '').includes('fromJSON(')

/** Whether a CI step runs this script, by name for the root or for one workspace package. */
function runs(line: string, job: Row, script: string, home: Package, root: string) {
  const words = line.trim().split(/\s+/)
  while (/^[A-Z_][A-Z0-9_]*=\S*$/.test(words[0] ?? '')) words.shift()
  const at = words.indexOf(script)
  if (at < 1) return false
  if (home.dir === root)
    return at === words.length - 1 && /^(?:pnpm|yarn|npm)(?: run| run-script)?$/.test(words.slice(0, at).join(' '))
  if (!['pnpm', 'npm', 'yarn', 'node', 'npx', 'turbo'].includes(words[0]!)) return false
  const everyPackage =
    words[at - 1] === 'run' && words.slice(0, at).some((word) => /(?:^|\/)turbo(?:\.\w+)?$/.test(word))
  const filtered = words.some((word) => /^(?:--filter|-F|-C|--dir|-w|--workspace)/.test(word))
  const direct = words[at - 1] === 'run' || (filtered && ['pnpm', 'npm', 'yarn'].includes(words[0]!))
  if (everyPackage && !filtered && !line.includes('${{')) return true
  if (!direct || !home.name) return false
  if (line.includes('${{ matrix.') && computed(job)) return true
  // A matrix names its packages elsewhere in the same job.
  return new RegExp('(?:^|[^\\w@/.-])' + RegExp.escape(home.name) + '(?![\\w/.-])').test(
    line.includes('${{') ? JSON.stringify(job) : line,
  )
}

/** The registered suite's test commands, narrowed to the chosen files when the script leaves the choice to its runner. */
export async function registeredSuite(
  root: string,
  steps: { line: string; job: Row }[],
  script: string,
  paths: string[],
) {
  const homes = [await readPackage(root, root)]
  for (const path of paths) homes.push(await packageOf(root, path))
  const owners = homes.filter(
    (home, i) => home && homes.findIndex((other) => other?.dir === home.dir) === i,
  ) as Package[]
  const matches = owners.map((one) => ({
    one,
    found: steps.filter(({ line, job }) => runs(line, job, script, one, root)),
  }))
  const match = matches.find(({ found }) => found.length)
  if (!match) return
  const home = match.one
  const unconfirmed =
    home.dir !== root && match.found.every(({ line, job }) => line.includes('${{ matrix.') && computed(job))
  const source = home.scripts[script]
  if (typeof source !== 'string') return { source: undefined, commands: [], rest: [], unconfirmed: undefined }
  const { commands, rest } = await readScript(root, home, source)
  const own = paths.filter((path) => join(root, path).startsWith(home.dir + '/'))
  if (!commands.length)
    // The script starts its tests from a program of its own. Run the chosen files the way the package's other scripts do.
    for (const path of own) {
      const command = await nodeTestCommand(root, path)
      if (command) commands.push({ ...command, files: [relative(command.dir, join(root, path))] })
    }
  return {
    source,
    rest,
    unconfirmed: unconfirmed ? home.name : undefined,
    commands: commands.map((command) =>
      command.files.length
        ? command
        : {
            ...command,
            files: own.map((path) => relative(command.dir, join(root, path))).filter((file) => !file.startsWith('..')),
          },
    ),
  }
}

const starter = /\b(?:exec|spawn)\w*\(\s*['"](?:docker|podman)['"]|from ['"](?:testcontainers|@testcontainers\/)/
/** Whether the test, or a helper up to three relative imports away, starts a container. */
export async function startsContainer(root: string, path: string) {
  const queue = [{ file: join(root, path), depth: 0 }]
  const seen = new Set([queue[0]!.file])
  for (const { file, depth } of queue) {
    const text = await fs.readFile(file, 'utf8').catch(() => '')
    if (starter.test(text)) return true
    if (depth === 3) continue
    for (const [, target] of text.matchAll(/(?:from|import|require\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const base = resolve(dirname(file), target!)
      if (!base.startsWith(root + '/')) continue
      for (const candidate of [
        base,
        ...['.ts', '.tsx', '.mjs', '.cjs', '.js'].map((end) => base + end),
        base.replace(/\.js$/, '.ts'),
      ]) {
        if (seen.has(candidate) || !(await fs.lstat(candidate).catch(() => null))?.isFile()) continue
        seen.add(candidate)
        queue.push({ file: candidate, depth: depth + 1 })
        break
      }
    }
  }
  return false
}
