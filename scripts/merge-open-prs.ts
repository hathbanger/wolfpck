import { execFileSync } from 'node:child_process'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

type PR = { number: number; title: string; isDraft: boolean; mergeable: string; headRefName: string }
type Ruleset = { id: number; name: string; enforcement: string; target: string }

const repo = process.env.WOLFPACK_REPO ?? execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'],
  { cwd: dirname(fileURLToPath(import.meta.url)), encoding: 'utf8' }).trim()
const flags = new Set(process.argv.slice(2))
const dryRun = flags.has('--dry-run')
const keepOff = flags.has('--keep-off')
const includeDrafts = flags.has('--include-drafts')

const gh = (...args: string[]) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const json = <T>(...args: string[]) => JSON.parse(gh(...args)) as T
const reason = (error: unknown) => String((error as { stderr?: string }).stderr || (error as Error).message).split('\n').find(Boolean) ?? 'unknown error'

const open = json<PR[]>('pr', 'list', '-R', repo, '--state', 'open', '--base', 'main', '--limit', '200',
  '--json', 'number,title,isDraft,mergeable,headRefName')
const release = (pr: PR) => pr.headRefName === 'changeset-release/main'
const queue = open.filter(pr => includeDrafts || !pr.isDraft)
  .sort((a, b) => Number(release(a)) - Number(release(b)) || a.number - b.number)
for (const pr of open.filter(pr => !queue.includes(pr))) console.log(`skip   #${pr.number} draft: ${pr.title}`)

const guards = json<Ruleset[]>('api', `repos/${repo}/rulesets`).filter(r => r.target === 'branch' && r.enforcement === 'active')
if (dryRun) {
  for (const r of guards) console.log(`would turn off ruleset ${r.id} "${r.name}"${keepOff ? '' : ' and turn it back on after'}`)
  for (const pr of queue) console.log(`would merge #${pr.number} (${pr.mergeable.toLowerCase()}): ${pr.title}`)
  process.exit(0)
}

const restore = () => {
  if (keepOff) return
  for (const r of guards) {
    try { gh('api', '-X', 'PUT', `repos/${repo}/rulesets/${r.id}`, '-f', 'enforcement=active'); console.log(`ruleset ${r.id} "${r.name}" back on`) }
    catch (error) { console.log(`ruleset ${r.id} "${r.name}" could not be turned back on: ${reason(error)}`); process.exitCode = 1 }
  }
}
process.once('SIGINT', () => { restore(); process.exit(130) })

let failed = 0
try {
  for (const r of guards) { gh('api', '-X', 'PUT', `repos/${repo}/rulesets/${r.id}`, '-f', 'enforcement=disabled'); console.log(`ruleset ${r.id} "${r.name}" off`) }
  for (const pr of queue) {
    try { gh('pr', 'merge', String(pr.number), '-R', repo, '--merge'); console.log(`merged #${pr.number}: ${pr.title}`) }
    catch (error) { failed++; console.log(`failed #${pr.number}: ${reason(error)}`) }
  }
} finally { restore() }
console.log(`${queue.length - failed} merged, ${failed} failed`)
if (failed) process.exitCode = 1
