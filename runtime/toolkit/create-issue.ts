import { checkReadOnlyAction } from './contracts.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import { KitError, scrub, type Principal, type Row } from './contracts.ts'
import { neverArrived, noteSend, settleEarlierSends, settleSend } from '../unknown-writes.ts'
import { githubItemLink } from './evidence-url.ts'
import { githubRepositoryApi, GithubWriteRejected, repository } from './github-repository.ts'

export function checkIssueCreateInput(c: Principal,input: Row) {
  checkReadOnlyAction(c,'github.create_issue',input)
  if (input.action !== 'create') {
    if (input.title || input.body) throw new KitError('failed','Set action to create to file this draft.')
    return
  }
  if (!input.title || !input.body) throw new KitError('failed','Supply the issue title and Markdown body.')
  if (scrub(input.title) !== input.title || scrub(input.body) !== input.body)
    throw new KitError('denied','Remove credential material from the issue before filing.')
}

export async function createIssue(
  p: Pack, c: Principal, input: Row, signal: AbortSignal, resources: Set<string>,
  guard: () => void, connect = githubRepositoryApi, resolveRepo = repository,
  invocation: string = randomUUID(),
) {
  checkIssueCreateInput(c,input)
  const repo = (await resolveRepo(p, c, input, signal, resources)).toLowerCase()
  const api = await connect(repo, signal)
  async function check() {
    if ((await resolveRepo(p, c, input, signal, resources)).toLowerCase() !== repo)
      throw new KitError('stale', 'The Pack repository changed. Check the destination before filing.')
    guard()
    signal.throwIfAborted()
  }
  const meta = await api('')
  await check()
  if (String(meta?.full_name).toLowerCase() !== repo || !meta.has_issues || meta.archived || meta.disabled)
    throw new KitError('setup_required', 'Choose a writable Pack repository with GitHub Issues enabled.')
  if (input.action !== 'create')
    return { repository: repo, status: 'tracker available', url: 'https://github.com/' + repo + '/issues' }

  const {title, body} = input
  // Look up the same proposal across turns and restarts. Ignore edits to the body
  // during an uncertain delivery so a rewritten retry cannot publish a second issue.
  const token = 'github.create_issue/' + createHash('sha256').update(repo + '\n' + title.toLowerCase()).digest('hex')
  const fingerprint = createHash('sha256').update(body).digest('hex')
  const prior = p.rows(`select member,session,root,result from kit_receipts where token=?
    and (fingerprint=? or json_extract(result,'$.number') is null or (member=? and session=? and root=?))
    order by rowid desc limit 1`, token, fingerprint, c.member,c.session,c.root)[0]
  let receipt = prior && JSON.parse(prior.result)
  const key = [prior?.member ?? c.member,prior?.session ?? c.session,prior?.root ?? c.root,token]
  if (receipt && !receipt.number && await neverArrived(p, receipt.marker, api)) {
    await check()
    p.run('delete from kit_receipts where member=? and session=? and root=? and token=?', ...key)
    receipt = undefined
  }
  const marker = receipt?.marker ?? '<!-- wolfpack:' + randomUUID() + ' -->'
  let record
  if (receipt?.number) {
    record = await api('issues/' + receipt.number)
  } else if (receipt) {
    for (let page = 1; page <= 5; page++) {
      const items = await api('issues?state=all&sort=created&direction=desc&per_page=100&page=' + page)
      await check()
      if (!Array.isArray(items)) break
      record = items.find(item => !item.pull_request && item.body?.endsWith(marker))
      if (record || items.length < 100) break
    }
    if (!record) throw new KitError('conflict', 'An earlier filing is unconfirmed. Inspect the repository before making another submission.')
  } else {
    const place = 'https://github.com/' + repo + '/issues'
    await settleEarlierSends(p, c.root, place, api, check)
    noteSend(p, invocation, c.root, 'github.create_issue', {place, list:'issues?state=all&', marker})
    p.run('insert into kit_receipts values(?,?,?,?,?,?,?)', ...key, fingerprint, 'github.create_issue', JSON.stringify({marker}))
    try {
      record = await api('issues', 'POST', {title, body: body + '\n\n' + marker})
    } catch (error) {
      if (error instanceof GithubWriteRejected) {
        p.run('delete from kit_receipts where member=? and session=? and root=? and token=?', ...key)
        settleSend(p, marker, false)
        throw error
      }
      throw new KitError('conflict', 'GitHub did not confirm the filing. Retry the same title to check for its receipt.')
    }
  }
  const link = githubItemLink(record?.html_url)
  if (!link || link.kind !== 'Issue' || link.repo !== repo || link.number !== record.number || record.pull_request ||
      link.url !== record.html_url.toLowerCase() || typeof record.title !== 'string' ||
      (receipt?.number ? record.number !== receipt.number : !record.body?.endsWith(marker)))
    throw new KitError('conflict', 'GitHub did not return a verified issue. Check the filing before retrying.')
  settleSend(p, marker, true)
  p.run('update kit_receipts set result=? where member=? and session=? and root=? and token=?',
    JSON.stringify({number:link.number,marker}), ...key)
  await check()
  return { repository: repo, status: receipt ? 'filing confirmed' : 'created', number: link.number, title: scrub(record.title), url: link.url }
}
