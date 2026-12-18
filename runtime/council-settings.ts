import { z } from 'zod'
import { councilTitle } from './council-title.ts'
import type { Pack } from './store.ts'

export const councilSettingsSchema = `
  create table if not exists council_run_settings (
    session text primary key references council_sessions(id),
    settings text not null
  );
`

export const councilSettingsInput = z.strictObject({
  subtitle: z.string().trim().max(120).default(''),
  description: z.string().trim().max(600).default(''),
  instructions: z.string().trim().max(4000).default(''),
  reportFocus: z.string().trim().max(2000).default(''),
  rounds: z.number().int().min(0).max(3).default(2),
})
export type CouncilSettings = z.infer<typeof councilSettingsInput>
export const defaultCouncilSettings = councilSettingsInput.parse({})

const seriesLookup = `select s.id,s.name,json_extract(s.config,'$.archivedAt') archivedAt from councils c
  join councils s on s.id=coalesce(json_extract(c.config,'$.series'),c.id)
  where c.id=?`

export function assertCouncilActive(p: Pack, thread: string) {
  if (p.rows(seriesLookup,thread)[0]?.archivedAt != null)
    throw Error('Restore this Council before starting work in it.')
}

export function setCouncilArchived(p: Pack, thread: string, archived: boolean) {
  return p.tx(() => {
    const series = p.one(seriesLookup,thread)
    if ((series.archivedAt != null) === archived) return true
    if (archived) {
      const active = p.rows(`select 1 from councils c
        where (c.id=? or json_extract(c.config,'$.series')=?) and (
          exists(select 1 from council_sessions s where s.council=c.id and s.phase in ('assessing','reporting')) or
          exists(select 1 from council_hearings h where h.council=c.id and h.state='open') or
          exists(select 1 from tasks t where t.thread=c.id and t.state in ('queued','claimed','running')) or
          exists(select 1 from council_issue_outputs o join council_sessions s on s.id=o.session
            where s.council=c.id and o.state in ('queued','posting'))
        ) limit 1`,series.id,series.id)
      if (active.length) throw Error('Finish the Council’s active work or close its hearing before removing it.')
      p.run("update councils set config=json_set(config,'$.archivedAt',?) where id=?",Date.now(),series.id)
    } else {
      p.run("update councils set config=json_remove(config,'$.archivedAt') where id=?",series.id)
    }
    return true
  })
}

export function councilSeriesSettings(p: Pack, thread: string): CouncilSettings {
  const saved = p.one(`select json_extract(s.config,'$.settings') settings from councils c
    join councils s on s.id=coalesce(json_extract(c.config,'$.series'),c.id)
    where c.id=?`,thread).settings
  return saved ? councilSettingsInput.parse(JSON.parse(saved)) : defaultCouncilSettings
}

export function councilRunSettings(p: Pack, session: string): CouncilSettings {
  const saved = p.rows('select settings from council_run_settings where session=?',session)[0]?.settings
  return saved ? councilSettingsInput.parse(JSON.parse(saved)) : defaultCouncilSettings
}

export function saveCouncilSettings(p: Pack, thread: string, rawName: unknown, raw: unknown, baseline: unknown) {
  const draft = councilSettingsInput.parse(raw)
  const identity = councilTitle(z.string().trim().min(1).max(80).parse(rawName),draft.subtitle)
  const name = identity.title
  const settings = {...draft,subtitle:identity.subtitle}
  const expected = z.strictObject({name:z.string(),settings:councilSettingsInput}).parse(baseline)
  return p.tx(()=>{
    assertCouncilActive(p,thread)
    const series = p.one(`select s.id,s.name from councils c
      join councils s on s.id=coalesce(json_extract(c.config,'$.series'),c.id)
      join active_threads h on h.id=c.id where c.id=?`,thread)
    const previous = councilSeriesSettings(p,thread)
    if (series.name!==expected.name || JSON.stringify(previous)!==JSON.stringify(expected.settings))
      throw Error('Council settings changed. Reopen the panel to load the latest version.')
    p.run('update councils set config=json_set(config,\'$.settings\',json(?)) where id=?',JSON.stringify(settings),series.id)
    p.run("update councils set name=? where id=? or json_extract(config,'$.series')=?",name,series.id,series.id)
    return {name,settings}
  })
}
