import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { tempPack } from './fixtures/pack.ts'
const url = 'https://github.com/example/project/issues/7'
const plan = 'Ask Tally to assess ' + url
for (const followup of [false, true])
  test(
    'one issue travels Dibs to Tally to Bolt and both answers return once ' +
      (followup ? 'after approval' : 'on a direct ask'),
    async (t) => {
      const { p, threads } = tempPack(t, { agents: ['Dibs', 'Tally', 'Bolt'] })
      const owner = (thread: string) => p.one('select owner from threads where id=?', thread).owner
      const dibs = owner(threads.Dibs),
        tally = owner(threads.Tally),
        bolt = owner(threads.Bolt)
      if (followup) {
        const previous = p.message(threads.Dibs, 'Propose a triage plan.')
        p.run("update tasks set state='completed' where id=?", previous)
        p.event(threads.Dibs, previous, dibs, 'text', { text: plan })
      }
      const task = p.message(threads.Dibs, followup ? 'Yes.' : 'Triage the sidebar report. See ' + url)
      const calls: string[] = []
      const result = 'The sidebar needs a layout check.'
      const engine = new Engine(new Set([p]), async (method, args) => {
        assert.equal(method, 'provider')
        const first = !calls.includes(args.member)
        calls.push(args.member)
        const input =
          first && args.member === dibs
            ? { member: 'Tally', focus: 'recommendation', issueTarget: url }
            : first && args.member === tally
              ? { member: 'Bolt', focus: 'recommendation', topic: url, issueTarget: url }
              : undefined
        const delta = input
          ? {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: randomUUID(),
                  type: 'function',
                  function: { name: 'pack_team_consult', arguments: JSON.stringify(input) },
                },
              ],
            }
          : { role: 'assistant', content: result }
        if (!first)
          assert.ok(args.body.includes(result), JSON.stringify(JSON.parse(args.body).messages.slice(-1)).slice(-500))
        const chunk = (data: object, reason: string | null) =>
          'data: ' +
          JSON.stringify({
            id: 'fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'fixture',
            choices: [{ index: 0, delta: data, finish_reason: reason }],
          }) +
          '\n\n'
        return {
          type: 'text/event-stream',
          content: chunk(delta, null) + chunk({}, input ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
        }
      })
      for (const [actor, next, kind] of [
        [dibs, tally, 'question'],
        [tally, bolt, 'question'],
        [bolt, tally, 'answer'],
        [tally, dibs, 'answer'],
        [dibs, null, null],
      ]) {
        const job = p.claim()!
        assert.ok(job, JSON.stringify(p.rows('select owner,state from tasks')))
        assert.equal(job.owner, actor)
        await engine.run(p, job, new AbortController())
        if (!next) break
        const messages = p.rows(
          "select body from outbox where json_extract(body,'$.kind')=? and json_extract(body,'$.to')=?",
          kind,
          next,
        )
        assert.equal(
          messages.length,
          1,
          JSON.stringify(p.rows("select tool,outcome from kit_activity where tool='team.consult'")),
        )
        const message = JSON.parse(messages[0].body)
        assert.equal(message.from, actor)
        if (kind === 'question') assert.ok(message.text.includes(url))
        p.receive(next, p.one('select peer from agents where id=?', actor).peer, message)
        p.run("update outbox set state='persisted' where id=?", message.id)
      }
      assert.deepEqual(calls, [dibs, tally, bolt, tally, dibs])
      assert.equal(p.rows('select 1 from consultations where answer is not null').length, 2)
      assert.equal(p.rows('select 1 from cards').length, 0)
      assert.equal(p.one('select state from tasks where id=?', task).state, 'completed')
      assert.equal(
        p.one(
          "select json_extract(body,'$.text') text from events where task=? and author=? and kind='text'",
          task,
          dibs,
        ).text,
        result,
      )
    },
  )
