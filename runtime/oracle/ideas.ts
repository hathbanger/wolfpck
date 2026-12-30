import { randomUUID } from 'node:crypto'
import { sideById, startSide, type SideSession } from '../side-sessions.ts'
import { steerSide } from '../side-work.ts'
import type { Pack } from '../store.ts'
import { oracleRow } from './create.ts'
import { ideaById, MapRefused, type Idea } from './map.ts'

/** The strategist writes to an idea's own session, which starts with the first question. */
export function askIdea(
  p: Pack,
  task: { id: string; owner: string; thread: string },
  id: string,
  question: string,
): Idea {
  return p.tx(() => {
    const idea = ideaById(p, id)
    if (idea.state === 'merged') throw new MapRefused(`This idea was merged into ${idea.merged_into}. Ask that one.`)
    const side = idea.side ? sideById(p, idea.side) : undefined
    if (side) steerSide(p, side, task.owner, { text: question })
    else {
      const started = startSide(p, task, { goal: idea.name, brief: question, kind: 'idea' })
      p.run('update oracle_ideas set side=? where id=?', started.side.id, id)
    }
    return ideaById(p, id)
  })
}

/** The session of an idea the owner opens. If it has none yet, it starts from a job that ends at once. */
export function openIdea(p: Pack, id: string): SideSession {
  const idea = ideaById(p, id)
  if (idea.state === 'merged') throw new MapRefused('This idea was merged into another one. Talk to that one.')
  if (idea.side) return sideById(p, idea.side)!
  const { member, thread } = oracleRow(p)!
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, idea.name)
  const task = p.task(root, member, thread, idea.name, 'completed')
  const { side } = startSide(p, { id: task, owner: member, thread }, { goal: idea.name, kind: 'idea' })
  p.run('update oracle_ideas set side=? where id=?', side.id, id)
  return side
}
