import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type { Pack } from './store.ts'
import { workshopOf } from './workshop/workspace.ts'
import {
  effectiveSkills,
  inspectVersion,
  releaseSkill,
  stageSkill,
} from './workshop/skills.ts'
import { scrub } from './toolkit/contracts.ts'
import { isProjectDocument, projectDocLink } from './project-doc-link.ts'

const name = 'review-document-overlap'
export function cleanupSkill(p: Pack) {
  const w = workshopOf(p)
  if (
    p.rows(
      "select 1 from kit_disabled where tool in ('skills.list','skills.read')",
    ).length
  )
    return
  if (!w)
    return readFileSync(
      new URL(
        './workshop/skills/review-document-overlap/SKILL.md',
        import.meta.url,
      ),
      'utf8',
    )
  const key = effectiveSkills(p, '', true).find((k) => k.id === name)
  return key && inspectVersion(w, key).package.markdown
}
export function enableCleanup(p: Pack) {
  const w = workshopOf(p)
  if (
    !w ||
    p.rows(
      "select 1 from kit_disabled where tool in ('skills.list','skills.read')",
    ).length
  )
    throw Error('Skills are unavailable in this Pack.')
  if (cleanupSkill(p)) return true
  w.tx(() => {
    const current = w.rows(
      "select * from skill_heads where name=? and scope='pack' and owner=?",
      name,
      p.id,
    )[0]
    const key =
      current ||
      stageSkill(
        w,
        'pack',
        p.id,
        'Wolfpack',
        inspectVersion(w, { scope: 'global', owner: '', name, version: 1 })
          .package,
      )
    releaseSkill(w, key, current?.generation ?? 1, 'active')
  })
  return true
}

// Match distinctive word sequences across files. Cap common phrases to avoid a quadratic list of template matches.
export function documentOverlaps(files: Map<string, string>) {
  const grams = new Map<string, Map<string, string>>()
  const exact = new Map<string, string>()
  const copies: { paths: string[]; examples: string[]; matches: number }[] = []
  for (const [path, raw] of files) {
    const normalized = raw.trim().replace(/\s+/g, ' ')
    if (normalized.length >= 24) {
      const hash = createHash('sha256').update(normalized).digest('hex')
      const canonical = exact.get(hash)
      if (canonical)
        copies.push({
          paths: [canonical, path],
          examples: [
            scrub(normalized).slice(0, 240),
            scrub(normalized).slice(0, 240),
          ],
          matches: normalized.length,
        })
      else exact.set(hash, path)
    }
    for (const paragraph of scrub(raw).split(/\n\s*\n/)) {
      const words = paragraph.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) || []
      if (words.length < 8) continue
      for (let i = 0; i + 7 <= words.length; i++) {
        const gram = words.slice(i, i + 7).join(' ')
        // Keep paragraph openings and a stable sample of interior phrases, even when a passage moves.
        if (
          i &&
          [...words[i + 3]].reduce(
            (hash, c) => (Math.imul(hash, 31) + c.charCodeAt(0)) | 0,
            0,
          ) %
            13 !==
            0
        )
          continue
        let group = grams.get(gram)
        if (!group) {
          group = new Map()
          grams.set(gram, group)
        }
        if (group.size < 9 && !group.has(path))
          group.set(path, words.slice(Math.max(0, i - 5), i + 20).join(' '))
      }
    }
  }
  const pairs = new Map<
    string,
    { paths: string[]; examples: string[]; matches: number }
  >()
  for (const group of grams.values()) {
    if (group.size < 2 || group.size > 8) continue
    const paths = [...group.keys()].sort()
    for (let i = 0; i < paths.length; i++)
      for (let j = i + 1; j < paths.length; j++) {
        const pair = [paths[i], paths[j]],
          key = JSON.stringify(pair)
        const record = pairs.get(key) ?? {
          paths: pair,
          examples: pair.map((path) => group.get(path)!),
          matches: 0,
        }
        record.matches++
        pairs.set(key, record)
      }
  }
  for (const copy of copies)
    pairs.delete(JSON.stringify([...copy.paths].sort()))
  return [
    ...copies,
    ...[...pairs.values()].sort((a, b) => b.matches - a.matches),
  ].slice(0, 5)
}

export type DocumentMirror = { copy: string; documents: number; repeated: number; identical: number; examples: string[] }

const wordSet = (raw: string) => new Set(raw.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [])
function similar(a: string, b: string) {
  const x = wordSet(a), y = wordSet(b)
  if (!x.size || !y.size) return false
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / (x.size + y.size - shared) >= 0.6
}

export function documentMirrors(files: Map<string, string>): DocumentMirror[] {
  const totals = new Map<string, number>()
  const found = new Map<string, { repeated: string[]; identical: number }>()
  for (const [path, raw] of files) {
    const parts = path.split('/')
    for (let k = 1; k < parts.length; k++) {
      const copy = parts.slice(0, k).join('/')
      totals.set(copy, (totals.get(copy) ?? 0) + 1)
      const original = files.get(parts.slice(k).join('/'))
      if (original === undefined || !similar(raw, original)) continue
      const record = found.get(copy) ?? { repeated: [], identical: 0 }
      record.repeated.push(path)
      if (raw.trim().replace(/\s+/g, ' ') === original.trim().replace(/\s+/g, ' ')) record.identical++
      found.set(copy, record)
    }
  }
  const mirrors = [...found]
    .filter(([copy, r]) => r.repeated.length >= 3 && r.repeated.length * 2 >= totals.get(copy)!)
    .map(([copy, r]) => ({ copy, documents: totals.get(copy)!, repeated: r.repeated.length, identical: r.identical, examples: r.repeated.slice(0, 5) }))
  return mirrors
    .filter((m) => !mirrors.some((o) => o !== m && m.copy.startsWith(o.copy + '/')))
    .sort((a, b) => b.repeated - a.repeated)
}

export type StaleSignals = { deadReferences: { doc: string; target: string }[]; orphans: string[] }

const generated = /^(?:dist|build|\.build|out|coverage|target|node_modules)\//
const entryDocs = /(?:^|\/)(?:readme|agents|claude|contributing|changelog|license|security|skill)(?:\.[a-z]+)?$/i
const sourceFile = /\.(?:[cm]?[jt]sx?|mdx?|swift|rs|go|py|rb|sh|css|html|ya?ml|toml|c|h)$/i

export function staleSignals(files: Map<string, string>, exists: (path: string) => boolean, isFolder: (path: string) => boolean, permitted: (path:string)=>boolean = ()=>true): StaleSignals {
  const dead = new Map<string, { doc: string; target: string }>()
  const linked = new Set<string>()
  for (const [doc, raw] of files) {
    for (const link of raw.replace(/`[^`\n]*`/g, '').matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
      const target = projectDocLink(doc, link[1])?.path
      if (!target || target === doc || !permitted(target)) continue
      linked.add(target)
      if (!exists(target)) dead.set(doc + '\u0000' + target, { doc, target })
    }
    for (const code of raw.matchAll(/`([\w@.-]+(?:\/[\w@.-]+)+\.[A-Za-z]{1,6})`/g)) {
      const target = code[1]
      const dir = doc.split('/').slice(0, -1).join('/')
      const folder = target.split('/')[0]
      if (generated.test(target) || !sourceFile.test(target) || target.split('/').some((part) => part.startsWith('.')) ||
        !permitted(folder) || !permitted(target) || (dir && !permitted(dir + '/' + target)) || !isFolder(folder) || exists(target) || (dir && exists(dir + '/' + target))) continue
      dead.set(doc + '\u0000' + target, { doc, target })
    }
  }
  const orphans = [...files.keys()].filter((doc) => doc.includes('/') && /\.mdx?$/i.test(doc) && !doc.split('/').some((part) => part.startsWith('.')) &&
    !entryDocs.test(doc) && !linked.has(doc))
  return { deadReferences: [...dead.values()].slice(0, 30), orphans: orphans.sort().slice(0, 20) }
}
