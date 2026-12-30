import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { createOracle, oracleRow } from '../../runtime/oracle/create.ts'
import * as map from '../../runtime/oracle/map.ts'
import { sideById, sideTask, startSide } from '../../runtime/side-sessions.ts'
import type { Pack } from '../../runtime/store.ts'
import { agentPrincipal } from '../../runtime/toolkit/host.ts'
import { fixtureBinding, tempPack } from './pack.ts'

/** A Pack with its Oracle: the strategist and one idea's session, each in the middle of a job. */
export function oracleFixture(t: TestContext, of?: Pack) {
  const pack = tempPack(t, { agents: ['Bolt'] })
  const host = of ?? pack.p
  const store = createOracle(host, 'Sage', fixtureBinding)
  t.after(() => store.db.close())
  const { thread, member } = oracleRow(store)!
  const running = (p: Pack, task: string) => {
    p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
    const row = p.one('select * from tasks where id=?', task)
    const run = randomUUID()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, row.thread, row.id)
    return agentPrincipal(p, row, run)
  }
  const task = store.message(thread, 'What should we build?', true)
  const strategist = running(store, task)
  const idea = map.addIdea(store, { kind: 'strategist' }, { name: 'Undo', summary: 'Take back any action' })
  const { side } = startSide(store, store.one('select * from tasks where id=?', task) as never, { goal: 'Undo', kind: 'idea' })
  store.run('update oracle_ideas set side=? where id=?', side.id, idea.id)
  const ideaSession = running(store, sideTask(store, sideById(store, side.id)!).id)
  return { ...pack, host, store, thread, member, task, strategist, ideaSession, idea, side, running }
}
