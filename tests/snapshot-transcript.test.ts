import { snapshotView } from './fixtures/snapshot-view.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { snapshotEvents } from '../runtime/snapshot-events.ts'
import { snapshotTranscripts } from '../server/snapshot-transcript.ts'
import { readSnapshotTranscript, restoreSnapshotTranscript } from '../ui/snapshot-transcript.ts'
import type { Row } from '../ui/cards.tsx'

test('snapshot event reuse follows the current rows, including old annotations and edits', () => {
  const project = snapshotEvents()
  const pack = {}
  const visible = new Set<string>()
  const rows = [
    { id: 'one', thread: 'a', body: '{"text":"Old"}', hidden: 0 },
    { id: 'two', thread: 'b', body: '{"text":"Second"}', hidden: 0 },
  ]
  const baseline = project(pack, rows, visible)
  const hidden = project(pack, [{ ...rows[0], hidden: 1 }, rows[1]], visible)
  assert.equal(hidden[0].hidden, 1)
  assert.equal(baseline[0].hidden, 0)
  assert.equal(hidden[0].body, baseline[0].body)
  assert.equal(hidden[1], baseline[1])
  const edited = { ...rows[0], body: '{"text":"Edited"}' }
  assert.deepEqual(project(pack, [rows[1], edited], visible).map(row => row.body.text), ['Second', 'Edited'])
  assert.deepEqual(project(pack, [rows[1], edited], new Set(['b'])).map(row => row.id), ['one'])
  assert.notEqual(project({}, rows, visible)[0].body, baseline[0].body)
})

test('opt-in transcript updates reconstruct exact snapshots in order', () => {
  const wire = snapshotTranscripts()
  const pack = { id: 'first' }
  const first = { id: 'one', body: { text: 'Old' } }
  const middle = { id: 'two', body: { text: 'Middle' } }
  const last = { id: 'three', body: { text: 'Last' } }
  const appended = { id: 'four', body: { text: 'New' } }
  const initial = { pack, rev: 1, events: [first, middle, last], tasks: [] }
  assert.equal(wire.project(initial, undefined), initial)
  let current = wire.project(initial, null) as Row
  for (const events of [
    initial.events,
    [...initial.events, appended],
    [{ ...first, body: { text: 'Edited old message' } }, middle, last, appended],
    [first, last, appended],
    [appended, first, last],
    [],
  ]) {
    const next = { pack, rev: current.rev + 1, events, tasks: [current.rev] }
    const before = readSnapshotTranscript(snapshotView(current))!
    const result = wire.project(next, before.version) as Row
    if (events[0] === appended) assert.deepEqual(result.events, events)
    else {
      assert.equal(result.events, undefined)
      assert.equal(restoreSnapshotTranscript(snapshotView(result), undefined), undefined)
      assert.equal(restoreSnapshotTranscript(snapshotView(result), { ...before, pack: 'other' }), undefined)
    }
    current = restoreSnapshotTranscript(snapshotView(result), before)!
    assert.deepEqual(current, { ...next, transcriptVersion: result.transcriptVersion })
  }
  const mismatched = { pack: 'other', rev: 1, transcriptVersion: current.transcriptVersion }
  wire.prepare(mismatched)
  assert.equal(mismatched.rev, undefined)
  const replay = { pack: pack.id, rev: 1, transcriptVersion: current.transcriptVersion }
  const restarted = snapshotTranscripts()
  restarted.prepare(replay)
  assert.equal(replay.rev, undefined)
  const fresh = restarted.project(initial, replay.transcriptVersion) as Row
  assert.deepEqual(fresh.events, initial.events)
  assert.notEqual(fresh.transcriptVersion, replay.transcriptVersion)
})
