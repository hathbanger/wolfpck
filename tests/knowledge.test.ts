import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  symlinkSync,
  linkSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { toolsFor } from '../runtime/interactions.ts'

function workspace(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-knowledge-'))
  const id = uuid()
  let p = new Pack(base, id, 'Studio')
  t.after(() => {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  return {
    get p() {
      return p
    },
    base,
    reopen() {
      p.db.close()
      p = new Pack(base, id)
      return p
    },
    file: (name: string) => join(p.knowledgeDir(), name),
  }
}
test('Markdown versions retain exact source, record conflicts across restarts, and resolve once', (t) => {
  const w = workspace(t),
    v = w.p.knowledge
  const name = 'Brief.md',
    original = '---\r\ncustom: [a, b]\r\n---\r\n\r\n# Design\r\n'
  const created = v.save({ key: uuid(), name, base: null, text: original })
  assert.equal(readFileSync(w.file(name), 'utf8'), original)
  const updated = v.save({
    key: uuid(),
    name,
    base: created.revision,
    text: 'studio decision',
  })
  const draft = {
    key: uuid(),
    name,
    base: created.revision,
    text: 'parallel decision',
  }
  const rejected = v.save(draft)
  assert.equal(rejected.status, 'conflict')
  assert.deepEqual(v.save(draft), rejected)
  assert.throws(
    () => v.save({ ...draft, text: 'different write' }),
    /identifier/,
  )
  assert.equal(readFileSync(w.file(name), 'utf8'), 'studio decision')
  const vault = w.reopen().knowledge
  assert.equal(
    vault.review(vault.list().conflicts[0].id).proposal.body,
    'parallel decision',
  )
  const resolved = {
    key: uuid(),
    name,
    base: updated.revision,
    text: 'both decisions',
    resolves: rejected.id,
  }
  const saved = vault.save(resolved)
  assert.deepEqual(vault.save(resolved), saved)
  assert.equal(vault.list().conflicts.length, 0)
  const last = vault.detail(created.doc)
  assert.equal(last.version.parent, updated.revision)
  assert.equal(last.version.proposal, rejected.id)
  assert.equal(last.version.author, 'Owner')
  assert.equal(last.history.length, 3)
  assert.equal(
    vault.detail(created.doc, created.revision).version.body,
    original,
  )
  assert.equal(w.p.rows('select * from tasks').length, 0)
})

test('live Pack lookup follows observed renames and drops deleted, linked and private files before retrieval', (t) => {
  const w = workspace(t),
    v = w.p.knowledge,
    other = new Pack(w.base, uuid(), 'Other')
  t.after(() => other.db.close())
  writeFileSync(join(other.knowledgeDir(), 'Private.md'), 'classified')
  symlinkSync(join(other.knowledgeDir(), 'Private.md'), w.file('Boundary.md'))
  linkSync(join(other.knowledgeDir(), 'Private.md'), w.file('Linked.md'))
  writeFileSync(
    w.file('Brief.md'),
    '[[Plan|plan]] and [Plan](Plan.md#color). `[[Ghost]]`\n\n~~~\n[[Ghost]]\n~~~',
  )
  writeFileSync(w.file('Plan.md'), 'a'.repeat(1400) + 'cobalt')
  const plan = v.search('cobalt')[0],
    brief = v.search('Brief')[0]
  assert(plan.text.includes('cobalt'))
  assert(plan.text.length <= 800)
  assert.deepEqual(
    v.detail(plan.id).backlinks.map((x) => x.id),
    [brief.id],
  )
  assert.deepEqual(
    v.detail(brief.id).links.map((x) => x.id),
    [plan.id],
  )
  assert.deepEqual(v.search('classified'), [])
  assert.throws(() =>
    v.save({ key: uuid(), name: '../Other.md', text: 'x', base: null }),
  )
  const bad = v.save({
    key: uuid(),
    name: 'Boundary.md',
    base: null,
    text: 'replacement',
  })
  assert.equal(bad.status, 'conflict')
  assert.equal(
    readFileSync(join(other.knowledgeDir(), 'Private.md'), 'utf8'),
    'classified',
  )
  assert.throws(() => other.knowledge.detail(plan.id))
  writeFileSync(w.file('Plan.md'), 'new phrase')
  assert.equal(v.search('cobalt').length, 0)
  assert.equal(v.search('new phrase')[0].id, plan.id)
  renameSync(w.file('Plan.md'), w.file('Next.md'))
  assert.equal(v.search('new phrase')[0].id, plan.id)
  assert.equal(v.detail(brief.id).links[0].id, null)
  writeFileSync(w.file('Brief.md'), '[[Next]]')
  assert.equal(v.detail(plan.id).backlinks[0].id, brief.id)
  unlinkSync(w.file('Next.md'))
  assert.deepEqual(v.search('new phrase'), [])
  assert.throws(() => v.detail(plan.id, plan.version))
  assert.equal(v.detail(brief.id).links[0].id, null)
})

test('interrupted saves recover published bytes once or restore the displaced edit and preserve the proposal', (t) => {
  const w = workspace(t),
    first = w.p.knowledge.save({
      key: uuid(),
      name: 'Draft.md',
      text: 'v1',
      base: null,
    })
  function interrupt(base: string, publish: boolean, race: boolean) {
    const id = uuid(),
      name = 'Draft.md',
      text = 'from save ' + id
    w.p.run(
      "insert into knowledge_edits(id,name,base,body,status,at) values(?,?,?,?,'pending',?)",
      id,
      name,
      base,
      text,
      Date.now(),
    )
    const stage = join(w.p.dir, '.knowledge-next-' + id),
      before = join(w.p.dir, '.knowledge-before-' + id)
    writeFileSync(stage, text)
    renameSync(w.file(name), before)
    if (publish) linkSync(stage, w.file(name))
    if (race) writeFileSync(w.file(name), 'concurrent replacement')
    return { id, stage, before, text }
  }
  const miss = interrupt(first.revision, false, false)
  let v = w.reopen().knowledge
  assert.equal(readFileSync(w.file('Draft.md'), 'utf8'), 'v1')
  assert.equal(v.review(v.list().conflicts[0].id).proposal.body, miss.text)
  v.dismiss(miss.id)
  const hit = interrupt(first.revision, true, false)
  v = w.reopen().knowledge
  const n = v.detail(first.doc)
  assert.equal(n.version.body, hit.text)
  assert.equal(n.history.length, 2)
  assert.equal(existsSync(hit.stage) || existsSync(hit.before), false)
  v = w.reopen().knowledge
  assert.equal(v.detail(first.doc).history.length, 2)
  const collision = interrupt(n.head, false, true)
  v = w.reopen().knowledge
  const conflict = v.review(collision.id).proposal
  assert.equal(conflict.body, collision.text)
  assert.equal(conflict.captured, hit.text)
  assert.equal(
    readFileSync(w.file('Draft.md'), 'utf8'),
    'concurrent replacement',
  )
})

test('managed knowledge searches attach exact live revision references to the executing segment', async (t) => {
  const w = workspace(t),
    p = w.p
  const thread = p.agent('Vox', 'Research', 'V', {
    provider: 'ollama',
    model: 'test',
  })
  const id = p.message(thread, 'Find the shared brief'),
    segment = uuid()
  p.run("update tasks set state='running' where id=?", id)
  const task = p.one('select * from tasks where id=?', id)
  p.run(
    "insert into segments values(?,?,?,'test',null,null,null,'{}')",
    segment,
    thread,
    id,
  )
  const note = p.knowledge.save({
    key: uuid(),
    name: 'Identity.md',
    base: null,
    text: 'Use cobalt accents.',
  })
  const tool = toolsFor(p, task, () => {}, segment).find(
    (x) => x.name === 'knowledge_search',
  )!
  for (let i = 0; i < 2; i++)
    await tool.execute(
      'call',
      { query: 'cobalt' },
      undefined,
      undefined,
      {} as never,
    )
  const refs = JSON.parse(
    p.one('select manifest from segments where id=?', segment).manifest,
  ).knowledge
  assert.deepEqual(refs, [
    {
      id: note.doc,
      version: note.revision,
      name: 'Identity.md',
      hash: p.knowledge.detail(note.doc).version.hash,
    },
  ])
})
