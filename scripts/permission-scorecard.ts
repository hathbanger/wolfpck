// Measure how blocked agents get unblocked. Opens each Pack read-only, so it is safe beside a live server.
// node scripts/permission-scorecard.ts <packs directory> [--from <ISO time>] [--to <ISO time>] [--replay] [--json]
// --replay sorts the same cases by what the recorded refusals would lead to now. It reads no wording and changes nothing.
// For saved days use --compare <commit-or-date> [--date YYYY-MM-DD] [--store FILE].
import { compareIfRequested } from './harness-history.ts'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { mostBlocking, refusalFromKind, type RefusalCode } from '../runtime/authority/refusals.ts'

export function permissionScorecard(base: string, from: number, to: number, includeReplay = false) {
  const databases: DatabaseSync[] = []
  try {
    type Row = Record<string, any>
    type Reader = (sql: string, ...args: (string | number | null)[]) => Row[]
    const packs = new Map<string, Reader>()
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const file = join(base, entry.name, 'state.sqlite')
      if (!entry.isDirectory() || !existsSync(file)) continue
      const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
      databases.push(db)
      packs.set(entry.name, (sql, ...args) => db.prepare(sql).all(...args) as Row[])
    }
    const has = (rows: Reader, table: string) =>
      rows("select 1 from sqlite_schema where type='table' and name=?", table).length > 0
    const workshop = [...packs.values()].find((rows) => has(rows, 'workshop_permission_cases'))
    if (!workshop) return

    const middle = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1]
    const add = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
    const table = (counts: Map<string, number>) => Object.fromEntries([...counts].sort(([, a], [, b]) => b - a))

    let calls = 0
    let refused = 0
    for (const rows of packs.values()) {
      const [seen] = rows(
        "select count(*) n,coalesce(sum(outcome='denied'),0) denied from kit_activity where tool='workshop.permissions' and at>=? and at<?",
        from,
        to,
      )
      calls += seen.n
      refused += seen.denied
    }

    const cases = workshop(
      'select * from workshop_permission_cases where created>=? and created<? order by created',
      from,
      to,
    )
    const repairs = workshop("select case_id,before_state from workshop_permission_repairs where state='verified'")
    const fixed = new Set(repairs.map((row) => String(row.case_id)))
    // A repair saved the switch as it was. That is the only record of a past switch position.
    const wasOff = new Set(
      repairs
        .filter(({ before_state }) => JSON.parse(before_state).memberDenied || JSON.parse(before_state).packDisabled)
        .map((row) => String(row.case_id)),
    )
    const lookBack = 3 * 86_400_000

    /** The refusals on record for the agent a case is about, as they were when it opened. */
    function refusalsBefore(row: Row) {
      const pack = String(row.target_pack ?? row.source_pack)
      const member = String(row.target_member ?? row.source_member)
      const rows = packs.get(pack)
      if (!rows) return []
      const own = pack === row.source_pack && member === row.source_member
      const coded = has(rows, 'toolkit_refusals')
      return rows(
        `select a.id invocation,a.tool,a.at,f.kind${coded ? ',r.code' : ''} from kit_activity a join toolkit_failures f on f.invocation=a.id
      ${coded ? 'left join toolkit_refusals r on r.invocation=a.id' : ''}
      where a.actor='agent' and a.member=? and (? is null or a.root=?) and a.at<=? and a.at>? and a.tool not in ('workshop.permissions','toolkit.check','toolkit.list')
      order by a.at desc`,
        member,
        own ? row.source_root : null,
        own ? row.source_root : null,
        row.created,
        row.created - lookBack,
      ).map((one) => ({
        invocation: String(one.invocation),
        tool: String(one.tool),
        at: Number(one.at),
        task: '',
        detail: '',
        // Older records only say that a switch was off, not which one.
        code: (one.code ?? (one.kind === 'grant' ? 'member_off' : refusalFromKind(one.kind))) as RefusalCode,
      }))
    }

    const chosen = (row: Row) => {
      const recorded = refusalsBefore(row)
      const tool = row.target_resource ?? row.reported_resource
      return tool ? recorded.find((one) => one.tool === tool) : mostBlocking(recorded)
    }

    const waits: number[] = []
    let resumed = 0
    for (const row of cases) {
      if (!row.retried) continue
      const event = [...packs.values()]
        .flatMap((rows) =>
          rows(
            "select at from events where author='system' and json_extract(body,'$.permissionCase')=? and at>=?",
            row.id,
            row.retried - 5000,
          ),
        )
        .at(0)
      if (!event) continue
      resumed++
      const since = row.refused ?? chosen(row)?.at
      if (since) waits.push(event.at - since)
    }

    const score = {
      cases: cases.length,
      'cases with a verified fix': cases.filter((row) => fixed.has(row.id)).length,
      'verified fixes per case': Number(
        (cases.filter((row) => fixed.has(row.id)).length / Math.max(1, cases.length)).toFixed(3),
      ),
      'cases that could only inspect': cases.filter((row) => row.mode === 'inspect').length,
      'case tool calls': calls,
      'case tool refusals': refused,
      'jobs resumed after a fix': resumed,
      'median minutes from refusal to resumed job': waits.length ? Math.round(middle(waits) / 60_000) : null,
    }

    const switchOff = 'card, or a fix when the owner’s words clearly ask for it'
    const route = (row: Row) => {
      if (row.target_routes) return 'fix: the owner’s exact route command'
      if (row.target_kind === 'telegram_guest') return 'card: a Telegram guest'
      const one = chosen(row)
      if (wasOff.has(row.id)) return switchOff
      if (!one) return 'reason: no refusal on record, answered at once'
      if (['member_off', 'pack_off'].includes(one.code)) return switchOff
      if (one.code === 'bug') return 'Workshop: a recorded Wolfpack fault'
      return 'reason: ' + one.code
    }
    const replay = new Map<string, number>()
    if (includeReplay) for (const row of cases) add(replay, route(row))
    return { score, replay: table(replay) }
  } finally {
    for (const db of databases) db.close()
  }
}

if (import.meta.main) {
  compareIfRequested('permission')
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      replay: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  })
  const [base] = positionals
  if (!base) throw Error('Give the directory that holds the Packs.')
  const to = values.to ? Date.parse(values.to) : Date.now()
  const from = values.from ? Date.parse(values.from) : 0
  if (!(from < to)) throw Error('Choose a --from time earlier than --to.')

  const result = permissionScorecard(base, from, to, values.replay)
  if (!result) throw Error('No Pack here holds permission cases.')
  const { score, replay } = result
  if (values.json) console.log(JSON.stringify({ ...score, ...(values.replay && { replay }) }))
  else {
    console.table(score)
    if (values.replay) console.table(replay)
  }
}
