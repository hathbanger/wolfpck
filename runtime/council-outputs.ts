import { assertCouncilActive } from './council-settings.ts'
import { z } from 'zod'
import { repositoryIssueAction } from './repository-issue-actions.ts'
import { issueRemote } from './repository-issues.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { scrub } from './toolkit/contracts.ts'
import type { Pack } from './store.ts'

export const councilOutputSchema = `
  create table if not exists council_issue_outputs (
    session text primary key references council_sessions(id),
    repository text not null,
    number integer not null,
    mode text not null check(mode in ('draft','post')),
    state text not null default 'waiting',
    body text,
    comment text,
    error text
  );
`

export type CouncilIssueOutput = {repository:string; number:number; mode:'draft'|'post'}

export async function resolveCouncilIssue(p: Pack, raw: unknown, remote = issueRemote): Promise<CouncilIssueOutput> {
  const { issue,mode } = z.strictObject({issue:z.string().trim().min(1).max(300),mode:z.enum(['draft','post'])}).parse(raw)
  const repository = (await remote(p))?.repository
  if (!repository) throw Error('Connect a GitHub homebase before running the Council on an issue.')
  const item = githubItemLink(issue)
  const local = /^#([1-9]\d{0,8})$/.exec(issue)
  if (local) return {repository,number:Number(local[1]),mode}
  if (item?.kind!=='Issue' || item.repo!==repository.toLowerCase() || issue.toLowerCase()!==item.url)
    throw Error('Choose a GitHub issue in this Pack’s repository.')
  return {repository,number:item.number,mode}
}

export const councilIssueUrl = (out: {repository:string;number:number}) =>
  'https://github.com/'+out.repository.toLowerCase()+'/issues/'+out.number

export function councilIssueOutputEnabled(p: Pack) {
  if (p.rows("select 1 from kit_disabled where tool='github.issue_update'").length)
    throw Error('Enable GitHub issue updates in this Pack to post a Council comment.')
}

const plain = (value: unknown, limit: number) => typeof value==='string'
  ? scrub(value).replace(/[\x00-\x1f\x7f]+/g,' ').replace(/[@<>`]/g,char=>({'@':'＠','<':'‹','>':'›','`':"'"})[char]!).trim().slice(0,limit)
  : ''

function briefComment(name: string, raw: string | null) {
  if (!raw) return
  const brief = JSON.parse(raw)
  const headline = plain(brief.headline,360)
  if (!headline) return
  const blockers: {title?:string;unblock?:string}[] = Array.isArray(brief.blockers) ? brief.blockers.slice(0,3) : []
  return [
    '**'+plain(name,80)+' recommendation**',
    headline,
    ...blockers.flatMap(blocker=>{
      const title=plain(blocker.title,120), next=plain(blocker.unblock,220)
      return title ? ['- '+title+(next ? ' · '+next : '')] : []
    }),
  ].join('\n\n')
}

export function prepareCouncilOutputs(p: Pack) {
  for (const row of p.rows(`select o.session,o.mode,s.phase,c.name,b.body brief
    from council_issue_outputs o join council_sessions s on s.id=o.session join councils c on c.id=s.council
    left join council_reports r on r.id=(select id from council_reports where session=s.id order by version desc limit 1)
    left join council_briefs b on b.report=r.id
    where (o.state='waiting' and s.phase in ('assessed','stopped'))
      or (o.state='failed' and o.body is null and s.phase='assessed'
        and length(trim(json_extract(b.body,'$.headline')))>0)`)) {
    const body = row.phase==='assessed' ? briefComment(row.name,row.brief) : undefined
    p.run("update council_issue_outputs set state=?,body=?,error=? where session=? and (state='waiting' or state='failed' and body is null)",
      body ? (row.mode==='post' ? 'queued' : 'ready') : 'failed',body ?? null,
      body ? null : 'The Council did not file a verdict for this comment.',row.session)
  }
}

export function queueCouncilIssuePost(p: Pack, session: string) {
  const council = p.rows('select council from council_sessions where id=?',session)[0]
  if (council) assertCouncilActive(p,council.council)
  councilIssueOutputEnabled(p)
  if (!p.run(`update council_issue_outputs set state='queued',error=null
    where session=? and body is not null and state in ('ready','failed')`,session).changes)
    throw Error('There is no draft waiting to post or delivery to retry.')
  return true
}

export async function deliverCouncilIssue(p: Pack, deliver = repositoryIssueAction) {
  const next = p.rows(`select o.* from council_issue_outputs o
    where o.state in ('queued','posting') and (select paused from pack)=0 order by o.rowid limit 1`)[0]
  if (!next) return
  p.run("update council_issue_outputs set state='posting' where session=?",next.session)
  try {
    councilIssueOutputEnabled(p)
    // The existing Issues write path rechecks the homebase, verifies the issue and
    // uses the same durable comment receipt after a reboot or ambiguous response.
    const result = await deliver(p,{
      action:'comment',repository:next.repository,number:next.number,body:next.body,request:next.session,
    })
    if (!('comment' in result) || typeof result.comment!=='string' || !result.comment.startsWith(councilIssueUrl(next as CouncilIssueOutput)+'#issuecomment-'))
      throw Error('GitHub did not confirm the Council comment.')
    p.run("update council_issue_outputs set state='posted',comment=?,error=null where session=?",result.comment,next.session)
  } catch (error) {
    const reason = error instanceof Error ? scrub(error.message).slice(0,400) : 'GitHub delivery could not be verified.'
    p.run("update council_issue_outputs set state='failed',error=? where session=?",reason,next.session)
  }
}
