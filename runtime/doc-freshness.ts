import { execFile } from 'node:child_process'
import { dirname, join, normalize } from 'node:path'
import { promisify } from 'node:util'
import { plainGit } from './process-hygiene.ts'

const run = promisify(execFile)
const historyLimit = 4000
const cache = new Map<string, { head: string; files: Map<string, number[]> }>()

export const archived = (path: string) => /(^|\/)archive\//i.test(path)

async function git(home: string, args: string[], signal?: AbortSignal) {
  const { stdout } = await run('git', [...plainGit, '-C', home, ...args], { maxBuffer: 64 * 1024 * 1024, signal })
  return stdout
}

// Commit times per path, newest first, from one bounded walk of HEAD.
export async function fileHistory(home: string, signal?: AbortSignal) {
  const head = (await git(home, ['rev-parse', 'HEAD'], signal)).trim()
  const hit = cache.get(home)
  if (hit?.head === head) return hit.files
  const files = new Map<string, number[]>()
  let at = 0
  for (const line of (await git(home, ['log', '-n', String(historyLimit), '--format=%x00%ct', '--name-only', 'HEAD'], signal)).split('\n')) {
    if (line.startsWith('\0')) at = Number(line.slice(1)) * 1000
    else if (line) {
      const times = files.get(line) ?? []
      times.push(at)
      files.set(line, times)
    }
  }
  cache.set(home, { head, files })
  return files
}

export async function lastUpdated(home: string, paths: string[], signal?: AbortSignal) {
  try {
    const files = await fileHistory(home, signal)
    return new Map(paths.flatMap((path) => {
      const at = files.get(path)?.[0]
      return at ? [[path, new Date(at).toISOString().slice(0, 10)] as const] : []
    }))
  } catch {
    signal?.throwIfAborted()
    return new Map<string, string>()
  }
}

const sourceFile = /\.(ts|tsx|js|cjs|mjs|swift|rs|go|py|json|ya?ml|toml|sh|css|sql)$/i

// Code paths a document names: backticked repo paths and relative links to non-Markdown files.
export function referencedCode(doc: string, raw: string, exists: (path: string) => boolean) {
  const found = new Set<string>()
  const add = (path: string) => {
    const clean = normalize(path).replace(/^\.\//, '')
    if (!clean.startsWith('..') && sourceFile.test(clean) && exists(clean)) found.add(clean)
  }
  for (const m of raw.matchAll(/`([\w@.-]+(?:\/[\w@.-]+)+)`/g)) {
    add(m[1])
    add(join(dirname(doc), m[1]))
  }
  for (const m of raw.replace(/`[^`\n]*`/g, '').matchAll(/\]\(([^)\s#:]+)(?:#[^)]*)?\)/g))
    add(join(dirname(doc), m[1]))
  return [...found]
}

export type DocDrift = {
  doc: string
  updated: string
  changed: { path: string; commits: number }[]
  commits: number
}

// A document drifts when the code it describes keeps changing after its own last edit.
export function docDrift(
  docs: Map<string, string>,
  files: Map<string, number[]>,
  exists: (path: string) => boolean,
  { minCommits = 3, minAgeMs = 7 * 86400000, now = Date.now() } = {},
): DocDrift[] {
  const drift: DocDrift[] = []
  for (const [doc, raw] of docs) {
    if (archived(doc)) continue
    const edited = files.get(doc)?.[0]
    if (!edited || now - edited < minAgeMs) continue
    const changed = referencedCode(doc, raw, exists)
      .map((path) => ({ path, commits: (files.get(path) ?? []).filter((t) => t > edited).length }))
      .filter((c) => c.commits > 0)
      .sort((a, b) => b.commits - a.commits || a.path.localeCompare(b.path))
    const commits = changed.reduce((n, c) => n + c.commits, 0)
    if (commits >= minCommits)
      drift.push({ doc, updated: new Date(edited).toISOString().slice(0, 10), changed, commits })
  }
  return drift.sort((a, b) => b.commits - a.commits || a.doc.localeCompare(b.doc))
}

