// Judge recorded decisions without starting the Pack, migrating it, dispatching tools or metering a live task.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { contextExpiredFunction, expiredTaskFunction } from '../runtime/source-context.ts'
import type { Pack } from '../runtime/store.ts'
import { connectWorkshop } from '../runtime/workshop/workspace.ts'
import { directOffer } from '../runtime/toolkit/adapters.ts'
import { KitError, prAction, prTool, toolId, type Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, checkAccessPolicy } from '../runtime/toolkit/host.ts'
import { selectTaskBinding } from '../runtime/turn/select-binding.ts'
import { replayPromptSize } from '../runtime/turn/prompt.ts'
import { permissionScorecard } from './permission-scorecard.ts'
import { readModel, replayGoal, replayQuestion, type Reader } from './harness-eval/replay-model.ts'

type Diff = { task: string; before: string | number; after: string | number; tool?: string; overruled?: boolean }
class Decisions {
  total = 0
  compared = 0
  changed = 0
  skipped: Record<string, number> = {}
  examples: Diff[] = []
  #limit: number
  constructor(limit: number) {
    this.#limit = limit
  }
  skip(reason: string) {
    this.total++
    this.skipped[reason] = (this.skipped[reason] ?? 0) + 1
  }
  compare(row: Diff) {
    this.total++
    this.compared++
    if (row.before === row.after) return
    this.changed++
    if (this.examples.length < this.#limit) this.examples.push(row)
  }
}

class Mutation extends Error {}
function openPack(base: string, id: string) {
  const dir = join(base, id)
  const db = new DatabaseSync(join(dir, 'state.sqlite'), { readOnly: true, timeout: 5000 })
  db.exec('pragma query_only=ON')
  db.function('expired_task', expiredTaskFunction(db))
  db.function('context_expired', contextExpiredFunction(db))
  const cache = new Map<string, StatementSync>()
  function statement(q: string) {
    const cached = cache.get(q)
    if (cached) return cached
    const next = db.prepare(q)
    if (cache.size < 512) cache.set(q, next)
    return next
  }
  const rows: Pack['rows'] = (q, ...args) => statement(q).all(...args)
  const one: Pack['one'] = (q, ...args) => {
    const row = statement(q).get(...args)
    if (!row) throw Error('Missing Pack record')
    return row
  }
  const stop = () => {
    throw new Mutation()
  }
  // The Pack constructor installs migrations, writable stores, recovery and maintenance timers.
  return { id, dir, db, one, rows, run: stop, tx: stop } as unknown as Pack
}

// PR interfaces leave receipts under the execution tool. A missing action
// cannot distinguish an existing PR operation from opening a new one.
export function directlyOffered(direct: ReadonlySet<string>, tool: string, action?: string) {
  if (direct.has(tool)) return true
  if (tool !== 'github.pull_request') return false
  const unified = direct.has(prTool)
  if (unified && action && ['inspect', 'check', 'update'].includes(action)) return true
  const split = [...direct].map(prAction).filter(Boolean)
  if (!action) return unified || split.length ? undefined : false
  return split.some((variant) => variant === action)
}

function tools(p: Pack, from: number, to: number, permission: Decisions, offer: Decisions) {
  let segment: string | undefined
  let hasToolContext = false
  let principal: ReturnType<typeof agentPrincipal> | undefined
  let direct: Set<string> | undefined
  const calls = p.db.prepare(`select a.run,a.tool,a.outcome,a.member,s.task,r.code,
    coalesce(w.action,case when json_valid(i.input) then json_extract(i.input,'$.action') end) action,
    case when json_valid(i.input) then i.input end input
    from kit_activity a left join segments s on s.id=a.run
    left join toolkit_refusals r on r.invocation=a.id
    left join toolkit_failure_inputs i on i.invocation=a.id
    left join watch_work_steps w on w.invocation=a.id
    where a.actor='agent' and a.at>=? and a.at<? order by a.run,a.at,a.rowid`)
  // Finish the SQLite read before running policy checks. A cursor open for a week of
  // replay can otherwise pin the live server's WAL for minutes.
  const bounds = p.one('select min(at) first,max(at) last from kit_activity where at>=? and at<?', from, to)
  if (bounds.first == null) return
  const batch = 6 * 3600000
  function* activity() {
    for (let start = bounds.first; start <= bounds.last; start += batch)
      yield* calls.all(start, Math.min(start + batch, to)) as Row[]
  }
  for (const a of activity()) {
    if (segment !== a.run || (principal && principal.member !== a.member)) {
      segment = a.run
      principal = undefined
      hasToolContext = false
      direct = undefined
      if (a.task) {
        const task = p.rows(
          'select * from tasks where id=? and owner=? and not context_expired(id)',
          a.task,
          a.member,
        )[0]
        if (task) {
          try {
            const context = JSON.parse(
              p.one("select json_extract(manifest,'$.toolContext') scope from segments where id=?", a.run).scope,
            )
            hasToolContext = !!context
            const roster = (ids?: string[]) =>
              ids?.length
                ? p
                    .rows(
                      'select id,name from roster_agents where id in(select value from json_each(?))',
                      JSON.stringify(ids),
                    )
                    .map(({ id, name }) => ({ id, name }))
                : []
            principal = agentPrincipal(p, task, a.run, roster(context?.consult), roster(context?.handoff))
            principal.swarmRole = context?.swarmRole
          } catch (error) {
            if (!missing(error)) throw error
          }
          if (principal) {
            try {
              direct = directOffer(p, principal, task.input)
            } catch (error) {
              if (!missing(error)) throw error
            }
          }
        }
      }
    }
    if (
      principal &&
      !hasToolContext &&
      ['team.consult', 'team.leave_message', 'work.swarm_read', 'work.swarm_post', 'work.swarm_wait'].includes(a.tool)
    ) {
      permission.skip('missing turn roster')
      offer.skip('missing turn roster')
      continue
    }
    const reason = a.task ? 'unavailable context' : 'no retained segment'
    if (!direct) offer.skip(reason)
    else {
      const covered = directlyOffered(direct, a.tool, a.action)
      if (covered === undefined) offer.skip('missing PR action')
      else
        offer.compare({
          task: a.task,
          tool: a.tool,
          before: 'used',
          after: covered ? 'used' : 'outside direct offer',
        })
    }
    if (!principal) {
      permission.skip(reason)
      continue
    }
    if (
      a.outcome === 'denied' &&
      a.code &&
      !['member_off', 'pack_off', 'teammate_off', 'plugin_off', 'job_scope', 'owner_hold', 'lead_limit'].includes(
        a.code,
      )
    ) {
      permission.skip('not an access refusal')
      continue
    }
    if (!['ok', 'denied'].includes(a.outcome)) {
      permission.skip('no definitive outcome')
      continue
    }
    let id
    try {
      id = toolId(a.tool)
    } catch {
      permission.skip('tool unavailable')
      continue
    }
    let after = 'allowed'
    try {
      checkAccessPolicy(p, principal, id, a.input ? JSON.parse(a.input) : undefined)
    } catch (error) {
      if (!(error instanceof KitError)) throw error
      if (error.outcome !== 'denied') {
        permission.skip('stale or ineligible')
        continue
      }
      after = 'denied' + (a.code && error.refusal ? '/' + error.refusal.code : '')
    }
    const before = a.outcome === 'ok' ? 'allowed' : 'denied' + (a.code ? '/' + a.code : '')
    permission.compare({ task: a.task, tool: a.tool, before, after })
  }
}

function missing(error: unknown) {
  return error instanceof Mutation || (error instanceof Error && error.message === 'Missing Pack record')
}

function bindings(p: Pack, from: number, to: number, decisions: Decisions) {
  for (const row of p.rows(
    `select u.task,u.provider,u.model,u.tier from model_usage u
    where u.at>=? and u.at<? and u.surface in ('task','build','handoff') order by u.at`,
    from,
    to,
  )) {
    const t = p.rows('select * from tasks where id=? and not context_expired(id)', row.task)[0]
    if (!t) {
      decisions.skip('unavailable task')
      continue
    }
    try {
      const { binding, tier, placement, recovery } = selectTaskBinding({ p, t })
      if (placement?.kind === 'held' || recovery?.kind === 'held') {
        decisions.skip('held')
        continue
      }
      decisions.compare({
        task: t.id,
        before: [row.provider, row.model, row.tier].join('/'),
        after: [binding.provider, binding.model, tier].join('/'),
      })
    } catch (error) {
      if (!missing(error)) throw error
      decisions.skip(error instanceof Mutation ? 'route would need persistence' : 'unavailable selection')
    }
  }
}

function prompts(p: Pack, from: number, to: number, decisions: Decisions) {
  for (const row of p.rows(
    `select s.task,json_extract(s.manifest,'$.promptMeasure') measure
    from segments s left join (select run,min(at) at from kit_activity group by run) k on k.run=s.id
    where coalesce(json_extract(s.manifest,'$.promptMeasure.at'),k.at)>=?
    and coalesce(json_extract(s.manifest,'$.promptMeasure.at'),k.at)<? order by s.rowid`,
    from,
    to,
  )) {
    if (!row.measure) {
      decisions.skip('no recorded sizes')
      continue
    }
    const result = replayPromptSize(JSON.parse(row.measure))
    if (!result) decisions.skip('would need original history')
    else decisions.compare({ task: row.task, ...result })
  }
}

type Options = { from: number; to: number; limit: number; sample: number; model?: string }
export async function replay(base: string, options: Options, reader: Reader = readModel) {
  const { from, to, limit, sample, model } = options
  if (!(from < to)) throw Error('Choose a --from time earlier than --to.')
  if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(sample) || sample < 0)
    throw Error('Choose non-negative integer limits.')
  if (sample && !model) throw Error('Choose --model explicitly with --sample.')
  const decisions = {
    permission: new Decisions(limit),
    offer: new Decisions(limit),
    binding: new Decisions(limit),
    prompt: new Decisions(limit),
    question: new Decisions(limit),
    goal: new Decisions(limit),
  }
  const sampling = {
    requestedPerType: sample,
    provider: sample ? 'codex-account' : null,
    model: model ?? null,
    question: 0,
    goal: 0,
    overruled: 0,
  }
  const packs: Pack[] = []
  try {
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !existsSync(join(base, entry.name, 'state.sqlite'))) continue
      packs.push(openPack(base, entry.name))
    }
    // Register the same Workshop relationships as a serving process. This only links readers in memory.
    connectWorkshop(new Set(packs))
    for (const p of packs) {
      tools(p, from, to, decisions.permission, decisions.offer)
      bindings(p, from, to, decisions.binding)
      prompts(p, from, to, decisions.prompt)
    }
    if (!packs.length) throw Error('No Pack databases found.')
    for (const kind of ['question', 'goal'] as const) {
      const sql =
        kind === 'question'
          ? `select c.id,c.task,c.state,e.rowid position,json_extract(c.scope,'$.screen.decision') screen
        from cards c join events e on e.task=c.task and e.kind='card' and json_extract(e.body,'$.id')=c.id
        where c.kind='input' and e.at>=? and e.at<? and not exists(select 1 from hidden_messages where event=e.id)`
          : `select id,task,rowid position from events where author='system' and kind='goal_assessment' and at>=? and at<?
        and not exists(select 1 from hidden_messages where event=events.id)`
      // UUID order is reproducible and does not exhaust the sample in the busiest Pack.
      const rows = packs
        .flatMap((p) => p.rows(sql, from, to).map((row) => ({ row, p })))
        .sort((a, b) => a.row.id.localeCompare(b.row.id))
      for (const { row, p } of rows) {
        const d = decisions[kind]
        if (row.screen && row.state === 'submitted') sampling.overruled++
        if (!sample || !model) {
          d.skip('model sampling off')
          continue
        }
        if (sampling[kind] >= sample) {
          d.skip('outside sample')
          continue
        }
        const beforeRead = sampling[kind]
        const read: Reader = async (...args) => {
          sampling[kind]++
          return reader(...args)
        }
        try {
          const diff = await (kind === 'question' ? replayQuestion : replayGoal)(p, row, model, read)
          if (diff) {
            if (sampling[kind] === beforeRead) sampling[kind]++
            d.compare(diff)
          } else d.skip('missing, expired or ineligible evidence')
        } catch (error) {
          if (missing(error)) d.skip('unavailable context')
          else if (error instanceof Error && error.message === 'Provider unavailable') d.skip('provider unavailable')
          else throw error
        }
      }
    }
  } finally {
    for (const p of packs) p.db.close()
  }
  const permission = permissionScorecard(base, from, to, true)
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    packs: packs.length,
    sampling,
    decisions,
    permissionScorecard: permission ? { ...permission.score, replay: permission.replay } : null,
  }
}

if (import.meta.main) {
  const {
    values,
    positionals: [base],
  } = parseArgs({
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      limit: { type: 'string' },
      sample: { type: 'string' },
      model: { type: 'string' },
      json: { type: 'boolean' },
    },
  })
  if (!base || !values.from || !values.to) throw Error('Give the Packs directory and --from and --to ISO times.')
  const report = await replay(base, {
    from: Date.parse(values.from),
    to: Date.parse(values.to),
    limit: Number(values.limit ?? 5),
    sample: Number(values.sample ?? 0),
    model: values.model,
  })
  if (values.json) console.log(JSON.stringify(report))
  else {
    console.log(report.from, report.to, report.packs, 'Packs', report.sampling)
    console.table(
      Object.entries(report.decisions).map(([decision, d]) => ({
        decision,
        total: d.total,
        compared: d.compared,
        changed: d.changed,
        skipped: d.total - d.compared,
      })),
    )
    for (const [decision, d] of Object.entries(report.decisions)) {
      if (Object.keys(d.skipped).length) console.log(decision, 'skipped', d.skipped)
      if (d.examples.length) console.table(d.examples.map((example) => ({ decision, ...example })))
    }
    if (report.permissionScorecard) console.table(report.permissionScorecard.replay)
  }
}
