import type { Pack } from './store.ts'
import type { TherapyTriage } from './therapy-schema.ts'

const sampleLimit = 1000
const previewLimit = 20
const record = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})
const string = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null)

// Host denial kinds do not distinguish grants from input contracts. Use a short
// allowlist of known host messages as hints only, never as authority to act.
type Signal = 'access_check' | 'tool_contract' | 'unknown'
function signal(tool: string | null, reason: unknown): Signal {
  const { kind, detail } = record(reason)
  if (typeof detail !== 'string') return 'unknown'
  if (
    kind === 'permission' &&
    (detail === 'Access is unavailable for this membership.' ||
      (tool?.startsWith('github.') && detail.startsWith('GitHub denied this read for ')))
  )
    return 'access_check'
  if (
    (kind === 'permission' || kind === 'context') &&
    ((tool === 'team.consult' && detail.startsWith('Quote an exact passage from the assignment')) ||
      (tool?.startsWith('github.') &&
        (detail.startsWith('Choose a regular project source, test, or documentation path.') ||
          detail === 'Use the exact pull request assigned to this watch.')))
  )
    return 'tool_contract'
  return 'unknown'
}

// Deliberately does not initialize therapy, scan activity, or run the watch.
// This is an on-demand projection over already recorded flags in this Pack.
export function readTherapyTriage(p: Pick<Pack, 'rows'>): TherapyTriage {
  const result: TherapyTriage = {
    analyzedFlags: 0,
    incidentGroups: 0,
    truncated: false,
    byLane: { access_check: 0, tool_contract: 0, human_review: 0 },
    preview: [],
  }
  if (!p.rows("select 1 from sqlite_master where type='table' and name='therapy_flags'").length) return result
  const rows = p.rows(
    `select f.id, f.member, f.evidence from therapy_flags f
    where f.trigger='repeated_denials' and f.dismissed is null and f.session is null
      and f.member in (select id from active_agents)
    order by f.created desc, f.id asc limit ?`,
    sampleLimit + 1,
  )
  result.truncated = rows.length > sampleLimit
  type Group = Omit<TherapyTriage['preview'][number], 'lane'> & { signals: Set<Signal> }
  const groups = new Map<string, Group>()
  for (const row of rows.slice(0, sampleLimit)) {
    result.analyzedFlags++
    const flag = String(row.id)
    const member = String(row.member)
    let evidence: Record<string, unknown> = {}
    try {
      evidence = record(JSON.parse(String(row.evidence)))
    } catch {
      /* Leave unrecognized evidence for human review. */
    }
    const tool = string(evidence.tool)
    const task = Array.isArray(evidence.tasks) && evidence.tasks.length === 1 ? string(evidence.tasks[0]) : null
    // Daily snapshots may overlap. Only group when the member, tool and one
    // recorded incident all agree; never sum their overlapping denial counts.
    const key = JSON.stringify(tool && task ? [member, tool, task] : [flag])
    const group: Group = groups.get(key) ?? { flag, member, tool, flagCount: 0, signals: new Set<Signal>() }
    groups.set(key, group)
    group.flagCount++
    const reasons = Array.isArray(evidence.reasons) ? evidence.reasons : []
    if (!reasons.length || !tool || !task) group.signals.add('unknown')
    for (const reason of reasons) group.signals.add(signal(tool, reason))
  }
  result.incidentGroups = groups.size
  for (const { signals, ...group } of groups.values()) {
    const lane =
      signals.size !== 1
        ? 'human_review'
        : signals.has('access_check')
          ? 'access_check'
          : signals.has('tool_contract')
            ? 'tool_contract'
            : 'human_review'
    result.byLane[lane]++
    if (result.preview.length < previewLimit) result.preview.push({ ...group, lane })
  }
  return result
}
