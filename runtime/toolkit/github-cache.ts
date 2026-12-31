import { splitGithubResponse } from '../apps/github-read.ts'
import { githubBody, spentGithubLimit } from './github-limit.ts'

/*
 * Answers of GitHub's REST API that this server already has. They sit below every permission and path check: those run for
 * each read, and redaction runs on what comes out. An entry belongs to one GitHub account and one repository.
 *
 * Two things save requests. GitHub answers "not modified" for free when a read names the version it has. And a folder or
 * file named by its Git object ID never changes, so a call that GitHub has already let read code there takes it from here.
 */

/** In bytes, counting two for each character and what an entry itself takes. */
const sizeLimit = 128 * 1024 * 1024

type Entry = { etag: string; body: string }

export class GithubCache {
  private readonly entries = new Map<string, Entry>()
  private readonly limit: number
  size = 0

  constructor(limit = sizeLimit) {
    this.limit = limit
  }

  get(key: string) {
    const entry = this.entries.get(key)
    if (!entry) return
    // The order of the map is the order of use.
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry
  }

  delete(key: string) {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.size -= weight(key, entry)
  }

  set(key: string, entry: Entry) {
    this.delete(key)
    if (weight(key, entry) > this.limit) return
    this.entries.set(key, entry)
    this.size += weight(key, entry)
    for (const oldest of this.entries.keys()) {
      if (this.size <= this.limit) return
      this.delete(oldest)
    }
  }
}

/** An entry takes about 200 bytes besides its text, which adds up when answers are small. */
const weight = (key: string, { etag, body }: Entry) => 200 + 2 * (key.length + etag.length + body.length)

const everyone = new GithubCache()

const repositoryPath = /^repos\/[^/]+\/[^/?]+/
const gitObject = /^repos\/[^/]+\/[^/]+\/git\/(?:trees|blobs)\/[0-9a-f]{40}$/

/**
 * What GitHub gives only to those who may read code: these need the "Contents" permission. Pull requests, a repository's
 * details, rules and branch protection need others, so they say nothing about code.
 */
const code = /^repos\/[^/]+\/[^/]+\/(?:git\/|contents\/|compare\/|branches\/[^/?]+(?:\?|$))/

/** A part of a string can keep all of it in memory, here everything gh printed. */
const copy = (text: string) => Buffer.from(text).toString()

const header = (headers: string, name: string) =>
  headers
    .split(/\r?\n/)
    .find((line) => line.toLowerCase().startsWith(name + ':'))
    ?.slice(name.length + 1)
    .trim()
const statusOf = (headers: string) => /^HTTP\/\S+ (\d{3})/.exec(headers)?.[1]

/**
 * Reads for one tool call or one look at a pull request. `request` runs `gh api --include` for the path with these extra
 * arguments and returns what it printed. Use it only for a plain GET.
 */
export function githubReads(env: NodeJS.ProcessEnv, cache = everyone) {
  // Whether GitHub let this call read code in a repository. Without that, even a file by its object ID is asked for again,
  // so lost access shows on the next read. One refusal settles it for the whole call, also for answers still on their way.
  const mayReadCode = new Map<string, boolean>()
  return async (path: string, request: (extra: string[]) => Promise<string>) => {
    const repository = repositoryPath.exec(path)?.[0].toLowerCase()
    if (!repository) return githubBody(await request([]), env)
    const allowed = () => {
      if (code.test(path) && !mayReadCode.has(repository)) mayReadCode.set(repository, true)
    }
    const key = JSON.stringify([env.GH_CONFIG_DIR ?? '', repository, path.slice(repository.length)])
    const held = cache.get(key)
    if (held && mayReadCode.get(repository) && gitObject.test(path)) return held.body
    let output: string
    try {
      output = await request(held ? ['-H', 'If-None-Match: ' + held.etag] : [])
    } catch (error) {
      // gh reports "not modified" as a failure.
      const answer = String((error as { stdout?: string } | undefined)?.stdout ?? '')
      const status = statusOf(splitGithubResponse(answer).headers)
      if (held && status === '304') {
        githubBody(answer, env)
        allowed()
        return held.body
      }
      // A copy of something this account can no longer read goes. A spent limit says nothing about access.
      if (['401', '403', '404', '410'].includes(status ?? '') && !spentGithubLimit(error)) {
        cache.delete(key)
        if (code.test(path)) mayReadCode.set(repository, false)
      }
      throw error
    }
    const { headers } = splitGithubResponse(output)
    const body = githubBody(output, env)
    if (statusOf(headers) === '200') {
      allowed()
      const etag = header(headers, 'etag')
      if (etag) cache.set(key, { etag: copy(etag), body: copy(body) })
      else cache.delete(key)
    }
    return body
  }
}
