import { shownState } from './answerable.ts'
import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { scrub } from './credential-redaction.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { toolRefusals } from './watering-refusals.ts'
import { plainGit } from './process-hygiene.ts'

const run = promisify(execFile)
const recent = 3 * 86_400_000
const clip = (text: string, max = 140) => text.replace(/\s+/g, ' ').trim().slice(0, max)
const history = '3000'
const common = new Set(
  `about after all also and andrew any are ask asked been before but can could did does doing done for from get give going gone
  good had has have her here him his how into its job jobs just know last like lately make more most need new next not now
  off one our out over pack plan plans please pull request requests recent recently say see she should some still than that
  the their them then there these they thing things this those tell time today was way week were what when where which who
  why will with work worked working would yesterday yet you your`.split(/\s+/),
)
const words = (text: string) =>
  new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length > 2 && !common.has(word)))
const iso = (time: number) => new Date(time).toISOString()

export async function mergedWork(homebase: string) {
  const git = async (...args: string[]) =>
    (
      await run('git', [...plainGit, '-C', homebase, ...args], {
        timeout: 5000,
        maxBuffer: 16 * 1024 * 1024,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      })
    ).stdout
  const [log, remote, fetched] = await Promise.all([
    git(
      'log',
      '-n',
      history,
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

type Merge = Awaited<ReturnType<typeof mergedWork>>['merges'][number]
function relatedMerges(merges: Merge[], question: string) {
  // A name or a repeated word is more likely to be the subject of a long question.
  const weight = (word: string) =>
    [...question.matchAll(new RegExp(`(?<![a-z0-9])${word}(?![a-z0-9])`, 'gi'))].reduce(
      (sum, match) => sum + (match[0] !== word && /[\w,] $/.test(question.slice(0, match.index)) ? 3 : 1),
      0,
    )
  const asked = [...words(question)].map((word) => ({ word, weight: weight(word) }))
  const numbers = new Set([...question.matchAll(/(?:#|\/pull\/)(\d+)/g)].map((match) => Number(match[1])))
  const found = merges.map((merge) => {
    const title = words(merge.title)
    const hits = asked.filter(
      ({ word }) => title.has(word) || title.has(word + 's') || (word.endsWith('s') && title.has(word.slice(0, -1))),
    )
    return { merge, hits }
  })
  const seen = new Map<string, number>()
  for (const { hits } of found) for (const { word } of hits) seen.set(word, (seen.get(word) ?? 0) + 1)
  const scored = found.map(({ merge, hits }) => ({
    merge,
    named: !!merge.number && numbers.has(merge.number),
    score: hits.reduce((sum, { word, weight }) => sum + weight * Math.log(1 + merges.length / seen.get(word)!), 0),
  }))
  const best = scored.reduce((top, { score }) => Math.max(top, score), 0)
  return scored
    .filter(({ named, score }) => named || (score > 0 && score >= best / 2))
    .sort((a, b) => Number(b.named) - Number(a.named) || b.score - a.score)
    .slice(0, 20)
    .map(({ merge }) => merge)
    .sort((a, b) => b.at.localeCompare(a.at))
}

/**
 * What a Pack Alpha may tell a shared room about its Pack. Everyone in the room
 * can read the reply, so this never carries the text of an assignment or message:
 * only who is working, in what state, and on which pull request or issue.
 */
export async function wateringFacts(p: Pack, question = '', now = Date.now()) {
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
    `select * from (select a.name,${shownState()} state,r.objective,(select max(at) from events where task=t.id) active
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
  const merges = git?.merges.slice(0, 12) ?? []
  const related = relatedMerges(git?.merges.slice(12) ?? [], question)
  const facts = {
    asOf: iso(now),
    agents: p.rows('select name from active_agents order by name').map((row) => row.name as string),
    jobs: { note: 'About is empty when the subject is private to the owner.', items: jobs },
    toolRefusals: toolRefusals(p, now),
    recentlyMerged: git ? { repository: git.repository, checked: git.checked, items: merges } : 'unavailable',
    ...(related.length && {
      olderRelatedMerges: {
        note: 'Older merges whose titles share words with the question. Some may be unrelated. Titles show what shipped, not how well it went.',
        items: related,
      },
    }),
    watchedOpenPullRequests: {
      total: open.length,
      note: 'Only pull requests this Pack watches. Others may be open.',
      items: open.slice(0, 20),
    },
  }
  return scrub(JSON.stringify(facts))
}
