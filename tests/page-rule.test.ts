import assert from 'node:assert/strict'
import test from 'node:test'
import { openToMembers } from '../runtime/page-access.ts'
import { pageAccessFor, publishPage, setPackPageAccess, setPageAccess, settlePageRules } from '../runtime/pages.ts'
import { tempPack } from './fixtures/pack.ts'

const report = {
  title: 'Weekly numbers',
  summary: 'A short summary that is long enough to publish as a report for the team.',
  sections: [{ heading: 'Detail', body: 'The detail.' }],
}
const signedIn = { mode: 'signed-in' as const, allow: [] }

function setup(t: test.TestContext) {
  const { p } = tempPack(t)
  const chat = p.agent('Ash', 'Reports', 'A', { provider: 'ollama', model: 'fixture' })
  const member = String(p.one('select owner from threads where id=?', chat).owner)
  const mark = (token: string) =>
    p.one("select json_extract(body,'$.confidential') mark from pages where token=?", token).mark
  const who = (token: string) => {
    const access = pageAccessFor(p, token)
    return access.mode === 'link' ? 'public' : openToMembers(access, mark(token)) ? 'pack' : 'named'
  }
  return { p, member, mark, who }
}

test('a confidential Page never opens from its link alone, however it got that way', (t) => {
  const { p, member, mark, who } = setup(t)
  const open = publishPage(p, member, null, report)
  const secret = publishPage(p, member, null, { ...report, confidential: true })
  assert.deepEqual([who(open.token), who(secret.token)], ['public', 'named'])
  assert.equal(secret.access.mode, 'signed-in')

  setPageAccess(p, secret.token, { mode: 'signed-in', allow: ['ada@acme.com'] })
  settlePageRules(p)
  assert.deepEqual(pageAccessFor(p, secret.token), { mode: 'signed-in', allow: ['ada@acme.com'] })
  setPageAccess(p, secret.token, null)
  assert.equal(who(secret.token), 'named')
  setPageAccess(p, secret.token, { mode: 'link' })
  assert.deepEqual([who(secret.token), mark(secret.token)], ['public', 0])

  setPackPageAccess(p, signedIn)
  const inherited = publishPage(p, member, null, { ...report, confidential: true })
  setPackPageAccess(p, null)
  assert.equal(who(inherited.token), 'named')
})

test('older Pages settle into the same rule: unmarked is not confidential, and a repeat changes nothing', (t) => {
  const { p, member, who } = setup(t)
  const make = (access: typeof signedIn | null, change: string) => {
    const { token } = publishPage(p, member, null, report, access)
    p.run(`update pages set body=${change},access=? where token=?`, access ? JSON.stringify(access) : null, token)
    return token
  }
  const unmark = "json_remove(body,'$.confidential')"
  const tokens = [
    make(null, unmark),
    make(signedIn, unmark),
    make(null, "json_set(body,'$.confidential',json('true'))"),
    make(signedIn, "json_set(json_remove(body,'$.confidential'),'$.plan',json('{}'))"),
  ]
  settlePageRules(p)
  assert.deepEqual(tokens.map(who), ['public', 'pack', 'named', 'named'])
  const saved = JSON.stringify(p.rows('select * from pages order by token'))
  settlePageRules(p)
  assert.equal(JSON.stringify(p.rows('select * from pages order by token')), saved)
  p.run("update pages set body='broken' where token=?", tokens[0])
  assert.doesNotThrow(() => settlePageRules(p))
})
