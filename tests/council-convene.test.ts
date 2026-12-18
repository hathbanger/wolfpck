import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCouncil, startAssessment } from '../runtime/council.ts'
import { deliverCouncilRequests, reportPage } from '../runtime/council-convene.ts'
import { pageBody } from '../runtime/pages.ts'
import { Pack } from '../runtime/store.ts'
import type { ToolId } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }

function fixture(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-convene-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  process.env.WOLFPACK_PUBLIC_URL = 'https://pages.example.test'
  const p = new Pack(dir, uuid(), 'Acme CLI')
  const home = p.agent('DomBot', 'Chair', 'D', binding)
  p.agent('Atlas', 'Architecture', 'A', binding)
  p.agent('Ward', 'Security', 'W', binding)
  const [chair, atlas, ward] = p.rows('select id from agents order by rowid').map((a) => a.id as string)
  const council = createCouncil(p, {
    name: 'DomBot Council',
    chair,
    members: [{ agent: chair, lens: 'Chair' }, { agent: atlas, lens: 'Architecture' }, { agent: ward, lens: 'Security' }],
  })
  const earlier = startAssessment(p, council, 'https://github.com/o/r/pull/1')
  p.run("update council_sessions set phase='assessed' where id=?", earlier)
  p.run("update tasks set state='completed' where state='queued'")
  return { p, home, chair, council }
}

function ask(p: Pack, thread: string, text: string) {
  const task = p.message(thread, text)
  const origin = p.one("select id from events where task=? and author='owner' order by rowid desc limit 1", task).id
  p.run(
    'insert into conversation_work(task,thread,origin,title,request,binding,created,revision,applied) values(?,?,?,?,?,?,?,1,1)',
    task, thread, origin, text, text, JSON.stringify(binding), Date.now(),
  )
  const claimed = p.claim()!
  assert.equal(claimed.id, task)
  const segment = uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', segment, claimed.thread, task, '{}')
  const principal = agentPrincipal(p, claimed, segment)
  return { origin, call: (id: ToolId, input: unknown) => invoke(p, principal, id, input) }
}

test('an agent convenes a council from chat and the report link posts back to that conversation', async (t) => {
  const { p, home, chair, council } = fixture(t)
  const { origin, call } = ask(p, home, 'Run a dom council on https://github.com/o/r/pull/15209/files and give me the public link')

  const started = await call('council.convene', { council: 'Dom', proposal: 'https://github.com/o/r/pull/15209/files' })
  assert.equal(started.outcome, 'ok', JSON.stringify(started))
  const data = started.data as { council: string; session: string; watch: string }
  assert.equal(data.council, 'DomBot Council')
  assert.match(data.watch, /^https:\/\/pages\.example\.test\/w\/[A-Za-z0-9_-]{43}$/)
  const session = p.one('select council,phase from council_sessions where id=?', data.session)
  assert.equal(session.phase, 'assessing')
  assert.notEqual(session.council, council, 'a used sitting gets a fresh session in the same series')
  assert.equal(p.one("select json_extract(config,'$.series') s from councils where id=?", session.council).s, council)

  const busy = await call('council.convene', { council: 'DomBot Council', proposal: 'Another PR' })
  assert.equal(busy.outcome, 'failed')
  assert.match(busy.summary, /still working/)
  const missing = await call('council.convene', { council: 'Legal', proposal: 'x' })
  assert.match(missing.summary, /Councils here: DomBot Council/)

  deliverCouncilRequests(p)
  assert.equal(p.rows("select 1 from events where thread=? and kind='text' and json_extract(body,'$.conversationTurn')=?", home, origin).length, 0)

  const markdown = '# DomBot Council council: PR 15209\n\n_Draft._\n\n## Recommendation\n\nKeep it staging-only until the client identity is verified. '.padEnd(400, 'x') + '\n\n## Blockers\n\n- Verify the live connection flow.'
  const report = uuid()
  p.run('insert into council_reports values(?,?,1,?,?,?)', report, data.session, markdown, chair, Date.now())
  p.run('insert into council_briefs values(?,?)', report, JSON.stringify({ headline: 'Hold for staging', blockers: [] }))
  p.run("update council_sessions set phase='assessed' where id=?", data.session)
  deliverCouncilRequests(p)
  deliverCouncilRequests(p)

  const posts = p.rows("select author,json_extract(body,'$.text') text from events where thread=? and json_extract(body,'$.conversationTurn')=?", home, origin)
  assert.equal(posts.length, 1, 'posted exactly once')
  assert.equal(posts[0].author, chair)
  assert.match(posts[0].text, /Hold for staging/)
  assert.match(posts[0].text, /https:\/\/pages\.example\.test\/p\/[0-9a-f]{48}/)
  assert.ok(posts[0].text.includes(data.watch))
  assert.equal(p.one('select count(*) n from pages').n, 1)
})

test('a report becomes a valid public page', () => {
  const page = reportPage('# Council: big\n\n_Draft._\n\nLead paragraph that says what happened.\n\n## A\n\n' + 'y'.repeat(13000))
  assert.ok(pageBody.safeParse(page).success)
  assert.equal(page.title, 'Council: big')
  assert.equal(page.summary, 'Lead paragraph that says what happened.')
  assert.equal(page.sections.length, 4)
})
