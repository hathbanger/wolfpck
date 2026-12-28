import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { editablePath } from './github-repository.ts'
import { editableFileLimit, safeFile, safeJson } from './sources.ts'
import { KitError, type Row } from './contracts.ts'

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
export async function stagedReviewSuite(scratch: string, fix: BehaviorFix, reviewed?: ReadonlySet<string>) {
  if (fix.supportedTest.trim() === fix.restrictedTest.trim())
    throw new KitError('failed','Identify two distinct test cases for supported and restricted behavior.')
  if (!['owner','pr-description'].includes(fix.source)) await safeFile(scratch,join(scratch,repositoryFile(fix.source,reviewed)),editableFileLimit)
  const manifest = repositoryFile(fix.ciManifest)
  const {body} = await safeFile(scratch,join(scratch,manifest),1024*1024)
  let runs: unknown[] = []
  if (/^\.github\/workflows\/.+\.ya?ml$/.test(manifest)) {
    const jobs = parseYaml(body)?.jobs ?? {}
    runs = Object.values(jobs).flatMap(job => ((job as Row)?.steps ?? []).map((step:Row) => step?.run))
  } else if (manifest.endsWith('.json')) {
    const gates = JSON.parse(body)?.gates
    if (Array.isArray(gates)) runs = gates.flatMap((gate:Row) => gate?.run ?? [])
  }
  const calls = ['pnpm ','pnpm run ','npm run ','npm run-script ','yarn ','yarn run '].map(prefix => prefix+fix.ciScript)
  if (!runs.some(run => typeof run === 'string' && run.split('\n').some(line => calls.includes(line.trim()))))
    throw new KitError('failed','The staged CI workflow or gate manifest must contain a run step invoking '+fix.ciScript+'. Include any missing test registration in the same update.')
  const pkg = await safeJson(scratch,join(scratch,'package.json'),1024*1024)
  const script = pkg.scripts?.[fix.ciScript]
  if (typeof script !== 'string' || !/^node\s+--test(?:\s+[a-zA-Z0-9_.*?/@-]+)*$/.test(script.trim()))
    throw new KitError('setup_required','The isolated CI suite runner currently supports a root package script using node --test with paths or globs. Record the specific runner dependency.')
  const patterns = script.trim().split(/\s+/).slice(2)
  for (const pattern of patterns) {
    if (pattern.startsWith('-') || pattern.startsWith('/') || pattern.split('/').includes('..'))
      throw new KitError('failed','The CI test script must select files inside the staged checkout.')
  }
  return patterns
}

export function verifyReviewCases(tap: string, fix: BehaviorFix) {
  const passed = new Set(tap.split(/\r?\n/).flatMap(line => {
    const match = /^\s*ok \d+ - (.+)$/.exec(line)
    return match && !/\s+#\s*(?:skip|todo)\b/i.test(match[1]) ? [match[1].trim()] : []
  }))
  for (const name of [fix.supportedTest,fix.restrictedTest]) {
    if (!passed.has(name)) throw new KitError('failed','The CI suite did not report a passing test named '+name+'. Verify test discovery and include the regression and registration together.')
  }
}
