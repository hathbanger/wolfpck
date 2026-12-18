// GraphQL uses POST for both queries and mutations. Only confirmed queries can
// overlap. Keep mutations in order and share backoff across all callers.
export class GithubReadError extends Error {}
export class GithubReadLimit extends Error {
  constructor(seconds: number) {
    super('GitHub rate limit. Retry after ' + seconds + ' seconds.')
  }
}

const concurrentQueries = 4
const requestLimit = 30
let activeQueries = 0, mutationActive = false, retryAt = 0
const pending: {query: boolean; start: () => void}[] = []

function startRequests() {
  while (pending.length && !mutationActive) {
    const request = pending[0]
    if (request.query ? activeQueries >= concurrentQueries : activeQueries > 0) return
    pending.shift()
    if (request.query) activeQueries++
    else mutationActive = true
    request.start()
  }
}

async function schedule<T>(signal: AbortSignal, query: boolean, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  if (pending.length + activeQueries + Number(mutationActive) >= requestLimit) throw new GithubReadLimit(60)
  return new Promise((resolve, reject) => {
    const request = {query, start: async () => {
      signal.removeEventListener('abort', cancel)
      try {
        resolve(await run())
      } catch (error) {
        reject(error)
      } finally {
        if (query) activeQueries--
        else mutationActive = false
        startRequests()
      }
    }}
    const cancel = () => {
      pending.splice(pending.indexOf(request), 1)
      reject(signal.reason)
      startRequests()
    }
    signal.addEventListener('abort', cancel, {once: true})
    pending.push(request)
    startRequests()
  })
}
export function temporaryGithubRead(message: string) {
  return /^(?:GitHub read timed out|GitHub connection interrupted|GitHub read returned HTTP (?:408|5\d\d))\.$/.test(message)
}
export async function githubRead(
  signal: AbortSignal,
  read: () => Promise<string>,
  query = false,
) {
  const attempt = () => schedule(signal, query, async () => {
    signal.throwIfAborted()
    if (Date.now() < retryAt)
      throw new GithubReadLimit(Math.ceil((retryAt - Date.now()) / 1000))
    let output: string, transportError = '',
      failed = false
    try {
      output = await read()
    } catch (e) {
      signal.throwIfAborted()
      const processError = e as { stdout?: string; stderr?: string; killed?: boolean }
      output = String(processError.stdout || '')
      // stderr can contain the command, query and private data. Only expose known categories.
      if (processError.killed) transportError = 'GitHub read timed out.'
      else if (/authentication|not logged|login|keyring/i.test(processError.stderr || ''))
        transportError = 'GitHub CLI authentication is unavailable.'
      else if (/connect|network|timeout|unexpected EOF|resolve host/i.test(processError.stderr || ''))
        transportError = 'GitHub connection interrupted.'
      failed = true
    }
    const boundary = /\r?\n\r?\n/.exec(output)
    if (!boundary) throw new GithubReadError(transportError || 'GitHub response headers unavailable.')
    const headers = output.slice(0, boundary.index),
      body = output.slice(boundary.index + boundary[0].length)
    const raw = (key: string) =>
      headers
        .split(/\r?\n/)
        .find((line) => line.toLowerCase().startsWith(key + ':'))
        ?.split(':')
        .slice(1)
        .join(':')
        .trim()
    const remaining = raw('x-ratelimit-remaining'),
      reset = Number(raw('x-ratelimit-reset')),
      after = raw('retry-after')
    if (remaining === '0' && reset > 0)
      retryAt = Math.max(retryAt, reset * 1000)
    if (after) {
      const until = /^\d+$/.test(after)
        ? Date.now() + Number(after) * 1000
        : Date.parse(after)
      if (Number.isFinite(until)) retryAt = Math.max(retryAt, until)
    }
    if (failed) {
      if (/HTTP\/\S+ (?:403|429)/i.test(headers) && /rate limit/i.test(body))
        retryAt = Math.max(retryAt, Date.now() + 60000)
      if (retryAt > Date.now())
        throw new GithubReadLimit(Math.ceil((retryAt - Date.now()) / 1000))
      const status = headers.match(/^HTTP\/\S+\s+(\d{3})/i)?.[1]
      if (status && !status.startsWith('2')) throw new GithubReadError('GitHub read returned HTTP ' + status + '.')
      throw new GithubReadError(transportError || 'GitHub returned an incomplete GraphQL response.')
    }
    return JSON.parse(body)
  })
  try {
    return await attempt()
  } catch (e) {
    // Rejoin the back of the queue for a single read-only retry. Mutations never opt in.
    if (query && e instanceof GithubReadError && temporaryGithubRead(e.message)) return attempt()
    throw e
  }
}
