import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { scrub } from './credential-redaction.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { editablePath } from './toolkit/github-repository.ts'
import { plainGit } from './process-hygiene.ts'

const run = promisify(execFile)
const branch = 'refs/remotes/origin/HEAD'
const named = /(?<![\w./-])(?:[\w@-]+\/)*[\w@.-]+\.(?:[cm]?[jt]sx?|py|rs|go|swift|sql|css|sh|md)(?![\w/])/g
const reach = 28
const fileLimit = 9000
const parts = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g) ?? []

const flat = (text: string) => text.replace(/\s+/g, ' ').toLowerCase()
const quotes = (text: string) =>
  [...text.matchAll(/"([^"\n]{6,200})"|“([^”\n]{6,200})”|`([^`\n]{3,200})`/g)].map((match) =>
    flat(match[1] ?? match[2] ?? match[3]).trim(),
  )
const symbols = (text: string) => new Set(text.match(/\b(?:[a-z][a-z0-9]*[A-Z]\w*|[a-z]+_\w+)\b/g) ?? [])
const numbered = (lines: string[], from: number) => lines.map((line, i) => `${from + i}| ${line}`).join('\n')

function excerpts(text: string, question: string) {
  const lines = text.split('\n')
  if (text.length <= fileLimit) return [{ from: 1, text: numbered(lines, 1) }]
  const quoted = quotes(question)
  const names = symbols(question.replace(named, ' '))
  const asked = new Set(parts(question.replace(named, ' ')))
  const found = lines.map((line) => new Set(parts(line).filter((word) => asked.has(word))))
  const seen = new Map<string, number>()
  for (const words of found) for (const word of words) seen.set(word, (seen.get(word) ?? 0) + 1)
  const worth = found.map((words, at) => {
    const line = flat(lines[at])
    return (
      [...words].reduce((sum, word) => sum + Math.log(1 + lines.length / seen.get(word)!), 0) +
      quoted.filter((phrase) => line.includes(phrase)).length * 1000 +
      [...symbols(lines[at])].filter((name) => names.has(name)).length * 8
    )
  })
  const windows = lines
    .map((_, at) => ({
      at,
      score: worth.slice(Math.max(0, at - 6), at + 7).reduce((sum, score) => sum + score, 0),
    }))
    .sort((a, b) => b.score - a.score || a.at - b.at)
  const chosen: { from: number; text: string }[] = []
  let left = fileLimit
  for (const { at, score } of windows) {
    if (!score || chosen.length === 3 || left < 400) break
    const start = Math.max(0, at - reach)
    if (chosen.some((other) => Math.abs(other.from - 1 - start) <= reach * 2)) continue
    const body = numbered(
      lines.slice(start, at + reach + 1).map((line) => line.slice(0, 260)),
      start + 1,
    ).slice(0, left)
    left -= body.length
    chosen.push({ from: start + 1, text: body })
  }
  return chosen.sort((a, b) => a.from - b.from)
}

const isTest = (path: string) => /(?:^|\/)(?:tests?|__tests__)\/|\.test\./.test(path)

/** Parts of the files a room question names, from the homebase's default branch. A lookup also searches for text given without a file. */
export async function wateringSource(p: Pack, question: string, lookup = false) {
  const homebase = storedWorkspace(p).homebase
  const names: string[] = [...new Set(question.match(named) ?? [])].slice(0, 6)
  const terms = lookup
    ? [
        ...new Set(
          question
            .split(';')
            .filter((item) => !item.match(named))
            .flatMap((item) => [
              ...[...item.matchAll(/["“`]([^"”`\n]{4,200})["”`]/g)].map((match) => match[1]),
              ...symbols(item),
            ]),
        ),
      ].slice(0, 6)
    : []
  if (!homebase || !(names.length || terms.length)) return
  const git = async (...args: string[]) =>
    (
      await run('git', [...plainGit, '-C', homebase, ...args], {
        timeout: 5000,
        maxBuffer: 16 * 1024 * 1024,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      })
    ).stdout
  try {
    const commit = (await git('rev-parse', '--short', branch)).trim()
    const tree = (await git('ls-tree', '-r', '--name-only', commit)).split('\n')
    const files = []
    const hits = new Map<string, number>()
    for (const term of terms) {
      const found = await git('grep', '-l', '-I', '-F', '-e', term, commit, '--').catch(() => '')
      const paths = found
        .split('\n')
        .filter(Boolean)
        .map((line) => line.slice(commit.length + 1))
        .filter((path) => {
          try {
            return editablePath(path)
          } catch {
            return false
          }
        })
      if (!paths.length) files.push({ name: term, problem: 'not found on this branch' })
      for (const path of paths) hits.set(path, (hits.get(path) ?? 0) + (isTest(path) ? 1 : 2) / Math.sqrt(paths.length))
    }
    names.push(
      ...[...hits]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([path]) => path)
        .filter((path) => !names.includes(path)),
    )
    for (const name of names) {
      const matches = tree.filter((path) => path === name || path.endsWith('/' + name))
      const path = matches.find((match) => match === name) ?? (matches.length === 1 ? matches[0] : undefined)
      if (!path) {
        files.push({ name, problem: matches.length ? `${matches.length} files have this name` : 'not on this branch' })
        continue
      }
      if (files.filter((file) => 'path' in file).length === 3) {
        files.push({ name, problem: 'not included; three files is the limit' })
        continue
      }
      try {
        editablePath(path)
      } catch {
        files.push({ name, problem: 'not available in a room' })
        continue
      }
      const text = await git('show', `${commit}:${path}`)
      files.push({ path, lines: text.split('\n').length, excerpts: excerpts(text, question) })
    }
    return scrub(JSON.stringify({ commit, files }))
  } catch {
    return
  }
}
