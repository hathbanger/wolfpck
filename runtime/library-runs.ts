import { createHash, randomUUID } from 'node:crypto'
import { storedWorkspace } from './pack-config.ts'
import { libraryDocument } from './project-library.ts'
import { inputValues, readRunbook, withFrontMatter, type RunbookInput } from './runbooks.ts'
import { existsSync, statSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

export type StepResult = {
  label: string
  status: 'pending' | 'done' | 'blocked' | 'skipped'
  detail: string
}
function setup(p: Pack) {
  p.db
    .exec(`create table if not exists library_runs(request text primary key,home text not null,path text not null,revision text not null,
    task text unique not null references tasks(id),started integer not null,steps text not null);
    create index if not exists library_runs_document on library_runs(home,path,started desc)`)
}
// A consultation can resume the same assignment in a subsequent task.
const latestTask = `join tasks original on original.id=r.task join tasks t on t.id=(
  select follow.id from tasks follow where follow.root=original.root and follow.owner=original.owner
    and follow.thread=original.thread order by follow.rowid desc limit 1)`
export function lastRunStates(p: Pack, home: string) {
  setup(p)
  const states: Record<string, string> = Object.create(null)
  for (const row of p.rows(
    `select r.path,t.state from library_runs r ${latestTask}
    where r.home=? and r.rowid=(select max(last.rowid) from library_runs last where last.home=r.home and last.path=r.path)`,
    home,
  ))
    states[row.path] = String(row.state)
  return states
}
export function libraryRuns(p: Pack, path: string) {
  setup(p)
  return p
    .rows(
      `select r.started,r.steps,r.revision,r.task,t.thread,t.state,a.name agent,
    (select json_extract(e.body,'$.text') from events e where e.task=t.id and e.author=t.owner and e.kind='text' order by e.rowid desc limit 1) reply
    from library_runs r ${latestTask} join agents a on a.id=t.owner where r.home=? and r.path=?
    order by r.started desc,r.rowid desc limit 10`,
      storedWorkspace(p).homebase,
      path,
    )
    .map((r) => ({
      started: Number(r.started),
      task: String(r.task),
      thread: String(r.thread),
      state: String(r.state),
      agent: String(r.agent),
      revision: String(r.revision),
      steps: JSON.parse(r.steps) as StepResult[],
      reply: String(r.reply || ''),
    }))
}
export async function runbookPlan(p: Pack, path: string) {
  const home = storedWorkspace(p).homebase
  const { text } = await libraryDocument(p, path)
  if (home !== storedWorkspace(p).homebase)
    throw Error('The homebase changed. Reopen the runbook.')
  const manifest = join(home, 'package.json')
  const card = readRunbook(path, text, {
    files: new Map(existsSync(manifest) ? [['package.json', await fs.readFile(manifest, 'utf8')]] : []),
    exists: (target) => existsSync(join(home, target)),
    isFolder: (target) => {
      try {
        return statSync(join(home, target)).isDirectory()
      } catch {
        return false
      }
    },
  })
  const runbook = 'reason' in card ? undefined : card
  const steps = (runbook?.steps ?? []).map(scrub)
  const vocabulary = new Set(
    (path + ' ' + steps.join(' ')).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ||
      [],
  )
  const agents = p
    .rows(
      `select a.id,a.name,a.role,coalesce(x.ownership,'') ownership,coalesce(x.specialties,'') specialties from roster_agents a
    left join teammate_profiles x on x.member=a.id order by a.name,a.id`,
    )
    .map((a) => {
      const profile = new Set(
        String([a.name, a.role, a.ownership, a.specialties].join(' '))
          .toLowerCase()
          .match(/[\p{L}\p{N}]{3,}/gu) || [],
      )
      return {
        id: String(a.id),
        name: String(a.name),
        score: [...profile].filter((w) => vocabulary.has(w)).length,
      }
    })
    .sort((a, b) => b.score - a.score)
  return {
    path,
    home,
    steps,
    revision: createHash('sha256').update(text).digest('hex'),
    title: runbook?.title ?? path,
    summary: runbook?.summary ?? '',
    declared: !!runbook?.declared,
    inputs: runbook?.inputs ?? [],
    health: runbook?.health ?? { state: 'stale' as const, proofs: ['reason' in card ? card.reason + '.' : ''] },
    agents,
    runs: libraryRuns(p, path),
  }
}
export async function startRunbook(
  p: Pack,
  path: string,
  revision: string,
  member: string,
  request: string,
  given: unknown = {},
) {
  setup(p)
  const home = storedWorkspace(p).homebase
  function receipt() {
    const row = p.rows(
      'select r.*,t.owner from library_runs r join tasks t on t.id=r.task where request=?',
      request,
    )[0]
    if (
      row &&
      (row.home !== home ||
        row.path !== path ||
        row.revision !== revision ||
        row.owner !== member)
    )
      throw Error('This run request belongs to a different assignment.')
    return row?.task as string | undefined
  }
  const prior = receipt()
  if (prior) return prior
  const plan = await runbookPlan(p, path)
  if (!plan.steps.length || plan.home !== home || plan.revision !== revision)
    throw Error('The runbook changed. Reopen the checklist before starting.')
  if (plan.health.state === 'retired')
    throw Error('This runbook is retired. Restore it or choose another runbook.')
  const values = inputValues(plan.inputs, given)
  return p.tx(() => {
    const existing = receipt()
    if (existing) return existing
    const active = libraryRuns(p, path).find(
      (run) =>
        ![
          'completed',
          'cancelled',
          'blocked',
          'interrupted',
          'failed',
        ].includes(run.state),
    )
    if (active)
      throw Error(
        'A run is already in progress. Refresh the checklist to see its results.',
      )
    if (storedWorkspace(p).homebase !== home)
      throw Error('The homebase changed. Reopen the runbook.')
    const { id: thread } = p.one(
      `select h.id from app_threads h join active_agents a on a.id=h.owner where h.owner=? and h.peer is null and not exists(select 1 from groups g where g.id=h.id) limit 1`,
      member,
    )
    const root = randomUUID()
    const input = [
      'Run the following checklist in our current Pack homebase. Verify the source revision before starting. Read the cited file for prerequisites, conditional steps, and verification. If the file differs from the displayed revision, report the change and leave its steps pending. Work within the displayed procedure and the Pack’s existing tool access. Record each step with runbook.report using its number, outcome, and observed evidence. Explain any blocked or skipped step.',
      'Project document: ' + path,
      'Document SHA-256: ' + revision,
      ...plan.steps.map((s, i) => i + 1 + '. ' + s),
      ...(Object.keys(values).length
        ? ['', 'Inputs for this run (use these values wherever the runbook names them):', ...plan.inputs.filter((i) => i.name in values).map((i) => `- ${i.name} = ${scrub(String(values[i.name]))}${i.description ? ' (' + i.description + ')' : ''}`)]
        : []),
    ].join('\n')
    p.run('insert into roots(id,objective) values(?,?)', root, input)
    p.run('update threads set root=? where id=?', root, thread)
    const task = p.task(root, member, thread, input)
    p.event(thread, task, 'owner', 'text', { text: input, composed: true })
    p.run(
      'insert into library_runs values(?,?,?,?,?,?,?)',
      request,
      home,
      path,
      revision,
      task,
      Date.now(),
      JSON.stringify(
        plan.steps.map((label) => ({ label, status: 'pending', detail: '' })),
      ),
    )
    return task
  })
}
export function reportRunbookStep(
  p: Pack,
  task: string,
  step: number,
  status: StepResult['status'],
  detail: string,
) {
  const { steps } = p.one('select steps from library_runs where task=?', task)
  const items = JSON.parse(steps) as StepResult[]
  if (!items[step - 1]) throw Error('Choose a step from this checklist.')
  items[step - 1] = { ...items[step - 1], status, detail: scrub(detail) }
  p.run(
    'update library_runs set steps=? where task=?',
    JSON.stringify(items),
    task,
  )
  return { step, status, detail: items[step - 1].detail }
}

export async function saveRunbookSchema(p: Pack, path: string, revision: string, meta: { title?: string; summary?: string; status?: 'active' | 'retired'; owner?: string; inputs: RunbookInput[] }) {
  const home = storedWorkspace(p).homebase
  const { text } = await libraryDocument(p, path)
  if (createHash('sha256').update(text).digest('hex') !== revision)
    throw Error('The runbook changed on disk. Reopen it before saving the schema.')
  if (!/\.mdx?$/i.test(path)) throw Error('Runbook schemas live in Markdown files.')
  const file = await fs.realpath(join(home, path))
  if (!file.startsWith((await fs.realpath(home)) + '/')) throw Error('Choose a runbook inside the homebase.')
  const next = withFrontMatter(text, { ...meta, verified: new Date().toISOString().slice(0, 10) })
  const tmp = file + '.' + randomUUID() + '.tmp'
  await fs.writeFile(tmp, next)
  await fs.rename(tmp, file)
  return runbookPlan(p, path)
}
