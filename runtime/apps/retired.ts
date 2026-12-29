import type { Pack } from '../store.ts'

export function retiredApp(p: Pack, app: string): { notice: string; instead: string } | undefined {
  return p.rows('select notice,instead from app_retirements where app=?', app)[0] as
    { notice: string; instead: string } | undefined
}

export function retireBabysitting(p: Pack) {
  p.db.exec(
    `create table app_retirements(app text primary key references apps, notice text not null, instead text not null, at integer not null)`,
  )
  const insert = `insert into app_retirements select id,?,?,? from apps where id in ('babysitting','pr-desk')`
  p.run(
    insert,
    'The Babysitting app was retired. Your watches are unchanged and are now in Routines.',
    'The Babysitting app was retired. Call github.watch instead: action=start with target and care=true looks after a pull request, watcher names a teammate to do it, and action=list reads current watches.',
    Date.now(),
  )
  p.run(
    'update app_installs set enabled=0,revision=revision+1 where enabled=1 and app in (select app from app_retirements)',
  )
  p.run('delete from app_pins where app in (select app from app_retirements)')
  p.run("delete from app_upgrades where name='babysitting'")
}
