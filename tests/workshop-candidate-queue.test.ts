import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { DependencyWatches, aegisThread } from '../runtime/workshop/dependency-watches.ts'

test('publisher overflow survives reopen and drains only fresh candidates', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'candidate-burst-'))
  let p = createWorkshop(dir, new Set(), developmentCheckout)
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  installSkillTables(p)
  installReviews(p)
  const sender = p.one('select owner from threads where id=?', aegisThread(p)!).owner
  const gauge = p.one('select member from workshop_engineer where id=1').member
  for (const id of [sender, gauge]) p.run('update agents set peer=? where id=?', 'fixture-' + id, id)
  let count = 0
  const watch = new DependencyWatches(async (_, checked) => ({ checked, coverage: [], items: [{ key: 'publisher:Fixture', title: 'Fixture', packs: [], state: Array.from({ length: count }, (_, i) => ({ repo: `Fixture/M${i}`, revision: 'a'.repeat(40) })), evidence: 'https://huggingface.co/api/models?author=Fixture&sort=lastModified&direction=-1&limit=50&full=true' }] }))
  const scan = (now: number) => watch.scan(p, new Set([p]), true, now)
  const packets = () => p.rows("select body from outbox where json_extract(body,'$.kind')='question'").map(row => JSON.parse(row.body))
  const receive = (q: ReturnType<typeof JSON.parse>) => {
    assert.equal(q.to, gauge)
    p.receive(gauge, 'fixture-' + sender, q)
    assert.equal(p.rows('select 1 from inbox where id=?', q.id).length, 1)
    return JSON.parse(p.one('select body from events where id=?', q.parent).body).candidates
  }
  await scan(100)
  count = 21
  await scan(200)
  const [first] = packets()
  assert.equal(receive(first).length, 20)
  const id = p.id
  p.db.close(); p = new Pack(dir, id)
  assert.equal(p.rows('select 1 from workshop_model_candidates where review=?', first.task).length, 20)
  assert.equal(p.rows('select 1 from workshop_model_candidates where review is null').length, 1)
  await scan(300)
  assert.equal(packets().length, 1)
  count++
  await scan(400)
  assert.deepEqual(receive(packets().find(q => q.id !== first.id)).map((c: { repo: string }) => c.repo), ['Fixture/M20', 'Fixture/M21'])
  assert.equal(p.rows('select 1 from workshop_model_candidates where review is null').length, 0)
})
