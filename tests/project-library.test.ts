import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import {
  projectLibrary,
  libraryDocument,
  libraryImage,
  summarizeDocuments,
} from '../runtime/project-library.ts'
import { projectDocLink } from '../runtime/project-doc-link.ts'
import type { ceremonyTurn } from '../runtime/codex-account.ts'

test('each visible document has its own sourced card, with precise paths, caching and live content', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'recipe-box-'))
  const project = join(root, 'project'),
    packs = join(root, 'profile', 'packs')
  const p = new Pack(packs, randomUUID(), 'Release desk')
  t.after(async () => {
    p.db.close()
    await rm(root, { recursive: true, force: true })
  })
  assert.equal((await projectLibrary(p)).configured, false)
  for (const dir of ['docs/ops', 'runbooks', 'node_modules/pkg', 'ignored'])
    await mkdir(join(project, dir), { recursive: true })
  for (const [path, content] of Object.entries({
    'docs/ops/deploy.md': '# Deploy blue\n\nShip blue.',
    'runbooks/deploy.md': '# Deploy green\n\nShip green.',
    'notes.txt': '',
    'node_modules/pkg/README.md': 'dependency',
    'ignored/private.md': 'ignored',
    'README.md': '# Home\n\nA release guide.',
    '.gitignore': 'ignored/\n',
    'docs/ops/map.png': 'example',
  }))
    await writeFile(join(project, path), content)
  await symlink(join(project, 'ignored'), join(project, 'docs', 'linked'))
  saveWorkspace(
    p,
    'Release desk',
    resolveWorkspace({ homebase: project }, packs).settings,
  )
  const { cards } = await projectLibrary(p)
  assert.deepEqual(
    cards.map((c) => c.path),
    ['README.md', 'docs/ops/deploy.md', 'notes.txt', 'runbooks/deploy.md'],
  )
  assert.equal(cards[2].state, 'ready')
  assert.equal(
    (await libraryDocument(p, 'docs/ops/deploy.md')).text,
    '# Deploy blue\n\nShip blue.',
  )
  await assert.rejects(libraryDocument(p, 'docs/linked/private.md'))
  await assert.rejects(libraryDocument(p, 'ignored/private.md'))
  await assert.rejects(libraryDocument(p, '../README.md'))
  assert.ok(
    (await libraryImage(p, 'docs/ops/map.png')).startsWith(
      'data:image/png;base64,',
    ),
  )
  let calls = 0
  const turn: typeof ceremonyTurn = async (input) => {
    calls++
    const files = JSON.parse(input.prompt) as {
      id: number
      title: string
      excerpt: string
    }[]
    return {
      id: randomUUID(),
      text: JSON.stringify({
        cards: files.map((f) => ({
          id: f.id,
          title: f.title,
          question: 'Which release branch should I use?',
          bullets: ['Read the release procedure'],
        })),
      }),
      draft: undefined,
    }
  }
  const pair = ['docs/ops/deploy.md', 'runbooks/deploy.md']
  await Promise.all([
    summarizeDocuments(p, pair, turn),
    summarizeDocuments(p, pair, turn),
  ])
  assert.equal(calls, 1)
  assert.equal(
    (await projectLibrary(p)).cards.find((c) => c.path === pair[0])?.state,
    'ready',
  )
  await writeFile(
    join(project, pair[0]),
    '# Deploy azure\n\nUse the new release branch.',
  )
  const fresh = await projectLibrary(p)
  assert.equal(fresh.cards.find((c) => c.path === pair[0])?.state, 'source')
  assert.equal(fresh.cards.find((c) => c.path === pair[1])?.state, 'ready')
  assert.match((await libraryDocument(p, pair[0])).text, /new release branch/)
  const bad: typeof turn = async () => ({
    id: randomUUID(),
    text: '{"cards":[]}',
    draft: undefined,
  })
  await assert.rejects(summarizeDocuments(p, pair, bad))
  assert.equal(
    (await projectLibrary(p)).cards.find((c) => c.path === pair[0])?.state,
    'source',
  )
  await summarizeDocuments(p, pair, turn)
  assert.equal(calls, 2)
  await rm(join(project, 'README.md'))
  assert.equal((await projectLibrary(p)).cards.length, 3)
})

test('relative Markdown links resolve from the opened file within the homebase', () => {
  assert.deepEqual(projectDocLink('docs/qa/guide.md', '../how%20to.md#setup'), {
    path: 'docs/how to.md',
    anchor: 'setup',
  })
  assert.deepEqual(projectDocLink('AGENTS.md', '#work'), {
    path: 'AGENTS.md',
    anchor: 'work',
  })
  assert.equal(projectDocLink('README.md', '../outside.md'), undefined)
  assert.equal(projectDocLink('README.md', 'file:///tmp/input'), undefined)
})
