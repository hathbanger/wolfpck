import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { packageInput, slug } from './workshop/format.ts'
import { memberScope, packageInfo, releaseSkill, stageSkill, type PackageInput } from './workshop/skills.ts'
import { workshopOf } from './workshop/workspace.ts'

const publishers = [
  { repo: 'anthropics/skills', directory: 'skills' },
  { repo: 'openai/skills', directory: 'skills/.curated' },
  { repo: 'cloudflare/skills', directory: 'skills' },
]
const macFolders: Record<string, string> = {
  claude: '.claude/skills',
  agents: '.agents/skills',
  codex: '.codex/skills',
}
const markdownLimit = 18_000
const fileLimit = 16_000
const packageLimit = 90_000
const repoPattern = /^[\w.-]{1,100}\/[\w.-]{1,100}$/
const githubSource = /^github:([\w.-]{1,100}\/[\w.-]{1,100})@([a-f0-9]{40}):((?:[\w.-]+\/)*[\w.-]+)?$/
const macSource = /^mac:(claude|agents|codex)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/

export type SkillListing = { source: string; name: string; description: string; from: string; problem?: string }
/** `data` is missing when the file is too large to use. */
type RepoFile = { path: string; data?: Buffer }
export type Repo = { commit: string; files: RepoFile[] }
type SkillFile = { path: string; size: number; read: () => Promise<Buffer> }
export type SkillReader = { home: string; repo: (name: string, ref: string) => Promise<Repo> }

function git(directory: string, args: string[], input?: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn('git', ['-C', directory, ...args], {
      timeout: 60_000,
      // The owner's Git settings could add credentials or point GitHub somewhere else.
      env: {
        PATH: process.env.PATH,
        HOME: directory,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
      },
    })
    const output: Buffer[] = []
    let bytes = 0
    let problem = ''
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 40_000_000) child.kill()
      else output.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => (problem = (problem + chunk).slice(-2000)))
    child.stdin.on('error', () => {})
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(output)) : reject(Error(problem))))
    child.stdin.end(input)
  })
}

/** Git downloads are not counted against GitHub's hourly limit on signed-out API requests. */
export async function fetchRepo(url: string, ref: string): Promise<Repo> {
  const directory = await mkdtemp(join(tmpdir(), 'wolfpack-skills-'))
  try {
    await git(directory, ['init', '-q', '--bare'])
    await git(directory, ['remote', 'add', 'origin', url])
    await git(directory, ['fetch', '-q', '--depth=1', '--no-tags', '--filter=blob:limit=20k', 'origin', ref]).catch(
      (error) => {
        throw Error(
          /not found|could not read Username|remote ref/i.test(String(error))
            ? 'GitHub has no public repository or branch there.'
            : 'Could not download from GitHub. Try again.',
        )
      },
    )
    const commit = (await git(directory, ['rev-parse', 'FETCH_HEAD'])).toString().trim()
    const tree = (await git(directory, ['ls-tree', '-r', '-z', commit])).toString().split('\0')
    // Links and submodules can point outside the skill, so only ordinary files count.
    const all = tree.flatMap((line) => {
      const item = /^100\d+ blob ([a-f0-9]+)\t([\s\S]+)$/.exec(line)
      return item ? [{ id: item[1], path: item[2] }] : []
    })
    const folders = new Set(
      all.filter((file) => /(?:^|\/)SKILL\.md$/.test(file.path)).map((file) => file.path.slice(0, -'SKILL.md'.length)),
    )
    const wanted = all.filter((file) => {
      if (folders.has('')) return true
      for (let end = file.path.indexOf('/'); end >= 0; end = file.path.indexOf('/', end + 1))
        if (folders.has(file.path.slice(0, end + 1))) return true
      return false
    })
    const objects = await git(directory, ['cat-file', '--batch'], wanted.map((file) => file.id + '\n').join(''))
    let at = 0
    const files = wanted.map(({ path }): RepoFile => {
      const end = objects.indexOf(10, at)
      const size = / blob (\d+)$/.exec(objects.toString('utf8', at, end))?.[1]
      at = end + 1
      if (size === undefined) return { path }
      const data = objects.subarray(at, at + Number(size))
      at += Number(size) + 1
      return { path, data: Buffer.from(data) }
    })
    return { commit, files }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const saved = new Map<string, { expires: number; repo: Promise<Repo> }>()
function savedRepo(name: string, ref: string) {
  const key = `${name}@${ref}`
  const known = saved.get(key)
  if (known && known.expires > Date.now()) return known.repo
  const entry = { expires: Date.now() + 30 * 60_000, repo: fetchRepo(`https://github.com/${name}.git`, ref) }
  saved.delete(key)
  saved.set(key, entry)
  entry.repo.then(
    ({ commit }) => {
      saved.set(`${name}@${commit}`, entry)
      for (const old of saved.keys()) if (saved.size > 24) saved.delete(old)
    },
    () => saved.delete(key),
  )
  return entry.repo
}
const live: SkillReader = { home: homedir(), repo: savedRepo }

function summary(markdown: string) {
  const block = /^---\r?\n([\s\S]+?)\r?\n---\r?\n/.exec(markdown)?.[1]
  if (!block) return {}
  try {
    const data = parseDocument(block).toJS({ maxAliasCount: 0 }) as { name?: unknown; description?: unknown } | null
    return {
      name: typeof data?.name === 'string' ? data.name : undefined,
      description: typeof data?.description === 'string' ? data.description.trim() : undefined,
    }
  } catch {
    return {}
  }
}
const tooLong = 'Too long for Wolfpack. SKILL.md can be up to 18 KB.'
function listing(source: string, folder: string, from: string, markdown: string): SkillListing {
  const { name, description } = summary(markdown)
  return {
    source,
    name: name ?? folder,
    description: (description ?? '').slice(0, 400),
    from,
    ...(!slug.safeParse(name).success || !description || description.length > 1024
      ? { problem: 'Its SKILL.md has no name and description Wolfpack can use.' }
      : {}),
  }
}

async function listRepo(reader: SkillReader, name: string, ref: string, directory: string) {
  const { commit, files } = await reader.repo(name, ref)
  return files
    .filter((file) => /(?:^|\/)SKILL\.md$/.test(file.path))
    .map((file) => ({ ...file, folder: file.path.slice(0, -'/SKILL.md'.length) }))
    .filter(({ folder }) => !directory || folder === directory || folder.startsWith(directory + '/'))
    .slice(0, 200)
    .map(({ folder, data }) => {
      const source = `github:${name}@${commit}:${folder}`
      const title = folder.split('/').at(-1) || name.split('/')[1]
      return !data || data.length > markdownLimit
        ? { source, name: title, description: '', from: name, problem: tooLong }
        : listing(source, title, name, data.toString('utf8'))
    })
}

async function listMac(reader: SkillReader) {
  const items: SkillListing[] = []
  const seen = new Set<string>()
  for (const [key, folder] of Object.entries(macFolders)) {
    const base = join(reader.home, folder)
    for (const name of (await readdir(base).catch(() => [] as string[])).sort()) {
      if (!slug.safeParse(name).success || seen.has(name)) continue
      const file = join(base, name, 'SKILL.md')
      const info = await stat(file).catch(() => undefined)
      if (!info?.isFile()) continue
      seen.add(name)
      const source = `mac:${key}/${name}`
      if (info.size > markdownLimit) items.push({ source, name, description: '', from: 'This Mac', problem: tooLong })
      else items.push(listing(source, name, 'This Mac', await readFile(file, 'utf8')))
    }
  }
  return items
}

/** A repository, a folder or a SKILL.md on GitHub. */
export function githubLink(text: string) {
  const link =
    /^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([\w.][\w.-]*)(?:\/(.+?))?)?\/?$/.exec(
      text.trim(),
    )
  if (!link || !repoPattern.test(link[1])) return
  const directory = (link[3] ?? '').replace(/(?:^|\/)SKILL\.md$/, '')
  if (directory && !/^(?:[\w.-]+\/)*[\w.-]+$/.test(directory)) return
  return { repo: link[1], ref: link[2] ?? 'HEAD', directory }
}

export async function browseSkills(link?: string, reader: SkillReader = live) {
  if (link) {
    const target = githubLink(link)
    if (!target) throw Error('Paste a GitHub link to a skill or a repository of skills.')
    const items = await listRepo(reader, target.repo, target.ref, target.directory)
    if (!items.length) throw Error('There is no SKILL.md at that link.')
    return { items, unavailable: [] as string[] }
  }
  const [mac, ...lists] = await Promise.allSettled([
    listMac(reader),
    ...publishers.map(({ repo, directory }) => listRepo(reader, repo, 'HEAD', directory)),
  ])
  return {
    items: [mac, ...lists].flatMap((result) => (result.status === 'fulfilled' ? result.value : [])),
    unavailable: publishers.filter((_, i) => lists[i].status === 'rejected').map(({ repo }) => repo),
  }
}

async function macFiles(base: string, folder = ''): Promise<SkillFile[]> {
  const found: SkillFile[] = []
  for (const entry of await readdir(join(base, folder), { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const path = folder ? `${folder}/${entry.name}` : entry.name
    const file = join(base, path)
    if (entry.isDirectory()) found.push(...(await macFiles(base, path)))
    else if (entry.isFile()) found.push({ path, size: (await stat(file)).size, read: () => readFile(file) })
    if (found.length > 400) throw Error('That skill has too many files.')
  }
  return found
}

async function readPackage(source: string, reader: SkillReader) {
  let files: SkillFile[]
  let from: string
  const github = githubSource.exec(source)
  const mac = macSource.exec(source)
  if (github) {
    const [, name, commit, folder = ''] = github
    const prefix = folder && folder + '/'
    files = (await reader.repo(name, commit)).files
      .filter((file) => file.path.startsWith(prefix))
      .map(({ path, data }) => ({
        path: path.slice(prefix.length),
        size: data?.length ?? Infinity,
        read: async () => data!,
      }))
    from = `https://github.com/${name}/tree/${commit}${folder && '/' + folder}`
  } else if (mac) {
    files = await macFiles(await realpath(join(reader.home, macFolders[mac[1]], mac[2])))
    from = `~/${macFolders[mac[1]]}/${mac[2]}`
  } else throw Error('Choose a skill from the list.')
  const main = files.find((file) => file.path === 'SKILL.md')
  if (!main) throw Error('There is no SKILL.md in that skill.')
  if (main.size > markdownLimit) throw Error(tooLong)
  const markdown = (await main.read()).toString('utf8')
  const kept: NonNullable<PackageInput['files']> = []
  const leftOut: string[] = []
  let size = Buffer.byteLength(markdown)
  for (const file of files.sort((a, b) => a.path.localeCompare(b.path))) {
    if (file.path === 'SKILL.md') continue
    const allowed = packageInput.shape.files.unwrap().element.shape.path.safeParse(file.path).success
    if (allowed && file.size <= fileLimit && kept.length < 10 && size + file.size <= packageLimit) {
      const data = await file.read()
      const content = data.toString('utf8')
      if (!content.includes('\0') && Buffer.from(content, 'utf8').equals(data)) {
        kept.push({ path: file.path, content })
        size += data.length
        continue
      }
    }
    // Licenses and another app's settings do not change what the skill tells an agent.
    if (!/^(?:LICENSE|NOTICE)[^/]*$/i.test(file.path) && !file.path.startsWith('agents/')) leftOut.push(file.path)
  }
  const pkg: PackageInput = { markdown, ...(kept.length ? { files: kept } : {}) }
  return { pkg, info: packageInfo(pkg), leftOut, from }
}

function store(p: Pack) {
  const w = workshopOf(p)
  if (!w) throw Error('Set up the Workshop first. It keeps your skills.')
  return w
}
function target(p: Pack, member?: string) {
  if (!member) return { scope: 'pack', owner: p.id }
  p.one('select id from active_agents where id=?', member)
  return { scope: 'agent', owner: memberScope(p.id, member) }
}
const head = (w: Pack, scope: string, owner: string, name: string) =>
  w.rows(
    `select h.version,h.status,h.generation,v.ref from skill_heads h join skill_versions v using(scope,owner,name,version)
     where scope=? and owner=? and name=?`,
    scope,
    owner,
    name,
  )[0]

export async function inspectSkill(p: Pack, source: string, member?: string, reader: SkillReader = live) {
  const { pkg, info, leftOut, from } = await readPackage(source, reader)
  const { scope, owner } = target(p, member)
  const current = head(store(p), scope, owner, info.name)
  return {
    source,
    from,
    name: info.name,
    description: info.description,
    ref: info.ref,
    markdown: pkg.markdown,
    files: pkg.files ?? [],
    leftOut,
    ...(current && current.status !== 'draft'
      ? { installed: { on: current.status === 'active', same: current.ref === info.ref } }
      : {}),
  }
}

/** `ref` is the digest the owner reviewed, so a source that changed since then is refused. */
export async function installSkill(p: Pack, source: string, ref: string, member?: string, reader: SkillReader = live) {
  const { pkg, info, from } = await readPackage(source, reader)
  if (info.ref !== ref) throw Error('This skill changed since you opened it. Review it again.')
  const w = store(p)
  return w.tx(() => {
    const { scope, owner } = target(p, member)
    const current = head(w, scope, owner, info.name)
    if (current?.ref === ref) {
      if (current.status !== 'active')
        releaseSkill(w, { scope, owner, name: info.name, version: current.version }, current.generation, 'active')
      return { name: info.name, version: Number(current.version) }
    }
    const key = stageSkill(w, scope, owner, 'Owner · ' + from, pkg)
    releaseSkill(w, key, head(w, scope, owner, info.name).generation, 'active')
    return { name: info.name, version: Number(key.version) }
  })
}

export function installedSkills(p: Pack) {
  const w = workshopOf(p)
  if (!w) return []
  const names = new Map(
    p.rows('select id,name from active_agents').map((row) => [memberScope(p.id, row.id), String(row.name)]),
  )
  return w
    .rows(
      `select h.scope,h.owner,h.name,h.version,h.status,v.description,v.author from skill_heads h
       join skill_versions v using(scope,owner,name,version)
       where status!='draft' and (scope='global' or scope='pack' and owner=? or scope='agent' and substr(owner,1,?)=?)
       order by name`,
      p.id,
      p.id.length + 1,
      p.id + '/',
    )
    .filter((row) => row.scope !== 'agent' || names.has(row.owner))
    .map((row) => ({
      scope: String(row.scope),
      owner: String(row.owner),
      name: String(row.name),
      version: Number(row.version),
      on: row.status === 'active',
      description: String(row.description),
      author: String(row.author),
      agent: names.get(row.owner),
    }))
}

export function setSkillOn(p: Pack, input: { scope: unknown; owner: unknown; name: unknown; on: unknown }) {
  const { scope, owner, name, on } = z
    .object({ scope: z.enum(['pack', 'agent']), owner: z.string().max(80), name: slug, on: z.boolean() })
    .parse(input)
  if (scope === 'pack' ? owner !== p.id : !owner.startsWith(p.id + '/'))
    throw Error('That skill belongs to another Pack.')
  const w = store(p)
  return w.tx(() => {
    const current = head(w, scope, owner, name)
    if (!current || current.status === 'draft') throw Error('That skill is no longer installed.')
    if ((current.status === 'active') !== on)
      releaseSkill(w, { scope, owner, name, version: current.version }, current.generation, on ? 'active' : 'disabled')
    return true
  })
}
