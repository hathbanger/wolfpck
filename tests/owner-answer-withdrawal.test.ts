import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { answerTakenBack, grantsPassage } from '../runtime/goal-consultation.ts'

function chat() {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table events(id text, task text, thread text, author text, kind text, body text);
    create table cards(id text, task text, state text);
    create table hidden_messages(event text);
    insert into cards values('card','task','submitted')`)
  let count = 0
  const say = (body: object, author = 'owner', thread = 'chat') => {
    const insert = db.prepare('insert into events values(?,?,?,?,?,?)')
    insert.run(String(++count), 'task', thread, author, 'text', JSON.stringify(body))
  }
  const pack = { rows: (sql: string, ...values: string[]) => db.prepare(sql).all(...values) }
  const answer = () => say({ text: 'Run date.', request: 'card' })
  const takenBack = () => answerTakenBack(pack as never, ['task'], 'chat', 'Run date.')
  return { say, answer, takenBack }
}

test('a later stop from the owner takes an answer back', () => {
  const { say, answer, takenBack } = chat()
  answer()
  assert.equal(takenBack(), false)
  say({ text: 'Stop, leave that alone.' })
  assert.equal(takenBack(), true)
  answer()
  assert.equal(takenBack(), false, 'answering again renews it')
})

test('other messages leave the answer in place', () => {
  const { say, answer, takenBack } = chat()
  say({ text: 'Stop.' })
  answer()
  say({ text: 'Thanks.' })
  say({ text: 'Stop.' }, 'agent')
  say({ text: 'Stop.' }, 'owner', 'another chat')
  assert.equal(takenBack(), false)
})

test('a quote taken out of a refusal approves nothing', () => {
  assert.equal(grantsPassage('Don’t review PR 27.', 'review PR 27'), false)
  assert.equal(grantsPassage('Merge PR 26, but do not have Proof review PR 27.', 'review PR 27'), false)
  assert.equal(grantsPassage('Do not merge PR 26. Proof, review PR 27.', 'review PR 27'), true)
  assert.equal(grantsPassage('Review PR 27. Do not change anything.', 'Review PR 27.'), true)
  assert.equal(grantsPassage('Review PR 27.', 'Review PR 28.'), false)
})
