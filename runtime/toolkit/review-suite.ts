import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { editablePath } from './github-repository.ts'
import { editableFileLimit, safeFile, safeJson } from './sources.ts'
import { KitError, type Row } from './contracts.ts'
import { registeredSuite } from './pr-test-command.ts'

export type BehaviorFix = {
  kind: 'behavior'
  source: string
  contractQuote?: string
  whenUncertain: string
  supportedTest: string
  restrictedTest: string
  ciManifest: string
  ciScript: string
}

function repositoryFile(path: string, reviewed?: ReadonlySet<string>) {
  if (/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(path)) return path
  return editablePath(path,reviewed)
}

// Tests introduced during a repair can verify the implementation, but cannot
// independently establish the requirement that motivated a series of fixes.
export async function verifyRepairContract(fix: BehaviorFix, pr: Row, read: (route:string)=>Promise<Row>, repeated: boolean) {
  if (fix.source === 'owner' || (!repeated && fix.source !== 'pr-description')) return
  const hint = 'Quote the relevant requirement in contractQuote. Use source=pr-description, a file on the PR target branch, or a recorded owner decision.'
  if (!fix.contractQuote?.trim()) throw new KitError('failed',hint)
  let text: string
  if (fix.source === 'pr-description') text = pr.body || ''
  else {
    if (!/^[a-f0-9]{40}$/.test(pr.base?.sha || '')) throw new KitError('stale','Re-read the PR target revision.')
    const path = repositoryFile(fix.source).split('/').map(encodeURIComponent).join('/')
    const file = await read('contents/'+path+'?ref='+pr.base.sha).catch(() => undefined)
    if (file?.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string' || file.size > 1024*1024)
      throw new KitError('failed','Could not verify this contract on the target branch. '+hint)
    text = Buffer.from(file.content,'base64').toString('utf8')
  }
  const normalize = (value:string) => value.replace(/\s+/g,' ').trim()
  if (!normalize(text).includes(normalize(fix.contractQuote))) throw new KitError('failed','The quoted requirement was absent from the cited source. '+hint)
}

// Read the checked-in registration as data. Never invoke a PR's package manager,
// shell script, or workflow in the host process.
export async function stagedReviewSuite(scratch: string, fix: BehaviorFix, reviewed?: ReadonlySet<string>, paths: string[] = []) {
  if (fix.supportedTest.trim() === fix.restrictedTest.trim())
    throw new KitError('failed','Identify two distinct test cases for supported and restricted behavior.')
  if (!['owner','pr-description'].includes(fix.source)) await safeFile(scratch,join(scratch,repositoryFile(fix.source,reviewed)),editableFileLimit)
  const manifest = repositoryFile(fix.ciManifest)
  const {body} = await safeFile(scratch,join(scratch,manifest),1024*1024)
  let steps: { run: unknown; job: Row }[] = []
  if (/^\.github\/workflows\/.+\.ya?ml$/.test(manifest)) {
    const jobs = parseYaml(body)?.jobs ?? {}
    steps = Object.values(jobs).flatMap(job => ((job as Row)?.steps ?? []).map((step:Row) => ({run:step?.run,job:job as Row})))
  } else if (manifest.endsWith('.json')) {
    const gates = JSON.parse(body)?.gates
    if (Array.isArray(gates)) steps = gates.flatMap((gate:Row) => [gate?.run ?? []].flat().map((run:unknown) => ({run,job:gate})))
  }
  const lines = steps.flatMap(({run,job}) => typeof run === 'string' ? run.split('\n').map(line => ({line,job})) : [])
  const suite = await registeredSuite(scratch,lines,fix.ciScript,paths)
  if (!suite)
    throw new KitError('failed','The staged CI workflow or gate manifest must contain a run step invoking '+fix.ciScript+'. Include any missing test registration in the same update. For a workspace package’s script, name one of its test files in tests.')
  if (!suite.source) throw new KitError('failed','No package script is named '+fix.ciScript+'.')
  if (!suite.commands.length)
    throw new KitError('setup_required','CI runs '+fix.ciScript+' as “'+suite.source.slice(0,160)+'”, which has no test command to run here.')
  if (suite.commands.some(command => !command.files.length))
    throw new KitError('failed',fix.ciScript+' lets its runner choose the files. Name the test file that holds both cases in tests.')
  return suite
}

export function passedCases(tap: string) {
  return new Set(tap.split(/\r?\n/).flatMap(line => {
    const match = /^\s*ok \d+ - (.+)$/.exec(line)
    return match && !/\s+#\s*(?:skip|todo)\b/i.test(match[1]) ? [match[1].trim()] : []
  }))
}

export function verifyReviewCases(passed: ReadonlySet<string>, fix: BehaviorFix) {
  for (const name of [fix.supportedTest,fix.restrictedTest]) {
    if (!passed.has(name)) throw new KitError('failed','The CI suite did not report a passing test named '+name+'. Verify test discovery and include the regression and registration together.')
  }
}
