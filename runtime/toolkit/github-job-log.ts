import { scrub, type Principal, type Row } from './contracts.ts'

// Keep discovery and the PR shortcut in sync with the repository handler.
// The handler still enforces the restriction on every call.
export function canReadFullJobLog(c: Principal) {
  return !!c.privateAccess && !c.externalConversation && !c.publicIssueOnly && !c.authenticatedIssue &&
    !c.slackOperator && !c.telegramGuestLevel && !c.connectorOperator && !c.connectorPublisher
}

const timestamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\s+(.*)$/
const playwrightCase = /^(?:[✘×●]\s+|\d+\)\s+)(?:\[[^\]\r\n]{1,60}\] › )?[^›\s]+\.[cm]?[jt]sx?:\d{1,7}:\d{1,7} › (.+)$/u
const tapCase = /^not ok \d{1,7} - (.+)$/
const network = /\b(?:net::ERR_[A-Z_]{1,48}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ERR_TUNNEL_CONNECTION_FAILED)\b/
const tunnel = /\b(?:tunnel(?:ed)?(?:\s+(?:to|at))?|(?:CONNECT|proxy)\s+(?:to|at))\s+([a-z0-9](?:[a-z0-9.-]{0,100}[a-z0-9])?\.[a-z]{2,20}:\d{1,5})\b(?![\w./@:?#=])/i
const sensitive = /\[redacted\]|\*\*\*|\b(?:authorization|token|password|secret|credential|cookie|private.?key|bearer|basic auth|api.?key)\b/i

function safeCase(line: string) {
  const title = (line.match(playwrightCase)?.[1] ?? line.match(tapCase)?.[1])?.split(' › ').at(-1)?.trim()
  if (!title || title.length > 180 || !/^[\p{L}\p{N} _.,:;()?!'’–-]+$/u.test(title) || /[A-Za-z0-9_-]{20,}/.test(title)) return
  return title
}

function errorEvidence(line: string) {
  if (/^(?:Error:|(?:page|browser|request)\.[a-zA-Z]+:)/.test(line)) {
    const code = line.match(network)?.[0]
    const endpoint = line.match(tunnel)?.[1]
    if (code || endpoint) return [code, endpoint && `tunnel ${endpoint}`].filter(Boolean).join(' · ')
  }
  return line.match(/^(?:Error:\s+)?(?:Test timeout of \d{1,7}ms exceeded|TimeoutError|AssertionError|TypeError|ReferenceError|SyntaxError|Process completed with exit code \d{1,3})\b/)?.[0]
}

export function failedStepExcerpts(raw: string, steps: Row[]) {
  const ranges = steps.flatMap(step => {
    const start = Date.parse(step.started_at), end = Date.parse(step.completed_at)
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? [{step, start, end}] : []
  })
  const failed = ranges.filter(({step}) => step.conclusion === 'failure' && Number.isSafeInteger(step.number)).slice(0, 4)
  const excerpts = failed.map(({step}) => ({step: step.number, evidence: [] as {kind: 'test' | 'error'; text: string}[]}))
  if (!failed.length) return []
  const log = scrub(raw.replace(/\x1b\][^\r\n]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, ''))
  let commandDepth = 0
  let tapFailure: number | undefined
  let tapDiagnostics = false
  for (const rawLine of log.split(/\r?\n/)) {
    const match = rawLine.match(timestamp)
    if (!match) continue
    const line = match[2].trim()
    if (/^##\[group\]/i.test(line) && (commandDepth || /^##\[group\](?:Run |Environment\b)/i.test(line))) {
      commandDepth++
      continue
    }
    if (commandDepth) {
      if (/^##\[endgroup\]/i.test(line)) commandDepth--
      continue
    }
    if (/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(line) || sensitive.test(line)) continue
    const at = Date.parse(match[1])
    const index = failed.findIndex(({start, end}) => at >= start && at < end + 1000)
    if (index < 0 || ranges.some(range => range !== failed[index] && at >= range.start && at < range.end + 1000)) continue
    const evidence = excerpts[index].evidence
    if (tapCase.test(line)) {
      tapFailure = index
      tapDiagnostics = false
    } else if (line === '...' || /^ok \d+\b/.test(line) || tapFailure !== index) {
      tapFailure = undefined
      tapDiagnostics = false
    } else if (line === '---') tapDiagnostics = true
    const tapError = tapDiagnostics && line.match(/^error:\s*['"]?(?:BLOCKED:|Error:)(.*)$/)
    const title = safeCase(line)
    const error = errorEvidence(tapError ? 'Error:' + tapError[1] : line.replace(/^##\[error\]\s*/i, ''))
    for (const [kind, text] of [['test', title], ['error', error]] as const) {
      if (text && evidence.filter(entry => entry.kind === kind).length < 3 && !evidence.some(entry => entry.text === text))
        evidence.push({kind, text})
    }
  }
  return excerpts.filter(entry => entry.evidence.length)
}

const control = /\x1b\][^\r\n]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g
const invisible = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g
const header = /(["']?\b(?:proxy-)?(?:authorization|(?:set-)?cookie)["']?\s*[:=]\s*)\S.*$/i
const namedSecret =
  /(["']?(?<![\w-])[\w-]*(?:token|passwd|passphrase|credentials?|private[_-]?key|session[_-]?id|signature)["']?\s*[:=]\s*)(["'][^"'\n]+["']|(?!\*\*\*|\[redacted\])[^,\s;]+)/gi
const urlLogin = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi
const jwt = /\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g
const pageLines = 200
const pageCharacters = 6000

export function jobLogPage(raw: string, { find, offset }: { find?: string; offset?: number }) {
  const lines = scrub(raw.replace(control, ''))
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '')
        .replace(invisible, '')
        .replace(header, '$1[redacted]')
        .replace(namedSecret, '$1[redacted]')
        .replace(urlLogin, '$1[redacted]@')
        .replace(jwt, '[redacted]')
        .slice(0, 500),
    )
  while (lines.length && !lines.at(-1)) lines.pop()
  const wanted = find?.toLowerCase()
  const numbered = lines.map((line, index) => ({ line, number: index + 1 }))
  const matches = wanted ? numbered.filter(({ line }) => line.toLowerCase().includes(wanted)) : numbered
  // Cleanup follows the failure, so a first page ends just after the last error and holds as much before it as fits.
  const error = lines.findLastIndex((line) => line.startsWith('##[error]'))
  const last = error < 0 ? matches.length : Math.min(matches.length, error + 5)
  let first = last
  for (let room = pageCharacters; first > Math.max(0, last - 60); first--) {
    room -= matches[first - 1]?.line.length + String(first).length + 3
    if (room < 0) break
  }
  const start = offset ?? (wanted ? 0 : first)
  const page: string[] = []
  let size = 0
  for (const { line, number } of matches.slice(start, start + pageLines)) {
    const entry = number + ': ' + line
    if (page.length && size + entry.length > pageCharacters) break
    page.push(entry)
    size += entry.length + 1
  }
  const end = start + page.length
  return { text: page.join('\n'), next: end < matches.length ? end : null, start, matched: matches.length, lines: lines.length }
}
