import { failure, KitError, scrub, type Row } from './contracts.ts'

/** A test this Mac cannot run, for a reason no edit can change. It never counts as a pass. */
export class LeftToCi extends KitError {
  readonly why: string
  constructor(why: string) {
    super('setup_required', why + ' Leave this to CI.')
    this.why = why
  }
}
export const needsDatabase = 'It needs a database, which cannot run here.'
export const changedLock =
  'This pull request changes the dependency lock, and packages nobody has reviewed are not installed here.'
export const leftToCi = (path: string, why: string) => `Not run here: ${path}. ${why} CI still has to prove it.`

/** Whether the output itself shows a local port that could not be opened. A denied socket file is not a port. */
export const portDenied = (output: string) => /\blisten EPERM: operation not permitted(?! \/)/.test(output)

/** How many of the chosen tests passed here, and how many only CI can run. */
export const tallyTests = (lines: string[]) => ({
  passed: lines.filter((line) => line.startsWith('Passed ')).length,
  left: lines.filter((line) => line.startsWith('Not run here: ')).length,
})

/** What the test itself reported, from Node's TAP output or an uncaught error. */
export function testFailure(output: string, root: string) {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '')
  const lines = text.split('\n')
  const found: string[] = []
  for (const [i, line] of lines.entries()) {
    const name = /^\s*not ok \d+ - (.+)$/.exec(line)?.[1]
    if (!name) continue
    const block = lines.slice(i + 1, i + 40)
    const end = block.findIndex((one) => /^\s*\.\.\.$/.test(one))
    const detail = block.slice(0, end < 0 ? 40 : end)
    // These only repeat that another test failed.
    if (detail.some((one) => /failureType: '(?:subtestsFailed|cancelledByParent)'/.test(one))) continue
    const at = detail.findIndex((one) => /^\s*error: /.test(one))
    if (at < 0) continue
    const first = detail[at]!.replace(/^\s*error: /, '')
    const error = /^[|>]-?$/.test(first.trim())
      ? detail
          .slice(at + 1, at + 7)
          .filter((one) => !/^\s*(?:code|stack|name|expected|actual|operator):/.test(one))
          .map((one) => one.trim())
          .join(' ')
      : first.replace(/^'|'$/g, '')
    if (error === 'test failed') continue
    found.push(name.trim() + ': ' + error)
  }
  const thrown = lines.find((line) => /^(?:# )?\s*(?:Uncaught )?[A-Z]\w*(?:Error|Exception)\b.*: /.test(line))
  const reason = found.length
    ? found.slice(0, 2).join(' | ') + (found.length > 2 ? ` | ${found.length - 2} more` : '')
    : thrown?.replace(/^# /, '')
  return reason && scrub(reason.replaceAll(root, '.').trim().slice(0, 500))
}

/** Why a package's suite failed, from the report that Jest or Vitest wrote. */
export function suiteFailure(report: Row | null, path: string, root: string) {
  const suite = report?.testResults?.find((one: Row) => one.status === 'failed')
  const cases: Row[] = suite?.assertionResults ?? []
  const reason = cases.find((one) => one.status === 'failed')?.failureMessages?.[0] || suite?.message
  if (typeof reason !== 'string' || !reason.trim()) return
  const detail = scrub(
    reason
      .replace(/\x1b\[[0-9;]*m/g, '')
      .replaceAll(root, '.')
      .trim()
      .slice(0, 700),
  )
  // A setup step that waits for its port reports only a timeout first. The denied port is further down.
  const port = portDenied([suite.message, ...cases.flatMap((one) => one.failureMessages ?? [])].join('\n'))
  return failure(
    port ? 'test-port-blocked' : 'test-failed',
    `${path}: ${detail}${port ? ' It opens a local port, which is blocked here.' : ''}`,
  )
}
