import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'

test('renaming an agent renames it on every Council it sits on, and reopening repairs stale names', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-council-rename-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = randomUUID()
  const p = new Pack(root, id, 'Rename Pack')
  const agent = randomUUID()
  p.run("insert into agents(id,name,role,avatar) values(?,?,?,?)", agent, 'DomBot', 'You are DomBot.', 'DB')
  p.db.exec('pragma foreign_keys=off')
  for (const council of ['c1', 'c2']) {
    p.db.prepare("insert into council_members(council,id,kind,name,lens) values(?,?,'agent',?,?)").run(council, agent, 'DomBot', 'Operations')
    p.db.prepare("insert into council_members(council,id,kind,name) values(?,'owner','human','Owner')").run(council)
  }
  const names = () => p.rows("select council,name from council_members where id=? order by council", agent).map((r) => r.name)
  p.run('update agents set name=? where id=?', 'HathBot', agent)
  assert.deepEqual(names(), ['HathBot', 'HathBot'])
  assert.equal(p.one("select name from council_members where council='c1' and id='owner'").name, 'Owner')
  p.db.exec('drop trigger council_member_renamed')
  p.run('update agents set name=? where id=?', 'Old', agent)
  assert.deepEqual(names(), ['HathBot', 'HathBot'])
  p.db.close()
  const reopened = new Pack(root, id)
  assert.deepEqual(reopened.rows('select name from council_members where id=? order by council', agent).map((r) => r.name), ['Old', 'Old'])
  reopened.db.close()
})
