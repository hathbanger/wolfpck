import type { DatabaseSync } from 'node:sqlite'
import { allowanceText } from '../../runtime/allowance-notice.ts'

export const signals = {
  checkpoints: 'Codex checkpoints',
  allowance: 'Conflicting budget instructions',
  logs: 'Full log denied',
  schema: 'Unavailable Pack table',
  workflow: 'Missing workflow file',
}
type Signal = keyof typeof signals
export function signalCounts() {
  return Object.keys(signals).map((key) => ({ key: key as Signal, affected: 0, repeated: 0, sources: 0 }))
}

// Count within a single Pack and window. A retry in another run of the
// same job is a repeat. No task IDs, inputs or text leave this function.
export function countSignals(db: DatabaseSync, from: number, to: number, totals: ReturnType<typeof signalCounts>) {
  const has = (table: string) => !!db.prepare("select 1 from sqlite_master where type='table' and name=?").get(table)
  const groups = new Map<Signal, Map<string, number>>()
  const add = (key: Signal, id: string) => {
    const seen = groups.get(key)!
    seen.set(id, (seen.get(id) ?? 0) + 1)
  }
  if (has('events')) {
    const watches = has('watch_care_jobs')
    if (watches) groups.set('checkpoints', new Map())
    groups.set('allowance', new Map())
    const notices = db.prepare(
      `select task, json_extract(body,'$.inputBudgetCheckpoint') as checkpoint, json_extract(body,'$.text') as message
       from events where author='system' and kind in ('status','error') and task is not null and at>=? and at<?
       and json_valid(body) and (json_extract(body,'$.budgetLimit') or json_extract(body,'$.toolBudgetLimit')
       ${watches ? "or (json_type(body,'$.inputBudgetCheckpoint')='object' and not exists(select 1 from watch_care_jobs where task=events.task))" : ''})`,
    )
    for (const { task, checkpoint, message } of notices.iterate(from, to)) {
      if (checkpoint && watches) add('checkpoints', String(task))
      else if (typeof message === 'string' && allowanceText(message) !== message) add('allowance', String(task))
    }
  }
  if (has('kit_activity') && has('toolkit_failures')) {
    groups.set('logs', new Map())
    groups.set('schema', new Map())
    const input = has('toolkit_failure_inputs')
      ? db.prepare('select input from toolkit_failure_inputs where invocation=?')
      : null
    if (input) groups.set('workflow', new Map())
    const failures = db.prepare(
      `select k.root,k.id,k.tool,f.detail from toolkit_failures f join kit_activity k on k.id=f.invocation
       where k.at>=? and k.at<? and k.tool in ('github.repository','pack.schema')`,
    )
    for (const { root, id, tool, detail } of failures.iterate(from, to)) {
      const reason = String(detail)
      if (tool === 'pack.schema') {
        if (reason.startsWith('This table is unavailable')) add('schema', String(root))
      } else if (reason.startsWith('Full job logs are not available in this kind of chat')) add('logs', String(root))
      else if (input && reason.startsWith('This path does not exist at the selected revision.')) {
        const raw = input.get(id)?.input
        if (typeof raw !== 'string') continue
        try {
          const path = JSON.parse(raw)?.path
          if (typeof path === 'string' && /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path))
            add('workflow', String(root))
        } catch {
          // A truncated input cannot identify a workflow.
        }
      }
    }
  }
  for (const total of totals) {
    const counts = groups.get(total.key)
    if (!counts) continue
    total.sources++
    total.affected += counts.size
    for (const hits of counts.values()) if (hits > 1) total.repeated++
  }
}
