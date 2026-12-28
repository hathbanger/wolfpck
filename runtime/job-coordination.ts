import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { KitError, scrub, type Principal } from './toolkit/contracts.ts'

import { inheritAccess, recordAccess } from './toolkit/access.ts'
import { contextExpired, reconcileSources, rememberSources, sourcesFor } from './source-context.ts'
import { permitsSharedEvidence } from './work-handoffs.ts'
import { coordinationPublishInput, coordinationReadInput } from './toolkit/coordination-contract.ts'

export const coordinationMigration = `
CREATE TABLE IF NOT EXISTS job_coordination_artifacts (
  id TEXT PRIMARY KEY,
  root TEXT NOT NULL REFERENCES roots ON DELETE CASCADE,
  task TEXT NOT NULL REFERENCES tasks ON DELETE CASCADE,
  author TEXT NOT NULL REFERENCES agents,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created INTEGER NOT NULL,
  UNIQUE(task,key)
);
CREATE INDEX IF NOT EXISTS job_coordination_by_root ON job_coordination_artifacts(root,created,id);
`

const metadata = 'id,task,author,key,title,created'

export function coordinationResources(p:Pack, context:string) {
  return p.rows('select distinct resource from kit_exposure where context=?',context).map(r=>String(r.resource))
}
function readable(p:Pack,c:Principal,artifact:string) {
  return !contextExpired(p,artifact) && permitsSharedEvidence(p,[c.member,...c.audience],coordinationResources(p,artifact))
}
export function exposeCoordination(p:Pack,c:Principal,artifact:string) {
  inheritAccess(p,c.run,[],[artifact])
  rememberSources(p,c.run,sourcesFor(p,{contexts:[artifact]}))
  recordAccess(p,c,new Set(coordinationResources(p,artifact)))
}
export function activeCoordinationTask(p: Pack, c: Principal) {
  if (c.actor !== 'agent' || !c.root) return undefined
  return p.rows(`select t.id from segments s join tasks t on t.id=s.task and t.thread=s.thread
    where s.id=? and t.root=? and t.thread=? and t.owner=? and t.state='running'
      and not exists(select 1 from segments later where later.task=t.id and later.rowid>s.rowid)`,
    c.run,c.root,c.session,c.member)[0]?.id as string | undefined
}

// Members of a Pack may share their notes, findings and test evidence with each other.
// Messages meant for one person, revoked sources and each recipient's own limits still hold.
export function mayPublishCoordination(p: Pack,c: Principal,audience: string[]) {
  return !(
    contextExpired(p,c.run) || p.rows(`select 1 from segments where id=? and
      (json_extract(manifest,'$.heldMessage')=1 or json_extract(manifest,'$.chiefDeckReview')=1)`,c.run).length ||
    p.rows('select 1 from json_each(?) where value not in (select id from agents) limit 1',JSON.stringify(audience)).length ||
    !permitsSharedEvidence(p,audience,coordinationResources(p,c.run))
  )
}

export function jobCoordination(p: Pack, c: Principal, input: unknown, publish: boolean) {
  c.guard()
  const task = activeCoordinationTask(p,c)
  if (!task) throw new KitError('denied','An active task in this job is required.')
  reconcileSources(p)
  if (!publish) {
    const {id} = z.strictObject(coordinationReadInput).parse(input)
    if (!id) {
      const artifacts = p.rows(`select ${metadata} from job_coordination_artifacts where root=? order by created desc,id`,c.root).filter(a=>readable(p,c,a.id))
      for (const artifact of artifacts) exposeCoordination(p,c,artifact.id)
      return {artifacts}
    }
    const artifact = p.rows(`select ${metadata},body from job_coordination_artifacts where root=? and id=?`,c.root,id)[0]
    if (!artifact || !readable(p,c,artifact.id)) throw new KitError('failed','Artifact not found in this job or its evidence is unavailable.')
    exposeCoordination(p,c,artifact.id)
    return artifact
  }
  if (!mayPublishCoordination(p,c,[c.member,...c.audience]))
    throw new KitError('denied','This run includes private or unavailable evidence. Use an authorized shared task to publish the artifact.')
  const {key,title,body} = z.strictObject(coordinationPublishInput).parse(input)
  if ([key,title,body].some(text=>scrub(text)!==text)) throw new KitError('denied','Remove credentials from the artifact.')
  return p.tx(()=>{
    const existing = p.rows(`select ${metadata},body from job_coordination_artifacts where root=? and task=? and key=?`,c.root,task,key)[0]
    if (existing) {
      if (!readable(p,c,existing.id)) throw new KitError('denied','The earlier artifact evidence is no longer available.')
      if (title!==existing.title || body!==existing.body) throw new KitError('denied','This key already names an immutable artifact. Use a new key.')
      const {body: _body,...record} = existing
      return {...record,reused:true}
    }
    if (p.one('select count(*) n from job_coordination_artifacts where root=?',c.root).n >= 100)
      throw new KitError('denied','This job has reached its 100-artifact limit.')
    const record = {id:randomUUID(),task,author:c.member,key,title,created:Date.now()}
    p.run(`insert into job_coordination_artifacts(${metadata},root,body) values(?,?,?,?,?,?,?,?)`,
      record.id,task,c.member,key,title,record.created,c.root,body)
    inheritAccess(p,record.id,[],[c.run])
    rememberSources(p,record.id,sourcesFor(p,{contexts:[c.run]}))
    return {...record,reused:false}
  })
}

