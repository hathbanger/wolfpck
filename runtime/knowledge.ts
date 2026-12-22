// The Markdown file is the current content. SQLite retains observed revisions and save intents.
import { randomUUID, createHash } from 'node:crypto'
import {
  constants,
  closeSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { z } from 'zod'
import type { Pack } from './store.ts'

import {
  noteFilename as filename,
  linkedNote,
  wikiNoteLinks,
} from './note-links.ts'
const maxBytes = 128 * 1024
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const errorCode = (e: unknown) => (e as NodeJS.ErrnoException).code
type Row = Record<string, any>
type FileContent = { text: string; inode: string; stamp: string }
const input = z.object({
  key: z.uuid(),
  name: z.string().regex(filename),
  base: z.uuid().nullable(),
  text: z
    .string()
    .refine(
      (s) => Buffer.byteLength(s) <= maxBytes && !s.includes('\0'),
      'Use a Markdown file under 128 KiB',
    ),
  resolves: z.uuid().optional(),
})

export const knowledgeSchema = `
 CREATE TABLE IF NOT EXISTS knowledge_docs(id TEXT PRIMARY KEY,name TEXT NOT NULL,head TEXT,inode TEXT,stamp TEXT,active INTEGER NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS knowledge_current_path ON knowledge_docs(name) WHERE active=1;
 CREATE TABLE IF NOT EXISTS knowledge_versions(id TEXT PRIMARY KEY,doc TEXT NOT NULL REFERENCES knowledge_docs,parent TEXT,proposal TEXT,hash TEXT NOT NULL,body TEXT NOT NULL,author TEXT NOT NULL,at INTEGER NOT NULL,source TEXT REFERENCES operations);
 CREATE INDEX IF NOT EXISTS knowledge_history ON knowledge_versions(doc);
 CREATE TABLE IF NOT EXISTS knowledge_links(doc TEXT NOT NULL REFERENCES knowledge_docs,target TEXT NOT NULL,PRIMARY KEY(doc,target));
 CREATE TABLE IF NOT EXISTS knowledge_edits(id TEXT PRIMARY KEY,name TEXT NOT NULL,base TEXT,body TEXT NOT NULL,resolves TEXT,status TEXT NOT NULL,revision TEXT,at INTEGER NOT NULL,captured TEXT);
 PRAGMA user_version=10;`

// Notes share one folder, so the inode identifies a renamed note even after a
// restart gives the volume a different device number.
const inodeOf = (value: string | null) => value?.split('/').at(-1)

// Inspect the opened descriptor. A path check alone races external editors.
function readMarkdown(
  path: string,
  cached?: string,
): FileContent | 'unchanged' | undefined {
  let fd
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const stat = fstatSync(fd, { bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(maxBytes))
      return
    const inode = stat.dev + '/' + stat.ino
    const stamp = [inode, stat.size, stat.ctimeNs, stat.mtimeNs].join(':')
    if (stamp === cached) return 'unchanged'
    const buffer = Buffer.alloc(Number(stat.size))
    let n = 0
    while (n < buffer.length) {
      const got = readSync(fd, buffer, n, buffer.length - n, n)
      if (!got) break
      n += got
    }
    if (
      n !== buffer.length ||
      fstatSync(fd, { bigint: true }).ctimeNs !== stat.ctimeNs
    )
      throw Error('Note changed while reading. Try again.')
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(buffer)
    if (!text.includes('\0')) return { text, inode, stamp }
  } catch (e) {
    if (
      errorCode(e) !== 'ENOENT' &&
      errorCode(e) !== 'ELOOP' &&
      !(e instanceof TypeError)
    )
      throw e
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function linkedFiles(text: string) {
  const targets = new Set<string>()
  const tree = fromMarkdown(text)
  wikiNoteLinks()(tree)
  const definitions = new Map<string, string>()
  const references: string[] = []
  function add(raw: string) {
    const name = linkedNote(raw)
    if (name) targets.add(name)
  }
  function visit(node: Nodes) {
    if (node.type === 'link') add(node.url)
    else if (node.type === 'linkReference') references.push(node.identifier)
    else if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url)
    if ('children' in node) for (const child of node.children) visit(child)
  }
  visit(tree)
  for (const ref of references) add(definitions.get(ref) ?? '')
  return targets
}

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })
}
function sameFile(a: string, b: string) {
  const x = stat(a),
    y = stat(b)
  return !!x?.isFile() && !!y?.isFile() && x.dev === y.dev && x.ino === y.ino
}
function remove(path: string) {
  try {
    unlinkSync(path)
  } catch (e) {
    if (errorCode(e) !== 'ENOENT') throw e
  }
}

export class Knowledge {
  private p: Pack
  constructor(pack: Pack) {
    this.p = pack
  }

  private record(
    name: string,
    file: FileContent,
    author: string,
    previous?: Row,
    proposal: string | null = null,
    source: string | null = null,
  ) {
    const p = this.p,
      doc = previous?.id ?? randomUUID()
    const digest = hash(file.text)
    if (!previous)
      p.run(
        'insert into knowledge_docs values(?,?,null,null,null,1)',
        doc,
        name,
      )
    let head = previous?.head
    if (previous?.hash !== digest || proposal || author === 'Owner') {
      head = randomUUID()
      p.run(
        'insert into knowledge_versions values(?,?,?,?,?,?,?,?,?)',
        head,
        doc,
        previous?.head ?? null,
        proposal,
        digest,
        file.text,
        author,
        Date.now(),
        source,
      )
      p.run('delete from knowledge_links where doc=?', doc)
      for (const target of linkedFiles(file.text))
        p.run('insert into knowledge_links values(?,?)', doc, target)
    }
    p.run(
      'update knowledge_docs set name=?,head=?,inode=?,stamp=?,active=1 where id=?',
      name,
      head,
      file.inode,
      file.stamp,
      doc,
    )
    return head as string
  }
  private current() {
    return this.p.rows(
      'select d.*,v.hash from knowledge_docs d join knowledge_versions v on v.id=d.head where active=1',
    )
  }
  // Called within the approved create operation's commit, while its journal link proves publication.
  recordCreation(name: string, text: string, source: string, path: string) {
    const author = this.p.one(
      'select a.name from operations o join tasks t on t.id=o.task join agents a on a.id=t.owner where o.id=?',
      source,
    ).name
    const s = lstatSync(path, { bigint: true })
    this.p.run(
      'update knowledge_docs set active=0 where name=? and active=1',
      name,
    )
    this.record(
      name,
      { text, inode: s.dev + '/' + s.ino, stamp: '' },
      'Agent · ' + author,
      undefined,
      null,
      source,
    )
  }
  sync() {
    const p = this.p,
      dir = p.knowledgeDir(),
      files = p.noteNames()
    const previous = this.current(),
      byName = new Map(previous.map((d) => [d.name, d])),
      names = new Set(files)
    const changed: { name: string; file: FileContent; previous?: Row }[] = []
    const valid = new Set<string>()
    for (const name of files) {
      const old = byName.get(name)
      const file = readMarkdown(join(dir, name), old?.stamp)
      if (!file) continue
      valid.add(name)
      if (file !== 'unchanged')
        changed.push({
          name,
          file,
          previous:
            old ??
            previous.find((d) => !names.has(d.name) && inodeOf(d.inode) === inodeOf(file.inode)),
        })
    }
    const missing = previous.filter((d) => !valid.has(d.name))
    if (!missing.length && !changed.length) return
    const apply = () => {
      for (const d of missing)
        p.run('update knowledge_docs set active=0 where id=?', d.id)
      for (const c of changed)
        this.record(c.name, c.file, 'On disk', c.previous)
    }
    if (p.db.isTransaction) apply()
    else p.tx(apply)
  }
  list() {
    this.sync()
    return {
      documents: this.p.rows(
        'select d.id,d.name,d.head,v.author,v.at from knowledge_docs d join knowledge_versions v on v.id=d.head where active=1 order by name collate nocase',
      ),
      conflicts: this.p.rows(
        "select id,name,at from knowledge_edits where status='conflict' and id not in (select id from document_decisions) order by at",
      ),
    }
  }
  review(id: string) {
    this.sync()
    const proposal = this.p.one(
      "select id,name,base,body,captured from knowledge_edits where id=? and status='conflict' and id not in (select id from document_decisions)",
      z.uuid().parse(id),
    )
    const current =
      this.p.rows(
        'select d.id,d.head,v.body from knowledge_docs d join knowledge_versions v on v.id=d.head where active=1 and name=?',
        proposal.name,
      )[0] ?? null
    return {
      proposal,
      current,
      unavailable:
        !current && !!stat(join(this.p.knowledgeDir(), proposal.name)),
    }
  }
  detail(id: string, revision?: string) {
    this.sync()
    const p = this.p
    const doc = p.one(
      'select * from knowledge_docs where id=? and active=1',
      z.uuid().parse(id),
    )
    const version = p.one(
      'select id,body,author,at,hash,parent,proposal,source from knowledge_versions where doc=? and id=?',
      id,
      revision ? z.uuid().parse(revision) : doc.head,
    )
    const sharedFrom = p.rows(
      "select a.name,m.version,m.kind from (select *, 'private' kind from memory_publications union all select *, 'working' kind from working_publications) m join agents a on a.id=m.member join knowledge_edits e on e.id=m.id where e.revision=?",
      version.id,
    )[0]
    return {
      sharedFrom,
      id: doc.id,
      name: doc.name,
      head: doc.head,
      version,
      history: p.rows(
        'select id,author,at,parent,proposal from knowledge_versions where doc=? order by rowid desc',
        id,
      ),
      links: p.rows(
        'select l.target name,d.id from knowledge_links l left join knowledge_docs d on d.name=l.target and d.active=1 where l.doc=? order by l.target',
        id,
      ),
      backlinks: p.rows(
        'select d.name,d.id from knowledge_links l join knowledge_docs d on d.id=l.doc and d.active=1 where l.target=? order by d.name',
        doc.name,
      ),
    }
  }
  search(query: string, limit = 5) {
    this.sync()
    const needle = z.string().trim().min(1).max(160).parse(query)
    // instr treats wildcard characters literally. Only live documents in this Pack participate.
    return this.p.rows(
      `select d.id,d.name,v.id version,v.hash,v.author,v.at,substr(v.body,max(1,instr(lower(v.body),lower(?))-180),800) text
      from knowledge_docs d join knowledge_versions v on v.id=d.head where d.active=1 and
      (d.id=? or instr(lower(d.name),lower(?))>0 or instr(lower(v.body),lower(?))>0) order by instr(lower(d.name),lower(?))>0 desc,d.name limit ?`,
      needle,
      needle,
      needle,
      needle,
      needle,
      limit,
    )
  }
  private paths(edit: Row) {
    z.uuid().parse(edit.id)
    z.string().regex(filename).parse(edit.name)
    return {
      dest: join(this.p.knowledgeDir(), edit.name),
      stage: join(this.p.dir, '.knowledge-next-' + edit.id),
      before: join(this.p.dir, '.knowledge-before-' + edit.id),
    }
  }
  private finish(edit: Row) {
    const p = this.p,
      { dest, stage, before } = this.paths(edit)
    if (!sameFile(dest, stage)) return false
    // Keep the journal link until SQLite commits. Its inode identifies this publication on restart.
    const s = lstatSync(dest, { bigint: true })
    const previous = this.current().find((d) => d.name === edit.name)
    p.tx(() => {
      const decision = p.rows(
        'select b.operation,a.name from document_decisions b join operations o on o.id=b.operation join tasks t on t.id=o.task join agents a on a.id=t.owner where b.id=?',
        edit.id,
      )[0]
      const head = this.record(
        edit.name,
        { text: edit.body, inode: s.dev + '/' + s.ino, stamp: '' },
        decision ? 'Owner · proposed by ' + decision.name : 'Owner',
        previous,
        edit.resolves,
        decision?.operation,
      )
      p.run(
        "update knowledge_edits set status='saved',revision=? where id=?",
        head,
        edit.id,
      )
      if (edit.resolves)
        p.run(
          "update knowledge_edits set status='resolved' where id=?",
          edit.resolves,
        )
    })
    remove(stage)
    remove(before)
    return true
  }
  private conflict(edit: Row) {
    const { dest, stage, before } = this.paths(edit)
    let captured: string | null = null
    if (stat(before)) {
      // A third-party creation wins. Keep the captured file if it cannot be restored.
      if (!stat(dest)) {
        try {
          linkSync(before, dest)
        } catch (e) {
          if (errorCode(e) !== 'EEXIST') throw e
        }
      }
      if (sameFile(before, dest)) remove(before)
      else {
        const file = readMarkdown(before)
        if (file && file !== 'unchanged') captured = file.text
      }
    }
    remove(stage)
    this.p.tx(() => {
      this.p.run(
        "update knowledge_edits set status=case when exists(select 1 from memory_publications m where m.id=knowledge_edits.id) then 'unpublished' else 'conflict' end,captured=coalesce(?,captured) where id=?",
        captured,
        edit.id,
      )
      if (edit.resolves)
        this.p.run(
          "update knowledge_edits set status='superseded' where id=?",
          edit.resolves,
        )
    })
    if (captured !== null) remove(before)
  }
  recover() {
    const p = this.p
    for (const e of p.rows(
      "select * from knowledge_edits where status='pending'",
    )) {
      if (!this.finish(e)) this.conflict(e)
    }
    // Only committed saves can have linked stages left behind after a crash.
    for (const entry of readdirSync(p.dir)) {
      const match = /^\.knowledge-(?:before|next)-([\da-f-]{36})$/.exec(entry)
      if (
        match &&
        p.rows(
          "select 1 from knowledge_edits where id=? and status='saved'",
          match[1],
        ).length
      )
        remove(join(p.dir, entry))
    }
  }
  save(raw: unknown, operation?: string) {
    const a = input.parse(raw),
      p = this.p
    const decision = p.rows(
      'select operation,base,body from document_decisions where id=?',
      a.key,
    )[0]
    if (
      decision
        ? decision.operation !== operation ||
          decision.base !== a.base ||
          decision.body !== a.text
        : !!operation
    )
      throw Error('This save belongs to a document review.')
    const old = p.rows('select * from knowledge_edits where id=?', a.key)[0]
    if (old) {
      if (
        old.name !== a.name ||
        old.base !== a.base ||
        old.body !== a.text ||
        old.resolves !== (a.resolves ?? null)
      )
        throw Error('Save identifier already used')
      if (old.status === 'pending' && !this.finish(old)) this.conflict(old)
      return this.outcome(a.key)
    }
    if (a.resolves)
      p.one(
        "select id from knowledge_edits where id=? and name=? and status='conflict' and id not in (select id from document_decisions)",
        a.resolves,
        a.name,
      )
    this.sync()
    const previous = this.current().find((d) => d.name === a.name)
    const edit = {
      id: a.key,
      name: a.name,
      base: a.base,
      body: a.text,
      resolves: a.resolves ?? null,
    }
    const { dest, stage, before } = this.paths(edit)
    p.run(
      "insert into knowledge_edits(id,name,base,body,resolves,status,at) values(?,?,?,?,?,'pending',?)",
      a.key,
      a.name,
      a.base,
      a.text,
      edit.resolves,
      Date.now(),
    )
    if ((previous?.head ?? null) !== a.base || (!previous && stat(dest))) {
      this.conflict(edit)
    } else {
      try {
        writeFileSync(stage, a.text, { flag: 'wx', mode: 0o600, flush: true })
        if (previous) {
          renameSync(dest, before)
          const captured = readMarkdown(before)
          if (
            !captured ||
            captured === 'unchanged' ||
            hash(captured.text) !== previous.hash
          ) {
            this.conflict(edit)
            return this.outcome(a.key)
          }
        }
        linkSync(stage, dest)
        if (!this.finish(edit)) this.conflict(edit)
      } catch (e) {
        // A commit may already exist if only cleanup failed.
        const state = p.one(
          'select status from knowledge_edits where id=?',
          a.key,
        ).status
        if (state === 'pending' && !this.finish(edit)) this.conflict(edit)
        if (!['ENOENT', 'EEXIST'].includes(errorCode(e) ?? '')) throw e
      }
    }
    return this.outcome(a.key)
  }
  private outcome(key: string) {
    return this.p.one(
      'select e.id,e.status,e.revision,v.doc from knowledge_edits e left join knowledge_versions v on v.id=e.revision where e.id=?',
      key,
    )
  }
  dismiss(id: string) {
    this.p.run(
      "update knowledge_edits set status='dismissed' where status='conflict' and id=?",
      z.uuid().parse(id),
    )
  }
}
