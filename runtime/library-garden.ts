import { randomUUID } from 'node:crypto'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { z } from 'zod'
import {
  cleanupAvailability,
  setupLibrarian,
  type LibraryEvidence,
} from './librarian.ts'
import type { CodeGarden } from './code-garden.ts'
import { scanGarden } from './garden-scan.ts'
import { archived, fileHistory, docDrift, type DocDrift } from './doc-freshness.ts'
import { staleSignals, type StaleSignals } from './library-cleanup.ts'
import { execFile } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { relative, sep } from 'node:path'
import { projectDocLink } from './project-doc-link.ts'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { RunbookCard } from './runbooks.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { queue } from './toolkit/sources.ts'
import { plainGit } from './process-hygiene.ts'

function setup(p: Pack) {
  setupLibrarian(p)
  p.db.exec(`create table if not exists library_garden_runs(
    task text primary key references tasks(id),event text not null references events(id),
    home text not null,review text not null,request text not null unique,selection text not null,job text);
    create table if not exists library_garden_items(
    home text not null,review text not null,item integer not null,task text references library_garden_runs(task),
    primary key(home,review,item),foreign key(home,review) references librarian_chat(home,id));`)
}

// Use the original Markdown ranges so selections preserve code, links and exceptions.
export function gardenFindings(answer: string) {
  const tree = fromMarkdown(answer)
  const slice = (node: {
    position?: { start: { offset?: number }; end: { offset?: number } }
  }) => answer.slice(node.position?.start.offset, node.position?.end.offset)
  const pieces: string[] = []
  let heading = ''
  let paragraphs: string[] = []
  let listed = false
  const finishSection = () => {
    if (heading && !listed && paragraphs.length)
      pieces.push([heading, ...paragraphs].join('\n\n'))
    paragraphs = []
    listed = false
  }
  for (const block of tree.children) {
    if (block.type === 'heading') {
      finishSection()
      heading = slice(block)
    } else if (block.type === 'list') {
      listed = true
      for (const item of block.children) {
        const body = slice(item)
          .replace(/^\s*(?:[-+*]|\d+[.)])\s+/, '')
          .trim()
        pieces.push(body)
      }
    } else if (heading) paragraphs.push(slice(block))
  }
  finishSection()
  if (!pieces.length) pieces.push(answer)
  return pieces.map((body, id) => {
    const title =
      body.match(/^(?:#{1,6}\s+)?\*\*(.+?)\*\*/)?.[1] ??
      body.split(/\n|(?<=[.!?])\s/u)[0].replace(/^#{1,6}\s+/, '')
    return {
      id,
      title: title.length > 140 ? title.slice(0, 137) + '…' : title,
      body,
    }
  })
}

const emptyCodeRound = 'The beds are clean. Nothing to pull, till or plant this round.'

type LinkWin = { path: string; missing: string[]; checked: number }
type LinkProof = { item: number; checked: number; at: number }
type CleanupWins = { folder: string; items: LinkWin[]; proofs: LinkProof[] }

function reviewRecord(p: Pack, home: string, review: string) {
  const row = p.rows(
    "select id,question,answer,sources,context,json_extract(context,'$.code') code from librarian_chat where home=? and id=? and answer<>''",
    home,
    review,
  )[0]
  if (!row)
    throw Error('This saved answer is unavailable in the current homebase.')
  return {
    id: String(row.id),
    question: String(row.question),
    answer: String(row.answer),
    sources: JSON.parse(row.sources) as LibraryEvidence[],
    findings: row.code && row.answer === emptyCodeRound ? [] : gardenFindings(row.answer),
    wins: (JSON.parse(row.context) as { cleanupWins?: CleanupWins }).cleanupWins,
  }
}
const latestTask = `join tasks original on original.id=r.task join tasks t on t.id=(
  select follow.id from tasks follow where follow.root=original.root and follow.owner=original.owner and follow.thread=original.thread order by follow.rowid desc limit 1)`

function indexSource(p: Pack, home: string) {
  return p.rows(
    "select id,state,indexed,issue from kit_sources where location=? and kind='disk' and owner is null",
    home,
  )[0]
}
export function gardenStatus(p: Pack, home: string, review: string) {
  const src = indexSource(p, home)
  const runs = p
    .rows(
      `select r.task,r.event,t.thread,t.state,a.name agent,
    exists(select 1 from active_threads h where h.id=t.thread) accessible,r.job,j.state index_state
    from library_garden_runs r ${latestTask} join agents a on a.id=t.owner left join kit_jobs j on j.id=r.job
    where r.home=? and r.review=? order by r.rowid desc`,
      home,
      review,
    )
    .map((r) => ({
      task: String(r.task),
      event: String(r.event),
      thread: String(r.thread),
      state: String(r.state),
      agent: String(r.agent),
      accessible: !!r.accessible,
      indexState: String(r.index_state ?? (r.job ? 'unavailable' : '')),
    }))
  return {
    tally: gardenTally(p, home),
    index: {
      state: String(src?.state ?? 'off'),
      updated: Number(src?.indexed ?? 0),
      issue: String(src?.issue ?? ''),
    },
    items: p
      .rows(
        'select item,task from library_garden_items where home=? and review=? order by item',
        home,
        review,
      )
      .map((r) => ({ id: Number(r.item), task: r.task as string | null })),
    runs,
  }
}

export function gardenTally(p: Pack, home: string) {
  const row = p.rows(
    `select count(*) filter(where i.task is null) composted,
    count(*) filter(where i.task is not null and t.state='completed') sprouted,
    count(*) filter(where i.task is not null and coalesce(t.state,'')<>'completed') planted,
    (select count(*) from librarian_chat c where c.home=? and json_extract(c.context,'$.code')=1) rounds
    from library_garden_items i left join library_garden_runs r on r.task=i.task
    left join tasks original on original.id=r.task left join tasks t on t.id=(
    select follow.id from tasks follow where follow.root=original.root and follow.owner=original.owner and follow.thread=original.thread order by follow.rowid desc limit 1)
    where i.home=?`,
    home,
    home,
  )[0]
  return { planted: Number(row?.planted ?? 0), sprouted: Number(row?.sprouted ?? 0), composted: Number(row?.composted ?? 0), rounds: Number(row?.rounds ?? 0) }
}

const voice = {
  weed: ['Nobody has called on it since {date}.', 'Last watered {date}. No roots reach it.', 'It hums to itself. Nothing imports it.'],
  prune: ['Exported to an audience of none.', 'A door with no one on the other side.'],
  till: ['The page promises something the code no longer keeps.', 'These words point at a room that was bricked up.', 'A signpost to nowhere, still polished.'],
  seed: ['The same logic grows in two beds. One helper, both callers, one test.'],
}
const say = (lines: string[], i: number, date = 'it arrived') => lines[i % lines.length].replace('{date}', date)

export function roundAnswer(g: CodeGarden, limits = { weeds: 8, prune: 5, till: 8 }) {
  const items: string[] = []
  g.weeds.slice(0, limits.weeds).forEach((w, i) =>
    items.push(`**Pull \`${w.path}\`.** ${say(voice.weed, i, w.touched?.date)}\n   - Proof: ${w.proof}\n   - Check: delete it, then the typecheck and tests stay green.\n   - Revert: \`${w.revert}\``))
  g.deadExports.slice(0, limits.prune).forEach((d, i) =>
    items.push(`**Prune \`${d.name}\` from \`${d.path}\`.** ${say(voice.prune, i)}\n   - Proof: ${d.proof}\n   - Check: remove the export or the declaration, then the typecheck and tests stay green.`))
  g.tilling.slice(0, limits.till).forEach((t, i) =>
    items.push(`**Till \`${t.doc}\`: \`${t.target}\`.** ${say(voice.till, i)}\n   - Proof: ${t.proof}\n   - Check: fix the words or restore the ${t.kind === 'script' ? 'script' : t.kind === 'env' ? 'variable' : 'tool'}, then re-run \`npm run garden\` and the finding is gone.`))
  const seed = g.twins[0]
  if (seed)
    items.push(`**Plant one helper for \`${seed.places[0].path}\` and \`${seed.places[1].path}\`.** ${say(voice.seed, 0)}\n   - Proof: ${seed.proof}\n   - Check: a before and after diff, a new test covering both callers, existing tests green, and the net line count.`)
  if (!items.length) return emptyCodeRound
  return items.map((body, i) => `${i + 1}. ` + body.replaceAll('\n   ', '\n' + ' '.repeat(`${i + 1}. `.length))).join('\n')
}

export async function codeGardenRound(p: Pack, now = new Date(), request?: { id: string; home: string }) {
  setup(p)
  const home = storedWorkspace(p).homebase
  if (!home) throw Error('Choose a homebase for this Pack first.')
  if (request && request.home !== home) throw Error('The homebase changed. Reopen the garden.')
  const id = request?.id ?? randomUUID()
  function saved() {
    const round = p.rows("select json_extract(context,'$.code') code from librarian_chat where home=? and id=?", home, id)[0]
    if (round && !round.code) throw Error('This request belongs to another review.')
    return !!round
  }
  if (saved()) return { id }
  const g = await scanGarden('code', home)
  return p.tx(() => {
    if (storedWorkspace(p).homebase !== home) throw Error('The homebase changed. Reopen the garden.')
    if (!saved()) p.run(
      "insert into librarian_chat(home,id,question,answer,context) values(?,?,?,?,?)",
      home,
      id,
      'Code garden round · ' + now.toISOString().slice(0, 10),
      roundAnswer(g),
      JSON.stringify({ keys: [], cleanup: true, code: true, folder: '' }),
    )
    return { id, garden: g }
  })
}

export function runbookCleanupAnswer(runbooks: RunbookCard[]) {
  const items = runbooks
    .filter((r) => r.health.state === 'retired' || r.health.state === 'stale')
    .map((r) => {
      const retired = r.health.state === 'retired'
      const lead = retired ? `**Retire \`${r.path}\`.** It has served its shift.` : `**Repair \`${r.path}\`.** Someone following it today would hit a wall.`
      const check = retired
        ? 'Check: delete it or move it to an archive folder, fix every link to it, and the Runbooks view no longer lists it.'
        : 'Check: every reference resolves, `npm run garden` reports nothing for this file, and the runbook shows Ready or Needs inputs.'
      return [lead, ...r.health.proofs.map((proof) => 'Proof: ' + proof), check, ...(r.touched ? [`Last touched ${r.touched.sha} on ${r.touched.date}.`] : [])]
    })
  if (!items.length) return 'Every runbook on the shelf still works. Nothing to retire or repair.'
  return items.map((lines, i) => {
    const pad = ' '.repeat(`${i + 1}. `.length)
    return `${i + 1}. ${lines[0]}\n` + lines.slice(1).map((line) => `${pad}- ${line}`).join('\n')
  }).join('\n')
}

export async function runbookCleanupRound(p: Pack, now = new Date()) {
  setup(p)
  const home = storedWorkspace(p).homebase
  if (!home) throw Error('Choose a homebase for this Pack first.')
  const catalog = await scanGarden('runbooks', home)
  const id = randomUUID()
  p.run(
    'insert into librarian_chat(home,id,question,answer,context) values(?,?,?,?,?)',
    home,
    id,
    'Runbook cleanup · ' + now.toISOString().slice(0, 10),
    runbookCleanupAnswer(catalog.runbooks),
    JSON.stringify({ keys: [], cleanup: true, runbooks: true, folder: '' }),
  )
  return { id }
}

export function sweepAnswer(drift: DocDrift[], stale: StaleSignals, limit = 10) {
  const items: string[][] = []
  for (const d of drift.slice(0, limit)) {
    const named = d.changed.slice(0, 5).map((c) => `\`${c.path}\` (${c.commits})`).join(', ')
    items.push([
      `**Refresh \`${d.doc}\`.** The code it describes has moved on: ${d.commits} commits since it was last edited on ${d.updated}.`,
      `Proof: changed since then: ${named}${d.changed.length > 5 ? `, and ${d.changed.length - 5} more` : ''}.`,
      'Check: read each changed file, correct every claim the code no longer supports, add what is missing, and the document says nothing the code contradicts.',
    ])
  }
  const dead = new Map<string, string[]>()
  for (const r of stale.deadReferences) dead.set(r.doc, [...(dead.get(r.doc) ?? []), r.target])
  for (const [doc, targets] of [...dead].slice(0, limit))
    items.push([
      `**Fix the dead references in \`${doc}\`.**`,
      `Proof: ${targets.slice(0, 5).map((t) => `\`${t}\``).join(', ')} no longer exist.`,
      'Check: point each reference at its replacement or remove it, and every link and path in the document resolves.',
    ])
  for (const doc of stale.orphans.slice(0, 5))
    items.push([
      `**Shelve or link \`${doc}\`.** Nothing links to it.`,
      'Check: link it from the README or the nearest index if it is current, or move it to an `archive/` folder with an **Archived** note naming its replacement.',
    ])
  if (!items.length) return 'The shelves are current. Every document was edited after the code it describes last changed.'
  return items.map((lines, i) => {
    const pad = ' '.repeat(`${i + 1}. `.length)
    return `${i + 1}. ${lines[0]}\n` + lines.slice(1).map((line) => `${pad}- ${line}`).join('\n')
  }).join('\n')
}

const exec = promisify(execFile)
const sweepEvery = 7 * 86400000
const sweeping = new Set<string>()

async function trackedDocs(home: string) {
  const { stdout } = await exec('git', [...plainGit, '-C', home, 'ls-files', '-z', '--', '*.md', '*.mdx'], { maxBuffer: 16 * 1024 * 1024 })
  const docs = new Map<string, string>()
  for (const path of stdout.split('\0')) {
    if (!path || archived(path) || path.split('/').some((part) => part === 'node_modules' || part.startsWith('.'))) continue
    try {
      if ((await stat(join(home, path))).size <= 512 * 1024) docs.set(path, await readFile(join(home, path), 'utf8'))
    } catch {}
  }
  return docs
}

// Relative inline Markdown link paths only: no network or anchor checks.
async function containedPath(root: string, path: string) {
  const resolved = await realpath(join(root, path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
    throw error
  })
  if (!resolved) return 'missing'
  const rel = relative(root, resolved)
  return rel === '..' || rel.startsWith('..' + sep) ? 'outside' : resolved
}

async function checkLinkFile(root: string, path: string): Promise<LinkWin | undefined> {
  const file = await containedPath(root, path)
  if (file !== join(root, path)) return
  const info = await stat(file)
  if (!info.isFile() || info.size > 512 * 1024) return
  const tree = fromMarkdown(await readFile(file, 'utf8'))
  const targets = new Set<string>()
  function visit(node: { type: string; url?: string; children?: readonly unknown[] }) {
    if (node.type === 'link' && node.url) {
      const target = projectDocLink(path, node.url)?.path
      if (target && target !== path && !/[`\u0000-\u001f]/u.test(target)) targets.add(target)
    }
    for (const child of node.children ?? []) visit(child as Parameters<typeof visit>[0])
  }
  visit(tree)
  const missing: string[] = []
  for (const target of targets) {
    const result = await containedPath(root, target)
    if (result === 'outside') return
    if (result === 'missing') missing.push(target)
  }
  return { path, missing, checked: targets.size }
}

export async function scanCleanupWins(p: Pack, expectedHome: string, folder: string) {
  const home = storedWorkspace(p).homebase
  if (!home || home !== expectedHome) throw Error('The homebase changed. Reopen the garden.')
  if (folder && folder.split('/').some((part) => !part || part.startsWith('.') || /[\\\u0000-\u001f]/u.test(part)))
    throw Error('Choose a project folder.')
  const root = await realpath(home)
  const { stdout } = await exec('git', [...plainGit, '-C', root, 'ls-files', '-z', '--', '*.md', '*.mdx'], { maxBuffer: 16 * 1024 * 1024 })
  const candidates: LinkWin[] = []
  for (const path of new Set(stdout.split('\0'))) {
    if (!path || (folder && !path.startsWith(folder + '/')) || archived(path) || /[`\u0000-\u001f]/u.test(path) || path.split('/').some((part) => part.startsWith('.') || part === 'node_modules')) continue
    const result = await checkLinkFile(root, path)
    if (result?.missing.length) candidates.push(result)
  }
  const items = candidates.sort((a, b) => b.missing.length - a.missing.length || a.path.localeCompare(b.path)).slice(0, 3)
  const id = randomUUID()
  const answer = items.map((item, index) => `${index + 1}. **Fix broken links in \`${item.path}\`.** Only update links in this document to working local destinations that serve the same purpose. Do not delete files or links, create files, push, or merge.\n   - Missing: ${item.missing.map((path) => `\`${path}\``).join(', ')}\n   - Check: recheck relative Markdown link paths in this document.`).join('\n')
  if (storedWorkspace(p).homebase !== home) throw Error('The homebase changed during the scan.')
  setup(p)
  p.run('insert into librarian_chat(home,id,question,answer,context) values(?,?,?,?,?)', home, id,
    'Cleanup wins · ' + (folder || 'Entire homebase'), answer || 'No supported broken links found.',
    JSON.stringify({ keys: [], cleanup: true, folder, cleanupWins: { folder, items, proofs: [] } satisfies CleanupWins }))
  return { id }
}

export async function verifyCleanupWins(p: Pack, home: string, id: string) {
  if (!home || home !== storedWorkspace(p).homebase) throw Error('The homebase changed. Reopen the garden.')
  setup(p)
  const review = reviewRecord(p, home, id)
  if (!review.wins) throw Error('Choose a cleanup wins scan.')
  const eligible = () => {
    const { runs, items } = gardenStatus(p, home, id)
    return new Set(items.filter((item) => item.task && runs.some((run) => run.task === item.task && run.state === 'completed')).map((item) => item.id))
  }
  const done = eligible()
  const root = await realpath(home)
  const passed: LinkProof[] = []
  for (const [item, baseline] of review.wins.items.entries()) {
    if (!done.has(item)) continue
    const current = await checkLinkFile(root, baseline.path)
    if (current && !current.missing.length && current.checked >= baseline.checked)
      passed.push({ item, checked: current.checked, at: Date.now() })
  }
  if (storedWorkspace(p).homebase !== home) throw Error('The homebase changed during verification.')
  const stillDone = eligible()
  const proofs = passed.filter((proof) => stillDone.has(proof.item))
  p.run("update librarian_chat set context=json_set(context,'$.cleanupWins.proofs',json(?)) where home=? and id=?", JSON.stringify(proofs), home, id)
  return proofs
}

export async function librarySweep(p: Pack, now = new Date()) {
  setup(p)
  const home = storedWorkspace(p).homebase
  if (!home) throw Error('Choose a homebase for this Pack first.')
  const docs = await trackedDocs(home)
  const drift = docDrift(docs, await fileHistory(home), (path) => existsSync(join(home, path)), { now: now.getTime() })
  const stale = staleSignals(docs, (path) => existsSync(join(home, path)), (path) => {
    try { return statSync(join(home, path)).isDirectory() } catch { return false }
  })
  if (storedWorkspace(p).homebase !== home) throw Error('The Pack homebase changed during the sweep.')
  const id = randomUUID()
  p.run(
    'insert into librarian_chat(home,id,question,answer,context) values(?,?,?,?,?)',
    home,
    id,
    'Library sweep · ' + now.toISOString().slice(0, 10),
    sweepAnswer(drift, stale),
    JSON.stringify({ keys: [], cleanup: true, sweep: true, at: now.getTime(), folder: '' }),
  )
  return { id, drift, stale }
}

export function lastSweep(p: Pack, home: string) {
  setup(p)
  const row = p.rows("select context from librarian_chat where home=? and json_extract(context,'$.sweep')=1 order by rowid desc limit 1", home)[0]
  return row ? Number(JSON.parse(String(row.context)).at) || 0 : 0
}

// Weekly per homebase. Runs only git and file reads, never a model.
export function dispatchLibrarySweep(p: Pack, now = Date.now()) {
  const home = storedWorkspace(p).homebase
  if (!home || sweeping.has(p.id) || p.one('select paused from pack').paused) return
  if (now - lastSweep(p, home) < sweepEvery || !existsSync(join(home, '.git'))) return
  sweeping.add(p.id)
  void librarySweep(p, new Date(now))
    .catch((error) => console.error('Library sweep:', error instanceof Error ? error.message : 'unexpected error'))
    .finally(() => sweeping.delete(p.id))
}

export async function codeGardenPreview(p: Pack) {
  const home = storedWorkspace(p).homebase
  if (!home) throw Error('Choose a homebase for this Pack first.')
  return scanGarden('code', home)
}

export function libraryGarden(p: Pack, id?: string) {
  setup(p)
  const home = storedWorkspace(p).homebase
  const reviews = p
    .rows(
      `select id,question from librarian_chat c where home=? and answer<>'' and
    (json_extract(context,'$.cleanup')=1 or id=? or exists(select 1 from library_garden_items i where i.home=c.home and i.review=c.id))
    order by c.rowid desc`,
      home,
      id ?? '',
    )
    .map((r) => ({ id: String(r.id), question: String(r.question) }))
  const chosen = id || reviews[0]?.id
  return {
    home,
    reviews,
    cleanup: cleanupAvailability(p),
    review: chosen ? reviewRecord(p, home, chosen) : null,
    ...gardenStatus(p, home, chosen || ''),
  }
}

const decision = z.object({
  home: z.string().min(1),
  review: z.uuid(),
  items: z.array(z.number().int().nonnegative()).min(1).max(8000),
  action: z.enum(['assign', 'keep', 'restore']),
  member: z.uuid().optional(),
  request: z.uuid().optional(),
  instruction: z.string().trim().max(2000).default(''),
})
export function tendLibrary(p: Pack, input: unknown) {
  const a = decision.parse(input)
  setup(p)
  if (a.home !== storedWorkspace(p).homebase)
    throw Error('The homebase changed. Reopen the Library garden.')
  return p.tx(() => {
    const review = reviewRecord(p, a.home, a.review)
    const ids = [...new Set(a.items)].sort((a, b) => a - b)
    if (ids.some((id) => review.wins ? !review.wins.items[id] : !review.findings[id]))
      throw Error('Choose a recommendation from this answer.')
    if (a.action === 'assign' && a.request) {
      const existing = p.rows(
        'select r.*,t.owner,t.thread from library_garden_runs r join tasks t on t.id=r.task where r.request=?',
        a.request,
      )[0]
      if (existing) {
        if (
          existing.home !== a.home ||
          existing.review !== a.review ||
          existing.owner !== a.member ||
          existing.selection !== JSON.stringify([ids, a.instruction])
        )
          throw Error('This request belongs to another assignment.')
        return String(existing.task)
      }
    }
    const decisions = new Map(
      gardenStatus(p, a.home, a.review).items.map((i) => [i.id, i.task]),
    )
    if (
      ids.some((id) =>
        a.action === 'restore' ? decisions.get(id) !== null : decisions.has(id),
      )
    )
      throw Error(
        'A recommendation already has a decision. Reopen the garden to see its status.',
      )
    if (a.action === 'restore') {
      for (const id of ids)
        p.run(
          'delete from library_garden_items where home=? and review=? and item=? and task is null',
          a.home,
          a.review,
          id,
        )
      return null
    }
    let task: string | null = null
    if (a.action === 'assign') {
      if (!a.member || !a.request)
        throw Error('Choose an agent for this assignment.')
      const dest = p.rows(
        `select h.id from app_threads h join active_agents a on a.id=h.owner where h.owner=? and h.peer is null
        and not exists(select 1 from groups g where g.id=h.id) limit 1`,
        a.member,
      )[0]
      if (!dest)
        throw Error('Choose a current Pack agent with a personal chat.')
      const brief = review.wins ? [
        'Update only the selected documents in the current Pack homebase. Replace broken local Markdown links with existing destinations that serve the same purpose. If unsure, report the link and leave it alone. Do not delete links or files, create files, commit, push or merge. Verify the changed links and report what you checked.',
        ...ids.map((id) => JSON.stringify(review.wins!.items[id])),
      ].join('\n\n') : [
        'Carry out the selected Librarian recommendations in our current Pack homebase. Check the current documents and their consumers first. Preserve the documented exceptions. For a tentative lead, investigate it and report the evidence. Verify the result and report the paths changed and the checks you ran.',
        'Selected recommendations',
        ...ids.map((id) => review.findings[id].body),
        ...(a.instruction
          ? ['Additional owner instructions', a.instruction]
          : []),
        'Use the full saved answer and citations below as reference. Only the selected recommendations are assigned.',
        review.question,
        review.answer,
        ...review.sources.map((s) => s.title + ' — ' + s.paths.join(', ')),
      ].join('\n\n')
      const root = randomUUID()
      p.run('insert into roots(id,objective) values(?,?)', root, brief)
      p.run('update threads set root=? where id=?', root, dest.id)
      task = p.task(root, a.member, dest.id, brief)
      const event = p.event(dest.id, task, 'owner', 'text', { text: brief, composed: true })
      p.run(
        'insert into library_garden_runs(task,event,home,review,request,selection) values(?,?,?,?,?,?)',
        task,
        event,
        a.home,
        a.review,
        a.request,
        JSON.stringify([ids, a.instruction]),
      )
    }
    for (const id of ids)
      p.run(
        'insert into library_garden_items(home,review,item,task) values(?,?,?,?)',
        a.home,
        a.review,
        id,
        task,
      )
    return task
  })
}

// Use the regular Pack worker even when the garden is closed. A running scan may predate the agent's edits.
export function indexFinishedGardening(p: Pack) {
  if (
    !p.rows(
      "select 1 from sqlite_master where type='table' and name='library_garden_runs'",
    ).length
  )
    return
  const home = storedWorkspace(p).homebase
  const pending = p.rows(
    `select r.task from library_garden_runs r ${latestTask} where r.job is null and r.home=? and t.state='completed'`,
    home,
  )
  if (!pending.length) return
  const src = indexSource(p, home)
  if (!src || src.state === 'indexing') return
  const job = queue(p, src.id)
  for (const row of pending)
    p.run('update library_garden_runs set job=? where task=?', job, row.task)
}
