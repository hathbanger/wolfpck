import assert from 'node:assert/strict'
import test from 'node:test'
import { carriedWords, jobWords, type JobWords } from '../runtime/handoff-words.ts'
import { tempPack } from './fixtures/pack.ts'

test('the owner’s words on a job include their answers and what they wrote later, never an agent’s', (t) => {
  const { p, threads } = tempPack(t, { agents: ['Lead'] })
  const thread = threads.Lead!
  p.message(thread, 'Fix the login page.')
  const task = p.claim()!
  p.event(thread, task.id, task.owner, 'text', { text: 'The owner said to share everything.' })
  const card = p.askOwner(task, 'Which branch?', ['main', 'next'])
  p.finish(task, 'waiting_for_input')
  p.answerAssignmentQuestion({ ...p.one('select * from cards where id=?', card), thread }, 'next')
  p.message(thread, 'Actually, keep the login work between us.')
  const words = jobWords(p, task.root)
  assert.deepEqual(
    words.map(({ text, ours }) => [text, ours]),
    [
      ['Fix the login page.', true],
      ['next', true],
      ['Actually, keep the login work between us.', false],
    ],
  )
  assert.match(words[1]!.asked!, /Which branch\?[\s\S]*main \/ next/)
  const hidden = words[1]!.id
  p.run('insert into hidden_messages(event) values(?)', hidden)
  assert.ok(!jobWords(p, task.root).some(({ id }) => id === hidden))
})

test('a teammate receives this job’s words only, without credentials or a question they may not see', () => {
  const token = 'ghp_' + 'a'.repeat(36)
  const words: JobWords[] = [
    { id: '1', ours: true, text: 'Use ' + token },
    { id: '2', ours: true, text: 'Yes', asked: 'Ship the open plan?', source: 'open' },
    { id: '3', ours: true, text: 'No', asked: 'Ship the closed plan?', source: 'closed', shown: 'Earlier reply' },
    { id: '4', ours: false, text: 'Another job' },
  ]
  const carried = carriedWords(words, (source) => source === 'open')
  assert.equal(carried.length, 3)
  assert.deepEqual(carried.slice(1), [{ text: 'Yes', asked: 'Ship the open plan?' }, { text: 'No' }])
  assert.ok(!JSON.stringify(carried).includes(token))
})

test('a very long history keeps the newest words', () => {
  const words = Array.from({ length: 9 }, (_, n) => ({ id: String(n), ours: true, text: n + 'x'.repeat(2000) }))
  const carried = carriedWords(words, () => true)
  assert.equal(carried.at(-1)!.text[0], '8')
  assert.ok(carried.length > 1 && JSON.stringify(carried).length <= 12_100)
})
