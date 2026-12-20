import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { Pack } from '../runtime/store.ts'

const root = join(import.meta.dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sources(path) : /\.(ts|tsx|cjs|mjs)$/.test(name) ? [path] : []
  })
}

test('runtime queries test task expiry with expired_task, not a correlated expired_source_tasks scan', () => {
  const offenders = [join(root, 'runtime'), join(root, 'server')].flatMap(sources).flatMap(file =>
    readFileSync(file, 'utf8').split('\n').flatMap((line, i) =>
      /from\s+expired_source_tasks\b[^)]*\bwhere\b/i.test(line) ? [`${relative(root, file)}:${i + 1}`] : []))
  assert.deepEqual(offenders, [], 'Use expired_task(task): SQLite rebuilds the expired_source_tasks view for every correlated row')
})

test('expiry checks stay cheap on a Pack with a large exposure history', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-perf-budget-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const p = new Pack(base, randomUUID(), 'Budget')
  p.db.exec('PRAGMA foreign_keys=OFF')
  p.tx(() => {
    p.run("insert into kit_epoch values('m','r',5)")
    for (let i = 0; i < 3000; i++) {
      p.run("insert into tasks(id,state,input) values(?,'done','x')", 't' + i)
      p.run('insert into segments(id,task) values(?,?)', 's' + i, 't' + i)
    }
    for (let i = 0; i < 60000; i++) p.run("insert into kit_exposure values(?,'m','r',?)", (i % 2 ? 's' : 't') + (i % 3000) + (i >= 6000 ? '-' + i : ''), i % 7)
  })
  const check = p.db.prepare('select count(*) n from tasks where not expired_task(id)')
  const started = performance.now()
  const live = check.get()!.n as number
  const ms = performance.now() - started
  assert.equal(live, 3000 - new Set(p.rows("select distinct task from expired_source_tasks").map(r => r.task)).size)
  assert.ok(ms < 1500, `3000 expiry checks took ${Math.round(ms)} ms`)
})
