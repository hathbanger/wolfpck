import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { connectedMessageIntent } from '../runtime/connected-message.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { reviewPerson } from '../runtime/people.ts'
import { Pack } from '../runtime/store.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, bindDiagnostics, invoke } from '../runtime/toolkit/host.ts'

const ask = 'Will you send our 12 hr report to Finch on Slack?'

test('a described report never becomes part of the Slack recipient', () => {
  for (const text of [ask, 'Send the 12-hour report to @finch via Slack.', 'Send our 12 hr report to me on Slack'])
    assert.equal(connectedMessageIntent(text, 'Nova'), undefined, text)
  assert.equal(connectedMessageIntent('Send my daily report to Finch on Slack')?.recipient, 'Finch')
  assert.equal(connectedMessageIntent('Send the report to Finch on Slack')?.recipient, 'Finch')
  assert.equal(connectedMessageIntent('Send my report to Finch on Telegram')?.recipient, 'Finch')
})

test('the owner’s request to send a described report reaches one People contact on Slack', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-named-report-'))
  const pack = new Pack(join(root, 'packs'), uuid(), 'Team')
  const sent: unknown[] = []
  bindDiagnostics(async (op, args) => {
    assert.equal(op, 'slackDirectMessage')
    sent.push(args)
    return { user: 'U0FINCH001', channel: 'D0FINCH001', ts: '1700000000.000100' }
  })
  t.after(() => {
    bindDiagnostics(async () => {
      throw Error('unbound')
    })
    pack.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const thread = pack.agent('Nova', 'Analyst', 'N', { provider: 'ollama', model: 'fixture' })
  const contact = (name: string, slack: string) =>
    reviewPerson(
      root,
      {
        action: 'save',
        fields: {
          name,
          aliases: ['Finch'],
          accounts: ['slack:' + slack],
          memberships: [{ pack: pack.id, context: '', email: '', telegram: '', github: '' }],
        },
      },
      [{ id: pack.id, name: 'Team' }],
    )
  contact('Fictional Finch', 'U0FINCH001')
  const send = async (options: { peopleOwner?: boolean; connectedOwner?: boolean }) => {
    const { id } = acceptConversationMessage(pack, thread, uuid(), ask, options, true)
    if (options.peopleOwner)
      pack.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'", id)
    pack.run("update tasks set state='running' where id=?", id)
    const segment = uuid()
    pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", segment, thread, id)
    const principal = agentPrincipal(pack, pack.one('select * from tasks where id=?', id), segment)
    assert.equal(sessionAllows(principal, 'connections.send'), false)
    const result = await invoke(pack, principal, 'slack.dm', {
      to: 'Finch',
      text: 'https://pages.example.test/p/report',
    })
    pack.run("update tasks set state='completed' where id=?", id)
    return result
  }
  const owner = { peopleOwner: true, connectedOwner: true }
  assert.equal((await send(owner)).outcome, 'ok')
  assert.deepEqual(sent, [{ pack: pack.id, input: { to: 'U0FINCH001', text: 'https://pages.example.test/p/report' } }])

  const restricted = await send({})
  assert.equal(restricted.outcome, 'denied')
  assert.match(restricted.summary, /personal chat/)
  assert.equal(sent.length, 1)
  contact('Other Finch', 'U0FINCH002')
  const unclear = await send(owner)
  assert.equal(unclear.outcome, 'failed')
  assert.match(unclear.summary, /Several people match/)
  assert.equal(sent.length, 1)
})
