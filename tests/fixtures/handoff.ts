import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { trackConversationWork } from '../../runtime/conversation-work.ts'
import { Engine } from '../../runtime/engine.ts'
import { settleWaitingTeams } from '../../runtime/parallel-consultations.ts'
import type { Row, ToolId } from '../../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../../runtime/toolkit/host.ts'
import { mount } from '../../runtime/toolkit/sources.ts'
import { tempDir, tempPack } from './pack.ts'

export const passing = "import test from 'node:test'\ntest('works', () => {})\n"

export function project(t: TestContext) {
  const root = join(realpathSync(tempDir(t)), 'project')
  mkdirSync(root)
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: root,
      encoding: 'utf8',
    })
  git('init', '-q')
  writeFileSync(join(root, '.gitignore'), 'dist\n')
  writeFileSync(join(root, 'check.test.mjs'), passing)
  git('add', '.')
  git('commit', '-qm', 'start')
  return { root, git }
}


export async function handoff(t: TestContext, others: string[] = []) {
  const { root } = project(t)
  const { p, threads } = tempPack(t, { agents: ['Lead', 'Worker', ...others] })
  await mount(p, root)
  p.run('update pack_workspace set homebase=? where id=1', root)
  const agent = (name: string) =>
    p.one('select a.id,a.peer from agents a join threads h on h.owner=a.id where h.id=?', threads[name])
  const lead = agent('Lead'),
    worker = agent('Worker')
  const request = 'Fix the failing chart test.'
  const id = p.tx(() => trackConversationWork(p, threads.Lead, p.message(threads.Lead, request), request))
  const start = (task: Row, teammates: { id: string; name: string }[] = []) => {
    const run = uuid()
    p.run(
      'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
      run,
      task.thread,
      task.id,
      JSON.stringify({ workspace: { homebase: root } }),
    )
    return agentPrincipal(p, task, run, teammates)
  }
  const claim = () => p.tx(() => p.claim())!
  const asked = await invoke(p, start(claim(), [{ id: worker.id, name: 'Worker' }]), 'team.consult', {
    member: 'Worker',
    topic: request,
    focus: 'review',
    success: 'The chart test passes.',
  })
  assert.equal(asked.outcome, 'ok', asked.summary)
  const { child } = p.one('select child from consultations where continuation=?', id)
  const question = JSON.parse(
    p.one(
      "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
      child,
    ).body,
  )
  p.receive(worker.id, lead.peer, question)
  p.run("update outbox set state='persisted' where id=?", question.id)
  const running = claim()
  assert.equal(running.id, child)
  const principal = start(
    running,
    others.map((name) => ({ id: agent(name).id, name })),
  )
  const run = (command: string, args: string[]) =>
    invoke(p, principal, 'computer.run', { command, args, location: 'workspace' })
  const finish = async () => {
    const reply = {
      ...question,
      id: uuid(),
      kind: 'answer',
      from: question.to,
      to: question.from,
      parent: question.id,
      text: 'The chart test passes.',
    }
    p.tx(() => {
      p.finish(running, 'completed')
      p.queue(reply)
    })
    p.receive(lead.id, worker.peer, reply)
    p.run("update outbox set state='persisted' where id=?", reply.id)
    p.tx(() => settleWaitingTeams(p))
    let prompt = ''
    const engine = new Engine(new Set([p]), async (_operation, args) => {
      prompt = JSON.stringify(JSON.parse(args.body).messages)
      const chunk = (delta: object, finish_reason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n'
      return {
        type: 'text/event-stream',
        content:
          chunk({ role: 'assistant', content: 'The chart test is fixed.' }, null) +
          chunk({}, 'stop') +
          'data: [DONE]\n\n',
      }
    })
    const resumed = claim()
    assert.equal(resumed.id, id)
    await engine.run(p, resumed, new AbortController())
    assert.ok(prompt, JSON.stringify(p.rows("select body from events where task=? and kind='error'", id)))
    return prompt.replaceAll('\\"', '"')
  }
  return { p, root, lead, id, child, run, call: (tool: ToolId, input: Row) => invoke(p, principal, tool, input), finish }
}

