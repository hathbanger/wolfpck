import { existsSync } from 'node:fs'
import { KitError } from './contracts.ts'

type FixtureContract = { path: string; blob: string; cases: readonly string[] }
export type HostedContract = {
  repository: string
  base: string
  workflow: { path: string; id: number; blob: string }
  gate: { name: string; appId: number }
  protectedBlobs: Readonly<Record<string, string>>
  fullCiSource: RegExp
  suiteTest: RegExp
  fixtures: readonly FixtureContract[]
}

// Host-code review only: never load capabilities from Pack data, PR text,
// candidate files or caller input. A new row needs a reviewed full pull_request
// workflow, suite selection/install contract, and an exact direct-bind fixture.
const registryUrl = new URL('../../private/hosted-fixtures.ts', import.meta.url)
const registry = existsSync(registryUrl)
  ? (await import(registryUrl.href) as { registry: readonly HostedContract[] }).registry
  : []

export function registeredFixture(repo: string, base: string, tests: unknown) {
  if (!Array.isArray(tests) || tests.length !== 1) return
  const contract = registry.find(row => row.repository === repo.toLowerCase() && row.base === base)
  const fixture = contract?.fixtures.find(row => row.path === tests[0])
  return contract && fixture ? { contract, fixture } : undefined
}

type Capability = NonNullable<ReturnType<typeof registeredFixture>>

export function fixtureRequestAllowed(action: string, explicitDraft: unknown, existing: { draft?: unknown } | undefined) {
  return explicitDraft === true && (existing === undefined ? action === 'open' || action === 'check' :
    existing.draft === true && (action === 'check' || action === 'update'))
}

export function fixturePins({contract,fixture}: Capability) {
  return { ...contract.protectedBlobs, [contract.workflow.path]: contract.workflow.blob, [fixture.path]: fixture.blob }
}

// Parse git diff --raw --no-renames -z. Mode/type changes, workflow files,
// lockfiles, support fixtures and deletion of suite cases are not deferrable.
export function scopedFixtureTests(raw: string, {contract,fixture}: Capability, requireFullCi: boolean) {
  const fields = raw ? raw.split('\0') : ['']
  if (fields.pop() !== '' || fields.length % 2 !== 0) return
  const tests: string[] = []
  const pins = fixturePins({contract,fixture})
  let full = false
  for (let i=0; i<fields.length; i+=2) {
    const [meta,path] = [fields[i],fields[i+1]]
    const modes = meta.match(/^:(000000|100644) (000000|100644) [a-f0-9]{7,40} [a-f0-9]{7,40} ([AMD])$/)
    if (!modes || Object.hasOwn(pins,path) || path.split('/').some(part => part.startsWith('.'))) return
    if (contract.fullCiSource.test(path)) full = true
    else if (contract.suiteTest.test(path) && modes[3] !== 'D') tests.push(path)
    else return
  }
  return (!requireFullCi || full) && tests.length <= 4 ? tests : undefined
}

export function fixtureCases(error: unknown): string[] | undefined {
  const e = error as {code?:number; killed?:boolean; signal?:unknown; stdout?:string; stderr?:string} | null
  if (e?.code !== 1 || e.killed || e.signal || e.stderr?.trim() || typeof e.stdout !== 'string') return
  const text = e.stdout
  if (!text.startsWith('TAP version 13\n') || !/^# cancelled 0$/m.test(text) || !/^# skipped 0$/m.test(text) || !/^# todo 0$/m.test(text)) return
  const reports = [...text.matchAll(/^([ \t]*)(ok|not ok) ([1-9]\d*) - (.+)\n/gm)]
  const plan = text.match(/^1\.\.([1-9]\d*)$/m)
  const count = text.match(/^# fail ([1-9]\d*)$/m)
  if (!plan || !count || Number(plan[1]) !== reports.length ||
      Number(count[1]) !== reports.filter(r => r[2] === 'not ok').length) return
  const cases: string[] = []
  for (const [i, report] of reports.entries()) {
    if (report[1] || Number(report[3]) !== i+1) return // Subtest and wrapper failures are ambiguous.
    if (report[2] === 'ok') continue
    const start = report.index + report[0].length
    const detail = text.slice(start,reports[i+1]?.index ?? text.length).match(/^  ---\n((?:  [^\n]*\n)+?)  \.\.\.(?:\n|$)/)?.[1]
    if (!detail || !/^  failureType: 'testCodeFailure'$/m.test(detail) || !/^  code: 'EPERM'$/m.test(detail) ||
      !/^  error: 'listen EPERM: operation not permitted 127\.0\.0\.1(?::\d+)?'$/m.test(detail) ||
      !/^  stack: \|-\n    Server\.setupListenHandle \[as _listen2\] \(node:net:\d+:\d+\)$/m.test(detail)) return
    cases.push(report[4])
  }
  return cases
}

export class FixtureBindDenied extends KitError {
  readonly path: string
  readonly cases: string[]
  constructor(path: string, cases: string[]) {
    super('failed','Isolated test failed: '+path+'. A loopback fixture bind was denied; no local pass.')
    this.code = 'test-port-blocked'
    this.path = path
    this.cases = cases
  }
}

export function sameFixtureDenial(base: unknown, candidate: unknown, fixture: FixtureContract) {
  return [base,candidate].every(error => error instanceof FixtureBindDenied && error.path === fixture.path &&
    fixture.cases.length > 0 && error.cases.length === fixture.cases.length &&
    error.cases.every((name,i) => name === fixture.cases[i]))
}

export function hostedCheckRequired(rules: unknown, classic: unknown, gate: HostedContract['gate']) {
  const pinned = (name: unknown, app: unknown) => name === gate.name && app === gate.appId
  const checks = (classic as {checks?: {context?:string; app_id?:number}[]} | null)?.checks
  return (Array.isArray(checks) && checks.some(c => pinned(c?.context,c?.app_id))) ||
    (Array.isArray(rules) && rules.some(r => r?.type === 'required_status_checks' && Array.isArray(r.parameters?.required_status_checks) &&
      r.parameters.required_status_checks.some((c: {context?:string; integration_id?:number}) => pinned(c?.context,c?.integration_id))))
}
