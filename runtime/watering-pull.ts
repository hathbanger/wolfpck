import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { scrub } from './credential-redaction.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { editablePath } from './toolkit/github-repository.ts'
import { plainGit } from './process-hygiene.ts'

const run = promisify(execFile)
const totalLimit = 60_000
const fileLimit = 16_000
export type ReadGithub = (endpoint: string) => Promise<any>

const env = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C' })
const github: ReadGithub = async (endpoint) =>
  JSON.parse(
    (
      await run('gh', ['api', '--hostname', 'github.com', endpoint], {
        timeout: 8000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...env(), GH_PROMPT_DISABLED: '1' },
      })
    ).stdout,
  )

/** A patch with the new file's line numbers. Removed lines have none. */
export function numberedPatch(patch: string) {
  let line = 0
  return patch
    .split('\n')
    .map((text) => {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text)
      if (hunk) {
        line = Number(hunk[1])
        return text
      }
      if (text.startsWith('-') || text.startsWith('\\')) return `     | ${text}`
      return `${String(line++).padStart(5)}| ${text}`
    })
    .join('\n')
}

function askedPull(question: string, repository: string) {
  const links = [...question.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,8})/gi)]
  if (links.length) return Number(links.find(([, repo]) => repo.toLowerCase() === repository.toLowerCase())?.[2])
  return Number(/\b(?:pr|pull request)\s*#?([1-9]\d{0,8})\b/i.exec(question)?.[1])
}

/** The change in a pull request a room question names, when it belongs to the homebase's own repository. */
export async function wateringPull(p: Pack, question: string, read: ReadGithub = github) {
  const homebase = storedWorkspace(p).homebase
  if (!homebase) return
  try {
    const remote = (
      await run('git', [...plainGit, '-C', homebase, 'remote', 'get-url', 'origin'], { timeout: 5000, env: env() })
    ).stdout.trim()
    const repository = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote)?.[1]
    const number = repository && askedPull(question, repository)
    if (!number) return
    const endpoint = `repos/${repository}/pulls/${number}`
    try {
      const [pull, changed] = await Promise.all([read(endpoint), read(`${endpoint}/files?per_page=100`)])
      const latest = await read(endpoint)
      if (latest.head.sha !== pull.head.sha)
        return JSON.stringify({ number, problem: 'The pull request changed while it was being read. Ask again.' })
      const asked = question.toLowerCase()
      const rank = (path: string) =>
        (asked.includes(path.toLowerCase()) ? 0 : asked.includes(path.split('/').at(-1)!.toLowerCase()) ? 1 : 2) * 2 +
        (/(?:^|\/)tests?\/|\.test\.|\.md$|lock/.test(path) ? 1 : 0)
      const files: Record<string, unknown>[] = []
      let left = totalLimit
      for (const file of [...changed].sort((a, b) => rank(a.filename) - rank(b.filename))) {
        const about = { path: file.filename, status: file.status, added: file.additions, removed: file.deletions }
        let problem: string | undefined
        try {
          editablePath(file.filename)
          if (file.previous_filename) editablePath(file.previous_filename)
        } catch {
          problem = 'not available in a room'
        }
        if (!problem && !file.patch) problem = 'GitHub gave no text for this change'
        if (!problem && left < 500) problem = 'not included; ask for this file by name'
        if (problem) {
          files.push({ ...about, problem })
          continue
        }
        const patch = numberedPatch(file.patch)
        const shown = patch.slice(0, Math.min(fileLimit, left))
        left -= shown.length
        files.push({ ...about, patch: shown, ...(shown.length < patch.length && { cut: true }) })
      }
      return scrub(
        JSON.stringify({
          repository,
          number,
          title: String(pull.title).slice(0, 200),
          state: pull.merged ? 'merged' : pull.state,
          draft: !!pull.draft,
          commit: pull.head.sha,
          changedFiles: pull.changed_files,
          files,
        }),
      )
    } catch {
      return JSON.stringify({ number, problem: 'GitHub could not be read just now.' })
    }
  } catch {
    return
  }
}
