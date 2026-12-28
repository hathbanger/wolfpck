import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { environment, ghBin } from './github-repository.ts'
import { githubItemLink } from './evidence-url.ts'
import { KitError, type Row } from './contracts.ts'

const exec = promisify(execFile)
const fields = 'id isResolved viewerCanResolve pullRequest{url headRefOid} comments(first:1){nodes{url}}'
async function request(query: string, id: string | undefined, signal: AbortSignal) {
  try {
    const { stdout } = await exec(await ghBin(), ['api', '--hostname', 'github.com', 'graphql', '-f', 'query=' + query, ...(id ? ['-f', 'id=' + id] : [])],
      { cwd: '/', env: environment(), signal, timeout: 16000, maxBuffer: 100000 })
    const data = JSON.parse(stdout)
    if (!data.errors?.length && data.data) return data.data
  } catch { signal.throwIfAborted() }
  throw new KitError('failed', 'GitHub did not confirm the thread state. Read the thread again before retrying.')
}

export async function resolveReviewThread(a: Row, signal: AbortSignal, guard: () => Promise<void>, graphql = request) {
  const ref = githubItemLink(a.target)
  const comment = /#discussion_r[1-9]\d*$/.test(a.target)
  // A thread ID already names one thread. The read below still proves it belongs to this PR.
  if (ref?.kind !== 'PR' || !a.revision || !comment && (!a.threadId || a.target.toLowerCase() !== ref.url))
    throw new KitError('failed', 'Resolve a specific thread with its comment permalink and the head revision you reviewed. Read both from github.issues with evidence=true.')
  if (!a.threadId) {
    const [owner, name] = ref.repo.split('/')
    const { repository } = await graphql(`query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){pullRequest(number:${ref.number}){reviewThreads(first:100){nodes{id comments(first:1){nodes{url}}}}}}}`, undefined, signal)
    const nodes: Row[] = repository?.pullRequest?.reviewThreads?.nodes ?? []
    const found = nodes.find((node) => node.comments?.nodes?.[0]?.url?.toLowerCase() === a.target.toLowerCase())
    if (!found) throw new KitError('failed', 'No review thread starts with this comment. Use the permalink of the first comment in the thread, from github.issues with evidence=true.')
    a = { ...a, threadId: found.id }
  }
  const sameThread = (node?: Row) => node?.id === a.threadId && githubItemLink(node?.pullRequest?.url)?.url === ref.url &&
    (!comment || node?.comments?.nodes?.[0]?.url?.toLowerCase() === a.target.toLowerCase())
  const read = () => graphql('query($id:ID!){node(id:$id){... on PullRequestReviewThread{' + fields + '}}}', a.threadId, signal)
  await guard()
  const { node } = await read()
  await guard()
  if (!node || !sameThread(node)) throw new KitError('stale', 'The thread does not belong to this PR and comment.')
  if (node.pullRequest.headRefOid !== a.revision) throw new KitError('stale', 'The PR head changed. Review the current revision before resolving.')
  if (node.isResolved === true) return
  if (node.viewerCanResolve !== true) throw new KitError('denied', 'The signed-in GitHub account cannot resolve this thread.')
  // An interrupted response can follow a successful write. Verify with a read before any retry.
  try {
    await graphql('mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id}}}', a.threadId, signal)
  } catch { signal.throwIfAborted() }
  await guard()
  const { node: receipt } = await read()
  if (!sameThread(receipt) || receipt.isResolved !== true)
    throw new KitError('failed', 'GitHub did not confirm resolution. Recheck the thread.')
  if (receipt.pullRequest.headRefOid !== a.revision)
    throw new KitError('stale', 'The PR head changed during resolution. Review the current revision.')
}
