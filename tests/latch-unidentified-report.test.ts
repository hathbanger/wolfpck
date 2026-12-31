import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, legacyCase } from './fixtures/workshop-permissions.ts'

test('different private reports about an unidentified operation deliver one safe notice', async (t) => {
  const f = fixture(t)
  const { pack, w, claim, call } = f
  const { data, src } = legacyCase(f, 'repair', false)
  const resident = claim(w, data.task)
  for (const detail of ['private marker one', 'private marker two']) {
    const reply = await call(w, resident.principal, { action: 'report', request: detail })
    assert.equal(reply.outcome, 'ok', reply.summary)
  }
  const messages = pack.rows(
    "select body from events where task=? and kind='text' and json_extract(body,'$.permissionCase')=?",
    src.task.id,
    data.case,
  )
  assert.equal(messages.length, 1)
  assert.match(JSON.parse(messages[0].body).text, /couldn’t tell which tool was blocked/)
  assert.doesNotMatch(messages[0].body, /private marker/)
})
