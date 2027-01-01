// GraphQL uses POST for both queries and mutations. Only confirmed queries can
// overlap. Keep mutations in order and share backoff across all callers.
export class GithubReadError extends Error {}
export class GithubReadLimit extends Error {
  /** When GitHub said it takes requests again. Not set when this server's own queue was full. */
  readonly until?: number
  constructor(seconds: number, until?: number) {
    super('GitHub rate limit. Retry after ' + seconds + ' seconds.')
    this.until = until
  }
}

// Until when GitHub refuses an account's requests. The account of this computer has no name here.
const refusedUntil = new Map<string, number>()
export function noteGithubLimit(until: number, account = '') {
  refusedUntil.set(account, Math.max(refusedUntil.get(account) ?? 0, until))
}
/** The time GitHub gave for taking requests again, while that is still to come. */
export function githubLimitedUntil(now = Date.now(), account = '') {
  const until = refusedUntil.get(account) ?? 0
  return until > now ? until : undefined
}

/** Splits what gh prints with --include. Without headers, all of it is the body. */
export function splitGithubResponse(output: string) {
  const boundary = /^HTTP\/\S/.test(output) ? /\r?\n\r?\n/.exec(output) : null
  if (!boundary) return { headers: '', body: output }
  return { headers: output.slice(0, boundary.index), body: output.slice(boundary.index + boundary[0].length) }
}

/**
 * When GitHub takes requests again, as its headers say. Each budget (REST, GraphQL) names its own reset once it is spent.
 * The secondary limits, which slow down bursts, say how long to wait instead.
 */
export function limitInHeaders(headers: string) {
  const raw = (key: string) =>
    headers
      .split(/\r?\n/)
      .find((line) => line.toLowerCase().startsWith(key + ':'))
      ?.split(':')
      .slice(1)
      .join(':')
      .trim()
  const reset = Number(raw('x-ratelimit-reset')), after = raw('retry-after')
  const times = [raw('x-ratelimit-remaining') === '0' ? reset * 1000 : NaN,
    after ? /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after) : NaN].filter((time) => time > 0)
  return times.length ? Math.max(...times) : undefined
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
/**
 * What kind of problem a failed check ran into, the same for every pull request that runs into it. The message itself can
 * name a time to wait or a pull request.
 */
export function githubReadProblem(message: string) {
  if (temporaryGithubRead(message)) return 'temporary'
  if (/^GitHub rate limit\./.test(message)) return 'limit'
  const status = /returned HTTP (\d{3})/.exec(message)?.[1]
  return status ? 'http ' + status : message.replace(/https?:\/\/\S+|\S+\/\S+|[“"`][^”"`]*[”"`]|#?\d+/g, '…')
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
      throw new GithubReadLimit(Math.ceil((retryAt - Date.now()) / 1000), retryAt)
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
    retryAt = Math.max(retryAt, limitInHeaders(headers) ?? 0)
    if (failed) {
      if (/HTTP\/\S+ (?:403|429)/i.test(headers) && /rate limit/i.test(body))
        retryAt = Math.max(retryAt, Date.now() + 60000)
      if (retryAt > Date.now()) {
        noteGithubLimit(retryAt)
        throw new GithubReadLimit(Math.ceil((retryAt - Date.now()) / 1000), retryAt)
      }
      const status = headers.match(/^HTTP\/\S+\s+(\d{3})/i)?.[1]
      if (status && !status.startsWith('2')) throw new GithubReadError('GitHub read returned HTTP ' + status + '.')
      throw new GithubReadError(transportError || 'GitHub returned an incomplete GraphQL response.')
    }
    if (retryAt > Date.now()) noteGithubLimit(retryAt)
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
