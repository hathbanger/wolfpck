import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { useGoalReader, type GoalRead } from '../../runtime/authority/goal-reader.ts'
import { Engine } from '../../runtime/engine.ts'
import { readingTime } from '../../runtime/side-news.ts'
import { setSideSessions, sideById, sideState } from '../../runtime/side-sessions.ts'
import type { Pack } from '../../runtime/store.ts'
import { agentPrincipal, invoke } from '../../runtime/toolkit/host.ts'
import type { Principal } from '../../runtime/toolkit/session-policy.ts'
import { tempPack } from './pack.ts'

export type Call = (tool: string, input: Record<string, unknown>) => Promise<Record<string, any>>
/** The model of one step: what it does with its tools, and what it says. */
export type Step = (call: Call, prompt: string, c: Principal, images: unknown[]) => Promise<string> | string

// The rules and the request travel separately. A step sees both.
const given = (input: Record<string, unknown>) =>
  Object.values(input)
    .filter((value) => typeof value === 'string')
    .join('\n')

/** The model takes its time to read what it was given. Calls sent together have not. */
export const readIt = (p: Pack) => p.run('update side_sessions set given_at=given_at-?', readingTime)

export function sideFixture(t: TestContext, teammates: readonly string[] = []) {
  const pack = tempPack(t, { agents: ['Bolt', ...teammates] })
  setSideSessions(pack.p, true)
  let offered: string[] = []
  // How real goals are read is measured against live models by scripts/goal-eval.
  let read: GoalRead = async () => ({ met: true, missing: [] })
  return {
    pack,
    /** What the check of a return says from now on. */
    reads(next: GoalRead) {
      read = next
    },
    /** What the last step's model could call, as the engine offered it. */
    offered: () => offered,
    /** Hands over every message between agents, as the relay does. */
    deliver() {
      const { p } = pack
      for (let round = 0; round < 4; round++)
        for (const { body } of p.rows("select body from outbox where state='queued' order by rowid")) {
          const message = JSON.parse(body)
          p.run("update outbox set state='persisted' where id=?", message.id)
          if (message.kind === 'receipt') continue
          p.receive(message.to, p.one('select peer from agents where id=?', message.from).peer, message)
        }
    },
    get p() {
      return pack.p
    },
    thread: pack.threads.Bolt,
    ask: (text: string) => pack.p.message(pack.threads.Bolt, text),
    task: (id: string) => pack.p.one('select * from tasks where id=?', id),
    side: (id: string) => sideById(pack.p, id)!,
    state: (id: string) => sideState(pack.p, sideById(pack.p, id)!),
    /** Starts one from a finished job in the main chat. */
    async start(goal: string, more: Record<string, unknown> = {}) {
      let id = ''
      this.ask('Look after it: ' + goal)
      await this.run(async (call) => {
        const { data, summary } = await call('work.side', { action: 'start', goal, ...more })
        assert.ok(data?.id, summary)
        id = data.id
        return 'Started.'
      })
      return id
    },
    /** One step that only goes to sleep. */
    sleep(missing = 'Something has to happen', minutes = 5) {
      return this.run(async (call) => {
        const waiting = await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes }], missing })
        assert.equal(waiting.outcome, 'ok', waiting.summary)
        return 'Waiting.'
      })
    },
    /** The main session steers from a job of its own. */
    async steer(id: string, steer: Record<string, unknown>) {
      this.ask('Steer it')
      let answer: Record<string, any> = {}
      await this.run(async (call) => {
        answer = await call('work.side', { action: 'message', id, ...steer })
        return 'Steered.'
      })
      return answer
    },
    // The next job runs through the real engine and tools. Only the model is replaced, by the function given.
    async run(step: Step) {
      const { p } = pack
      useGoalReader(p, read)
      const job = p.claim()
      assert.ok(job, 'a job is ready')
      const { last } = p.one('select max(rowid) last from events')
      const turn = async (input: any) => {
        const id = randomUUID()
        input.reserve?.()
        input.opened?.(id, id)
        const { id: run } = p.one('select id from segments where task=? order by rowid desc limit 1', job.id)
        const others = p.rows('select id,name from roster_agents where id!=?', job.owner) as { id: string; name: string }[]
        const c = agentPrincipal(p, job, run, others)
        offered = (input.tools ?? []).map(({ name }: { name: string }) => name)
        readIt(p)
        const call: Call = async (tool, args) => {
          const result = await invoke(p, c, tool as never, args)
          readIt(p)
          return result
        }
        const text = await step(call, given(input), c, input.images ?? [])
        return { id, text, file: null, leaf: null, draft: undefined, usage: undefined }
      }
      await new Engine(new Set([p]), async () => ({ type: 'application/json', content: '{}' }), turn as never, {
        available: () => false,
        turn: (async () => assert.fail('No live account may be used')) as never,
        plainTurn: turn as never,
      }).run(p, job, new AbortController())
      const errors = p.rows("select body from events where task=? and kind='error' and rowid>?", job.id, last)
      assert.deepEqual(errors, [])
      return job
    },
  }
}

