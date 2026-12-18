import { readWorking } from './working-note.ts'
// Owner-curated profile notebook. Normal tools never receive a lookup by arbitrary membership.
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { noteFilename } from './note-links.ts'

const revisionId = z.string().regex(/^[0-9a-f]{32}$/)
const body = z
  .string()
  .max(8000)
  .refine(
    (s) => !s.includes('\0') && s.isWellFormed(),
    'Use valid text for the note',
  )
export const memorySchema = `
  CREATE TABLE IF NOT EXISTS private_revisions(id TEXT PRIMARY KEY,member TEXT NOT NULL REFERENCES agents,previous TEXT REFERENCES private_revisions,body TEXT NOT NULL,author TEXT NOT NULL,at INTEGER NOT NULL,boundary INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS private_by_member ON private_revisions(member);
  INSERT INTO private_revisions SELECT lower(hex(randomblob(16))),a.id,NULL,coalesce(a.memory,''),'Existing profile',unixepoch('subsec')*1000,coalesce((select max(rowid) from events),0) FROM agents a WHERE NOT EXISTS(SELECT 1 FROM private_revisions r WHERE r.member=a.id);
  CREATE TRIGGER IF NOT EXISTS private_created AFTER INSERT ON agents BEGIN
    INSERT INTO private_revisions VALUES(lower(hex(randomblob(16))),new.id,NULL,coalesce(new.memory,''),'Owner',unixepoch('subsec')*1000,0);
  END;
  CREATE TRIGGER IF NOT EXISTS private_edited AFTER UPDATE OF memory ON agents WHEN old.memory IS NOT new.memory BEGIN
    INSERT INTO private_revisions VALUES(lower(hex(randomblob(16))),new.id,(select id from private_revisions where member=new.id order by rowid desc limit 1),new.memory,'Owner',unixepoch('subsec')*1000,coalesce((select max(rowid) from events),0));
  END;
  CREATE TABLE IF NOT EXISTS memory_publications(id TEXT PRIMARY KEY,member TEXT NOT NULL REFERENCES agents,version TEXT NOT NULL REFERENCES private_revisions,name TEXT NOT NULL);
  PRAGMA user_version=11;`

export function notebook(p: Pack, member: string) {
  return p.one(
    'select r.* from private_revisions r join active_agents a on a.id=r.member where r.member=? order by r.rowid desc limit 1',
    z.uuid().parse(member),
  )
}
export function readMemory(p: Pack, member: string, version?: string) {
  const head = notebook(p, member)
  const selected = version
    ? p.one(
        'select * from private_revisions where id=? and member=?',
        revisionId.parse(version),
        member,
      )
    : head
  return {
    head: head.id,
    version: selected.id,
    text: selected.body,
    author: selected.author,
    at: selected.at,
    history: p.rows(
      "select id,at,author,(body='') as empty from private_revisions where member=? order by rowid desc",
      member,
    ),
  }
}
export function saveMemory(
  p: Pack,
  member: string,
  base: string,
  text: string,
) {
  const current = notebook(p, member)
  revisionId.parse(base)
  body.parse(text)
  if (current.previous === base && current.body === text)
    return readMemory(p, member)
  if (current.id !== base)
    throw Error(
      'This note changed. Read the current version before saving your draft.',
    )
  if (current.body !== text)
    p.run('update agents set memory=? where id=?', text, member)
  return readMemory(p, member)
}
export function shareMemory(
  p: Pack,
  member: string,
  version: string,
  name: string,
  key: string,
  working = false,
) {
  z.uuid().parse(key)
  z.string().regex(noteFilename).parse(name)
  const note = working
    ? readWorking(p, member, version)
    : readMemory(p, member, version)
  const table = working ? 'working_publications' : 'memory_publications'
  const other = working ? 'memory_publications' : 'working_publications'
  if (p.rows('select 1 from ' + other + ' where id=?', key).length)
    throw Error('Share identifier already used')
  const intent = p.rows('select * from ' + table + ' where id=?', key)[0]
  if (
    intent &&
    (intent.member !== member ||
      intent.version !== version ||
      intent.name !== name)
  )
    throw Error('Share identifier already used')
  const committed =
    intent &&
    p.rows(
      "select revision from knowledge_edits where id=? and status='saved'",
      key,
    )[0]
  if (committed) return committed.revision
  if ('stale' in note && note.stale)
    throw Error(
      'Review and save the working note before sharing. Its source changed.',
    )
  if (note.head !== version || !note.text.trim())
    throw Error('Select the current saved note before sharing.')
  if (!intent) {
    if (p.rows('select id from knowledge_edits where id=?', key).length)
      throw Error('Share identifier already used')
    if (lstatSync(join(p.knowledgeDir(), name), { throwIfNoEntry: false }))
      throw Error('A file already has that name. Choose another title.')
    p.run(
      'insert into ' + table + ' values(?,?,?,?)',
      key,
      member,
      version,
      name,
    )
  }
  const result = p.knowledge.save({ key, name, base: null, text: note.text })
  if (result.status !== 'saved')
    throw Error(
      'The copy could not be published. Check the shared folder and choose a new title.',
    )
  return result.revision
}
