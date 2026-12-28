import { z } from 'zod'
import type { Pack } from './store.ts'
import { receivingRead } from './work-proof.ts'
import { homebaseUnavailable } from './toolkit/assignment-limits.ts'
import { catalog, isCoreTool } from './toolkit/contracts.ts'
import { missingPathReason } from './toolkit/github-repository.ts'

// A shared room reads these counts. Stored failure detail can quote paths, arguments
// and owner words, so it is only compared whole with this list, and the list's own
// string is what gets printed. A tool is named only if it is in the built-in catalog.
const quote = 'Quote an exact passage from the assignment this teammate can access.'

export const sharingDenial =
  'The current request cannot be shared with a teammate. Continue directly within its scope, or ask for a new shareable instruction if a handoff is essential.'

const restrictedPath = 'Choose a regular project source, test, or documentation path.'

export const refusalReasons = [
  'Access is unavailable for this membership.',
  'This workspace changed. Reindex the source and retry.',
  quote,
  quote + ' If the whole owner request applies, set useOwnerRequest=true and omit topic.',
  // Hand-offs
  'That handoff was already sent. Use its result, or quote the next step and attach the relevant reply.',
  'This turn cannot start another consultation.',
  'Use an offered chat reply ID for replyId. To hand off a GitHub issue, look it up with github.issues and use its URL as issueTarget.',
  'The compiled handoff exceeds the message limit. Use a shorter exact excerpt as topic and keep the selected reports attached.',
  'Choose the work to share and a separate reply for its context.',
  'Assign this request to one of the named teammates with mode=assign.',
  'Choose one of the teammates named in the owner request.',
  'One teammate has already received this request. Use the existing assignment.',
  'Use either topic or useOwnerRequest. The full owner request is available for ordinary personal-chat handoffs.',
  'The owner made this task read-only. Delegate investigation or verification only.',
  'No qualified candidate is currently offered and granted for this assignment. No work was queued.',
  'Teammate consultation is disabled for this Pack. The owner can enable team.consult in Toolkit settings.',
  'Your membership lacks the team.consult grant in this Pack. Continue directly if possible, or ask the owner to enable it for your membership.',
  sharingDenial,
  'No teammate was offered for this run. Use the current owner assignment or start a fresh turn if membership access changed.',
  ...Object.keys(catalog).map((tool) => `The selected teammate lacks the ${tool} grant in this Pack.`),
  // Reading GitHub
  'Choose a directory inside the Pack homebase.',
  'This assignment cannot access the selected project directory. Use an approved project source.',
  'Choose a text file.',
  'Could not read the selected path.',
  'File exceeds the 2 MB paged read limit.',
  'For later pages of a file over 256 KB, pass the revision returned with the first page. If the branch moved, start again at offset zero.',
  'The Pack repository changed. Retry the read.',
  'Read the current assigned PR before requesting its CI evidence.',
  // Pull requests and issues
  'Edit the existing reviewed source using exact before text.',
  'Supply the existing pull request URL in the Pack repository for inspect, check or update.',
  'The PR or target branch moved. Inspect both revisions before retrying.',
  'The target branch changed. Inspect the PR again for its current baseRevision.',
  'The draft or target moved. Inspect both revisions before retrying.',
  'git diff --check found a whitespace or conflict-marker problem. Correct the edits.',
  'This review returned across revisions. Supply reviewFix with the behavior contract and both CI cases, or explain why these findings are independent.',
  'Use a writable work handoff in the Pack’s homebase or a personal assignment.',
  'Return the evidence to the lead for publication, or use the assigned review workflow.',
  'This assignment may inspect only its exact GitHub issue.',
  'Inspect the assigned repository or comment on the exact build issue.',
  'Inspect the assigned pull request or check its reviewed head without edits.',
  'Inspect, check or update the assigned pull request at its repair head.',
  'Inspect, check or update the assigned pull request.',
  'Inspect, diff, comment or resolve a thread on the assigned pull request.',
  'Remove protected credential material from the tool input.',
  // Proof, watches and reads
  restrictedPath,
  'GitHub could not find this resource with the signed-in account. Check the repository, branch or workflow ID.',
  missingPathReason,
  'The base changed or its revision is missing. Inspect the base and reapply the edits.',
  'GitHub could not read the requested base branch. Verify its name and gh repository access.',
  'Updating an existing PR requires an open pull request on its own branch in the Pack repository.',
  'This handoff needs the original owner request and any current teammate reply must arrive first.',
  'Ask and wait for dependencies within a received assignment.',
  'This run includes private or unavailable evidence. Use an authorized shared task to publish the artifact.',
  receivingRead,
  'Use successful reads made after the attempted action, in this assignment.',
  'Use an actual attempted operation from this assignment.',
  'Use successful evidence receipts from this check. Copy each current read’s top-level result ID. A source access preflight can only support blocked.',
  'This run is not a watch check. Reports come from the scheduled check of a watch. In a normal turn, use action=list to see your watches, start to schedule one, or stop to end one.',
  'There is no visible assignment brief in this session. Use a named section offered in the current prompt, or request the missing directive.',
  'This table is unavailable. Call pack.schema without a table to list them.',
  'The mount was replaced. Review its approval in Toolkit → Sources.',
  'Ask for the command in your personal chat with this agent.',
  // Workspace and computer
  'A newer run owns this task. Use its current tool session.',
  'Workspace editing is disabled for this assignment. Unrestricted Terminal commands could write to the homebase. Use computer.run for a read-only workspace check, or have the owner restore the workspace.edit grant.',
  'Workspace write permission was revoked.',
  homebaseUnavailable,
  'Use source and revision-pinned files together in the temporary directory.',
]

const reasons = new Set(refusalReasons)
// These refusals name a repository or field, so only the fixed text beside each pattern is printed.
const shapes: [RegExp, string][] = [
  [/^GitHub denied this read for /, 'GitHub denied this read to the signed-in account.'],
]
const listedFields = (tool: string, field: string) => {
  if (!isCoreTool(tool)) return []
  const schema = z.toJSONSchema(catalog[tool].input, { unrepresentable: 'any' }).properties?.[field]
  const items = typeof schema === 'object' ? schema.items : undefined
  return items && typeof items === 'object' && !Array.isArray(items) ? Object.keys(items.properties ?? {}) : []
}
const fixedReason = (detail: string, tool: string) => {
  if (reasons.has(detail)) return detail
  if (detail.startsWith(homebaseUnavailable)) return homebaseUnavailable
  // The suggested paths name files, so only the fixed part is printed.
  if (detail.startsWith(missingPathReason + ' ')) return missingPathReason
  if (detail.startsWith(restrictedPath + ' ')) return restrictedPath
  // A shared room must not learn which kind of private wording stopped a handoff.
  if (detail.startsWith(sharingDenial + ' Blocked by: ')) return sharingDenial
  const input = detail.match(/^Correct [\w.]+ input \((\w*)(?:\[\d+\]\.(\w+))?/)
  if (!input) return shapes.find(([shape]) => shape.test(detail))?.[1] ?? 'other'
  // Print a field only when the built-in tool's own schema has it.
  const top = isCoreTool(tool) && Object.keys(catalog[tool].input.shape).find((name) => name === input[1])
  const inner = top && input[2] && listedFields(tool, top).find((name) => name === input[2])
  const field = inner ? `${top}.${inner}` : top
  return field ? `The tool input did not match its schema at ${field}.` : 'The tool input did not match its schema.'
}
const days = 7
// The turn ended before the call ran. Nothing was refused.
const ended = [
  'The owner sent new instructions, so this turn is over and nothing ran. Stop calling tools and end the turn; the next turn starts with the new message.',
  'This run was stopped, paused or cancelled, so nothing ran. Stop calling tools and end the turn.',
]

/** The most common tool refusals of agents' work, or of one agent's, as fixed names, fixed reasons and counts. */
export function toolRefusals(p: Pack, now = Date.now(), member?: string) {
  const detailed = p.rows("select 1 from sqlite_master where type='table' and name='toolkit_failures'").length
  const rows = p.rows(
    `select k.tool,k.root,k.at,${detailed ? 'f.kind,f.detail' : 'null kind,null detail'} from kit_activity k
      ${detailed ? 'left join toolkit_failures f on f.invocation=k.id' : ''}
      where k.actor='agent' and k.at>? and (? is null or k.member=?) and k.outcome in ('denied','failed','conflict','limited','stale','setup_required')`,
    now - days * 86_400_000,
    member ?? null,
    member ?? null,
  )
  const counts = new Map<
    string,
    { tool: string; reason: string; times: number; lastDay: number; roots: Set<unknown> }
  >()
  for (const row of rows) {
    if (ended.includes(String(row.detail))) continue
    const reason = fixedReason(String(row.detail), String(row.tool))
    // A timeout or an internal fault is a failure, not a rule someone could loosen.
    if (reason === 'other' && (row.kind === 'transient' || row.kind === 'runtime')) continue
    const tool = isCoreTool(String(row.tool)) ? String(row.tool) : 'other'
    const key = JSON.stringify([tool, reason])
    const count = counts.get(key) ?? { tool, reason, times: 0, lastDay: 0, roots: new Set() }
    count.times++
    if (row.at > now - 86_400_000) count.lastDay++
    count.roots.add(row.root)
    counts.set(key, count)
  }
  const items = [...counts.values()]
    .map(({ roots, ...count }) => ({ ...count, jobs: roots.size }))
    // Named reasons come first: "other" says nothing about what to loosen. Then what still happens today.
    .sort(
      (a, b) =>
        Number(a.reason === 'other') - Number(b.reason === 'other') ||
        b.lastDay - a.lastDay ||
        b.times - a.times ||
        b.jobs - a.jobs,
    )
    .slice(0, 10)
  return { days, note: 'A lastDay of 0 usually means the cause is already fixed.', items }
}
