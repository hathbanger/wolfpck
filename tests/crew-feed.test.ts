import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity, workshopPacks } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { ensureTherapy } from '../runtime/agent-therapy.ts'
import { crewFeed, humanize, stripFrontmatter } from '../runtime/workshop/crew-feed.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { roleFor } from '../server/roles.ts'
import { dayHeading, forLine, groupByDay, localDay } from '../ui/agent-apps/crew-feed-format.ts'

test('viewers may read the crew feed', () => {
  assert.ok(runtimeCommands.has('workshopCrewFeed'))
  assert.equal(roleFor('workshopCrewFeed'), 'viewer')
})

test('humanize and frontmatter stripping read as plain words', () => {
  assert.equal(humanize('verify-pr-ci-before-merge'), 'Verify PR CI before merge')
  assert.equal(humanize('ios-share-url-check'), 'iOS share URL check')
  assert.equal(humanize('mcp-tool-api-ui'), 'MCP tool API UI')
  assert.equal(stripFrontmatter('---\nname: x\ndescription: y\n---\n1. Read the PR.\n'), '1. Read the PR.')
  assert.equal(stripFrontmatter('No frontmatter here.'), 'No frontmatter here.')
})

test('the crew feed lists every kind of Workshop work newest first with names, filters and paging', t => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-feed-'))
  const p = new Pack(dir, randomUUID(), 'Wolfpack'), packs = new Set([p])
  const w = createWorkshop(dir, packs, developmentCheckout)
  t.after(() => { for (const pack of packs) pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  installSkillTables(w); installReviews(w); ensureTherapy(p)
  const anvilThread = p.agent('Anvil', 'Builder', 'A', { provider: 'ollama', model: 'fixture' })
  const anvil = p.one('select owner from threads where id=?', anvilThread).owner
  const identity = workshopIdentity(w)!
  const now = Date.now(), at = (minutes: number) => now - minutes * 60_000
  const review = randomUUID(), task = w.message(identity.thread, 'Review the watch.')
  w.run('insert into improvement_reviews(id,pack,source,member,digest,snapshot,task,status,created) values(?,?,?,?,?,?,?,?,?)',
    review, p.id, randomUUID(), anvil, 'digest', JSON.stringify({ incident: { watchNumber: 1078 } }), task, 'engineering', at(30))
  const proposal = (name: string, scope: string, owner: string, status: string, created: number) =>
    w.run(`insert into improvement_proposals(id,review,task,problem,evidence,package,scope,owner,name,base,benefit,verification,status,created)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, randomUUID(), review, randomUUID(), 'The merge went out before CI finished.', '[]',
      JSON.stringify({ markdown: `---\nname: ${name}\ndescription: Fixture\n---\n1. Wait for CI.\n2. Then merge.\n\n**Done check:** run \`gh pr checks\`.\n` }),
      scope, owner, name, 0, 'Agents wait for green checks before merging.', 'Count merges that happen before CI passes.', status, created)
  proposal('verify-pr-ci-before-merge', 'agent', `${p.id}/${anvil}`, 'published', at(1))
  proposal('unpublished-idea', 'agent', `${p.id}/${anvil}`, 'pending', at(2))
  proposal('share-release-notes', 'pack', randomUUID(), 'published', at(3))
  const log = (kind: string, subject: string, detail: string, minutes: number) =>
    w.run('insert into improvement_log(kind,subject,detail,at) values(?,?,?,?)', kind, subject, detail, at(minutes))
  log('app-published', review, 'Wolfpack · Show the Open PR button in the overview. Verified new preview text “Open PR”.', 4)
  log('babysitting-recovered', randomUUID(), 'Wolfpack · PR #1078 · The watched item closed and its watch finished.', 5)
  log('engineering-requested', review, JSON.stringify({ reason: 'Three repairs ran on unchanged evidence.', evidence: [] }), 7)
  log('engineering-verifying', review, 'PR #1078 · Babysitting will verify the repair.', 6)
  log('scout-draft', 'verify-mixed-queue-view', 'v1 · https://github.com/example/skills/tree/main/webapp-testing · Both rows must pass.', 8)
  log('autonomy-enabled', p.id, 'Wolfpack', 9)
  const garden = (kind: string, body: object, minutes: number) => log(kind, 'habit', JSON.stringify({ scope: 'agent', owner: `${p.id}/${anvil}`, detail: 'Nobody used it in thirty days', ...body }), minutes)
  garden('garden-retired', { action: 'retire', name: 'old-lint-habit' }, 10)
  garden('garden-slipped', { action: 'disable', name: 'flaky-ci-retry' }, 11)
  garden('garden-promoted', { action: 'promote', name: 'pr-checklist', to: 'pack' }, 12)
  garden('garden-promoted', { action: 'promote', name: 'api-checklist', to: 'global' }, 13)
  garden('garden-folded', { action: 'fold', name: 'small-commits' }, 14)
  log('no-change', review, JSON.stringify({ reason: 'Not news.' }), 15)
  const session = randomUUID()
  p.run(`insert into therapy_sessions(id,member,opened_by,opened_actor,trigger,incident,state,base_role,base_memory,summary,created,closed)
    values(?,?,?,?,?,?,?,?,?,?,?,?)`, session, anvil, 'owner', 'owner', 'owner', '{}', 'applied', 'Builder', '', 'Anvil kept skipping tests.', at(17), at(16))
  p.run('insert into agent_role_versions(member,role,memory,session,approved_by,reason,at) values(?,?,?,?,?,?,?)', anvil, 'Builder who runs tests', '', session, 'owner', 'Run the tests before saying done', at(16))
  p.run('insert into agent_role_versions(member,role,memory,session,approved_by,reason,at) values(?,?,?,?,?,?,?)', anvil, 'Builder', '', null, 'owner', 'Initial role', at(18))

  const members = workshopPacks(w)
  const feed = crewFeed(w, members)
  assert.deepEqual(feed.items.map(item => [item.kind, item.title]), [
    ['lesson', 'Verify PR CI before merge'],
    ['lesson', 'Share release notes'],
    ['app', 'Shipped an app update'],
    ['watch', 'Saw PR #1078 through to the end'],
    ['fix', 'Asked engineering to fix a stuck watch on PR #1078'],
    ['skill', 'Drafted a new skill: Verify mixed queue view'],
    ['auto', 'Turned on autopilot reviews for Wolfpack'],
    ['garden', 'Retired an unused habit: Old lint habit'],
    ['garden', 'Turned off a failing habit: Flaky CI retry'],
    ['garden', 'Gave every agent in Wolfpack the habit: PR checklist'],
    ['garden', 'Every Pack now starts with: API checklist'],
    ['garden', 'Folded habit Small commits into Anvil’s notebook'],
    ['therapy', 'Therapy changed how Anvil works'],
  ])
  const [lesson, orphan, app, watch, fix, skill] = feed.items
  assert.deepEqual({ pack: lesson.pack, agent: lesson.agent, what: lesson.what, why: lesson.why, steps: lesson.steps, check: lesson.check }, {
    pack: 'Wolfpack', agent: 'Anvil', what: 'Agents wait for green checks before merging.', why: 'The merge went out before CI finished.',
    steps: '1. Wait for CI.\n2. Then merge.\n\nDone check: run gh pr checks.', check: 'Count merges that happen before CI passes.',
  })
  assert.equal(orphan.pack, 'An earlier Pack')
  assert.equal(orphan.agent, undefined)
  assert.equal(app.what, 'Show the Open PR button in the overview.')
  assert.equal(app.why, 'Checked: the preview now shows “Open PR”.')
  assert.equal(watch.what, 'The watched item closed and its watch finished.')
  assert.equal(fix.what, 'Babysitting will verify the repair.')
  assert.equal(fix.why, 'Three repairs ran on unchanged evidence.')
  assert.equal(fix.pack, 'Wolfpack')
  assert.equal(skill.what, 'Adapted from example/skills/tree/main/webapp-testing')
  assert.equal(skill.link, 'https://github.com/example/skills/tree/main/webapp-testing')
  assert.equal(skill.check, 'Both rows must pass.')
  assert.equal(feed.items.at(-1)!.what, 'Run the tests before saying done.')
  assert.equal(feed.items.at(-1)!.why, 'Anvil kept skipping tests.')
  assert.equal(feed.items.find(item => item.title.startsWith('Every Pack'))!.pack, 'Every Pack')
  assert.ok(feed.items.every(({ id, ...item }) => id && !/[0-9a-f]{8}-[0-9a-f]{4}-/.test(JSON.stringify(item))))

  assert.equal(feed.next, null)
  assert.deepEqual(feed.totals.kinds, { lesson: 2, fix: 1, watch: 1, app: 1, auto: 1, skill: 1, garden: 5, therapy: 1 })
  assert.equal(feed.totals.all, 13)
  assert.equal(feed.totals.packs.Wolfpack, 10)
  assert.equal(feed.days.length, 15)
  assert.equal(feed.days.reduce((sum, day) => sum + day.total, 0), 13)

  const seen: string[] = []
  let before: number | undefined
  for (let page = 0; page < 10; page++) {
    const next = crewFeed(w, members, { limit: 4, ...(before !== undefined && { before }) })
    seen.push(...next.items.map(item => item.id))
    if (next.next === null) break
    assert.equal(next.items.length, 4)
    before = next.next
  }
  assert.deepEqual(seen, feed.items.map(item => item.id))

  assert.deepEqual(crewFeed(w, members, { kind: 'garden' }).items.length, 5)
  assert.deepEqual(crewFeed(w, members, { pack: 'Workshop' }).items.map(item => item.kind), ['skill'])
  assert.deepEqual(crewFeed(w, members, { q: 'anvil' }).items.map(item => item.kind), ['lesson', 'garden', 'garden', 'garden', 'therapy'])
  const filtered = crewFeed(w, members, { kind: 'lesson', pack: 'Wolfpack' })
  assert.equal(filtered.matching, 1)
  assert.equal(filtered.totals.all, 13)
  assert.equal(crewFeed(w, members, { since: at(5) }).items.length, 4)
})

test('the Workshop view names days and owners in plain words', () => {
  const now = new Date(2026, 11, 20, 15).getTime()
  assert.match(dayHeading('2026-12-20', now), /^Today, \S+ \S+ 20$/)
  assert.match(dayHeading('2026-12-19', now), /^Yesterday, /)
  assert.doesNotMatch(dayHeading('2026-12-12', now), /^(Today|Yesterday)/)
  const item = { id: 'a', kind: 'lesson' as const, at: now, title: 'T', what: 'W', pack: 'Wolfpack' }
  assert.equal(forLine({ ...item, agent: 'Anvil' }), 'For Anvil in Wolfpack')
  assert.equal(forLine(item), 'For everyone in Wolfpack')
  assert.equal(forLine({ ...item, pack: 'Every Pack' }), 'For every Pack')
  assert.equal(forLine({ ...item, kind: 'watch' }), 'Wolfpack')
  const groups = groupByDay([item, { ...item, id: 'b', at: now - 3600_000 }, { ...item, id: 'c', at: now - 86_400_000 }])
  assert.deepEqual(groups.map(group => [group.day, group.items.length]), [[localDay(now), 2], [localDay(now - 86_400_000), 1]])
})
