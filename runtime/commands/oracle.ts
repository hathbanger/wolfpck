import { z } from 'zod'
import { bindingSchema } from '../binding.ts'
import { createOracle, oracleRow, setOracleOn } from '../oracle/create.ts'
import { openIdea } from '../oracle/ideas.ts'
import { backdrops, type Backdrop } from '../oracle/backdrops.ts'
import * as map from '../oracle/map.ts'
import { showIdea } from '../oracle/opened.ts'
import {
  oracleSessionHistory,
  oracleSessions,
  sessionWorking,
  startOracleSession,
  strategistThread,
} from '../oracle/sessions.ts'
import { hasOracle, openOracle } from '../oracle/store.ts'
import { packAlphaContacts } from '../command-center-home.ts'
import { ownerEndsSide, showSide } from '../side-owner.ts'
import { ownerToSide } from '../side-work.ts'
import { uid, type Pack } from '../store.ts'
import { unhandled, type RuntimeContext } from './context.ts'

const owner: map.Author = { kind: 'owner' }
const words = (max: number) => z.string().trim().min(1).max(max)
const reason = words(600)
const goalFields = { name: words(80).optional(), meaning: words(1200).optional(), doneWhen: words(600).optional() }
const change = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('add'), name: words(80), summary: words(1200) }),
  z.strictObject({
    do: z.literal('edit'),
    id: z.uuid(),
    revision: z.number().int().min(1),
    name: words(80).optional(),
    summary: words(1200).optional(),
    needs: z
      .array(z.strictObject({ goal: z.uuid(), level: z.enum(map.needLevels), why: reason }))
      .max(12)
      .optional(),
    addFacts: z
      .array(z.strictObject({ kind: z.enum(map.factKinds), text: reason }))
      .max(12)
      .optional(),
    removeFacts: z.array(z.uuid()).max(20).optional(),
  }),
  z.strictObject({ do: z.literal('link'), id: z.uuid(), other: z.uuid(), kind: z.enum(map.linkKinds), why: reason }),
  z.strictObject({ do: z.literal('unlink'), id: z.uuid(), other: z.uuid(), kind: z.enum(map.linkKinds) }),
  z.strictObject({ do: z.literal('merge'), id: z.uuid(), into: z.uuid(), why: reason }),
  z.strictObject({ do: z.enum(['park', 'kill', 'bring_back']), id: z.uuid(), why: reason.optional() }),
  z.strictObject({ do: z.literal('add_goal'), name: words(80), meaning: words(1200), doneWhen: words(600) }),
  z.strictObject({
    do: z.literal('goal'),
    id: z.uuid(),
    ...goalFields,
    state: z.enum(['draft', 'confirmed', 'retired']).optional(),
  }),
])

function changeMap(store: Pack, input: z.infer<typeof change>) {
  switch (input.do) {
    case 'add':
      return map.addIdea(store, owner, input)
    case 'edit':
      return map.editIdea(store, owner, input.id, input.revision, input).idea
    case 'link':
      return map.linkIdeas(store, owner, input.id, input.other, input.kind, input.why)
    case 'unlink':
      return map.unlinkIdeas(store, owner, input.id, input.other, input.kind)
    case 'merge':
      return map.mergeIdeas(store, owner, input.id, input.into, input.why)
    case 'add_goal':
      return map.addGoal(store, owner, input)
    case 'goal':
      return map.changeGoal(store, owner, input.id, input)
    default:
      return map.moveIdea(
        store,
        owner,
        input.id,
        ({ park: 'parked', kill: 'killed', bring_back: 'open' } as const)[input.do],
        input.why,
      )
  }
}

/** A message sent twice, as after a lost connection, is one message. */
function tellStrategist(store: Pack, thread: string, key: string, text: string): string {
  const prior = store.rows(
    'select commands.result, tasks.thread from commands left join tasks on tasks.id=commands.result where commands.id=?',
    key,
  )[0]
  if (prior) {
    if (prior.thread !== thread) throw Error('That message request belongs to a different session.')
    return prior.result
  }
  const task = store.message(thread, text, false, undefined, false, undefined, undefined, undefined, {
    requestKey: key,
    peopleOwner: true,
  })
  store.run('insert into commands values(?,?)', key, task)
  return task
}

const chatPage = 60

function strategistChat(store: Pack, thread: string, before?: number) {
  const { member } = oracleRow(store)!
  const rows = store
    .rows(
      `select rowid seq,id,author,kind,json_extract(body,'$.text') text,at from events
        where ${oracleSessionHistory} and kind in ('text','error') and author in ('owner','system',?)
          and (?4 is null or rowid<?4) order by rowid desc limit ?`,
      thread,
      thread,
      member,
      before ?? null,
      chatPage,
    )
    .reverse()
  return {
    thread,
    entries: rows.map((row) => ({ ...row, author: row.author === member ? 'oracle' : row.author })),
    working: sessionWorking(store, thread),
  }
}

/**
 * Everything the owner does with a Pack's Oracle. Admin devices only, as for Chief. These are the only
 * commands that reach its store: the others look a Pack up in a list it is not in.
 */
export async function oracleCommands(
  rt: RuntimeContext,
  host: Pack,
  action: string,
  a: Record<string, any>,
): Promise<unknown> {
  if (!action.startsWith('oracle')) return unhandled
  const open = rt.engine.oracles.get(host)
  if (action === 'oracleSetting') {
    if (a.backdrop !== undefined) {
      if (!open) throw Error('This Pack’s Oracle is off.')
      open.run("insert or replace into owner_inputs values('backdrop',?)", z.enum(backdrops).parse(a.backdrop))
    }
    if (a.on === undefined) return setting(host, open)
    return z.boolean().parse(a.on) ? switchOn(rt, host, open, a) : switchOff(rt, host, open)
  }
  const store = open
  if (!store) throw Error('This Pack’s Oracle is off.')
  const session = () => strategistThread(store, a.session === undefined ? undefined : uid(a.session))
  switch (action) {
    case 'oracleMap': {
      const sessions = oracleSessions(store)
      return {
        ...setting(host, store),
        goals: map.listGoals(store),
        ...map.listIdeas(store, {
          text: a.text === undefined ? undefined : words(200).parse(a.text),
          limit: z.number().int().min(1).max(500).default(200).parse(a.limit),
          offset: z.number().int().min(0).default(0).parse(a.offset),
        }),
        needs: store.rows('select idea,goal,level from oracle_needs'),
        links: store.rows('select a,b,kind,why from oracle_links'),
        // Who is thinking right now, so the map can show it.
        working: store
          .rows(
            `select i.id from oracle_ideas i join side_sessions s on s.id=i.side
              where exists(select 1 from tasks t where t.thread=s.thread and t.state in ('queued','running'))`,
          )
          .map((row) => row.id),
        talking: sessions.some((session) => session.working),
        sessions,
      }
    }
    case 'oracleSession': {
      const key = uid(a.key)
      const source = a.source === undefined ? undefined : uid(a.source)
      return store.tx(() => ({ thread: startOracleSession(store, key, source) }))
    }
    case 'oracleIdea':
      return showIdea(store, uid(a.id))
    case 'oracleHistory':
      return {
        changes: map.history(store, {
          idea: a.id === undefined ? undefined : uid(a.id),
          before: z.number().int().optional().parse(a.before),
        }),
      }
    case 'oracleChange': {
      const input = change.parse(a.change)
      return store.tx(() => changeMap(store, input)) ?? null
    }
    case 'oracleChat': {
      const from = z.number().int().min(0).optional().parse(a.from)
      if (a.idea === undefined) return strategistChat(store, session(), from)
      const { side } = map.ideaById(store, uid(a.idea))
      return side ? showSide(store, side, from) : { entries: [], state: 'resting' }
    }
    case 'oracleMessage': {
      const key = uid(a.key)
      const text = rt.str(a.text)
      if (a.idea === undefined) return store.tx(() => ({ task: tellStrategist(store, session(), key, text) }))
      return store.tx(() => ({
        task: ownerToSide(store, openIdea(store, uid(a.idea)), key, text, { peopleOwner: true, connectedOwner: false }),
      }))
    }
    case 'oracleStop': {
      if (a.idea !== undefined) {
        const { side } = map.ideaById(store, uid(a.idea))
        return side ? ownerEndsSide(store, side, 'stop') : null
      }
      for (const { root } of store.rows(
        "select root from tasks where thread=? and state in ('queued','running')",
        session(),
      )) {
        store.cancel(root)
        rt.engine.stop(store, root)
      }
      return null
    }
  }
  return unhandled
}

const setting = (host: Pack, store?: Pack) => ({
  on: !!store,
  exists: hasOracle(host),
  ...(store && {
    // The Pack's own totals leave this out, so it is shown here.
    lastWeek: store.one(
      'select count(*) calls,coalesce(sum(total),0) tokens,coalesce(sum(cost),0) cost from model_usage where at>?',
      Date.now() - 7 * 86_400_000,
    ),
    backdrop: (store.rows("select value from owner_inputs where key='backdrop'")[0]?.value ?? 'plain') as Backdrop,
    name: store.one('select name from agents where id=?', oracleRow(store)!.member).name as string,
  }),
})

/** The model the owner picks, or else the one the Pack's lead wolf uses. */
function firstBinding(host: Pack, chosen: unknown) {
  if (chosen !== undefined) return bindingSchema.parse(chosen)
  const lead =
    packAlphaContacts(host).alpha?.member ??
    host.rows('select id from agents where id in (select id from active_agents) order by rowid limit 1')[0]?.id
  if (!lead) throw Error('Choose a model for the Oracle. This Pack has no wolf to copy it from.')
  return bindingSchema.parse(JSON.parse(host.one('select binding from agents where id=?', lead).binding))
}

function switchOn(rt: RuntimeContext, host: Pack, open: Pack | undefined, a: Record<string, unknown>) {
  if (open) return setting(host, open)
  const store = createOracle(host, words(40).default('Oracle').parse(a.name), firstBinding(host, a.binding))
  rt.engine.oracles.set(host, store)
  return setting(host, store)
}

/** The map and chats stay where they are. Nothing runs until it is switched on again. */
function switchOff(rt: RuntimeContext, host: Pack, open: Pack | undefined) {
  if (open) {
    if ([...rt.engine.active.values()].some((job) => job.p === open))
      throw Error('The Oracle is answering. Stop it or wait, then switch it off.')
    setOracleOn(open, false)
    rt.engine.oracles.delete(host)
    open.db.close()
  }
  return setting(host)
}
