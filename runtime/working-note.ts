// An agent's private, provisional Markdown. The host binds every write to a run and membership.
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Pack } from './store.ts'
import {
  reconcileSources,
  contextExpired,
  rememberSources,
  sourcesFor,
} from './source-context.ts'

const revisionId = z.string().regex(/^[0-9a-f]{32}$/)
const content = z
  .string()
  .max(2400)
  .refine(
    (s) => s.isWellFormed() && !s.includes('\0'),
    'Use valid Markdown up to 2,400 characters.',
  )
export const workingSchema = `
CREATE TABLE IF NOT EXISTS working_revisions(id TEXT PRIMARY KEY,member TEXT NOT NULL REFERENCES agents,previous TEXT REFERENCES working_revisions,body TEXT NOT NULL,author TEXT NOT NULL,at INTEGER NOT NULL,segment TEXT REFERENCES segments,private_base TEXT);
CREATE INDEX IF NOT EXISTS working_by_member ON working_revisions(member);
INSERT INTO working_revisions SELECT lower(hex(randomblob(16))),id,NULL,'','Owner',unixepoch('subsec')*1000,NULL,NULL FROM agents a WHERE NOT EXISTS(SELECT 1 FROM working_revisions r WHERE r.member=a.id);
CREATE TRIGGER IF NOT EXISTS working_created AFTER INSERT ON agents BEGIN
 INSERT INTO working_revisions VALUES(lower(hex(randomblob(16))),new.id,NULL,'','Owner',unixepoch('subsec')*1000,NULL,NULL);
END;
CREATE TABLE IF NOT EXISTS working_writes(task TEXT PRIMARY KEY REFERENCES tasks,revision TEXT NOT NULL REFERENCES working_revisions);
CREATE TABLE IF NOT EXISTS working_exposures(segment TEXT REFERENCES segments,revision TEXT REFERENCES working_revisions,PRIMARY KEY(segment,revision));
CREATE TABLE IF NOT EXISTS working_publications(id TEXT PRIMARY KEY,member TEXT NOT NULL REFERENCES agents,version TEXT NOT NULL REFERENCES working_revisions,name TEXT NOT NULL);
CREATE VIEW IF NOT EXISTS working_state AS SELECT w.*,
  w.rowid=(SELECT max(r.rowid) FROM working_revisions r WHERE r.member=w.member) AS current,
  (EXISTS(SELECT 1 FROM expired_context e WHERE e.context=w.id) OR
   (w.private_base IS NOT NULL AND w.private_base IS NOT (SELECT r.id FROM private_revisions r WHERE r.member=w.member ORDER BY r.rowid DESC LIMIT 1))) AS stale
  FROM working_revisions w;
CREATE VIEW IF NOT EXISTS retired_working_segments AS SELECT x.segment FROM working_exposures x JOIN working_state w ON w.id=x.revision WHERE w.current=0 OR w.stale=1;
PRAGMA user_version=14;`

export function workingHead(p: Pack, member: string) {
  return p.one(
    'select w.* from working_state w join active_agents a on a.id=w.member where w.id=(select id from working_revisions where member=? order by rowid desc limit 1)',
    member,
  )
}
export function readWorking(p: Pack, member: string, version?: string) {
  reconcileSources(p)
  const head = workingHead(p, member)
  const w = version
    ? p.one(
        'select * from working_state where member=? and id=?',
        member,
        revisionId.parse(version),
      )
    : head
  return {
    head: head.id,
    version: w.id,
    text: w.body,
    author: w.author,
    at: w.at,
    stale: !!w.stale,
    history: p.rows(
      "select id,at,author,(body='') as empty from working_revisions where member=? order by rowid desc",
      member,
    ),
  }
}
function write(
  p: Pack,
  member: string,
  base: string,
  text: string,
  author: string,
  segment: string | null,
  privateBase: string | null,
) {
  content.parse(text)
  const current = workingHead(p, member)
  if (current.id !== revisionId.parse(base))
    throw Error(
      'The working note changed. Read the current version before saving.',
    )
  if (current.body === text && !current.stale && !segment)
    return current.id as string
  const revision = randomBytes(16).toString('hex')
  p.run(
    'insert into working_revisions values(?,?,?,?,?,?,?,?)',
    revision,
    member,
    base,
    text,
    author,
    Date.now(),
    segment,
    privateBase,
  )
  if (segment)
    rememberSources(p, revision, sourcesFor(p, { contexts: [segment] }))
  return revision
}
export function editWorking(
  p: Pack,
  member: string,
  base: string,
  text: string,
) {
  reconcileSources(p)
  const head = workingHead(p, member)
  if (!(
    head.previous === base &&
    head.body === text &&
    !head.segment &&
    !head.stale
  ))
    write(p, member, base, text, 'Owner', null, null)
  return readWorking(p, member)
}
// Caller owns the SQLite transaction. A task has at most one committed working-note write.
export function agentWorking(
  p: Pack,
  task: Record<string, any>,
  segment: string,
  text: string,
) {
  p.guard(task)
  if (!content.parse(text).trim()) throw Error('A working note needs text.')
  const s = p.one(
    `select s.manifest,t.owner,a.name from segments s join tasks t on t.id=s.task join active_agents a on a.id=t.owner join active_threads h on h.id=t.thread
    where s.id=? and t.id=? and t.owner=? and t.parent is null and h.peer is null and h.owner=t.owner and not exists(select 1 from groups g where g.id=h.id)`,
    segment,
    task.id,
    task.owner,
  )
  const m = JSON.parse(s.manifest)
  if (!m.workingWrite || !m.workingBase)
    throw Error('Working notes are available in personal chats.')
  const saved = p.rows(
    'select w.* from working_writes c join working_revisions w on c.revision=w.id where c.task=? and (w.segment=? or not exists(select 1 from side_sessions where thread=?))',
    task.id,
    segment,
    task.thread,
  )[0]
  if (saved) {
    if (saved.body !== text)
      throw Error('This task already saved its working note.')
    return saved.id as string
  }
  reconcileSources(p)
  if (
    contextExpired(p, segment) ||
    (m.privateRevision &&
      !p.rows(
        'select 1 where ?=(select id from private_revisions where member=? order by rowid desc limit 1)',
        m.privateRevision,
        task.owner,
      ).length) ||
    p.rows('select 1 from retired_working_segments where segment=?', segment)
      .length
  )
    throw Error(
      'The note’s source changed. Start from the current information.',
    )
  const revision = write(
    p,
    s.owner,
    m.workingBase,
    text,
    s.name,
    segment,
    m.privateRevision ?? null,
  )
  // A side session keeps one job for all its steps, so it can save once in each.
  p.run('insert or replace into working_writes values(?,?)', task.id, revision)
  p.run(
    'insert or ignore into working_exposures values(?,?)',
    segment,
    revision,
  )
  if (!m.workingCommand)
    p.event(task.thread, task.id, 'system', 'outcome', {
      text: 'Working note saved.',
      workingSaved: revision,
      segment,
    })
  return revision
}

export const workingCommand = /^\/note(?:\s|$)/i
