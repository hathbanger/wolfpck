import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { wolfpackd } from './fixtures/wolfpackd.ts'

test('browsers choose homebases only inside approved folders', { timeout: 30000 }, async (t) => {
  const s = await wolfpackd(t)
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-browse-')))
  t.after(() => rmSync(area, { recursive: true, force: true }))
  const allowed = join(area, 'allowed'), outside = join(area, 'outside')
  for (const dir of [join(allowed, 'project'), join(allowed, '.secret'), outside]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(allowed, 'notes.md'), '# Notes\n')
  writeFileSync(join(allowed, 'data.bin'), 'x')
  symlinkSync(outside, join(allowed, 'escape'))
  writeFileSync(join(s.root, 'server', 'browse-roots.json'), JSON.stringify({ roots: [allowed] }))

  const call = (path: string, body: unknown, token: string) =>
    fetch(s.url + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const { code } = await (await call('/v1/pairing-codes', {}, s.token)).json()
  const phone = (await (await call('/v1/pair', { code, name: 'Phone' }, '')).json()).token as string

  const folders = await (await call('/v1/files', {}, phone)).json()
  assert.equal(folders.path, allowed)
  assert.equal(folders.parent, null)
  assert.deepEqual(folders.entries.map((e: { name: string }) => e.name), ['project'], 'hidden folders, files and links out of the roots are left out')
  const markdown = await (await call('/v1/files', { kind: 'markdown' }, phone)).json()
  assert.deepEqual(markdown.entries.map((e: { name: string }) => e.name), ['project', 'notes.md'])
  const inner = await (await call('/v1/files', { path: join(allowed, 'project') }, phone)).json()
  assert.equal(inner.parent, allowed)
  for (const path of [outside, '/etc', join(allowed, '.secret'), join(allowed, 'escape')])
    assert.equal((await call('/v1/files', { path }, phone)).status, 403, path)
  assert.equal((await call('/v1/files', {}, 'wrong')).status, 401)

  const create = (homebase: string, token: string) =>
    call('/v1/command', { action: 'createPack', args: { name: 'Remote', workspace: { homebase } } }, token)
  const refused = await create(outside, phone)
  assert.equal(refused.status, 400)
  assert.match((await refused.json()).error, /outside the folders/)
  assert.equal((await create(join(allowed, '.secret'), phone)).status, 400)
  assert.equal((await create(join(allowed, 'project'), phone)).status, 200)
  assert.equal((await create(outside, s.token)).status, 200, 'the desktop on this machine is not limited')
})

test('phone Pack edits preserve unrelated changes and honor remote workspace approval', { timeout: 20000 }, async t => {
  const s = await wolfpackd(t)
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-pack-editor-')))
  t.after(() => rmSync(area, { recursive: true, force: true }))
  const project = join(area, 'project'), outside = join(area, 'outside')
  mkdirSync(project)
  mkdirSync(outside)
  const linked = join(project, 'AGENTS.md')
  writeFileSync(linked, '# Shared fixture instructions\n')
  writeFileSync(join(s.root, 'server', 'browse-roots.json'), JSON.stringify({ roots: [project] }))
  async function post(path: string, value: unknown, token = s.token) {
    return fetch(s.url + path, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(value), signal: AbortSignal.timeout(6000),
    })
  }
  async function pair(role: string) {
    const { code } = await (await post('/v1/pairing-codes', { role })).json()
    return (await (await post('/v1/pair', { code, name: role }, '')).json()).access as string
  }
  const pack = await s.command<string>('createPack', { name: 'Field Notes' })
  const phone = await pair('operator'), viewer = await pair('viewer')
  const edit = (edits: unknown, token = phone) => post('/v1/command', { action: 'editPack', args: { pack, edits } }, token)
  const none = { instructionMode: 'none', instructionFile: '', instructionText: '' }
  const file = { ...none, instructionMode: 'file', instructionFile: 'AGENTS.md' }
  assert.equal((await edit({ homebase: { base: '', value: project } }, viewer)).status, 403)
  assert.equal((await edit({ homebase: { base: '', value: outside } })).status, 400)
  const installed = await edit({ homebase: { base: '', value: project }, instructions: { base: none, value: file } })
  assert.equal(installed.status, 200)
  const workspace = (await installed.json()).result.settings.workspace
  assert.equal(workspace.homebase, project)
  assert.equal(workspace.instructionFile, linked)
  assert.deepEqual((await s.command('previewPackWorkspace', { pack, ...workspace })).preview, '# Shared fixture instructions\n')

  await s.command('editPack', { pack, name: 'Renamed on desktop', workspace })
  const name = { base: 'Field Notes', value: 'Renamed on phone' }
  const inline = { ...none, instructionMode: 'inline', instructionText: 'Keep updates concise.' }
  const instructions = { base: { ...file, instructionFile: linked }, value: inline }
  const conflict = (await (await edit({ name, instructions })).json()).result
  assert.deepEqual(conflict.conflicts, ['name'])
  assert.equal(conflict.settings.workspace.instructionFile, linked)

  renameSync(project, join(area, 'unavailable'))
  const recovery = await edit({ instructions })
  assert.equal(recovery.status, 200)
  const final = (await recovery.json()).result
  assert.equal(final.settings.name, 'Renamed on desktop')
  assert.equal(final.settings.workspace.homebase, project)
  assert.equal(final.settings.workspace.instructionText, inline.instructionText)
  assert.deepEqual((await (await edit({ instructions })).json()).result, final, 'a lost response can be replayed')
})
