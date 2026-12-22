import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { scrub } from './credential-redaction.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'

const run = promisify(execFile)
const recent = 3 * 86_400_000
const clip = (text: string, max = 140) => text.replace(/\s+/g, ' ').trim().slice(0, max)
const iso = (time: number) => new Date(time).toISOString()

async function mergedWork(homebase: string) {
  const git = async (...args: string[]) =>
    (
      await run('git', ['-C', homebase, ...args], {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      })
    ).stdout
  const [log, remote, fetched] = await Promise.all([
    git(
      'log',
      '-n',
      '12',
      '--first-parent',
      '--no-show-signature',
      '--format=%h%x1f%ct%x1f%s%x1f%b%x1e',
      'refs/remotes/origin/HEAD',
    ),
    git('remote', 'get-url', 'origin'),
    git('rev-parse', '--path-format=absolute', '--git-path', 'FETCH_HEAD')
      .then((path) => stat(path.trim()))
      .then(
        (file) => file.mtimeMs,
        () => undefined,
      ),
  ])
  const repository = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote.trim())?.[1]
  const merges = log.split('\x1e').flatMap((entry) => {
    const [commit, at, subject, body = ''] = entry.trim().split('\x1f')
    if (!subject) return []
    const merge = /^Merge pull request #(\d+)/.exec(subject)
    const number = merge?.[1] ?? /\(#(\d+)\)$/.exec(subject)?.[1]
    return [
      {
        commit,
        at: iso(Number(at) * 1000),
        ...(number && { number: Number(number) }),
        title: clip(merge ? body.trim().split('\n')[0] || subject : subject.replace(/ \(#\d+\)$/, '')),
      },
    ]
  })
  return { repository, merges, ...(fetched && { checked: iso(fetched) }) }
}

/**
 * What a Pack Alpha may tell a shared room about its Pack. Everyone in the room
 * can read the reply, so this never carries the text of an assignment or message:
 * only who is working, in what state, and on which pull request or issue.
 */
export async function wateringFacts(p: Pack, now = Date.now()) {
  const homebase = storedWorkspace(p).homebase
  const git = homebase ? await mergedWork(homebase).catch(() => undefined) : undefined
  const watches = p.rows(`select repository,number,snapshot,checked from github_watches where status='watching'
    and json_extract(snapshot,'$.state')='OPEN' and json_extract(snapshot,'$.kind')='pull_request' order by checked desc`)
  const titles = new Map<string, string>()
  for (const row of p.rows("select repository,number,json_extract(snapshot,'$.title') title from github_watches"))
    if (row.title) titles.set(`${row.repository}#${row.number}`.toLowerCase(), clip(row.title))
  for (const merge of git?.merges ?? [])
    if (git?.repository && merge.number) titles.set(`${git.repository}#${merge.number}`.toLowerCase(), merge.title)

  const work = p.rows(
    `select * from (select a.name,t.state,r.objective,(select max(at) from events where task=t.id) active
      from tasks t join roots r on r.id=t.root join active_agents a on a.id=t.owner where t.parent is null
        and t.state in ('running','queued','waiting_for_input','waiting_for_event','waiting_for_teammate','blocked','interrupted'))
    where state in ('running','queued','waiting_for_input') or active>?
    order by state='running' desc,state='waiting_for_input' desc,active desc limit 30`,
    now - recent,
  )
  const jobs = work.map((row) => {
    const links = [...String(row.objective).matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)/g)].map(
      ([, repository, number]) => `${repository}#${number}`,
    )
    return {
      agent: row.name as string,
      state: String(row.state).replaceAll('_', ' '),
      ...(row.active && { lastActive: iso(row.active) }),
      about: [...new Set(links)]
        .slice(0, 4)
        .map((ref) => ({ ref, ...(titles.has(ref.toLowerCase()) && { title: titles.get(ref.toLowerCase()) }) })),
    }
  })
  const open = watches.map((row) => {
    const pr = JSON.parse(row.snapshot)
    return {
      ref: `${row.repository}#${row.number}`,
      title: clip(String(pr.title ?? '')),
      draft: pr.draft === true,
      checks: pr.ci || 'unknown',
      review: pr.review || 'none',
      conflicts: pr.mergeable === 'CONFLICTING',
      unresolvedThreads: pr.threads ?? 0,
    }
  })
  const ready = (pr: (typeof open)[number]) =>
    pr.draft ? 2 : pr.checks === 'SUCCESS' && !pr.conflicts && !pr.unresolvedThreads ? 0 : 1
  open.sort((a, b) => ready(a) - ready(b))
  const facts = {
    asOf: iso(now),
    agents: p.rows('select name from active_agents order by name').map((row) => row.name as string),
    jobs: { note: 'About is empty when the subject is private to the owner.', items: jobs },
    recentlyMerged: git ? { repository: git.repository, checked: git.checked, items: git.merges } : 'unavailable',
    watchedOpenPullRequests: {
      total: open.length,
      note: 'Only pull requests this Pack watches. Others may be open.',
      items: open.slice(0, 20),
    },
  }
  return scrub(JSON.stringify(facts))
}
