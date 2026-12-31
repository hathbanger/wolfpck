import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { posix, relative, sep } from 'node:path'
import { visitSourceFiles } from './toolkit/sources.ts'
import { plainGit } from './process-hygiene.ts'

export type Touch = { sha: string; date: string; subject: string }
export type Weed = { path: string; lines: number; proof: string; revert: string; touched?: Touch }
export type DeadExport = { path: string; name: string; line: number; proof: string }
export type Till = { kind: 'script' | 'env' | 'tool'; doc: string; target: string; proof: string }
export type Place = { path: string; start: number; end: number }
export type Twin = { lines: number; places: [Place, Place]; sample: string; proof: string }
export type CodeGarden = { modules: number; weeds: Weed[]; deadExports: DeadExport[]; tilling: Till[]; twins: Twin[] }

const code = /\.(?:[cm]?[jt]sx?)$/i
const docs = /\.mdx?$/i
const readable = /\.(?:[cm]?[jt]sx?|mdx?|json|ya?ml|html|toml|sh|swift|rs|go|py|css|plist)$/i
const entry = (path: string) =>
  !path.includes('/') ||
  /(?:^|\/)(?:tests?|__tests__|e2e|fixtures?)\//.test(path) ||
  /\.(?:test|spec)\.[^./]+$/.test(path) ||
  /(?:^|\/)[^/]*\.config\.[^./]+$/.test(path) ||
  path.endsWith('.d.ts')
const lineCount = (raw: string) => raw.split('\n').length - (raw.endsWith('\n') ? 1 : 0)

export async function gardenFiles(start: string) {
  const root = await fs.realpath(start)
  const files = new Map<string, string>()
  await visitSourceFiles(root, async (f) => {
    if (!readable.test(f)) return
    const stat = await fs.stat(f).catch(() => null)
    if (!stat?.isFile() || stat.size > 262144) return
    files.set(relative(root, f).split(sep).join('/'), await fs.readFile(f, 'utf8'))
  })
  return files
}

export function gitTouch(root: string) {
  return (path: string): Touch | undefined => {
    try {
      const [sha, date, ...subject] = execFileSync('git', [...plainGit, 'log', '-1', '--format=%h%x09%cs%x09%s', '--', path], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\t')
      return sha ? { sha, date, subject: subject.join('\t') } : undefined
    } catch {
      return undefined
    }
  }
}

function specifiers(raw: string) {
  return [...raw.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"\n]+)['"]/gm)].map((m) => m[1])
}

function moduleAt(files: Map<string, string>, base: string) {
  const stem = base.replace(/\.(?:[cm]?js|jsx)$/, '')
  const candidates = [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'].map((e) => stem + e), ...['/index.ts', '/index.tsx', '/index.js'].map((e) => base + e)]
  return candidates.find((c) => files.has(c))
}

function json(raw = '') {
  try {
    return JSON.parse(raw.replace(/("(?:\\.|[^"\\])*")|\/\/.*|\/\*[\s\S]*?\*\//g, '$1').replace(/,(\s*[}\]])/g, '$1'))
  } catch {
    return undefined
  }
}

type Alias = { key: string; targets: string[] }

function pathAliases(files: Map<string, string>, config: string, seen = new Set<string>()): Alias[] {
  if (seen.has(config)) return []
  seen.add(config)
  const parsed = json(files.get(config))
  const dir = posix.dirname(config)
  const options = parsed?.compilerOptions
  if (options?.paths)
    return Object.entries(options.paths as Record<string, string[]>).map(([key, list]) => ({ key, targets: list.map((t) => posix.join(dir, options.baseUrl ?? '.', t)) }))
  return [parsed?.extends ?? [], parsed?.references?.map((r: { path: string }) => r.path) ?? []]
    .flat(2)
    .flatMap((next: string) => pathAliases(files, posix.join(dir, next.endsWith('.json') ? next : next + '/tsconfig.json'), seen))
}

function wildcard(pattern: string, value: string) {
  const [head, tail] = pattern.split('*')
  if (tail === undefined) return value === pattern ? '' : undefined
  return value.length >= head.length + tail.length && value.startsWith(head) && value.endsWith(tail) ? value.slice(head.length, value.length - tail.length) : undefined
}

const leaves = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [])

function packageExports(files: Map<string, string>) {
  const found: { name: string; dir: string; key: string; targets: string[] }[] = []
  for (const [path, raw] of files) {
    if (posix.basename(path) !== 'package.json') continue
    const parsed = json(raw)
    if (!parsed?.exports) continue
    const map = typeof parsed.exports === 'object' && Object.keys(parsed.exports).some((k) => k.startsWith('.')) ? parsed.exports : { '.': parsed.exports }
    for (const [key, value] of Object.entries(map)) found.push({ name: parsed.name ?? '', dir: posix.dirname(path), key, targets: leaves(value) })
  }
  return found
}

function exported(files: Map<string, string>, dir: string, target: string) {
  return moduleAt(files, posix.join(dir, target)) ?? moduleAt(files, posix.join(dir, target.replace(/^(?:\.\/)?(?:dist|build|lib)\//, 'src/').replace(/\.d(?=\.[cm]?ts$)/, '')))
}

function resolver(files: Map<string, string>) {
  const packages = packageExports(files)
  const configs = new Map<string, Alias[]>()
  const aliasesFor = (from: string) => {
    for (let dir = posix.dirname(from); ; dir = posix.dirname(dir)) {
      const config = posix.join(dir, 'tsconfig.json')
      if (files.has(config)) {
        if (!configs.has(config)) configs.set(config, pathAliases(files, config))
        return configs.get(config)!
      }
      if (dir === '.') return []
    }
  }
  return (from: string, spec: string) => {
    if (spec.startsWith('.')) return moduleAt(files, posix.normalize(posix.join(posix.dirname(from), spec)))
    for (const { key, targets } of aliasesFor(from)) {
      const rest = wildcard(key, spec)
      if (rest === undefined) continue
      for (const target of targets) {
        const hit = moduleAt(files, posix.normalize(target.replace('*', rest)))
        if (hit) return hit
      }
    }
    for (const { name, dir, key, targets } of packages) {
      const rest = name ? wildcard(posix.join(name, key), spec) : undefined
      if (rest === undefined) continue
      for (const target of targets) {
        const hit = exported(files, dir, target.replace('*', rest))
        if (hit) return hit
      }
    }
  }
}

function published(files: Map<string, string>) {
  return new Set(packageExports(files).flatMap(({ dir, targets }) => targets.filter((t) => !t.includes('*')).flatMap((t) => exported(files, dir, t) ?? [])))
}

function companion(files: Map<string, string>, path: string) {
  const match = /^(.*)\.d\.([cm])ts$/.exec(path)
  return !!match && files.has(`${match[1]}.${match[2]}js`)
}

function identifierCounts(files: Map<string, string>) {
  const counts = new Map<string, number>()
  for (const [path, raw] of files) {
    if (!code.test(path) && !docs.test(path) && !path.endsWith('.html')) continue
    for (const [word] of raw.matchAll(/[A-Za-z_$][\w$]*/g)) counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  return counts
}

export function weeds(files: Map<string, string>, touch: (path: string) => Touch | undefined = () => undefined) {
  const modules = [...files.keys()].filter((path) => code.test(path))
  const importers = new Map(modules.map((m) => [m, 0]))
  const resolve = resolver(files)
  const outside = published(files)
  for (const m of modules)
    for (const spec of specifiers(files.get(m)!)) {
      const target = resolve(m, spec)
      if (target && target !== m && importers.has(target)) importers.set(target, importers.get(target)! + 1)
    }
  const found: Weed[] = []
  for (const path of modules) {
    if (importers.get(path) || entry(path) || outside.has(path) || companion(files, path)) continue
    const name = posix.basename(path)
    const stem = path.replace(/\.[^./]+$/, '')
    const mentions = [...files].filter(([other, raw]) => other !== path && (raw.includes(name) || raw.includes(stem))).length
    if (mentions) continue
    const touched = touch(path)
    const lines = lineCount(files.get(path)!)
    found.push({
      path,
      lines,
      touched,
      proof: `0 importers across ${modules.length} modules; \`${name}\` is named in 0 other files; ${lines} lines` + (touched ? `; last touched ${touched.sha} on ${touched.date} (“${touched.subject}”)` : ''),
      revert: touched ? `git checkout ${touched.sha} -- ${path}` : `git checkout HEAD~1 -- ${path}`,
    })
  }
  const pulled = new Set(found.map((w) => w.path))
  const counts = identifierCounts(files)
  const dead: DeadExport[] = []
  for (const path of modules) {
    if (pulled.has(path) || entry(path) || outside.has(path)) continue
    const raw = files.get(path)!
    for (const m of raw.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm)) {
      if (counts.get(m[1]) !== 1) continue
      const line = raw.slice(0, m.index).split('\n').length
      dead.push({ path, name: m[1], line, proof: `\`${m[1]}\` appears once in the repository: its declaration at ${path}:${line}` })
    }
  }
  return { modules: modules.length, weeds: found.sort((a, b) => b.lines - a.lines), deadExports: dead }
}

function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const next = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = next
    }
  }
  return row[b.length]
}
const closest = (name: string, options: Iterable<string>) => {
  let best: string | undefined, score = Infinity
  for (const option of options) {
    const d = distance(name, option)
    if (d < score) [best, score] = [option, d]
  }
  return best && score <= Math.max(2, Math.floor(name.length / 3)) ? best : undefined
}

export function tilling(files: Map<string, string>) {
  const found = new Map<string, Till>()
  const scripts = new Map<string, Record<string, string>>()
  for (const [path, raw] of files) {
    if (posix.basename(path) !== 'package.json') continue
    try {
      scripts.set(posix.dirname(path), JSON.parse(raw).scripts ?? {})
    } catch {}
  }
  const nearest = (doc: string) => {
    for (let dir = posix.dirname(doc); ; dir = posix.dirname(dir)) {
      if (scripts.has(dir)) return { dir, scripts: scripts.get(dir)! }
      if (dir === '.' || dir === '/') return
    }
  }
  const configs = [...files].filter(([path]) => !docs.test(path))
  const registry = new Set<string>()
  for (const [path, raw] of configs)
    if (code.test(path)) for (const m of raw.matchAll(/['"]([a-z][a-z0-9]*\.[a-z][\w.]*)['"]\s*:\s*(?:\{\s*\.\.\.\s*)?tool\(/g)) registry.add(m[1])
  const codeText = configs.filter(([path]) => code.test(path)).map(([, body]) => body).join('\n')
  const namespaces = new Set([...registry].map((name) => name.split('.')[0]))
  const env = new Map<string, boolean>()
  for (const [doc, raw] of files) {
    if (!docs.test(doc)) continue
    const pkg = nearest(doc)
    if (pkg)
      for (const m of raw.matchAll(/\bnpm\s+run\s+([\w:.-]+)(\*|<)?/g)) {
        if (m[2] ? Object.keys(pkg.scripts).some((s) => s.startsWith(m[1])) : (m[1] = m[1].replace(/[.:-]+$/, '')) in pkg.scripts) continue
        const manifest = pkg.dir === '.' ? 'package.json' : pkg.dir + '/package.json'
        const hint = closest(m[1], Object.keys(pkg.scripts))
        found.set(doc + '\0npm run ' + m[1], { kind: 'script', doc, target: 'npm run ' + m[1], proof: `${manifest} has no "${m[1]}" script among ${Object.keys(pkg.scripts).length}` + (hint ? `; closest is "${hint}"` : '') })
      }
    for (const m of raw.matchAll(/`([A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9])(?:=[^`\n]*)?`/g)) {
      const name = m[1]
      const family = name.split('_').slice(0, 3).join('_') + '_'
      if (!env.has(name)) env.set(name, configs.some(([, body]) => body.includes(name) || (name.split('_').length > 3 && body.includes(family))))
      if (!env.get(name)) found.set(doc + '\0' + name, { kind: 'env', doc, target: name, proof: `${name} is read by 0 of ${configs.length} code and config files` })
    }
    if (registry.size)
      for (const m of raw.matchAll(/`([a-z][a-z0-9]*)\.([a-z][\w]*)`/g)) {
        const name = m[1] + '.' + m[2]
        if (!namespaces.has(m[1]) || registry.has(name) || extension.test(m[2]) || /[A-Z]/.test(m[2]) || codeText.includes(`'${name}'`) || codeText.includes(`"${name}"`) || codeText.includes(name + ' ')) continue
        const hint = closest(name, registry)
        found.set(doc + '\0' + name, { kind: 'tool', doc, target: name, proof: `\`${name}\` is not one of the ${registry.size} registered tools and no code names it` + (hint ? `; closest is \`${hint}\`` : '') })
      }
  }
  return [...found.values()]
}

const extension = /^(?:[cm]?[jt]sx?|json|html?|css|md|mdx|ya?ml|toml|sh|txt|swift|rs|go|py|plist|lock|log|png|svg)$/

const meaningful = (line: string) => line.length >= 16 && /[A-Za-z]/.test(line) && !/^(?:import\b|export\s*\{|\/\/|\*|\/\*)/.test(line)

export function twins(files: Map<string, string>, window = 8) {
  const units = new Map<string, { text: string; line: number }[]>()
  for (const [path, raw] of files) {
    if (!code.test(path) || entry(path)) continue
    units.set(path, raw.split('\n').flatMap((text, i) => {
      const t = text.trim().replace(/\s+/g, ' ')
      return meaningful(t) ? [{ text: t, line: i + 1 }] : []
    }))
  }
  const windows = new Map<string, { path: string; at: number }[]>()
  for (const [path, list] of units)
    for (let i = 0; i + window <= list.length; i++) {
      const key = list.slice(i, i + window).map((u) => u.text).join('\n')
      const group = windows.get(key) ?? []
      if (group.length < 5) group.push({ path, at: i })
      windows.set(key, group)
    }
  const diagonals = new Map<string, { a: string; b: string; points: number[]; shift: number }>()
  for (const group of windows.values()) {
    if (group.length < 2 || group.length > 4) continue
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) {
        const [x, y] = [group[i], group[j]].sort((p, q) => p.path.localeCompare(q.path) || p.at - q.at)
        if (x.path === y.path && y.at - x.at < window) continue
        const key = `${x.path}\0${y.path}\0${y.at - x.at}`
        const d = diagonals.get(key) ?? { a: x.path, b: y.path, points: [], shift: y.at - x.at }
        d.points.push(x.at)
        diagonals.set(key, d)
      }
  }
  const runs: Twin[] = []
  for (const d of diagonals.values()) {
    const points = [...new Set(d.points)].sort((p, q) => p - q)
    let start = points[0]
    for (let k = 1; k <= points.length; k++) {
      if (k < points.length && points[k] === points[k - 1] + 1) continue
      const last = points[k - 1] + window - 1
      const a = units.get(d.a)!, b = units.get(d.b)!
      const places: [Place, Place] = [
        { path: d.a, start: a[start].line, end: a[last].line },
        { path: d.b, start: b[start + d.shift].line, end: b[last + d.shift].line },
      ]
      const lines = last - start + 1
      runs.push({
        lines,
        places,
        sample: a.slice(start, Math.min(start + 3, last + 1)).map((u) => u.text).join('\n'),
        proof: `${lines} matching lines at ${places[0].path}:${places[0].start}-${places[0].end} and ${places[1].path}:${places[1].start}-${places[1].end}`,
      })
      start = points[k]
    }
  }
  const pairs = new Set<string>()
  return runs
    .sort((x, y) => y.lines - x.lines)
    .filter((t) => {
      const key = t.places.map((p) => p.path).join('\0')
      if (pairs.has(key)) return false
      pairs.add(key)
      return true
    })
}

export async function codeGarden(root: string, files?: Map<string, string>): Promise<CodeGarden> {
  const all = files ?? (await gardenFiles(root))
  const pulled = weeds(all, gitTouch(root))
  return {
    modules: pulled.modules,
    weeds: pulled.weeds.slice(0, 20),
    deadExports: pulled.deadExports.slice(0, 20),
    tilling: tilling(all).slice(0, 30),
    twins: twins(all).slice(0, 5),
  }
}

export function gardenText(g: CodeGarden) {
  const out = [`Code garden: ${g.modules} modules walked.`, '']
  out.push(`Weeds: ${g.weeds.length} unused modules`)
  for (const w of g.weeds) out.push(`  ${w.path}`, `    proof: ${w.proof}`, `    revert: ${w.revert}`)
  out.push('', `Dead exports: ${g.deadExports.length}`)
  for (const d of g.deadExports) out.push(`  ${d.path}:${d.line} ${d.name}`, `    proof: ${d.proof}`)
  out.push('', `Tilling: ${g.tilling.length} promises the code no longer keeps`)
  for (const t of g.tilling) out.push(`  [${t.kind}] ${t.doc}: ${t.target}`, `    proof: ${t.proof}`)
  out.push('', `Seeds: ${g.twins.length} pieces of logic solved twice`)
  for (const t of g.twins) out.push(`  ${t.places[0].path} ↔ ${t.places[1].path}`, `    proof: ${t.proof}`, ...t.sample.split('\n').map((s) => '    | ' + s))
  return out.join('\n')
}
