import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace, storedWorkspace } from '../runtime/pack-config.ts'
import {
  cachedIssueRemote,
  issueRemote,
  repositoryIssueDetail,
  repositoryIssueOptions,
  repositoryIssues,
} from '../runtime/repository-issues.ts'
import { repositoryIssueAction } from '../runtime/repository-issue-actions.ts'
import type { githubRepositoryApi } from '../runtime/toolkit/github-repository.ts'
import { useReleaseExtension } from './fixtures/release-extension.ts'

const repo = 'owner/Board'
const stamp = '2026-06-02T10:00:00Z'
function fixture(t: TestContext, remote = true) {
  const parent = realpathSync(
      mkdtempSync(join(tmpdir(), 'wolfpack-issue-test-')),
    ),
    home = join(parent, 'checkout'),
    packs = join(parent, 'profile', 'packs')
  mkdirSync(home)
  const p = new Pack(packs, randomUUID(), 'Issue test')
  t.after(() => {
    p.db.close()
    rmSync(parent, { recursive: true, force: true })
  })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', home, ...args], { stdio: 'pipe' })
  saveWorkspace(
    p,
    'Issue test',
    resolveWorkspace({ homebase: home }, packs).settings,
  )
  if (remote) {
    git('init', '-q')
    git('remote', 'add', 'origin', 'git@github.com:' + repo + '.git')
  }
  return { git, p }
}
test('Issues follows the selected checkout, prefers a usable GitHub remote and exposes only its identifier', async (t) => {
  const { p, git } = fixture(t, false)
  assert.equal(await issueRemote(p), null)
  git('init', '-q')
  assert.equal(await issueRemote(p), null)
  git('remote', 'add', 'origin', '../sibling-repo.git')
  assert.deepEqual(await issueRemote(p), { name: 'origin', repository: null })
  git(
    'remote',
    'add',
    'upstream',
    'https://user:example@github.com/' + repo + '.git',
  )
  assert.deepEqual(await issueRemote(p), { name: 'upstream', repository: repo })
  git('remote', 'set-url', 'origin', 'ssh://git@github.com/other/source.git')
  assert.deepEqual(await issueRemote(p), {
    name: 'origin',
    repository: 'other/source',
  })
  await assert.rejects(
    repositoryIssues(p, { repository: repo }),
    /remote changed/,
  )
})
test('issueRemote serves a fresh-enough cached remote and refreshes it in the background', async (t) => {
  const { p } = fixture(t)
  let clock = 0, calls = 0
  let release: (() => void) | undefined
  const load = async (q: Pack) => {
    calls++
    if (release === undefined) return issueRemote(q)
    await new Promise<void>((r) => (release = r))
    return { name: 'origin', repository: 'owner/Moved' }
  }
  const remotes = cachedIssueRemote({ fresh: 1000, stale: 10_000, now: () => clock, load })
  const [a, b] = await Promise.all([remotes.get(p), remotes.get(p)])
  assert.deepEqual(a, { name: 'origin', repository: repo })
  assert.deepEqual(b, a)
  assert.equal(calls, 1, 'concurrent cold calls share one load')
  clock = 500
  assert.deepEqual(await remotes.get(p), a)
  assert.equal(calls, 1, 'a fresh value is served without loading')

  clock = 5000
  release = () => {}
  const started = performance.now()
  assert.deepEqual(await remotes.get(p), a, 'a stale value is served at once')
  assert.ok(performance.now() - started < 50)
  assert.equal(calls, 2, 'and refreshed in the background')
  assert.deepEqual(await remotes.get(p), a, 'one background refresh at a time')
  assert.equal(calls, 2)
  release!()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(await remotes.get(p), { name: 'origin', repository: 'owner/Moved' })

  release = undefined
  clock = 20_000
  assert.deepEqual(await remotes.get(p), a, 'past the stale limit the caller waits for a fresh load')
  assert.equal(calls, 3)

  const home = storedWorkspace(p).homebase!
  const other = join(dirname(home), 'other')
  mkdirSync(other)
  saveWorkspace(p, 'Issue test', resolveWorkspace({ homebase: other }, join(dirname(home), 'profile', 'packs')).settings)
  assert.equal(await remotes.get(p), null, 'a different homebase never reuses the cached remote')
  assert.equal(calls, 4)
})

test('Issue draft recovery rechecks the exact homebase and remote around the issue read', async t => {
  const { p, git } = fixture(t)
  const cached = cachedIssueRemote()
  assert.deepEqual(await cached.get(p), { name: 'origin', repository: repo })
  const home = storedWorkspace(p).homebase!
  const request = { repository: repo, number: 42, workspace: { home, remote: 'origin' } }
  const unavailable = async () => ({ data: { repository: { issue: null } } })
  await assert.rejects(repositoryIssueDetail(p, request, unavailable), /issue is unavailable/)
  await assert.rejects(repositoryIssueDetail(p, { ...request, workspace: { ...request.workspace, home: dirname(home) } },
    async () => assert.fail('The issue read should not run in a different homebase')), /remote changed/)
  await assert.rejects(repositoryIssueDetail(p, request, async () => {
    git('remote', 'rename', 'origin', 'upstream')
    return unavailable()
  }), /remote changed/)
  assert.deepEqual(await cached.get(p), { name: 'origin', repository: repo })
  assert.deepEqual(await cached.get(p, true), { name: 'upstream', repository: repo })
  assert.deepEqual(await cached.get(p), { name: 'upstream', repository: repo })
})

const node = {
  number: 1,
  title: 'First',
  state: 'OPEN',
  createdAt: stamp,
  updatedAt: stamp,
  milestone: null,
  linkedPulls: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
  author: null,
  comments: { totalCount: 0 },
  labels: { nodes: [], totalCount: 0 },
  assignees: { nodes: [], totalCount: 0 },
}
const meta = { id: 'repo', nameWithOwner: repo, hasIssuesEnabled: true }
const results = {
  totalCount: 3500,
  nodes: [node],
  pageInfo: { hasNextPage: true, endCursor: 'page-two' },
}
test('Default pagination uses the complete repository issue connection and sorts by creation time', async (t) => {
  const { p, git } = fixture(t)
  const read = await repositoryIssues(
    p,
    { repository: repo },
    async (_, args) => {
      assert.match(args.join(' '), /states:OPEN/)
      assert.match(args.join(' '), /field:CREATED_AT,direction:ASC/)
      assert.ok(args.includes('size=25'))
      assert.ok(!args.includes('after=page-two'))
      return { data: { repository: { ...meta, issues: results } } }
    },
  )
  assert.equal(read.total, 3500)
  assert.equal(read.next, 'page-two')
  assert.equal(read.searchLimited, false)
  await repositoryIssues(
    p,
    {
      repository: repo,
      cursor: read.next,
      size: 100,
      sort: 'comments',
      state: 'closed',
      label: 'review',
      assignee: 'scout',
    },
    async (_, args) => {
      assert.ok(args.includes('size=100'))
      assert.ok(args.includes('after=page-two'))
      assert.ok(args.includes('label=review'))
      assert.ok(args.includes('assignee=scout'))
      assert.match(args.join(' '), /states:CLOSED/)
      assert.match(args.join(' '), /field:COMMENTS,direction:DESC/)
      return {
        data: {
          repository: {
            ...meta,
            issues: {
              ...results,
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      }
    },
  )
  await assert.rejects(
    repositoryIssues(p, { repository: repo }, async () => {
      git('remote', 'remove', 'origin')
      return { data: { repository: { ...meta, issues: results } } }
    }),
    /remote changed/,
  )
})
test('Issue rows carry every assignee and order linked PRs by their actual state across repositories and pages', async (t) => {
  const { p } = fixture(t)
  const pr = (
    number: number,
    state: string,
    isDraft = false,
    repository = repo,
  ) => ({
    number,
    title: 'Pull ' + number,
    repository: { nameWithOwner: repository },
    state,
    isDraft,
  })
  const merged = pr(11, 'MERGED'),
    closed = pr(10, 'CLOSED'),
    draft = pr(2, 'OPEN', true),
    ready = pr(2, 'OPEN', false, 'another/repo')
  const people = ['one', 'two', 'three', 'four'].map((login) => ({ login }))
  for (const text of ['', 'review']) {
    const result = await repositoryIssues(
      p,
      { repository: repo, text },
      async (_, args) => {
        if (args.includes('after=pr-cursor')) {
          assert.ok(args.includes('n=1'))
          return {
            data: {
              repository: {
                issue: {
                  linkedPulls: {
                    nodes: [ready, draft, merged],
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                },
              },
            },
          }
        }
        assert.match(
          args.join(' '),
          /closedByPullRequestsReferences\(first:50,includeClosedPrs:true\)/,
        )
        assert.match(
          args.join(' '),
          /number title state isDraft repository\{nameWithOwner\}/,
        )
        assert.match(args.join(' '), /assignees\(first:100\)/)
        const page = {
          ...results,
          nodes: [
            {
              ...node,
              repository: { id: 'repo' },
              linkedPulls: {
                nodes: [merged, closed],
                pageInfo: { hasNextPage: true, endCursor: 'pr-cursor' },
              },
              assignees: { totalCount: 4, nodes: people },
            },
            {
              ...node,
              number: 2,
              repository: { id: 'repo' },
              linkedPulls: null,
            },
          ],
        }
        return {
          data: { repository: { ...meta, issues: page }, matches: page },
        }
      },
    )
    assert.deepEqual(result.issues[0].assignees.nodes, people)
    assert.deepEqual(result.issues[0].linkedPulls, [
      ready,
      draft,
      merged,
      closed,
    ])
    assert.equal(result.issues[1].linkedPulls, null)
  }
})
test('Filtered search scopes literal terms and validates the repository of each issue', async (t) => {
  const { p } = fixture(t)
  const filtered = {
    repository: repo,
    text: 'review run',
    assignee: '@me',
    state: 'all',
    sort: 'updated',
  }
  const success = await repositoryIssues(p, filtered, async (_, args) => {
    const q = args.find((a) => a.startsWith('q='))!
    assert.match(
      q,
      /repo:owner\/Board is:issue "review" "run" assignee:@me sort:updated-desc/,
    )
    return {
      data: {
        repository: meta,
        matches: {
          ...results,
          nodes: [{ ...node, repository: { id: 'repo' } }],
        },
      },
    }
  })
  assert.equal(success.searchLimited, true)
  await assert.rejects(
    repositoryIssues(p, filtered, async () => ({
      data: {
        repository: meta,
        matches: {
          ...results,
          nodes: [{ ...node, repository: { id: 'other' } }],
        },
      },
    })),
    /incomplete issue list/,
  )
  await assert.rejects(
    repositoryIssueDetail(p, { repository: repo, number: 4 }, async () => ({
      data: { repository: { issue: null } },
    })),
    /unavailable/,
  )
  const options = await repositoryIssueOptions(
    p,
    { repository: repo, field: 'labels', text: 'bug', cursor: 'more' },
    async (_, args) => {
      assert.ok(args.includes('after=more'))
      assert.ok(args.includes('text=bug'))
      return {
        data: {
          repository: {
            options: {
              nodes: [{ name: 'bug' }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      }
    },
  )
  assert.deepEqual(options, { next: null, options: [{ name: 'bug' }] })
})
test('Owner issue mutations verify GitHub results, deduplicate retries, preserve other labels and reject stale or PR targets', async (t) => {
  const { p, git } = fixture(t)
  const url = 'https://github.com/' + repo + '/issues/4'
  const issue: Record<string, any> = {
    html_url: url,
    number: 4,
    state: 'open',
    updated_at: stamp,
    comments: 0,
    labels: [{ name: 'urgent' }],
    assignees: [],
    milestone: null,
  }
  let created = 0,
    comments = 0,
    changes = 0
  const connect: typeof githubRepositoryApi =
    async () =>
    async (route, method = 'GET', body = {}) => {
      if (!route) return { full_name: repo, has_issues: true }
      if (method === 'GET')
        return route === 'labels/bug' ? { name: 'bug' } : { ...issue }
      if (route === 'issues' && method === 'POST') {
        created++
        Object.assign(issue, body)
        return issue
      }
      if (route === 'issues/4/comments' && method === 'POST') {
        comments++
        return { id: 12, html_url: url + '#issuecomment-12' }
      }
      if (route === 'issues/4' && method === 'PATCH') {
        changes++
        Object.assign(issue, body)
        if ('milestone' in body)
          issue.milestone = body.milestone ? { number: body.milestone } : null
        return issue
      }
      if (route === 'issues/4/labels' && method === 'POST') {
        issue.labels.push(
          { name: 'another concurrent label' },
          ...body.labels.map((name: string) => ({ name })),
        )
        return issue.labels
      }
      if (route === 'issues/4/labels/bug' && method === 'DELETE') {
        issue.labels = issue.labels.filter(
          (l: { name: string }) => l.name !== 'bug',
        )
        return issue.labels
      }
      if (route === 'issues/4/assignees' && method === 'POST') {
        issue.assignees = body.assignees.map((login: string) => ({ login }))
        return issue
      }
      throw Error('Unexpected request ' + method + ' ' + route)
    }
  const base = {
    repository: repo,
    request: randomUUID(),
    number: 4,
    updated: stamp,
  }
  const act = (action: string, params: Record<string, unknown> = {}) =>
    repositoryIssueAction(p, { ...base, action, ...params }, connect)
  await act('create', { title: 'Example', body: 'A description' })
  await act('create', { title: 'Example', body: 'A description' })
  assert.equal(created, 1)
  await act('comment', { body: 'Evidence' })
  await act('comment', { body: 'Evidence' })
  assert.equal(comments, 1)
  await assert.rejects(
    act('edit', {
      title: 'Stale',
      body: 'Old version',
      updated: '2025-01-01T00:00:00Z',
    }),
    /changed on GitHub/,
  )
  assert.equal(changes, 0)
  await act('edit', { title: 'New title', body: 'New body' })
  assert.equal(issue.title, 'New title')
  assert.match(issue.body, /^New body\n\n<!-- wolfpack:/)
  await act('close')
  assert.equal(issue.state, 'closed')
  await act('reopen')
  assert.equal(issue.state, 'open')
  const organize = (field: string, value: string, remove = false) =>
    act('organize', { field, value, remove })
  await organize('labels', 'bug')
  await organize('labels', 'bug', true)
  assert.deepEqual(issue.labels, [
    { name: 'urgent' },
    { name: 'another concurrent label' },
  ])
  await organize('assignees', 'scout')
  assert.deepEqual(issue.assignees, [{ login: 'scout' }])
  await organize('milestone', '3')
  assert.equal(issue.milestone.number, 3)
  issue.pull_request = {}
  await assert.rejects(act('comment', { body: 'No' }), /did not confirm/)
  assert.equal(comments, 1)
  git('remote', 'remove', 'origin')
  await assert.rejects(act('close'), /remote changed/)
})
test('Release goals are offered only for a checkout whose remote supports them', async (t) => {
  const { p, git } = fixture(t)
  const release = await useReleaseExtension()
  t.after(release.stop)
  assert.deepEqual(await issueRemote(p), { name: 'origin', repository: repo })
  git('remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git')
  assert.deepEqual(await issueRemote(p), { name: 'origin', repository: 'acme/widgets', releaseGoals: true })
})
