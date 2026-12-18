import { z } from 'zod'
import type { Pack } from './store.ts'
import { issueRepositoryGuard } from './repository-issues.ts'
import { createIssue } from './toolkit/create-issue.ts'
import { updateIssue } from './toolkit/issue-update.ts'
import { githubRepositoryApi } from './toolkit/github-repository.ts'
import { scrub, type Principal } from './toolkit/contracts.ts'

const base = z.object({
  repository: z.string().min(1).max(140),
  request: z.uuid(),
})
const number = z.number().int().positive()
const title = z.string().trim().min(1).max(256)
const body = z.string().max(65000)
const updated = z.iso.datetime({ offset: true })
const actionInput = z.discriminatedUnion('action', [
  base.extend({ action: z.literal('create'), title, body: body.trim().min(1) }),
  base.extend({ action: z.literal('edit'), number, title, body, updated }),
  base.extend({
    action: z.literal('comment'),
    number,
    body: body.trim().min(1),
  }),
  base.extend({ action: z.enum(['close', 'reopen']), number, updated }),
  base.extend({
    action: z.literal('organize'),
    number,
    updated,
    field: z.enum(['labels', 'assignees', 'milestone']),
    value: z.string().trim().min(1).max(100),
    remove: z.boolean(),
  }),
])

export async function repositoryIssueAction(
  p: Pack,
  raw: unknown,
  connect = githubRepositoryApi,
) {
  const a = actionInput.parse(raw)
  const check = issueRepositoryGuard(p, a.repository)
  await check()
  const signal = AbortSignal.timeout(45000)
  const guard = () => signal.throwIfAborted()
  const owner: Principal = {
    actor: 'owner',
    privateAccess: false,
    member: 'owner',
    session: 'repository-issues',
    root: a.request,
    run: a.request,
    audience: [],
    guard,
  }
  const repo = a.repository.toLowerCase()
  const api = await connect(repo, signal)
  const checked: typeof api = async (endpoint, method, body) => {
    if (method && method !== 'GET') await check()
    return api(endpoint, method, body)
  }
  const checkedConnect = async () => checked
  if (a.action === 'create')
    return createIssue(
      p,
      owner,
      a,
      signal,
      new Set(),
      guard,
      checkedConnect,
      async () => {
        await check()
        return repo
      },
    )
  const url = 'https://github.com/' + repo + '/issues/' + a.number
  const path = 'issues/' + a.number
  const verify = (record: any) => {
    if (
      record?.number !== a.number ||
      record.pull_request ||
      record.html_url?.toLowerCase() !== url
    )
      throw Error(
        'GitHub did not confirm this issue. Refresh before trying again.',
      )
  }
  const current = await checked(path)
  verify(current)
  await check()
  if (a.action === 'comment')
    return updateIssue(
      p,
      owner,
      { action: 'comment', target: url, body: a.body },
      signal,
      new Set(),
      guard,
      checkedConnect,
    )
  if (Date.parse(current.updated_at) !== Date.parse(a.updated))
    throw Error(
      'This issue changed on GitHub. Refresh it before applying your edit.',
    )
  if (a.action === 'organize') {
    if (a.field === 'milestone') {
      const milestone = a.remove ? null : Number(a.value)
      if (
        !a.remove &&
        (!Number.isSafeInteger(milestone) || Number(milestone) < 1)
      )
        throw Error('Choose a repository milestone.')
      const result = await checked(path, 'PATCH', { milestone })
      verify(result)
      if ((result.milestone?.number ?? null) !== milestone)
        throw Error('GitHub did not confirm the milestone. Refresh the issue.')
    } else {
      const key = a.field === 'labels' ? 'name' : 'login'
      // Labels must exist before selection. GitHub can otherwise create new labels on issue edit.
      if (a.field === 'labels' && !a.remove) {
        const label = await checked('labels/' + encodeURIComponent(a.value))
        if (label.name !== a.value)
          throw Error('Choose an existing repository label.')
      }
      const endpoint = path + '/' + a.field
      const includes = (record: Record<string, any>) =>
        record[a.field].some(
          (entry: Record<string, string>) => entry[key] === a.value,
        )
      if (includes(current) === a.remove) {
        if (a.field === 'labels' && a.remove)
          await checked(endpoint + '/' + encodeURIComponent(a.value), 'DELETE')
        else
          await checked(endpoint, a.remove ? 'DELETE' : 'POST', {
            [a.field]: [a.value],
          })
      }
      const confirmed = await checked(path)
      verify(confirmed)
      if (includes(confirmed) === a.remove)
        throw Error(
          'GitHub did not confirm that change. Check your repository access and refresh the issue.',
        )
    }
    return { number: a.number, url, status: 'updated' }
  }
  if (
    a.action === 'edit' &&
    (scrub(a.title) !== a.title || scrub(a.body) !== a.body)
  )
    throw Error('Remove credential material before saving this issue.')
  const patch =
    a.action === 'edit'
      ? {
          title: a.title,
          body:
            a.body +
            (String(current.body ?? '').match(
              /\n\n<!-- wolfpack:[a-f0-9-]+ -->\s*$/,
            )?.[0] ?? ''),
        }
      : {
          state: a.action === 'close' ? 'closed' : 'open',
          state_reason: a.action === 'close' ? 'completed' : 'reopened',
        }
  const record = await checked(path, 'PATCH', patch)
  verify(record)
  if (
    Object.entries(patch).some(
      ([key, value]) => key !== 'state_reason' && (record[key] ?? '') !== value,
    )
  )
    throw Error(
      'GitHub did not confirm the change. Refresh this issue to see its current state.',
    )
  return { number: a.number, url, status: record.state }
}
