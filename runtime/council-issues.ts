import { assertCouncilActive } from './council-settings.ts'
import { randomUUID as uuid } from 'node:crypto'
import { cli } from './ceremony-services.ts'
import { isCouncil } from './council.ts'
import { issueQuery, issueRemote } from './repository-issues.ts'
import { digest, type Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

type Ref = { repository: string; number: number }

const linked = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/gi
const short = /(?:^|[\s(])([\w.-]+\/[\w.-]+)#(\d+)\b/g
const local = /(?:^|[\s(])#(\d+)\b/g

export async function issueRefs(p: Pack, text: string, remote = issueRemote) {
  const refs = new Map<string, Ref>()
  const add = (repository: string, number: string) => {
    const ref = { repository: repository.toLowerCase(), number: Number(number) }
    refs.set(ref.repository + '#' + ref.number, ref)
  }
  for (const m of text.matchAll(linked)) add(m[1], m[2])
  for (const m of text.matchAll(short)) add(m[1], m[2])
  const bare = [...text.matchAll(local)]
  if (bare.length) {
    const home = (await remote(p))?.repository
    if (home) for (const m of bare) add(home, m[1])
  }
  return [...refs.values()].slice(0, 5)
}

function issueDocument(ref: Ref, issue: Record<string, any>) {
  const comments: Record<string, any>[] = issue.comments?.nodes ?? []
  const labels: string[] = (issue.labels?.nodes ?? []).map((l: { name: string }) => l.name)
  return scrub(
    [
      `# ${ref.repository}#${ref.number}: ${issue.title}`,
      [
        `Source: https://github.com/${ref.repository}/issues/${ref.number}`,
        `State: ${String(issue.state).toLowerCase()}`,
        `Author: @${issue.author?.login ?? 'unknown'}`,
        `Updated: ${String(issue.updatedAt).slice(0, 10)}`,
        ...(labels.length ? ['Labels: ' + labels.join(', ')] : []),
      ].join('\n'),
      String(issue.body ?? '').trim() || '_The issue has no description._',
      ...(comments.length
        ? [
            `## Comments (${comments.length} of ${issue.comments.totalCount})`,
            ...comments.map(
              (c) =>
                `### @${c.author?.login ?? 'unknown'} on ${String(c.createdAt).slice(0, 10)}\n\n${String(c.body ?? '').trim()}`,
            ),
          ]
        : []),
    ].join('\n\n'),
  ).replace(/\r\n?/g, '\n')
}

export async function readCouncilIssue(ref: Ref, run?: typeof cli) {
  const data = await issueQuery(
    ref.repository,
    `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){
      title body state updatedAt author{login} labels(first:30){nodes{name}}
      comments(first:50){totalCount nodes{body createdAt author{login}}}}}}`,
    ['-F', 'n=' + ref.number],
    run,
  )
  if (!data.repository.issue) throw Error(ref.repository+'#'+ref.number+' is not an issue you can read.')
  return {
    name: (ref.repository+'#'+ref.number+' '+data.repository.issue.title).slice(0,150)+'.md',
    body: issueDocument(ref,data.repository.issue),
  }
}

export function saveCouncilIssue(p: Pack, thread: string, {name,body}: {name:string;body:string}) {
  assertCouncilActive(p,thread)
  p.run('delete from council_artifacts where council=? and (name=? or sha256=?)',thread,name,digest(body))
  p.run(`insert into council_artifacts(id,council,name,sha256,text,lines,pages,event,at)
    values(?,?,?,?,?,?,null,null,?)`,uuid(),thread,name,digest(body),body,body.split('\n').length,Date.now())
}

export async function attachCouncilIssues(
  p: Pack,
  thread: string,
  text: string,
  options: { required?: boolean; run?: typeof cli; remote?: typeof issueRemote } = {},
) {
  if (!isCouncil(p, thread)) return []
  const attached: string[] = []
  for (const ref of await issueRefs(p, text, options.remote)) {
    const label = ref.repository + '#' + ref.number
    try {
      const document = await readCouncilIssue(ref,options.run)
      p.tx(()=>saveCouncilIssue(p,thread,document))
      attached.push(document.name)
    } catch (e) {
      const reason = e instanceof Error ? e.message : 'GitHub did not return the issue.'
      if (options.required) throw Error('Could not attach ' + label + '. ' + reason)
      p.event(thread, null, 'system', 'outcome', { text: 'Could not attach ' + label + '. ' + reason })
    }
  }
  return attached
}
