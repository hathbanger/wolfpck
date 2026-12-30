import { randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'

export const needLevels = ['none', 'nice', 'helps', 'essential'] as const
export const factKinds = ['benefit', 'pitfall', 'unlock', 'cost', 'assumption', 'test', 'today'] as const
export const linkKinds = ['unlocks', 'needs', 'clashes', 'together'] as const
export type NeedLevel = (typeof needLevels)[number]
export type FactKind = (typeof factKinds)[number]
export type LinkKind = (typeof linkKinds)[number]

/** Who is changing the map. An idea's own session may change only that idea. */
export type Author = { kind: 'owner' } | { kind: 'strategist' } | { kind: 'idea'; idea: string }

export type Idea = {
  id: string
  name: string
  summary: string
  state: 'open' | 'parked' | 'killed' | 'merged' | 'made_real'
  reason: string | null
  side: string | null
  merged_into: string | null
  revision: number
  created: number
  updated: number
}
export type Goal = {
  id: string
  name: string
  meaning: string
  done_when: string
  state: 'draft' | 'confirmed' | 'retired'
}

export type Fact = { id: string; kind: FactKind; text: string; source: string | null; at: number }

/** The change was not made. The message says why, to whoever asked. */
export class MapRefused extends Error {}

const refuse = (message: string): never => {
  throw new MapRefused(message)
}

export const ideaById = (p: Pack, id: string): Idea =>
  (p.rows('select * from oracle_ideas where id=?', id)[0] as Idea | undefined) ??
  refuse('There is no such idea on the map.')

export const goalById = (p: Pack, id: string): Goal =>
  (p.rows('select * from oracle_goals where id=?', id)[0] as Goal | undefined) ??
  refuse('There is no such goal on the map.')

export const ideaOfSide = (p: Pack, side: string) =>
  p.rows('select * from oracle_ideas where side=?', side)[0] as Idea | undefined

function log(p: Pack, by: Author, what: string, on: { idea?: string; goal?: string; why?: string; before?: unknown }) {
  p.run(
    'insert into oracle_changes(idea,goal,author,what,why,before,at) values(?,?,?,?,?,?,?)',
    on.idea ?? null,
    on.goal ?? null,
    by.kind,
    what,
    on.why ?? null,
    on.before === undefined ? null : JSON.stringify(on.before),
    Date.now(),
  )
}

function touch(p: Pack, id: string) {
  p.run('update oracle_ideas set revision=revision+1,updated=? where id=?', Date.now(), id)
}

/** An idea that `by` may change. `revision` is the one they read, so a newer edit is never overwritten unseen. */
function editable(p: Pack, by: Author, id: string, revision?: number) {
  const idea = ideaById(p, id)
  if (by.kind === 'idea' && by.idea !== id)
    refuse('This session can change only its own idea. Propose a new idea instead.')
  if (idea.state === 'merged') refuse(`This idea was merged into ${idea.merged_into}. Change that one.`)
  if (revision !== undefined && revision !== idea.revision)
    refuse(`This idea changed since you read it. It is now at revision ${idea.revision}: read it again.`)
  return idea
}

const notFromIdea = (by: Author, what: string) => {
  if (by.kind === 'idea')
    refuse(`An idea's own session cannot ${what}. Say why it should in the idea, and the strategist decides.`)
}

export function addIdea(p: Pack, by: Author, idea: { name: string; summary: string }) {
  const id = randomUUID()
  const at = Date.now()
  p.run(
    'insert into oracle_ideas(id,name,summary,state,created,updated) values(?,?,?,?,?,?)',
    id,
    idea.name,
    idea.summary,
    'open',
    at,
    at,
  )
  log(p, by, 'added', { idea: id })
  if (by.kind === 'idea') log(p, by, 'proposed an idea', { idea: by.idea, why: idea.name })
  return ideaById(p, id)
}

/** `checked` says that whoever adds it really opened the source. Without that the fact is a guess. */
export type NewFact = { kind: FactKind; text: string; source?: string; checked?: boolean }
export type IdeaEdit = {
  name?: string
  summary?: string
  needs?: { goal: string; level: NeedLevel; why: string }[]
  addFacts?: NewFact[]
  removeFacts?: string[]
}

/** Edits an idea. Returns what was not taken as asked, so the author hears about it. */
export function editIdea(p: Pack, by: Author, id: string, revision: number | undefined, edit: IdeaEdit) {
  const idea = editable(p, by, id, revision)
  const notes: string[] = []
  if (edit.name !== undefined || edit.summary !== undefined) {
    p.run(
      'update oracle_ideas set name=?,summary=? where id=?',
      edit.name ?? idea.name,
      edit.summary ?? idea.summary,
      id,
    )
    log(p, by, 'reworded', { idea: id, before: { name: idea.name, summary: idea.summary } })
  }
  for (const need of edit.needs ?? []) {
    const goal = goalById(p, need.goal)
    const before = p.rows('select level,why,by_owner from oracle_needs where idea=? and goal=?', id, goal.id)[0]
    if (before?.by_owner && by.kind !== 'owner') {
      if (before.level === need.level) continue
      log(p, by, `disagrees: would say ${need.level}`, { idea: id, goal: goal.id, why: need.why })
      notes.push(
        `The owner set how much "${goal.name}" needs this to "${before.level}". It stays; your view is in the history.`,
      )
      continue
    }
    p.run(
      'insert into oracle_needs values(?,?,?,?,?) on conflict(idea,goal) do update set level=excluded.level,why=excluded.why,by_owner=excluded.by_owner',
      id,
      goal.id,
      need.level,
      need.why,
      Number(by.kind === 'owner'),
    )
    log(p, by, `set need to ${need.level}`, { idea: id, goal: goal.id, why: need.why, before })
  }
  for (const fact of edit.removeFacts ?? []) {
    const before =
      p.rows('select * from oracle_facts where id=? and idea=?', fact, id)[0] ?? refuse('This idea has no such fact.')
    p.run('delete from oracle_facts where id=?', fact)
    log(p, by, `removed a ${before.kind}`, { idea: id, before })
  }
  for (const fact of edit.addFacts ?? []) {
    const checked = !!fact.source && !!fact.checked
    if (fact.source && !checked)
      notes.push(`Saved as a guess, since this chat did not open ${fact.source}: ${fact.text}`)
    p.run(
      'insert into oracle_facts values(?,?,?,?,?,?)',
      randomUUID(),
      id,
      fact.kind,
      fact.text,
      checked ? fact.source! : null,
      Date.now(),
    )
    log(p, by, `added a ${fact.kind}`, { idea: id, why: fact.text })
  }
  touch(p, id)
  return { idea: ideaById(p, id), notes }
}

export function linkIdeas(p: Pack, by: Author, a: string, b: string, kind: LinkKind, why: string) {
  if (a === b) refuse('An idea cannot be linked to itself.')
  editable(p, by, a)
  if (ideaById(p, b).state === 'merged') refuse('The other idea was merged into another one. Link that one.')
  p.run(
    'insert into oracle_links values(?,?,?,?) on conflict(a,b,kind) do update set why=excluded.why',
    a,
    b,
    kind,
    why,
  )
  log(p, by, `linked: ${kind}`, { idea: a, why, before: { b } })
}

export function unlinkIdeas(p: Pack, by: Author, a: string, b: string, kind: LinkKind, why?: string) {
  editable(p, by, a)
  const before =
    p.rows('select * from oracle_links where a=? and b=? and kind=?', a, b, kind)[0] ?? refuse('There is no such link.')
  p.run('delete from oracle_links where a=? and b=? and kind=?', a, b, kind)
  log(p, by, `unlinked: ${kind}`, { idea: a, why, before })
}

/** Parks, kills or brings back an idea. Nothing is deleted, so each can be undone in one step. */
export function moveIdea(p: Pack, by: Author, id: string, state: 'open' | 'parked' | 'killed', why?: string) {
  const what = { open: 'bring an idea back', parked: 'park an idea', killed: 'kill an idea' }[state]
  notFromIdea(by, what)
  const idea = ideaById(p, id)
  if (idea.state === state) return idea
  if (idea.state === 'made_real') refuse('This idea is already real work.')
  if (state === 'killed' && !why?.trim()) refuse('Say why this idea dies. The reason stays with it.')
  p.run(
    'update oracle_ideas set state=?,reason=?,merged_into=null where id=?',
    state,
    state === 'open' ? null : (why ?? null),
    id,
  )
  log(p, by, { open: 'brought back', parked: 'parked', killed: 'killed' }[state], {
    idea: id,
    why,
    before: { state: idea.state, reason: idea.reason },
  })
  touch(p, id)
  return ideaById(p, id)
}

/** Folds one idea into another. The merged one keeps everything it had, so bringing it back undoes this. */
export function mergeIdeas(p: Pack, by: Author, from: string, into: string, why: string) {
  notFromIdea(by, 'merge ideas')
  if (from === into) refuse('Pick two different ideas.')
  const source = editable(p, by, from)
  const target = editable(p, by, into)
  if (source.state === 'made_real') refuse('This idea is already real work.')
  if (target.state !== 'open') refuse('Bring the other idea back first.')
  p.run("update oracle_ideas set state='merged',merged_into=?,reason=? where id=?", into, why, from)
  log(p, by, 'merged away', { idea: from, why, before: { state: source.state, into } })
  log(p, by, `took in ${source.name}`, { idea: into, why })
  touch(p, from)
  touch(p, into)
  return target
}

export function addGoal(p: Pack, by: Author, goal: { name: string; meaning: string; doneWhen: string }) {
  notFromIdea(by, 'add goals')
  const id = randomUUID()
  p.run('insert into oracle_goals values(?,?,?,?,?,?)', id, goal.name, goal.meaning, goal.doneWhen, 'draft', Date.now())
  log(p, by, 'drafted a goal', { goal: id })
  return goalById(p, id)
}

/** Only the owner changes a goal once it exists, or says that it stands. */
export function changeGoal(
  p: Pack,
  by: Author,
  id: string,
  change: { name?: string; meaning?: string; doneWhen?: string; state?: Goal['state'] },
) {
  if (by.kind !== 'owner') refuse('Only the owner can confirm or change a goal.')
  const goal = goalById(p, id)
  p.run(
    'update oracle_goals set name=?,meaning=?,done_when=?,state=? where id=?',
    change.name ?? goal.name,
    change.meaning ?? goal.meaning,
    change.doneWhen ?? goal.done_when,
    change.state ?? goal.state,
    id,
  )
  log(p, by, change.state && change.state !== goal.state ? change.state : 'reworded', { goal: id, before: goal })
  return goalById(p, id)
}

const contains = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`

/** Every idea in brief, newest change first. With `text`, only those that mention it anywhere. */
export function listIdeas(
  p: Pack,
  options: { text?: string; states?: Idea['state'][]; limit?: number; offset?: number } = {},
) {
  const states = JSON.stringify(options.states ?? ['open', 'parked', 'killed', 'merged', 'made_real'])
  const like = options.text ? contains(options.text) : null
  const where = `state in (select value from json_each(?)) and (?2 is null or name like ?2 escape '\\' or summary like ?2 escape '\\'
    or reason like ?2 escape '\\' or id in (select idea from oracle_facts where text like ?2 escape '\\'))`
  const query = where.replace('json_each(?)', 'json_each(?1)')
  return {
    total: p.one(`select count(*) n from oracle_ideas where ${query}`, states, like).n as number,
    ideas: p.rows(
      `select * from oracle_ideas where ${query} order by updated desc,rowid desc limit ?3 offset ?4`,
      states,
      like,
      options.limit ?? 50,
      options.offset ?? 0,
    ) as Idea[],
  }
}

export const listGoals = (p: Pack) =>
  p.rows('select id,name,meaning,done_when,state from oracle_goals order by created,rowid') as Goal[]

export function readIdea(p: Pack, id: string) {
  return {
    ...ideaById(p, id),
    needs: p.rows('select goal,level,why,by_owner from oracle_needs where idea=? order by rowid', id),
    facts: p
      .rows('select id,kind,text,source,at from oracle_facts where idea=? order by rowid', id)
      .map((fact) => ({ ...(fact as Fact), checked: fact.source !== null })),
    links: p.rows('select a,b,kind,why from oracle_links where ?1 in (a,b) order by rowid', id),
  }
}

export const history = (p: Pack, on: { idea?: string; before?: number; limit?: number } = {}) =>
  p.rows(
    'select * from oracle_changes where (?1 is null or idea=?1) and (?2 is null or id<?2) order by id desc limit ?3',
    on.idea ?? null,
    on.before ?? null,
    on.limit ?? 50,
  )
