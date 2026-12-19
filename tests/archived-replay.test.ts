import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { archivedReplayPassed } from '../runtime/workshop/archived-replay.ts'
test('archived source needs distinct timely results on the exact watch and head for every suite', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('create table watch_runner_checks(task,head,path,outcome,at integer); create table watch_care_jobs(task,watch); create table watch_repair_rounds(task,head)')
    const head='a'.repeat(40), other='b'.repeat(40), paths=['unit','integration']
    const source={rows:(sql:string,...args:SQLInputValue[])=>db.prepare(sql).all(...args)}
    const passed=(origin='origin')=>archivedReplayPassed(source,'watch',head,paths,origin,'last',10,20)
    for (const [task,watch,sha] of [['origin','watch',head],['last','watch',head],['foreign','other',head],['new','watch',head],['old','watch',other]]) {
      db.prepare('insert into watch_care_jobs values(?,?)').run(task,watch)
      db.prepare('insert into watch_repair_rounds values(?,?)').run(task,sha)
    }
    const result=(task:string,sha:string,path:string,at:number,state='passed')=>db.prepare('insert into watch_runner_checks values(?,?,?,?,?)').run(task,sha,path,state,at)
    result('new',head,'unit',11)
    for(const task of ['foreign','origin','last','old']) result(task,head,'integration',12)
    result('old',other,'integration',13);result('new',head,'integration',10);result('new',head,'integration',21)
    assert.equal(passed(),false)
    result('new',head,'integration',14);assert.equal(passed(),true);assert.equal(passed(''),false)
    result('new',head,'integration',15,'failed');assert.equal(passed(),false)
  } finally {db.close()}
})
