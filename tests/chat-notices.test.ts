import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { accountSignInExpired, accountSignInNeeded } from '../runtime/account-errors.ts'
import { allowanceNotice, checkpointNotices, duplicateSignInNotices } from '../ui/chat-notices.ts'

const notice = (id: string, text: string, task = 'turn') => ({ id, kind: 'error', task, body: { text } })

test('checkpoint updates keep one row per task, report the last budget and preserve intervening replies', () => {
  const checkpoint = (id: string, task: string, input: number) => ({
    id, thread:'chat', task, author:'system', kind:'status',
    body:{text: 'continuing from a checkpoint', inputBudgetCheckpoint:{input,budget:1500000}},
  })
  const reply = {id:'reply', kind:'text', author:'agent', body:{text:'The patch is ready.'}}
  const events = [checkpoint('1','a',1573000),checkpoint('2','b',1602000),reply,checkpoint('3','a',3151000)]
  const before = structuredClone(events)
  const shown = checkpointNotices(events)
  assert.deepEqual(shown.map(e => e.id), ['2','reply','3'])
  assert.match(shown[2].body.text, /2 Codex checkpoints/)
  assert.match(shown[2].body.text, /3151K.*1500K/)
  assert.doesNotMatch(shown[2].body.text, /continuing/)
  assert.deepEqual(events,before)
  assert.deepEqual(checkpointNotices([reply]),[reply])
  const card = {id:'work',kind:'live_message',body:{id:'work'}}
  const cards = new Map([['a','work'],['b','outside']])
  const visible = checkpointNotices([card,...events], cards)
  assert.deepEqual(visible.map(e => e.id), ['work','2','reply'])
  assert.equal(visible[0].checkpointText,shown[2].body.text)
  assert.equal(visible[1].body.text,shown[0].body.text)
  assert.ok(!('checkpointText' in card))
  assert.deepEqual(checkpointNotices([card,{...events[0],author:'owner'}],cards),[card,{...events[0],author:'owner'}])
})

test('only the latest current allowance stop can offer a guarded continuation', () => {
  const task = { id:'turn', thread:'chat', state:'blocked', epoch:3 }
  const stop = { ...notice('err',''), thread:'chat', author:'system',
    body:{budgetLimit:true,budgetEpoch:3,text:'Budget exhausted. Continue it with a fresh allowance. Wolfpack will continue it shortly.'} }
  const current = allowanceNotice(stop,[task],[stop])
  assert.equal(current?.attempt,3)
  assert.doesNotMatch(current!.text,/Continue it with/)
  const toolkit = {...stop,body:{toolBudgetLimit:true,budgetEpoch:3,text:'Toolkit allowance exhausted. Continue this task to use a fresh allowance.'}}
  assert.equal(allowanceNotice(toolkit,[task],[toolkit])?.attempt,3)
  for (const epoch of [3,4]) {
    const group = allowanceNotice(toolkit,[{...task,epoch}],[toolkit],true)
    assert.equal(group?.attempt,undefined)
    assert.match(group!.text,/same allowance/)
    assert.doesNotMatch(group!.text,/fresh allowance/)
  }
  for (const other of [{...task, state:'completed'}, {...task,state:'cancelled'}, {...task,epoch:4}]) {
    const old = allowanceNotice(stop,[other],[stop])
    assert.equal(old?.attempt,undefined)
    assert.doesNotMatch(old!.text,/Continue it|will continue/)
  }
  assert.equal(allowanceNotice(stop,[task],[stop,notice('later','Different failure')])?.attempt,undefined)
  assert.equal(allowanceNotice(notice('other','Something else'),[task],[stop]),undefined)
})

test('personal chat keeps one actionable sign-in notice during and after a turn', () => {
  const first = notice('1', accountSignInNeeded)
  const second = notice('2', accountSignInNeeded)
  const third = notice('3', accountSignInExpired)
  const reply = { id: 'reply', kind: 'text', task: 'turn', body: { text: 'Finished' } }
  const visible = (events: (typeof first)[], inline = new Set<string>()) => {
    const duplicates = duplicateSignInNotices(events, inline)
    return events.filter(event => !duplicates.has(event.id)).map(event => event.id)
  }
  assert.deepEqual(visible([first, second]), ['2'])
  assert.deepEqual(visible([first, second, reply, third]), ['reply', '3'])
  assert.deepEqual(visible([first, second, third], new Set(['2'])), ['2'])
  const denied = notice('denied', 'X DM not sent; local review did not start.')
  assert.deepEqual(visible([first, second, denied, notice('later', accountSignInNeeded, 'other')]), ['2', 'denied', 'later'])
  assert.deepEqual(visible([denied]), ['denied'])
})

test('a chat row without renderable content omits the article and its header', () => {
  const renderer = readFileSync(new URL('../ui/app/entryFrame.tsx', import.meta.url), 'utf8')
  assert.match(renderer, /if \(!content && !live && !batchItems\.length && !appSource && !retryStopped && !retryConversation\) return null\s+return \(\s*<article/)
})
