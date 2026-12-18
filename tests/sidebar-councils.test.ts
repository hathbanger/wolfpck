import assert from 'node:assert/strict'
import test from 'node:test'
import { councilMonograms, currentPackCouncilSittings, sidebarCouncils } from '../ui/sidebar-councils.ts'

const design = { id: 'design-1', series: 'design', number: 1, name: 'Design' }
const designLatest = { ...design, id: 'design-2', number: 2 }
const launch = { id: 'launch-1', series: 'launch', number: 1, name: 'Launch' }
const sittings = [designLatest, launch, design]

test('each council appears once and links to its latest sitting from another conversation', () => {
  assert.deepEqual(sidebarCouncils(sittings, 'wolf-chat'), [
    { id: 'design', latest: designLatest, count: 2, selected: false, target: designLatest.id },
    { id: 'launch', latest: launch, count: 1, selected: false, target: launch.id },
  ])
})

test('viewing an older sitting selects only its council and keeps that sitting open', () => {
  assert.deepEqual(sidebarCouncils(sittings, design.id).map(({ selected, target }) => [selected, target]), [
    [true, design.id],
    [false, launch.id],
  ])
})

test('another Pack snapshot replaces the shortcuts, including when it has none', () => {
  const other = { ...launch, id: 'other-1', series: 'other' }
  assert.deepEqual(sidebarCouncils([other], design.id).map(({ id, selected }) => [id, selected]), [
    [other.series, false],
  ])
  assert.deepEqual(sidebarCouncils([], design.id), [])
})

test('a previous Pack snapshot cannot leave its Council shortcuts in the new Pack', () => {
  assert.deepEqual(currentPackCouncilSittings('previous', 'previous', sittings), sittings)
  assert.deepEqual(currentPackCouncilSittings('previous', 'current', sittings), [])
  assert.deepEqual(currentPackCouncilSittings(undefined, 'current'), [])
  assert.deepEqual(currentPackCouncilSittings('current', 'current'), [])
})

test('Council monograms distinguish names and initial collisions without color', () => {
  const entries = [
    { id: 'vault', latest: { name: 'Vault CLI' } },
    { id: 'dombot', latest: { name: 'DomBot Council' } },
    { id: 'other', latest: { name: 'Version Control' } },
    { id: 'review', latest: { name: 'Évaluation' } },
    { id: 'symbols', latest: { name: '⚖️' } },
  ]
  const marks = councilMonograms(entries)
  assert.equal(marks.get('vault'), 'VC2')
  assert.equal(marks.get('other'), 'VC1')
  assert.equal(marks.get('dombot'), 'DC')
  assert.equal(marks.get('review'), 'ÉV')
  assert.equal(marks.get('symbols'), '•')
  assert.deepEqual(councilMonograms(entries.slice().reverse()), marks)
})
