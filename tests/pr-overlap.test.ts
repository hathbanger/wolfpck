import assert from 'node:assert/strict'
import test from 'node:test'
import { assertSeparateWork, knownPulls, overlappingPulls, type KnownPull } from '../runtime/toolkit/pr-overlap.ts'

const pull = (number: number, title: string, files: string[], open = true): KnownPull => ({
  number,
  title,
  files,
  open,
  url: 'https://github.com/org/repo/pull/' + number,
  branch: 'wolfpack/' + number,
})
// Ordinary history, so the check can tell a busy file and a common word from a telling one.
const history = Array.from({ length: 30 }, (_, i) =>
  pull(
    i + 1,
    'Improve area ' + 'abcdefghijklmnopqrstuvwxyzabcdef'.slice(i, i + 4),
    ['src/service.ts', `src/part-${i}.ts`],
    false,
  ),
)
const invite = pull(1192, 'Fix the People invite dialog and restore admin invite routing', [
  'ui/people.tsx',
  'src/people-invite.ts',
  'src/service.ts',
])

test('a second pull request for the same fix is caught, and separate work is not', () => {
  const known = [...history, invite]
  const same = overlappingPulls(
    'Fix the People teammate invite dialog and command',
    ['ui/people.tsx', 'src/people-invite.ts'],
    known,
  )
  assert.deepEqual(
    same.map((found) => found.number),
    [1192],
  )
  assert.deepEqual(
    overlappingPulls('Fix the People teammate invite dialog', ['src/billing.ts'], known),
    [],
    'same words, other files',
  )
  assert.deepEqual(
    overlappingPulls('Raise the upload limit', ['ui/people.tsx', 'src/people-invite.ts'], known),
    [],
    'same files, other work',
  )
  assert.deepEqual(
    overlappingPulls('Improve service startup', ['src/service.ts'], known),
    [],
    'a file everyone changes',
  )
  assert.deepEqual(overlappingPulls(invite.title, invite.files, [{ ...invite, open: false }]), [], 'closed work')
  assert.deepEqual(
    overlappingPulls(
      invite.title,
      ['docs/People.md', 'package.json'],
      [{ ...invite, files: ['docs/People.md', 'package.json'] }],
    ),
    [],
  )
})

test('the agent is sent to the open pull request, and can say why its own is separate', () => {
  const attempt = (o: Partial<Parameters<typeof assertSeparateWork>[0]>) =>
    assertSeparateWork({
      title: 'Fix the People teammate invite dialog',
      files: invite.files,
      branch: 'wolfpack/new',
      known: [...history, invite],
      sameJob: [],
      ...o,
    })
  assert.throws(
    () => attempt({}),
    /looks like the same work: https:\/\/github\.com\/org\/repo\/pull\/1192 .*separateFrom=\[1192\]/,
  )
  attempt({ separateFrom: [1192] })
  attempt({ branch: invite.branch })
  const other = pull(1200, 'Raise the upload limit', ['src/upload.ts'])
  assert.throws(
    () => attempt({ title: 'Round avatars', files: ['ui/avatar.tsx'], known: [other], sameJob: [other.url] }),
    /already has an open pull request.*action=update/,
  )
  attempt({
    title: 'Round avatars',
    files: ['ui/avatar.tsx'],
    known: [{ ...other, open: false }],
    sameJob: [other.url],
  })
})

test('older open pull requests are read as well as the latest hundred, once each', async () => {
  const node = (number: number, state: string) => ({
    number,
    state,
    title: 'T' + number,
    url: 'u' + number,
    headRefName: 'b',
    files: { nodes: [{ path: 'a.ts' }] },
  })
  const read = await knownPulls('org/repo', async (_query, owner, name) => {
    assert.deepEqual([owner, name], ['org', 'repo'])
    return {
      data: {
        repository: {
          recent: { nodes: [node(9, 'MERGED'), node(10, 'OPEN')] },
          open: { nodes: [node(2, 'OPEN'), node(10, 'OPEN')] },
        },
      },
    }
  })
  assert.deepEqual(
    read.map((found) => [found.number, found.open]),
    [
      [9, false],
      [10, true],
      [2, true],
    ],
  )
})
