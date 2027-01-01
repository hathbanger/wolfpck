import { keepCardOpen, readTypedAnswer, wroteSince, type TypedAnswer } from '../authority/card-answer.ts'
import { waitsEnd, type ProposedAction } from '../authority/reader.ts'
import type { Pack } from '../store.ts'
import { answerStands, byLesson } from '../taught-lessons.ts'
import { checkApprovalOpen } from '../open-questions.ts'
import { KitError, scrub, type Principal, type Row } from './contracts.ts'
import { GithubWriteRejected, repository, repositoryProvider, type RepositoryProvider } from './github-repository.ts'

export const startAnswer = 'Start this run once'
const declineAnswer = 'Do not start it'
const refused = 'The owner did not approve this run. Do not start it another way.'
const approvalLifetime = 6 * 60 * 60_000
const oid = /^[a-f0-9]{40}$/
const workflowPath = /^\.github\/workflows\/[\w.-]+\.ya?ml$/

type Api = Awaited<ReturnType<RepositoryProvider['connect']>>
type Guard = () => void

export const runAction = (repo: string, run: Row): ProposedAction => ({
  kind: 'workflow_run',
  summary: `Start the workflow ${run.path} in ${repo} once, from ${run.branch}, with exactly these inputs${waitsEnd}`,
  facts: { repository: repo, workflow: run.path, branch: run.branch, commit: run.head, inputs: run.inputs },
})

export function workflowInputs(given: Record<string, string> = {}) {
  const entries = Object.entries(given).sort(([a], [b]) => a.localeCompare(b))
  for (const [name, value] of entries) {
    if (!/^[A-Za-z_][\w-]{0,79}$/.test(name))
      throw new KitError('failed', 'Use the input names from the workflow file.')
    if (/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(value))
      throw new KitError('failed', 'Input ' + name + ' must be one line of plain text.')
    if (scrub(name + ': ' + value) !== name + ': ' + value)
      throw new KitError('denied', 'Input ' + name + ' looks like a credential. Workflows read secrets from GitHub.')
  }
  return Object.fromEntries(entries)
}

async function readTarget(api: Api, workflow: string) {
  const found = await api('actions/workflows/' + encodeURIComponent(workflow))
  if (!Number.isSafeInteger(found?.id) || !workflowPath.test(found.path ?? ''))
    throw new KitError('failed', 'GitHub did not return that workflow. List them with github.repository.')
  if (found.state !== 'active') throw new KitError('failed', 'This workflow is turned off on GitHub.')
  const branch = String((await api('')).default_branch)
  const head = (await api('branches/' + encodeURIComponent(branch))).commit?.sha
  if (!oid.test(head ?? '')) throw new KitError('failed', 'GitHub did not return the default branch commit.')
  return {
    id: found.id as number,
    path: found.path as string,
    name: scrub(String(found.name)).slice(0, 100),
    branch,
    head: head as string,
  }
}

async function startedRun(api: Api, id: number, branch: string, head: string, since: number, signal: AbortSignal) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const reply = await api(
      `actions/workflows/${id}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=10`,
    ).catch(() => undefined)
    signal.throwIfAborted()
    const runs = (reply?.workflow_runs ?? []).filter(
      (run: Row) => run.head_sha === head && Date.parse(run.created_at) >= since - 5000,
    )
    if (runs.length) return runs.length === 1 ? Number(runs[0].id) : undefined
    await new Promise((done) => setTimeout(done, 1000))
  }
}

export async function runWorkflow(
  p: Pack,
  c: Principal,
  input: Row,
  signal: AbortSignal,
  guard: Guard,
  resources: Set<string>,
  provider: RepositoryProvider = repositoryProvider,
) {
  const repo = await repository(p, c, input, signal, resources, provider.resolveRemotes)
  const api = await provider.connect(repo, signal)
  if (input.approval) return startApproved(p, c, input, api, repo, signal, guard)
  if (!input.workflow) throw new KitError('failed', 'Name the workflow file, such as deploy.yml.')
  const inputs = workflowInputs(input.inputs)
  const target = await readTarget(api, input.workflow)
  const file = await api('contents/' + target.path + '?ref=' + target.head)
  if (!/\bworkflow_dispatch\b/.test(Buffer.from(String(file.content ?? ''), 'base64').toString('utf8')))
    throw new KitError('failed', target.path + ' cannot be started by hand. It has no workflow_dispatch trigger.')
  const given = Object.entries(inputs)
  const card = p.tx(() => {
    guard()
    const task = p.one(
      "select t.* from tasks t join segments s on s.task=t.id where s.id=? and t.state='running'",
      c.run,
    )
    checkApprovalOpen(p, task.id)
    const id = p.askOwner(
      task,
      `Start “${target.name}” on ${repo} now?`,
      [startAnswer, declineAnswer],
      'If you say yes, I start this one run, follow it and report the result.',
      [
        'Workflow: ' + target.path,
        'From: ' + target.branch + ' at ' + target.head,
        given.length
          ? 'Inputs:\n' + given.map(([name, value]) => '- ' + name + ': ' + value).join('\n')
          : 'Inputs: none',
        ...(input.reason ? ['The agent’s reason: ' + scrub(input.reason)] : []),
        'This can change live sites. Your yes covers this run only and lasts six hours.',
      ].join('\n\n'),
      ['Start it', 'Don’t start'],
      true,
    )
    p.run(
      `insert into workflow_run_approvals(card,root,repository,workflow,path,branch,head,inputs,state,created)
        values(?,?,?,?,?,?,?,?,'asked',?)`,
      id,
      task.root,
      repo,
      target.id,
      target.path,
      target.branch,
      target.head,
      JSON.stringify(inputs),
      Date.now(),
    )
    p.finish(task, 'waiting_for_input')
    return id
  })
  return {
    state: 'asked' as const,
    card,
    repository: repo,
    workflow: target.path,
    commit: target.head,
    run: null,
    url: null,
  }
}

async function startApproved(
  p: Pack,
  c: Principal,
  input: Row,
  api: Api,
  repo: string,
  signal: AbortSignal,
  guard: Guard,
) {
  const answered = () => {
    const row = p.rows(
      `select w.*,k.state card_state,k.version,k.answer,
        (select max(e.at) from events e where e.task=k.task and e.author='owner' and json_extract(e.body,'$.request')=k.id) answered
        from workflow_run_approvals w join cards k on k.id=w.card where w.card=? and w.root=?`,
      input.approval,
      c.root,
    )[0]
    if (!row || row.repository !== repo) throw new KitError('denied', 'This assignment has no such workflow approval.')
    if (row.state !== 'asked')
      throw new KitError(
        'conflict',
        row.run
          ? 'This approval was already used for run ' + row.run + '.'
          : 'This approval was already used. Check the workflow’s runs before asking again.',
      )
    if (
      row.card_state !== 'submitted' ||
      !row.answered ||
      !answerStands(p, row.card) ||
      JSON.parse(row.answer ?? '{}').answer === declineAnswer
    )
      throw new KitError('denied', refused)
    return row
  }
  const row = answered()
  if (input.workflow || input.inputs)
    throw new KitError('failed', 'Send only approval. The workflow and inputs are the ones the owner approved.')
  const target = await readTarget(api, String(row.workflow))
  if (target.path !== row.path || target.branch !== row.branch || target.head !== row.head)
    throw new KitError(
      'stale',
      target.branch + ' has moved to ' + target.head.slice(0, 12) + ' since the owner approved this run. Ask again.',
    )
  const read: TypedAnswer | undefined =
    JSON.parse(row.answer).answer === startAnswer && !(byLesson(p, row.card) && wroteSince(p, row.card))
      ? undefined
      : await readTypedAnswer(
          p,
          { root: c.root!, member: c.member! },
          row.card,
          runAction(repo, row),
          approvalLifetime,
          signal,
        )
  signal.throwIfAborted()
  const open = p.tx(() => {
    guard()
    if (answered().version !== row.version)
      throw new KitError('conflict', 'The owner’s answer changed. Call this again.')
    if (read?.state === 'held') throw new KitError('denied', refused)
    if (!read && Date.now() - row.answered > approvalLifetime)
      throw new KitError('stale', 'This approval is more than six hours old. Ask again if the run is still needed.')
    if (!read || (read.state === 'approved' && read.current())) {
      p.run("update workflow_run_approvals set state='starting' where card=? and state='asked'", row.card)
      return false
    }
    const task = p.one(
      "select t.* from tasks t join segments s on s.task=t.id where s.id=? and t.state='running'",
      c.run,
    )
    checkApprovalOpen(p, task.id)
    const why = read.state === 'open' ? read.why : 'You wrote again after your answer.'
    if (!keepCardOpen(p, task, row.card, why))
      throw new KitError('stale', 'That answer was not a clear yes, and its card belongs to earlier work. Ask again.')
    return true
  })
  if (open)
    return {
      state: 'asked' as const,
      card: String(row.card),
      repository: repo,
      workflow: String(row.path),
      commit: String(row.head),
      run: null,
      url: null,
    }
  const since = Date.now()
  let reply: Row | null
  try {
    reply = await api('actions/workflows/' + row.workflow + '/dispatches', 'POST', {
      ref: row.branch,
      inputs: JSON.parse(row.inputs),
      return_run_details: true,
    })
  } catch (error) {
    if (!(error instanceof GithubWriteRejected))
      throw new KitError(
        'unknown',
        'GitHub did not confirm the start. Check the workflow’s runs. Do not start it again without a new approval.',
      )
    p.run("update workflow_run_approvals set state='rejected' where card=?", row.card)
    throw new KitError(
      'failed',
      'GitHub refused to start this run. Check the workflow’s inputs and the account’s Actions access.',
    )
  }
  const reported = Number(reply?.workflow_run_id)
  p.run("update workflow_run_approvals set state='started' where card=?", row.card)
  const run =
    Number.isSafeInteger(reported) && reported > 0
      ? reported
      : ((await startedRun(api, row.workflow, row.branch, row.head, since, signal)) ?? null)
  if (run) p.run('update workflow_run_approvals set run=? where card=?', run, row.card)
  return {
    state: 'started' as const,
    card: String(row.card),
    repository: repo,
    workflow: String(row.path),
    commit: String(row.head),
    run,
    url: 'https://github.com/' + repo + '/actions' + (run ? '/runs/' + run : ''),
  }
}
