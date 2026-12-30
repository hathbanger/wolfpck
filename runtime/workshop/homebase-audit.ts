import { lstat, opendir, realpath } from 'node:fs/promises'
import { worktreePreview } from './worktree-preview.ts'
import { randomInt } from 'node:crypto'
import { join } from 'node:path'
import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import { frontierModel } from '../team-tailor.ts'
import { personalIdentity, renameFactoryMember } from './crew.ts'

export type CleanupFinding = { title: string; evidence: string; next: string }
type Report = { checked: number; findings: CleanupFinding[] | null }

const day = 24 * 60 * 60 * 1000
const lockfiles = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']
const outputs = ['coverage', '.turbo', '.next/cache', '.pytest_cache', '.ruff_cache']
const previousRole = 'Review cleanup opportunities with the owner. Verify findings before recommending changes. Automatic scans are local and read-only.'
const auditorRole = previousRole + ' Talk through the audit results in chat. Lead with what went well, use occasional dry auditor banter, and make the next step specific. Treat a cleanup opportunity as a finding and only claim a cleanup was completed when you have evidence.'

async function metadata(file: string) {
  try { return await lstat(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
}

export async function inspectHomebase(home: string, active?: ReadonlySet<string>): Promise<CleanupFinding[]> {
  if (await realpath(home) !== home || !(await lstat(home)).isDirectory())
    throw Error('Homebase is unavailable')
  const findings: CleanupFinding[] = []
  const packageLocks = (await Promise.all(lockfiles.map(async file =>
    (await metadata(join(home, file)))?.isFile() ? file : null,
  ))).filter(Boolean)
  if (packageLocks.length > 1) findings.push({
    title: 'Overlapping package lockfiles',
    evidence: packageLocks.join(', '),
    next: 'Check which package manager the build uses and whether the other lockfiles are still needed.',
  })

  const generated: string[] = []
  for (const path of outputs) {
    const parts = path.split('/')
    if (parts.length > 1 && !(await metadata(join(home, parts[0])))?.isDirectory()) continue
    if ((await metadata(join(home, path)))?.isDirectory()) generated.push(path)
  }
  if (generated.length) findings.push({
    title: 'Build and test caches',
    evidence: generated.join(', '),
    next: 'Check which directories are reproducible and whether any active work still needs them.',
  })

  let scratch = 0
  let patches = 0
  for await (const entry of await opendir(home)) {
    if (entry.isDirectory() && /^\.(?:verify\d|.*-proof-)/.test(entry.name)) scratch++
    if (entry.isFile() && /\.(?:patch|diff)$/.test(entry.name)) patches++
  }
  if (scratch) findings.push({
    title: 'Temporary verification directories',
    evidence: `${scratch} verification ${scratch === 1 ? 'directory' : 'directories'} at the homebase root`,
    next: 'Check whether the proof runs are finished and whether their evidence needs archiving.',
  })
  if (patches) findings.push({
    title: 'Patch files at the homebase root',
    evidence: `${patches} .patch or .diff ${patches === 1 ? 'file' : 'files'}`,
    next: 'Check whether these patches were applied or are still part of an active handoff.',
  })

  const build = join(home, '.build')
  if ((await metadata(build))?.isDirectory()) {
    let bundles = 0
    for await (const entry of await opendir(build)) {
      if (entry.isDirectory() && entry.name.startsWith('mac-') &&
          (await metadata(join(build, entry.name, 'Wolfpack.app')))?.isDirectory()) bundles++
    }
    if (bundles > 2) findings.push({
      title: 'Retained Wolfpack builds',
      evidence: `${bundles} Wolfpack.app bundles in .build/mac-*`,
      next: 'Identify the builds used for rollback or verification before pruning older copies.',
    })
  }
  const registry = await worktreePreview(home, active)
  if (registry) findings.push(registry)
  return findings
}

export function installHomebaseAuditor(workshop: Pack) {
  workshop.db.exec(`
    create table if not exists homebase_auditor(id integer primary key check(id=1), thread text not null references threads);
    create table if not exists homebase_audit_reports(home text primary key, checked integer not null, findings text not null, announced text);
  `)
  workshop.tx(() => {
    const registered = workshop.rows('select t.owner from homebase_auditor a join threads t on t.id=a.thread')[0]
    if (registered) {
      renameFactoryMember(workshop, registered.owner, 'Midge', 'Sweep')
      workshop.run('update agents set role=? where id=? and role=?', auditorRole, registered.owner, previousRole)
      return
    }
    const existing = personalIdentity(workshop, ['Sweep', 'Midge'], [auditorRole, previousRole])
    if (existing) {
      workshop.run('insert into homebase_auditor values(1,?)', existing.thread)
      renameFactoryMember(workshop, existing.owner, 'Midge', 'Sweep')
      return
    }
    const names = new Set(workshop.rows('select lower(name) name from active_agents').map(row => row.name))
    let name = 'Sweep'
    for (let suffix = 2; names.has(name.toLowerCase()); suffix++) name = 'Sweep ' + suffix
    const thread = workshop.agent(name, auditorRole, 'A', { provider: 'codex-account', model: frontierModel })
    workshop.run('update agents set color=?,pattern=? where id=(select owner from threads where id=?)', 'ice', 'blaze', thread)
    workshop.run('insert into homebase_auditor values(1,?)', thread)
  })
}

export function auditorThread(workshop: Pack): string | undefined {
  return workshop.rows('select a.thread from homebase_auditor a join active_threads t on t.id=a.thread')[0]?.thread
}

function homebases(packs: Set<Pack>) {
  const homes = new Map<string, Pack[]>()
  for (const pack of packs) {
    const home = storedWorkspace(pack).homebase
    if (!home) continue
    const members = homes.get(home) ?? []
    members.push(pack)
    homes.set(home, members)
  }
  return homes
}

function readReports(workshop: Pack) {
  return new Map(workshop.rows('select home,checked,findings,announced from homebase_audit_reports').map(row => [row.home as string, row]))
}

function personalChats(pack: Pack) {
  return pack.rows(`select h.id,a.name from app_threads h join active_agents a on a.id=h.owner
    where h.peer is null and h.id not in (select id from groups) order by a.name`)
}

function auditOpening(workshop: Pack, thread: string, unavailable: number, opportunities: number, resolved: number) {
  const options = unavailable
    ? ['The clipboard came back with a few gaps.', 'A few corners were out of reach.', 'Field notes are in, with a few blanks.']
    : resolved
      ? ['The den looks a little tidier today.', 'I get to cross a few things off the clipboard.', 'A little less dust on this set of rounds.']
      : opportunities
        ? ['Clipboard down. A few things turned up.', 'A little housekeeping surfaced on my rounds.', 'I found some good candidates for a tidy-up.']
        : ['The clipboard came back clean.', 'Tidy rounds today.', 'The dust bunnies escaped my clipboard.']
  const previous = workshop.rows(`select json_extract(body,'$.auditOpening') opening from events
    where thread=? and json_extract(body,'$.auditOpening') is not null order by rowid desc limit 1`, thread)[0]?.opening
  const candidates = options.filter(option => option !== previous)
  return candidates[randomInt(candidates.length)]
}

export type AuditTarget = { pack: string; thread: string; packName: string; name: string }
export type AuditState = {
  scanning: boolean; paused: boolean;
  homes: { home: string; packs: string[]; report: Report | null; targets: AuditTarget[] }[]
}

export class HomebaseAudits {
  private running?: Promise<void>
  private nextProbe = 0

  state(workshop: Pack, packs: Set<Pack>): AuditState {
    const reports = readReports(workshop)
    return {
      scanning: !!this.running,
      paused: !!workshop.one('select paused from pack').paused,
      homes: [...homebases(packs)].map(([home, sources]) => {
        const row = reports.get(home)
        const names = sources.map(pack => pack.one('select name from pack').name as string)
        return {
          home,
          packs: names,
          report: row ? { checked: row.checked, findings: JSON.parse(row.findings) } : null,
          targets: sources.flatMap((pack, index) => personalChats(pack)
            .filter(chat => pack !== workshop || chat.id !== auditorThread(workshop))
            .map(chat => ({ pack: pack.id, thread: chat.id, packName: names[index], name: chat.name }))),
        }
      }),
    }
  }

  dispatch(workshop: Pack, packs: Set<Pack>, now = Date.now()) {
    if (this.running || now < this.nextProbe) return
    this.nextProbe = now + 60_000
    void this.scan(workshop, packs, false, now).catch(error =>
      console.error('Homebase audit:', error instanceof Error ? error.message : 'unexpected error'))
  }

  scan(workshop: Pack, packs: Set<Pack>, force = true, now = Date.now()) {
    if (this.running) return this.running
    if (!auditorThread(workshop) || workshop.one('select paused from pack').paused) {
      if (force) throw Error('Resume Workshop to run the audit.')
      return Promise.resolve()
    }
    const reports = readReports(workshop)
    const due = [...homebases(packs).keys()].filter(home =>
      force || !reports.has(home) || now - reports.get(home)!.checked >= day)
    this.running = this.run(workshop, packs, due, now, force).finally(() => { this.running = undefined })
    return this.running
  }

  private async run(workshop: Pack, packs: Set<Pack>, due: string[], now: number, requested: boolean) {
    for (const home of due) {
      if (workshop.one('select paused from pack').paused || !auditorThread(workshop)) break
      const findings = await inspectHomebase(home, new Set(homebases(packs).keys())).catch(() => null)
      if (![...packs].some(pack => storedWorkspace(pack).homebase === home)) continue
      workshop.run(`insert into homebase_audit_reports(home,checked,findings) values(?,?,?)
        on conflict(home) do update set checked=excluded.checked,findings=excluded.findings`,
      home, now, JSON.stringify(findings))
    }
    const thread = auditorThread(workshop)
    if (!thread || workshop.one('select paused from pack').paused) return
    const homes = homebases(packs)
    const reports = [...readReports(workshop).values()].filter(row => homes.has(row.home))
    const results = reports.filter(row => row.findings !== 'null')
    const changed = results.filter(row => row.findings !== row.announced)
    if (!changed.length && !(requested && due.length)) return
    const counts = results.map(row => (JSON.parse(row.findings) as CleanupFinding[]).length)
    const opportunities = counts.reduce((total, count) => total + count, 0)
    const clear = counts.filter(count => !count).length
    const unavailable = reports.length - results.length
    const resolved = changed.reduce((count, row) => {
      if (!row.announced) return count
      const latest = new Set((JSON.parse(row.findings) as CleanupFinding[]).map(finding => finding.title))
      return count + (JSON.parse(row.announced) as CleanupFinding[]).filter(finding => !latest.has(finding.title)).length
    }, 0)
    const summary = `${results.length} of ${homes.size} homebases checked · ${opportunities} cleanup ${opportunities === 1 ? 'opportunity' : 'opportunities'} · ${clear} clear on these checks.`
    const opening = auditOpening(workshop, thread, unavailable, opportunities, resolved)
    const coverage = unavailable ? ` ${unavailable} ${unavailable === 1 ? 'homebase was' : 'homebases were'} unavailable.` : ''
    const cleared = resolved ? ` ${resolved} earlier ${resolved === 1 ? 'finding' : 'findings'} cleared on recheck.` : ''
    const unchanged = requested && !changed.length && results.length ? ' The findings match my last report.' : ''
    workshop.tx(() => {
      const owner = workshop.one('select owner from threads where id=?', thread).owner
      const event = workshop.event(thread, null, owner, 'text', {
        text: `${opening}\n\n${summary}${coverage}${cleared}${unchanged}`,
        auditOpening: opening,
        auditReport: true,
        ...(requested && changed.length && { requestedAuditChange: true }),
        ...(changed.length && { skillRelease:'Homebase audit', releaseDetail:summary + coverage + cleared, auditorUpdate:true }),
      })
      if (changed.length) workshop.run('insert into homebase_audit_updates values(?)', event)
      for (const result of changed) workshop.run('update homebase_audit_reports set announced=findings where home=?', result.home)
    })
  }

  brief(workshop: Pack, target: Pack, thread: string, home: string, checked: number) {
    const row = readReports(workshop).get(home)
    const findings = row && JSON.parse(row.findings) as CleanupFinding[] | null
    if (storedWorkspace(target).homebase !== home || !row || row.checked !== checked || !findings?.length ||
        !personalChats(target).some(chat => chat.id === thread) ||
        (target === workshop && thread === auditorThread(workshop)))
      throw Error('This audit or conversation changed. Reopen the findings and try again.')
    return 'Review these homebase cleanup opportunities and propose a plan. Verify the evidence and report what is safe to clean up before making changes.\n\n' +
      findings.map(finding => `- ${finding.title} (${finding.evidence}). ${finding.next}`).join('\n')
  }
}
