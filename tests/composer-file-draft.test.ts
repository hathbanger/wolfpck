import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const { openProfilePreferences } = createRequire(import.meta.url)('../desktop/profile-preferences.cjs')

test('an unconfirmed Chief handoff keeps the same request and files after reopening the profile', t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-chief-draft-'))
  let prefs = openProfilePreferences(root)
  t.after(() => { prefs.close(); rmSync(root, { force: true, recursive: true }) })
  const request = {pack:'pack-a',key:'original',revision:'first',text:'Send this exact note.',files:[{name:'evidence.txt',bytes:'Zml4dHVyZQ=='}]}
  const access = (action: string, fields: object = {}) => prefs.chiefHandoff('current-admin', {pack:request.pack,action,...fields})
  assert.deepEqual(access('stage',{key:request.key,request}),request)
  prefs.close()
  prefs = openProfilePreferences(root)
  assert.deepEqual(access('read'),request)
  assert.equal(prefs.chiefHandoff('former-admin',{pack:request.pack,action:'read'}),null)
  assert.equal(access('read',{pack:'pack-b'}),null)
  assert.deepEqual(access('stage',{key:'new',request:{...request,key:'new',text:'Changed note.'}}),request)
  access('finish',{key:'new'})
  assert.deepEqual(access('read'),request)
  access('finish',{key:request.key})
  assert.equal(access('read'),null)
})

test('a staged attachment and the exact in-flight envelope survive reopening, scoped to the connection, Pack and thread', t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-file-draft-'))
  let prefs = openProfilePreferences(root)
  t.after(() => { prefs.close(); rmSync(root, { force: true, recursive: true }) })
  const address = { pack: 'pack-a', thread: 'thread-a' }
  const write = (action: string, fields: object = {}) => prefs.fileDraft('connection-a', { ...address, action, ...fields })
  const files = [{ name: 'fixture.txt', bytes: 'Zml4dHVyZQ==' }]
  const staged = write('stage', { key: null, files })
  prefs.close()
  prefs = openProfilePreferences(root)
  assert.deepEqual(write('read'), staged)
  assert.equal(prefs.fileDraft('connection-b', { ...address, action: 'read' }), null)
  assert.equal(write('read', { pack: 'pack-b' }), null)
  assert.equal(write('read', { thread: 'thread-b' }), null)
  const pending = { caption: 'exact caption', fresh: true, selection: null }
  assert.deepEqual(write('begin', { key: staged.key, pending }), { ...staged, pending, created: true })
  prefs.close()
  prefs = openProfilePreferences(root)
  assert.deepEqual(write('begin', { key: staged.key, pending: { ...pending, caption: 'newer', fresh: false } }),
    { ...staged, pending, created: false })
  assert.throws(() => write('stage', { key: staged.key, files: [] }), /unconfirmed/)
  assert.equal(write('finish', { key: staged.key }), null)
  assert.equal(write('read'), null)
  const repeat = write('stage', { key: null, files })
  assert.notEqual(repeat.key, staged.key)
  assert.throws(() => write('finish', { key: staged.key }), /draft changed/)
  assert.equal(write('stage', { key: repeat.key, files: [] }), null)
})

test('a definitive first-attempt refusal releases the intent but not the file bytes', t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-file-draft-'))
  const prefs = openProfilePreferences(root)
  t.after(() => { prefs.close(); rmSync(root, { force: true, recursive: true }) })
  const write = (action: string, fields: object = {}) => prefs.fileDraft('local', { pack: 'p', thread: 't', action, ...fields })
  const files = [{ name: 'fixture.txt', bytes: 'Zml4dHVyZQ==' }]
  const { key } = write('stage', { key: null, files })
  const pending = { caption: 'same caption', fresh: true, selection: null }
  write('begin', { key, pending })
  const corrected = write('reject', { key })
  assert.notEqual(corrected.key, key)
  assert.deepEqual(corrected.files, files)
  assert.equal(corrected.pending, null)
  const next = write('begin', { key: corrected.key, pending: { ...pending, fresh: false } })
  assert.deepEqual(next.pending, { ...pending, fresh: false })
})

test('a rejected selected item stays with its draft until the owner edits the unsent attempt', t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-file-draft-'))
  let prefs = openProfilePreferences(root)
  t.after(() => { prefs.close(); rmSync(root, { force: true, recursive: true }) })
  const write = (action: string, fields: object = {}) => prefs.fileDraft('local', { pack: 'p', thread: 't', action, ...fields })
  const files = [{ name: 'fixture.txt', bytes: 'Zml4dHVyZQ==' }]
  const { key } = write('stage', { key: null, files })
  const pending = { caption: 'unchanged caption', fresh: false, selection: ['image-gallery', 'version', 'item', 'revision'] }
  write('begin', { key, pending })
  write('markRejected', { key })
  prefs.close()
  prefs = openProfilePreferences(root)
  assert.deepEqual(write('read'), { key, files, pending: { ...pending, rejected: true } })
  assert.throws(() => write('stage', { key, files: [] }), /unconfirmed/)
  const fresh = write('reject', { key })
  assert.notEqual(fresh.key, key)
  assert.deepEqual(fresh, { key: fresh.key, files, pending: null })
})
