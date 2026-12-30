import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import * as map from '../runtime/oracle/map.ts'
import { openOracle } from '../runtime/oracle/store.ts'
import { tempPack } from './fixtures/pack.ts'

const owner: map.Author = { kind: 'owner' }
const strategist: map.Author = { kind: 'strategist' }

function start(t: TestContext) {
  const { p: host } = tempPack(t, {})
  const p = openOracle(host, 'Oracle')
  t.after(() => p.db.close())
  const goal = map.addGoal(p, strategist, {
    name: 'Ask once',
    meaning: 'One ask is enough',
    doneWhen: 'Nobody repeats a request',
  })
  const add = (name: string, summary = 'What it is') => map.addIdea(p, strategist, { name, summary })
  return { host, p, goal, add }
}
const refused = (message: RegExp, act: () => unknown) =>
  assert.throws(act, (e) => e instanceof map.MapRefused && message.test(e.message))

test('the map’s tables exist only in an Oracle’s store', (t) => {
  const { host, p } = start(t)
  const tables = "select name from sqlite_schema where name like 'oracle%'"
  assert.equal(host.rows(tables).length, 0)
  assert.ok(p.rows(tables).length)
})

test('a fact counts as checked only when the job opened its source', (t) => {
  const { p, add } = start(t)
  const idea = add('Undo')
  const facts = [
    { kind: 'today', text: 'Opened', source: 'runtime/a.ts', checked: true },
    { kind: 'today', text: 'Never opened', source: 'runtime/b.ts' },
    { kind: 'cost', text: 'A hunch' },
  ] as const
  const { notes } = map.editIdea(p, strategist, idea.id, 1, { addFacts: [...facts] })
  assert.deepEqual(
    map.readIdea(p, idea.id).facts.map((f) => f.checked),
    [true, false, false],
  )
  assert.equal(notes.length, 1)
  assert.match(notes[0], /runtime\/b\.ts/)
})

test('an idea’s own session changes that idea and can only propose others', (t) => {
  const { p, goal, add } = start(t)
  const mine = add('Mine')
  const other = add('Other')
  const by: map.Author = { kind: 'idea', idea: mine.id }
  map.editIdea(p, by, mine.id, 1, {
    summary: 'Sharper',
    needs: [{ goal: goal.id, level: 'none', why: 'It does not matter here' }],
  })
  assert.equal(map.readIdea(p, mine.id).needs[0].level, 'none')
  map.linkIdeas(p, by, mine.id, other.id, 'unlocks', 'It clears the way')
  assert.equal(map.addIdea(p, by, { name: 'New', summary: 'Found on the way' }).state, 'open')
  refused(/only its own idea/, () => map.editIdea(p, by, other.id, 1, { summary: 'Mine now' }))
  refused(/only its own idea/, () => map.linkIdeas(p, by, other.id, mine.id, 'needs', 'x'))
  for (const state of ['open', 'parked', 'killed'] as const)
    refused(/cannot/, () => map.moveIdea(p, by, mine.id, state, 'Because'))
  refused(/cannot/, () => map.mergeIdeas(p, by, mine.id, other.id, 'Same'))
  refused(/cannot/, () => map.addGoal(p, by, { name: 'g', meaning: 'm', doneWhen: 'd' }))
})

test('only the owner confirms a goal, and their view of a need stands', (t) => {
  const { p, goal, add } = start(t)
  const idea = add('Undo')
  refused(/Only the owner/, () => map.changeGoal(p, strategist, goal.id, { state: 'confirmed' }))
  assert.equal(map.changeGoal(p, owner, goal.id, { state: 'confirmed' }).state, 'confirmed')

  map.editIdea(p, owner, idea.id, 1, { needs: [{ goal: goal.id, level: 'nice', why: 'I can live without it' }] })
  const { notes } = map.editIdea(p, strategist, idea.id, 2, {
    needs: [{ goal: goal.id, level: 'essential', why: 'Nothing works without it' }],
  })
  assert.equal(map.readIdea(p, idea.id).needs[0].level, 'nice')
  assert.match(notes[0], /stays/)
  assert.ok(
    map
      .history(p, { idea: idea.id })
      .some((c) => c.what.startsWith('disagrees') && c.why === 'Nothing works without it'),
  )
})

test('killing needs a reason, and killing and merging are undone in one step with nothing lost', (t) => {
  const { p, add } = start(t)
  const a = add('A')
  const b = add('B')
  map.editIdea(p, strategist, a.id, 1, { addFacts: [{ kind: 'pitfall', text: 'It is slow' }] })
  refused(/Say why/, () => map.moveIdea(p, strategist, a.id, 'killed'))
  assert.equal(map.moveIdea(p, strategist, a.id, 'killed', 'Too slow').reason, 'Too slow')
  const back = map.moveIdea(p, owner, a.id, 'open')
  assert.deepEqual([back.state, back.reason], ['open', null])

  map.mergeIdeas(p, strategist, a.id, b.id, 'Same thing')
  refused(/merged into/, () => map.editIdea(p, strategist, a.id, undefined, { summary: 'x' }))
  assert.equal(map.moveIdea(p, owner, a.id, 'open').merged_into, null)
  assert.equal(map.readIdea(p, a.id).facts[0].text, 'It is slow')
  assert.ok(map.history(p, { idea: a.id }).some((c) => c.what === 'killed' && c.why === 'Too slow'))
})

test('an edit made on an old reading is refused', (t) => {
  const { p, add } = start(t)
  const idea = add('Undo')
  map.editIdea(p, owner, idea.id, 1, { summary: 'The owner’s words' })
  refused(/revision 2/, () => map.editIdea(p, strategist, idea.id, 1, { summary: 'Older words' }))
  assert.equal(map.ideaById(p, idea.id).summary, 'The owner’s words')
})

test('search reads every part of an idea and takes % and _ literally', (t) => {
  const { p, add } = start(t)
  const a = add('Alpha')
  add('Beta', '100% done')
  map.editIdea(p, strategist, a.id, 1, { addFacts: [{ kind: 'benefit', text: 'Fewer interruptions' }] })
  const names = (text: string) => map.listIdeas(p, { text }).ideas.map((i) => i.name)
  assert.deepEqual([names('interrupt'), names('0% d'), names('_'), names('zzz')], [['Alpha'], ['Beta'], [], []])
  for (let i = 0; i < 120; i++) add(`Idea ${i}`)
  const page = map.listIdeas(p, { limit: 50, offset: 100 })
  assert.deepEqual([page.total, page.ideas.length], [122, 22])
})
