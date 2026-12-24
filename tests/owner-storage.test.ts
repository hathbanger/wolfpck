import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { importOwnerInputs, ownerInputState, saveOwnerInput } from '../runtime/owner-inputs.ts'
import { tempDir } from './fixtures/pack.ts'

const { openProfilePreferences } = createRequire(import.meta.url)('../desktop/profile-preferences.cjs')

test('profile preferences import once and persist independently on each Mac', t => {
  const root = tempDir(t, 'wolfpack-preferences-')
  const theme = join(root, 'appearance'), mute = join(root, 'desktop-notifications-off')
  writeFileSync(theme, 'dark')
  writeFileSync(mute, '')
  let prefs = openProfilePreferences(root)
  assert.equal(prefs.theme, 'dark')
  assert.equal(prefs.notifications, false)
  assert.equal(prefs.zoom, 'default')
  assert.equal(existsSync(theme) || existsSync(mute), false)
  prefs.theme = 'light'
  prefs.notifications = true
  prefs.zoom = 'small'
  prefs.zoom = 'large'
  prefs.close()
  writeFileSync(theme, 'dark')
  writeFileSync(mute, '')
  prefs = openProfilePreferences(root)
  assert.equal(prefs.theme, 'light')
  assert.equal(prefs.notifications, true)
  assert.equal(prefs.zoom, 'large')
  prefs.close()
  const fresh = openProfilePreferences(join(root, 'other'))
  assert.equal(fresh.theme, 'system')
  assert.equal(fresh.notifications, true)
  fresh.close()
})

test('Desktop checkpoints commit a scoped destination and pending edits without retiring newer drafts', t => {
  const root = tempDir(t, 'wolfpack-maintenance-storage-')
  const pack = randomUUID(), thread = randomUUID(), scope = 'paired-admin-fixture'
  const route = {pack, page:'Chats', thread, maintenance:true}
  const earlier = {pack, thread, edit:randomUUID(), value:'Earlier draft'}
  const latest = {...earlier, edit:randomUUID(), value:'  exact pending draft\n'}
  let prefs = openProfilePreferences(root)
  prefs.saveNavigation(scope, route)
  prefs.savePendingDraft(scope, earlier)
  prefs.savePendingDraft(scope, latest)
  prefs.finishPendingDraft(scope, earlier)
  prefs.close()
  prefs = openProfilePreferences(root)
  try {
    assert.deepEqual(prefs.readNavigation(scope), route)
    assert.equal(prefs.readNavigation('another device'), undefined)
    assert.deepEqual(prefs.readPendingDrafts(scope, pack).map(({thread,value}: { thread: string; value: string | null }) => ({thread,value})), [{thread,value:latest.value}])
    assert.deepEqual(prefs.readPendingDrafts(scope, randomUUID()), [])
    assert.deepEqual(prefs.readPendingDrafts('another device', pack), [])
    const cleared = {...latest, edit:randomUUID(), value:null}
    prefs.savePendingDraft(scope, cleared)
    prefs.finishPendingDraft(scope, latest)
    assert.equal(prefs.readPendingDrafts(scope, pack)[0].value, null)
    prefs.finishPendingDraft(scope, cleared)
    assert.deepEqual(prefs.readPendingDrafts(scope, pack), [])
  } finally { prefs.close() }
})

test('Desktop retains each visited Pack route without replacing it during maintenance', t => {
  const root = tempDir(t, 'wolfpack-pack-navigation-')
  const pack = randomUUID(), otherPack = randomUUID(), thread = randomUUID(), scope = 'paired-admin-fixture'
  const chat = { pack, page: 'Chats', thread, maintenance: false }
  const dashboard = { pack: otherPack, page: 'Dashboard', thread: '', maintenance: false }
  let prefs = openProfilePreferences(root)
  prefs.saveNavigation(scope, { ...chat, rememberPack: true })
  prefs.saveNavigation(scope, { ...dashboard, rememberPack: true })
  const recovery = { ...dashboard, pack, maintenance: true }
  prefs.saveNavigation(scope, { ...recovery, rememberPack: true })
  assert.deepEqual(prefs.readNavigation(scope), recovery)
  const center = { pack: '', page: 'Command Center', thread: '', maintenance: false }
  prefs.saveNavigation(scope, center)
  prefs.close()
  prefs = openProfilePreferences(root)
  try {
    assert.deepEqual(prefs.readNavigation(scope), center)
    assert.deepEqual(prefs.readPackNavigation(scope, pack), chat)
    assert.deepEqual(prefs.readPackNavigation(scope, otherPack), dashboard)
    assert.equal(prefs.readPackNavigation(scope, randomUUID()), undefined)
    assert.equal(prefs.readPackNavigation('another device', pack), undefined)
  } finally { prefs.close() }
})

test('Desktop reopens an issue draft only at its exact saved destination', t => {
  const root = tempDir(t, 'wolfpack-issue-recovery-')
  const scope = 'paired-operator-fixture'
  const target = { pack: randomUUID(), home: join(root, 'repo'), remote: 'origin', repository: 'fixture/repo', number: 42 }
  const draft = { editor: 'edit', title: 'Release notes', body: '  preserve this draft\n', comment: '', instruction: '',
    thread: '', revision: '2026-12-17T04:05:06Z' }
  const older = { ...target, edit: randomUUID(), draft: { ...draft, body: 'Older text' } }
  const latest = { ...target, edit: randomUUID(), draft }
  const otherRepo = { ...target, repository: 'fixture/other', edit: randomUUID(), draft: { ...draft, body: 'Other repo' } }
  const otherIssue = { ...target, number: 43, edit: randomUUID(), draft: { ...draft, body: 'Other issue' } }
  let prefs = openProfilePreferences(root)
  prefs.saveIssueRecovery(scope, older)
  prefs.saveIssueRecovery(scope, latest)
  prefs.clearIssueLocation(scope, older)
  prefs.saveIssueRecovery(scope, otherRepo)
  prefs.close()
  prefs = openProfilePreferences(root)
  try {
    const { pack: _, ...location } = target
    assert.deepEqual(prefs.readIssueLocation(scope, target), { ...location, edit: latest.edit })
    assert.deepEqual(prefs.readIssueDraft(scope, target), { edit: latest.edit, draft })
    assert.equal(prefs.readIssueLocation('paired-viewer-fixture', target), null)
    assert.equal(prefs.readIssueDraft('another-device', target), null)
    for (const mismatch of [{ pack: randomUUID() }, { home: join(root, 'other') },
      { remote: 'upstream' }, { repository: 'fixture/absent' }, { number: 43 }]) {
      assert.equal(prefs.readIssueDraft(scope, { ...target, ...mismatch }), null)
    }
    assert.equal(prefs.readIssueLocation(scope, { ...target, repository: 'fixture/absent' }), null)
    assert.deepEqual(prefs.readIssueDraft(scope, otherRepo), { edit: otherRepo.edit, draft: otherRepo.draft })
    prefs.clearIssueLocation(scope, latest)
    assert.equal(prefs.readIssueLocation(scope, target), null)
    assert.deepEqual(prefs.readIssueDraft(scope, target), { edit: latest.edit, draft })
    prefs.saveIssueRecovery(scope, otherIssue)
    assert.equal(prefs.readIssueLocation(scope, target).number, otherIssue.number)
    assert.deepEqual(prefs.readIssueDraft(scope, target), { edit: latest.edit, draft })
  } finally { prefs.close() }
})

test('Pack upgrades import only their own inputs, preserve newer edits and retain deletions on restart', t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-inputs-')), id = randomUUID()
  let p = new Pack(root, id, 'Engineering')
  const other = new Pack(root, randomUUID(), 'Design')
  t.after(() => {
    p.db.close()
    other.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const thread = p.agent('Rivet', 'Build', 'R', { provider: 'ollama', model: 'fixture' })
  const message = p.event(thread, null, 'owner', 'text', {text: 'Review this'})
  p.db.exec('DROP TABLE owner_inputs; PRAGMA user_version=67')
  p.db.close()
  p = new Pack(root, id)
  const inputs = [
    { key: 'draft:' + thread, value: 'unsent' },
    { key: ['message-reaction', id, thread, message].join('/'), value: '👍' },
    { key: ['model.intent', id, thread].join(':'), value: 'choice' },
    { key: 'knowledge-draft:' + id, value: 'note' },
  ]
  saveOwnerInput(p, { ...inputs[0], value: 'newer edit' })
  assert.deepEqual(importOwnerInputs(other, inputs), [])
  assert.throws(() => saveOwnerInput(other, inputs[0]), /different or expired/)
  assert.deepEqual(importOwnerInputs(p, inputs), inputs.map(i => i.key))
  assert.deepEqual(importOwnerInputs(p, inputs), inputs.map(i => i.key))
  saveOwnerInput(p, { ...inputs[2], value: null })
  p.db.close()
  p = new Pack(root, id)
  assert.deepEqual(ownerInputState(p).values, {
    [inputs[0].key]: 'newer edit',
    [inputs[1].key]: '👍',
    [inputs[3].key]: 'note',
  })
  assert.deepEqual(ownerInputState(other).values, {})
})
