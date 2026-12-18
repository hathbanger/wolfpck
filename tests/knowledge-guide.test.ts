import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { packGuide, guideSource } from '../runtime/knowledge-guide.ts'
import { invoke, ownerPrincipal } from '../runtime/toolkit/host.ts'

test('the shared guide follows indexed revisions, reads pinned evidence and enforces sharing before reusing a cached guide', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-guide-')),
    id = randomUUID()
  let p = new Pack(root, id, 'Demo')
  try {
    const thread = p.agent('Kit', 'Editor', 'K', {
        provider: 'ollama',
        model: 'fixture',
      }),
      member = p.one('select owner from threads where id=?', thread).owner
    assert.equal(packGuide(p).state, 'unconfigured')
    p.run('update pack_workspace set homebase=?', root)
    p.run(
      "insert into kit_sources(id,kind,label,location,state,revision,indexed) values('home','disk','Demo',?,'ready','r1',1)",
      root,
    )
    function add(path: string, text: string) {
      p.run(
        "insert or replace into kit_files values('home',?,?,?,1)",
        path,
        createHash('sha256').update(text).digest('hex'),
        text,
      )
    }
    add(
      'README.md',
      '# Demo\n\nProject owners share a complete timeline of releases.',
    )
    add('core.ts', 'export const x = 1')
    add('ui.ts', 'import {x} from "./core"')
    p.run(
      "insert into kit_graph_snapshot values('home','signature','r1',null,3,0,'[]')",
    )
    p.run(
      "insert into kit_graph_edges values('home','ui.ts','core.ts','imports','source',''),('home','core.ts','ui.ts','similar content','semantic','')",
    )
    for (const [visibility, key] of [
      ['shared', 'shared-id'],
      ['private', 'private-id'],
    ]) {
      p.run('insert into kit_memory values(?,?,?,1)', key, member, visibility)
      p.run(
        "insert into kit_versions values(?,1,?,'decision',?,?,'active','fixture',1,'created')",
        key,
        member,
        key,
        key,
      )
    }
    const guide = packGuide(p)
    assert.equal(guide.imports, 1)
    assert.ok(guide.entries.some((e) => e.key === 'module/core.ts'))
    assert.equal(
      guide.entries.find((e) => e.key === 'memory/shared-id')?.by,
      'Kit',
    )
    assert.ok(!JSON.stringify(guide).includes('private-id'))
    const file = guide.entries.find((e) => e.key === 'overview')!.refs[0]
    assert.match(guideSource(p, file).text, /timeline/)
    const asMember = () =>
      invoke(p, ownerPrincipal(p, member), 'knowledge.guide', {
        entry: 'overview',
      })
    assert.equal((await asMember()).outcome, 'ok')
    p.run('insert into kit_denials values(?,?)', member, 'home')
    p.run('insert into kit_denials values(?,?)', member, 'memory/shared-id')
    assert.equal(packGuide(p).entries.length, 0)
    assert.throws(() => guideSource(p, file), /no longer shared/)
    assert.notEqual((await asMember()).outcome, 'ok')
    p.run('delete from kit_denials')
    add(
      'README.md',
      '# Demo\n\nA changed project brief appears after this index run.',
    )
    p.run("update kit_sources set revision='r2',indexed=2 where id='home'")
    p.run("update kit_versions set state='archived' where memory='shared-id'")
    assert.equal(packGuide(p).imports, null)
    assert.throws(() => guideSource(p, file), /changed/)
    assert.match(packGuide(p).entries[0].text, /changed project/)
    assert.ok(!JSON.stringify(packGuide(p)).includes('shared-id'))
    p.db.close()
    p = new Pack(root, id)
    assert.match(packGuide(p).entries[0].text, /changed project/)
    p.run("update pack_workspace set homebase='different'")
    assert.equal(packGuide(p).entries.length, 0)
    assert.equal(p.knowledge.list().documents.length, 0)
  } finally {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
