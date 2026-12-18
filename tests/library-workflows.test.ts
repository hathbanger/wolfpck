import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { visitLibrary } from '../runtime/library-visits.ts'
import {
  libraryRuns,
  runbookPlan,
  startRunbook,
} from '../runtime/library-runs.ts'
import { runbookSteps } from '../runtime/runbook-steps.ts'
import {
  cleanupSkill,
  documentOverlaps,
  enableCleanup,
} from '../runtime/library-cleanup.ts'
import {
  gardenFindings,
  indexFinishedGardening,
  libraryGarden,
  tendLibrary,
} from '../runtime/library-garden.ts'
import { librarianAsk, setupLibrarian } from '../runtime/librarian.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import {
  createWorkshop,
  developmentCheckout,
} from '../runtime/workshop/workspace.ts'
import {
  effectiveSkills,
  installSkillTables,
} from '../runtime/workshop/skills.ts'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-library-workflow-')),
    home = join(dir, 'home'),
    base = join(dir, 'profile', 'packs')
  mkdirSync(home)
  const p = new Pack(base, randomUUID(), 'Harbor')
  p.run('update pack_workspace set homebase=?', home)
  const doc = 'runbook.md',
    file = join(home, doc),
    text =
      '# Verify the harbor\n\n1. Open the ledger.\n2. Verify the receipt.\n'
  writeFileSync(file, text)
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { p, home, base, file, doc, text }
}
test('visits compare to the previous visit, retain highlights across refresh, and locate the changed line', async (t) => {
  const { p, home, file, text, doc } = fixture(t)
  assert.deepEqual((await visitLibrary(p, randomUUID())).changes, [])
  writeFileSync(
    file,
    '\n' + text.replace('Verify the receipt.', 'Verify the indigo receipt.'),
  )
  const visit = randomUUID(),
    next = await visitLibrary(p, visit)
  assert.deepEqual(next.changes, [
    {
      kind: 'Edited',
      line: 5,
      path: doc,
      excerpt: '2. Verify the indigo receipt.',
    },
  ])
  assert.deepEqual((await visitLibrary(p, visit)).changes, next.changes)
  assert.deepEqual((await visitLibrary(p, randomUUID())).changes, [])
  writeFileSync(join(home, 'notes.md'), 'New note')
  rmSync(file)
  assert.deepEqual(
    (await visitLibrary(p, randomUUID())).changes.map((x) => x.kind),
    ['Added', 'Removed document'],
  )
})
test('runbook preview pins a revision, routes a single assignment and records only its own reported steps', async (t) => {
  const { p, file, text, doc } = fixture(t)
  const binding = { provider: 'ollama' as const, model: 'fixture' }
  p.agent('Artist', 'Design portraits', 'A', binding)
  p.agent(
    'Keeper',
    'Verify the harbor ledger and inspect receipts',
    'K',
    binding,
  )
  const { agents, revision, steps } = await runbookPlan(p, doc)
  assert.equal(agents[0].name, 'Keeper')
  assert.deepEqual(steps, ['Open the ledger.', 'Verify the receipt.'])
  assert.deepEqual(
    runbookSteps(
      '# Reference\n\n1. North\n2. South\n\n```\n1. Run anything\n```',
      'ports.md',
    ),
    [],
  )
  writeFileSync(file, text + 'new paragraph')
  await assert.rejects(
    startRunbook(p, doc, revision, agents[0].id, randomUUID()),
    /changed/,
  )
  writeFileSync(file, text)
  const key = randomUUID(),
    start = () => startRunbook(p, doc, revision, agents[0].id, key)
  const [first, second] = await Promise.all([start(), start()])
  assert.equal(first, second)
  assert.equal(libraryRuns(p, doc).length, 1)
  const task = p.claim()!,
    segment = randomUUID()
  p.run(
    'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
    segment,
    task.thread,
    task.id,
    '{}',
  )
  const principal = agentPrincipal(p, task, segment)
  assert.equal(
    (
      await invoke(p, principal, 'runbook.report', {
        step: 1,
        status: 'done',
        detail: 'Read receipt A17',
      })
    ).outcome,
    'ok',
  )
  p.finish(task, 'completed')
  assert.deepEqual(
    libraryRuns(p, doc)[0].steps.map((s) => s.status),
    ['done', 'pending'],
  )
  p.message(task.thread, 'Read a different note', true)
  const other = p.claim()!,
    s = randomUUID()
  p.run(
    'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
    s,
    other.thread,
    other.id,
    '{}',
  )
  assert.equal(
    (
      await invoke(p, agentPrincipal(p, other, s), 'runbook.report', {
        step: 2,
        status: 'done',
        detail: 'unrelated',
      })
    ).outcome,
    'denied',
  )
})
test('card question retry keeps its selected document and follows Markdown links', async (t) => {
  const { p, home, file, doc } = fixture(t)
  writeFileSync(file, '# Harbor\n\nSee [the receipts](receipts.md).')
  writeFileSync(
    join(home, 'receipts.md'),
    '# Receipt desk\n\nThe color is indigo.',
  )
  for (let n = 0; n < 18; n++)
    writeFileSync(
      join(home, 'a' + n + '.md'),
      '# Harbor ' + n + '\n\nWhat is harbor?',
    )
  const id = randomUUID(),
    question = 'What is harbor?'
  await assert.rejects(
    librarianAsk(p, { id, question, keys: ['doc/' + doc] }, async () => {
      throw Error('offline')
    }),
  )
  const saved = await librarianAsk(p, { id, question }, async (input) => {
    const evidence = JSON.parse(input.prompt)
    assert.equal(evidence.sources[evidence.selectedSources[0]].paths[0], doc)
    const related = evidence.sources.find(
      (s: { paths: string[] }) => s.paths[0] === 'receipts.md',
    )
    assert.ok(related)
    return {
      id: randomUUID(),
      text: JSON.stringify({
        answer: 'Look for indigo.',
        sources: [0, related.id],
      }),
      draft: undefined,
    }
  })
  assert.equal(saved[0].sources.length, 2)
})
test('cleanup activation is Pack scoped and recommendations cite duplicated passages without editing docs', async (t) => {
  const { p, home, file, base, doc } = fixture(t)
  const shared =
    'Verify the indigo receipt before marking the harbor transfer complete.'
  writeFileSync(file, '# Harbor\n\n' + shared)
  writeFileSync(
    join(home, 'ledger.md'),
    '# Ledger\n\n' + shared + '\n\nKeep the audit exception.',
  )
  const other = new Pack(base, randomUUID(), 'Other'),
    w = createWorkshop(base, new Set([p, other]), developmentCheckout)
  t.after(() => {
    other.db.close()
    w.db.close()
  })
  installSkillTables(w)
  assert.equal(cleanupSkill(p), undefined)
  enableCleanup(p)
  enableCleanup(p)
  assert.ok(
    effectiveSkills(p, '', true).some(
      (k) => k.name === 'review-document-overlap' && k.scope === 'pack',
    ),
  )
  assert.equal(cleanupSkill(other), undefined)
  assert.equal(
    documentOverlaps(
      new Map([
        ['a', 'Only a title'],
        ['b', 'Only a title'],
      ]),
    ).length,
    0,
  )
  const review = await librarianAsk(
    p,
    { id: randomUUID(), question: 'Review redundancy', cleanup: true },
    async (input) => {
      const data = JSON.parse(input.prompt)
      assert.match(data.documentationReview, /canonical/)
      assert.deepEqual(data.overlappingPassages[0].paths, ['ledger.md', doc])
      return {
        id: randomUUID(),
        text: JSON.stringify({
          answer:
            'Keep the audit exception in the ledger and link to it from the harbor guide.',
          sources: [0, 1],
        }),
        draft: undefined,
      }
    },
  )
  assert.equal(review[0].sources.length, 2)
  assert.equal(readFileSync(file, 'utf8'), '# Harbor\n\n' + shared)
})

test('a saved review becomes a resumable garden with scoped decisions, agent delivery and a fresh index', async (t) => {
  const { p, home, file } = fixture(t)
  const id = randomUUID()
  const thread = p.agent('Gardener', 'Tend documentation', 'G', {
    provider: 'ollama',
    model: 'fixture',
  })
  const member = p.one('select owner from threads where id=?', thread).owner
  setupLibrarian(p)
  const answer =
    'Keep the distribution notice.\n\n1. **Link the guide.** See the [procedure](runbook.md).\n   - Preserve the audit exception.\n2. **Keep the notice.** It ships with the font.\n\nVerify both links.'
  const paths = ['runbook.md', 'nested/notice.txt']
  p.run(
    'insert into librarian_chat(home,id,question,answer,sources,context) values(?,?,?,?,?,?)',
    home,
    id,
    'What repeats?',
    answer,
    JSON.stringify([
      {
        kind: 'connection',
        key: 'edge/a',
        title: 'Documents',
        paths,
        detail: 'fixture',
      },
    ]),
    '{"cleanup":true}',
  )
  assert.deepEqual(
    libraryGarden(p).review!.findings.map((f) => f.title),
    ['Link the guide.', 'Keep the notice.'],
  )
  const params = { home, review: id, items: [1], action: 'keep' }
  tendLibrary(p, params)
  assert.equal(libraryGarden(p).items[0].task, null)
  tendLibrary(p, { ...params, action: 'restore' })
  const assign = {
    ...params,
    items: [0],
    request: randomUUID(),
    member,
    action: 'assign',
    instruction: 'Keep all headings.',
  }
  assert.throws(
    () => tendLibrary(p, { ...assign, member: randomUUID() }),
    /current Pack agent/,
  )
  assert.throws(
    () => tendLibrary(p, { ...assign, home: home + '/elsewhere' }),
    /homebase changed/,
  )
  const task = tendLibrary(p, assign)!
  assert.equal(tendLibrary(p, assign), task)
  assert.throws(
    () => tendLibrary(p, { ...assign, items: [1] }),
    /another assignment/,
  )
  assert.throws(
    () => tendLibrary(p, { ...assign, request: randomUUID() }),
    /already has a decision/,
  )
  tendLibrary(p, params)
  const receipt = libraryGarden(p).runs[0]
  const event = p.one('select * from events where id=?', receipt.event)
  assert.equal(event.thread, thread)
  assert.equal(event.task, task)
  assert.equal(event.author, 'owner')
  const { text } = JSON.parse(event.body)
  for (const term of [assign.instruction, answer, ...paths])
    assert.ok(text.includes(term))
  const claimed = p.claim()!
  assert.equal(claimed.id, task)
  assert.equal(claimed.input, text)
  const source = 'test-source'
  p.run(
    "insert into kit_sources(id,kind,label,location,state) values(?,'disk','home',?,'ready')",
    source,
    home,
  )
  indexFinishedGardening(p)
  assert.equal(libraryGarden(p).runs[0].indexState, '')
  writeFileSync(file, '# Verified by gardener\n')
  p.finish(claimed, 'completed')
  p.run("update kit_sources set state='indexing' where id=?", source)
  indexFinishedGardening(p)
  assert.equal(libraryGarden(p).runs[0].indexState, '')
  p.run("update kit_sources set state='ready' where id=?", source)
  indexFinishedGardening(p)
  indexFinishedGardening(p)
  assert.equal(libraryGarden(p).runs[0].indexState, 'queued')
  assert.equal(
    p.one('select count(*) n from kit_jobs where source=?', source).n,
    1,
  )
  p.run('update pack_workspace set homebase=?', home + '/other')
  assert.equal(libraryGarden(p).review, null)
  assert.throws(() => libraryGarden(p, id), /unavailable/)
})

test('a folder gardening review reads documents below that folder and retries within the original scope', async (t) => {
  const { p, home } = fixture(t)
  mkdirSync(join(home, 'docs', 'nested'), { recursive: true })
  writeFileSync(
    join(home, 'docs', 'nested', 'guide.md'),
    '# Harbor\n\nCopy the signed harbor receipt to the departure register before sailing.\n',
  )
  writeFileSync(
    join(home, 'docs', 'ledger.md'),
    '# Ledger\n\nCopy the signed harbor receipt to the departure register before sailing.\n',
  )
  const id = randomUUID(),
    question = 'Review the docs folder'
  await assert.rejects(
    librarianAsk(
      p,
      { id, question, cleanup: true, folder: 'docs' },
      async () => {
        throw Error('simulated offline')
      },
    ),
    /simulated offline/,
  )
  await librarianAsk(p, { id, question, folder: 'another' }, async (input) => {
    const payload = JSON.parse(input.prompt)
    assert.equal(payload.documentsScanned, 2)
    assert.deepEqual(
      payload.sources.flatMap((s: { paths: string[] }) => s.paths).sort(),
      ['docs/ledger.md', 'docs/nested/guide.md'],
    )
    return {
      id: randomUUID(),
      text: JSON.stringify({ answer: 'Link the guides.', sources: [0, 1] }),
      draft: undefined,
    }
  })
  await assert.rejects(
    librarianAsk(p, {
      id: randomUUID(),
      question,
      cleanup: true,
      folder: 'docs/missing',
    }),
    /No readable documents/,
  )
})

test('gardening keeps an unverified lead visibly qualified alongside verified list findings', () => {
  const items = gardenFindings(
    'Summary.\n\n### Verified overlaps\n\n1. **Link the guide.** Keep local notes.\n\n### Possible lead, investigation only\n\nCheck whether there are two generators before changing anything.',
  )
  assert.deepEqual(
    items.map((f) => f.title),
    ['Link the guide.', 'Possible lead, investigation only'],
  )
  assert.match(items[1].body, /before changing anything/)
})
