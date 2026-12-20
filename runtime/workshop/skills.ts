import { createHash, randomUUID } from 'node:crypto'
import {
  readFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import type { Pack } from '../store.ts'
import type { Principal, Row } from '../toolkit/contracts.ts'
import { workshopOf } from './workspace.ts'

import { slug, scope, packageInput } from './format.ts'
export type PackageInput = z.infer<typeof packageInput>
export function packageInfo(raw: unknown) {
  const pkg = packageInput.parse(raw)
  const match = /^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/.exec(pkg.markdown)
  if (!match || !match[2].trim())
    throw Error('Provide a SKILL.md with frontmatter and instructions.')
  const doc = parseDocument(match[1])
  if (doc.errors.length) throw Error('Invalid SKILL.md frontmatter.')
  const { name, description } = z
    .object({ name: slug, description: z.string().trim().min(1).max(1024) })
    .parse(doc.toJS({ maxAliasCount: 0 }))
  const files = [...(pkg.files ?? [])].sort((a, b) =>
    a.path.localeCompare(b.path),
  )
  if (new Set(files.map((f) => f.path.toLowerCase())).size !== files.length)
    throw Error('Duplicate package path.')
  const body = JSON.stringify({ markdown: pkg.markdown, files })
  if (Buffer.byteLength(body) > 96000)
    throw Error('Skill package exceeds 96 KB.')
  return {
    name,
    description,
    body,
    ref: createHash('sha256').update(body).digest('hex'),
  }
}
export function installSkillTables(w: Pack) {
  w.db.exec(`
    create table if not exists skill_content(ref text primary key, body text not null);
    create table if not exists skill_versions(scope text, owner text, name text, version integer, description text not null, ref text not null references skill_content, author text not null, created integer not null, primary key(scope,owner,name,version));
    create table if not exists skill_heads(scope text,owner text,name text,version integer not null,status text not null, generation integer not null default 1, primary key(scope,owner,name));
    create table if not exists skill_uses(id text primary key,scope text,owner text,name text,version integer,pack text,agent text,task text,run text,at integer,outcome text,detail text,session text, unique(scope,owner,name,version,pack,agent,run));
    create table if not exists improvement_log(id integer primary key,kind text not null,subject text not null,detail text not null,at integer not null);
    create index if not exists improvement_log_subject on improvement_log(subject,id);
  `)
  for (const name of ['review-execution','review-document-overlap']) {
    if (!w.rows("select 1 from skill_heads where scope='global' and owner='' and name=?",name).length)
      w.tx(() => stageSkill(w,'global','','Wolfpack',{
        markdown: readFileSync(new URL('./skills/'+name+'/SKILL.md',import.meta.url),'utf8')
      }))
  }
}
export const log = (w: Pack, kind: string, subject: string, detail: string) =>
  w.run(
    'insert into improvement_log(kind,subject,detail,at) values(?,?,?,?)',
    kind,
    subject,
    detail,
    Date.now(),
  )
export function stageSkill(
  w: Pack,
  level: string,
  owner: string,
  author: string,
  raw: unknown,
) {
  const { name, description, body, ref } = packageInfo(raw)
  const version = w.one(
    'select coalesce(max(version),0)+1 n from skill_versions where scope=? and owner=? and name=?',
    level,
    owner,
    name,
  ).n
  w.run('insert or ignore into skill_content values(?,?)', ref, body)
  w.run(
    'insert into skill_versions values(?,?,?,?,?,?,?,?)',
    level,
    owner,
    name,
    version,
    description,
    ref,
    author,
    Date.now(),
  )
  w.run(
    "insert or ignore into skill_heads(scope,owner,name,version,status) values(?,?,?,?,'draft')",
    level,
    owner,
    name,
    version,
  )
  return { scope: level, owner, name, version, ref }
}
export const keySchema = z.object({
  scope,
  owner: z.string().max(80),
  name: slug,
  version: z.number().int().positive(),
})
export function inspectVersion(
  w: Pack,
  key: unknown,
): Row & { package: PackageInput } {
  const k = keySchema.parse(key)
  const row = w.one(
    'select v.*,c.body from skill_versions v join skill_content c on c.ref=v.ref where scope=? and owner=? and name=? and version=?',
    k.scope,
    k.owner,
    k.name,
    k.version,
  )
  return { ...row, package: JSON.parse(row.body) as PackageInput }
}
export function releaseSkill(
  w: Pack,
  key: unknown,
  expected: number,
  status: 'active' | 'disabled',
) {
  const k = keySchema.parse(key)
  const row = inspectVersion(w, k)
  const changed = w.run(
    'update skill_heads set version=?,status=?,generation=generation+1 where scope=? and owner=? and name=? and generation=?',
    k.version,
    status,
    k.scope,
    k.owner,
    k.name,
    expected,
  )
  if (!changed.changes)
    throw Error('Skill changed. Refresh and review the current revision.')
  log(w, status, k.name, k.scope + ' · v' + row.version)
}
export const memberScope = (pack: string, member: string) => pack + '/' + member
export function effectiveSkills(p: Pack, member: string, shared = false) {
  const w = workshopOf(p)
  if (!w) return []
  const rows = w.rows(
    `select h.scope,h.owner,h.name,h.version,v.description,v.ref from skill_heads h
    join skill_versions v using(scope,owner,name,version)
    where status='active' and (scope='global' or scope='pack' and owner=? or scope='agent' and owner=?)
    order by name, case scope when 'agent' then 0 when 'pack' then 1 else 2 end`,
    p.id,
    shared ? '' : memberScope(p.id, member),
  )
  const skills = new Map<string, Row>()
  for (const row of rows) {
    const previous = skills.get(row.name)
    if (previous)
      previous.overrides.push({ scope: row.scope, version: row.version })
    else skills.set(row.name, { ...row, id: row.name, overrides: [] })
  }
  return [...skills.values()]
}
export function skillCatalog(
  p: Pack,
  member: string,
  audience: string[],
  shared = audience.length > 1,
) {
  if (
    p.rows(
      "select 1 from kit_disabled where tool in ('skills.list','skills.read') union all select 1 from kit_denials where resource in ('skills.list','skills.read') and member in(select value from json_each(?))",
      JSON.stringify(audience),
    ).length
  )
    return []
  return effectiveSkills(p, member, shared)
}
export function packageFile(pkg: PackageInput, path = 'SKILL.md') {
  const content =
    path === 'SKILL.md'
      ? pkg.markdown
      : pkg.files?.find((f) => f.path === path)?.content
  if (content === undefined)
    throw Error('Choose a file listed in this skill package.')
  return { path, content, files: pkg.files?.map((f) => f.path) ?? [] }
}
export function readSkill(
  p: Pack,
  c: Principal,
  name: string,
  resource?: string,
) {
  const w = workshopOf(p)!
  const k = skillCatalog(p, c.member, c.audience, !c.privateAccess).find(
    (x) => x.name === name,
  )
  if (!k) throw Error('Skill is unavailable in this session.')
  const pkg = inspectVersion(w, k).package
  const file = packageFile(pkg, resource)
  const task = p.one(
    'select task from segments where id=? and thread=?',
    c.run,
    c.session,
  ).task
  w.run(
    'insert or ignore into skill_uses(id,scope,owner,name,version,pack,agent,task,run,at,session) values(?,?,?,?,?,?,?,?,?,?,?)',
    randomUUID(),
    k.scope,
    k.owner,
    name,
    k.version,
    p.id,
    c.member,
    task,
    c.run,
    Date.now(),
    c.session,
  )
  const { id } = w.one(
    'select id from skill_uses where scope=? and owner=? and name=? and version=? and pack=? and agent=? and run=?',
    k.scope,
    k.owner,
    name,
    k.version,
    p.id,
    c.member,
    c.run,
  )
  return {
    id: name,
    scope: k.scope,
    version: k.version,
    invocation: id,
    ...file,
  }
}
export function recordOutcome(
  p: Pack,
  c: Principal,
  id: string,
  outcome: string,
  detail: string,
) {
  const w = workshopOf(p)!
  const task = p.one(
    'select task from segments where id=? and thread=?',
    c.run,
    c.session,
  ).task
  const row = w.rows(
    'select outcome,detail from skill_uses where id=? and pack=? and agent=? and task=?',
    id,
    p.id,
    c.member,
    task,
  )[0]
  if (
    !row ||
    (row.outcome && (row.outcome !== outcome || row.detail !== detail))
  )
    throw Error(
      'Choose an invocation from this assignment without a conflicting outcome.',
    )
  w.run(
    'update skill_uses set outcome=?,detail=? where id=?',
    outcome,
    detail,
    id,
  )
  return { invocation: id, outcome }
}
// Materialize an immutable native package outside every homebase. SQLite retains the approved bytes.
export function portableSkill(w: Pack, key: unknown) {
  const row = inspectVersion(w, key)
  const base = join(w.dir, 'skill-packages', row.ref)
  const dest = join(base, row.name)
  if (!existsSync(dest)) {
    mkdirSync(base, { recursive: true, mode: 0o700 })
    const tmp = mkdtempSync(join(base, '.export-'))
    try {
      writeFileSync(join(tmp, 'SKILL.md'), row.package.markdown)
      for (const f of row.package.files ?? []) {
        const file = join(tmp, f.path)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, f.content)
      }
      renameSync(tmp, dest)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  return join(dest, 'SKILL.md')
}
