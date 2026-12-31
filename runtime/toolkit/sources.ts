import ignore from 'ignore'
import { checkRemotePath } from '../path-policy.ts'
import { promises as fs, constants } from 'node:fs'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'
import { userInfo } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import { inManagedHomebase, storedManagedHomebase } from '../pack-config.ts'
import { localEmbeddings, embeddingFailure, embeddingSimilarity, type EmbeddingModel } from '../embeddings.ts'
import {
  deny,
  KitError,
  scrub,
  stale,
  type Row,
  type Principal,
} from './contracts.ts'
import { birthOf } from './mount-identity.ts'
import { plainGit } from '../process-hygiene.ts'

export const formats = new Set(
  '.md .mdx .txt .json .yaml .yml .toml .ts .tsx .js .jsx .mjs .cjs .css .html .rs .go .py .swift .java .sql .c .cpp .h .sh'.split(
    ' ',
  ),
)
const exclude =
  /^\.|^(?:node_modules|vendor|coverage|target|build|dist|Library|secure|keychains?|credentials?|secrets?|auth\.json|.*\.codex-work|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$|(?:^|[._-])(?:secret|secrets|credentials?|token|private-key)(?:[._-]|$)/i
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const inside = (base: string, path: string) =>
  path === base || path.startsWith(base + sep)
export const modelFor = (p: Pack) =>
  p.rows(
    'select g.* from search_settings s join search_generations g on g.id=s.target',
  )[0] as EmbeddingModel | undefined
const yieldHost = () => new Promise<void>((ok) => setImmediate(ok))
export async function approvedRoot(p: Pack, path: string) {
  const root = await fs.realpath(path),
    home = await fs.realpath(userInfo().homedir)
  const packs = await fs.realpath(dirname(p.dir)),
    profile = dirname(packs)
  const protectedDir = basename(packs) === 'packs' ? profile : packs
  const managed = storedManagedHomebase(p)
  const insideManaged = inManagedHomebase(root, managed)
  if (
    [
      '/etc',
      '/private/etc',
      '/dev',
      '/System',
      '/Library',
      '/private/var/db',
    ].some((dir) => inside(dir, root)) ||
    !isAbsolute(path) ||
    inside(root, home) ||
    (!insideManaged && inside(protectedDir, root)) ||
    inside(root, protectedDir) ||
    inside(protectedDir + '.codex-work', root) ||
    (insideManaged ? relative(managed!, root) : root).split(sep).some((part) => exclude.test(part) && part !== '')
  )
    deny()
  const stat = await fs.stat(root)
  if (!stat.isDirectory() && (!stat.isFile() || !formats.has(extname(root))))
    deny()
  return root
}
// Agents keep their checkouts in the homebase's .build/scratch. Everything below that folder follows the usual rules.
const scratch = ['.build', 'scratch']
export const inScratch = (home: string, path: string) => path.startsWith(join(home, ...scratch) + sep)
export async function approvedScratch(p: Pack, home: string, path: string) {
  const [root, real] = [await approvedRoot(p, home), await fs.realpath(path)]
  if (
    root !== home ||
    real !== path ||
    !inScratch(root, real) ||
    relative(join(root, ...scratch), real)
      .split(sep)
      .some((part) => exclude.test(part)) ||
    !(await fs.stat(real)).isDirectory()
  )
    deny()
  return real
}
// Resolve and bound each open, including installed docs. Never follow a link outside the mount.
export async function safeFile(root: string, file: string, max = 256 * 1024) {
  const {body, stamp} = await confinedText(root,file,max)
  return {body:scrub(body),stamp}
}
export async function safeJson(root:string,file:string,max:number) {
  return JSON.parse((await confinedText(root,file,max)).body)
}
// Agents can already read files this large a page at a time, so they can edit and merge them too.
export const editableFileLimit = 2 * 1024 * 1024
export async function confinedText(root: string, file: string, max = 256 * 1024) {
  const {bytes, stamp} = await confinedBytes(root, file, max)
  const body = bytes.toString('utf8')
  if (body.includes('\0')) throw new KitError('limited', 'Binary content is outside this index.')
  return {body, stamp}
}
export async function confinedBytes(root: string, file: string, max: number) {
  const real = await fs.realpath(file)
  if (real !== file || !inside(root, real)) deny()
  const handle = await fs.open(
    real,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1)
      throw new KitError('limited', relative(root, real) + ' is not a regular file with a single link, so it cannot be read here.')
    if (stat.size > max)
      throw new KitError(
        'limited',
        `${relative(root, real)} is ${Math.ceil(stat.size / 1024)} KB. The limit here is ${Math.floor(max / 1024)} KB.`,
      )
    const checked = await fs.stat(real)
    if (
      (await fs.realpath(real)) !== real ||
      stat.dev !== checked.dev ||
      stat.ino !== checked.ino
    )
      deny()
    const buffer = Buffer.alloc(Math.min(max + 1, stat.size + 1))
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead !== stat.size) stale()
    return { bytes: buffer.subarray(0, bytesRead), stamp: Math.floor(stat.mtimeMs) }
  } finally {
    await handle.close()
  }
}
export const replacedMount = 'The mount was replaced. Review its approval in Toolkit → Sources.'
export const missingMount = 'The approved mount is unavailable. Restore it in Toolkit → Sources.'
export class SourceMountUnavailable extends KitError {
  readonly source: Row
  constructor(source: Row, message = replacedMount) {
    super('stale', message)
    this.source = { ...source }
  }
}

export async function mount(p: Pack, path: string, current = () => true, options: { reapprove?: boolean } = {}) {
  const root = await approvedRoot(p, path)
  if (options.reapprove && root !== path) throw Error('A linked directory cannot be reapproved as the homebase.')
  if (!inManagedHomebase(root, storedManagedHomebase(p))) checkRemotePath(root)
  const identity = await fs.stat(root)
  const birth = birthOf(await fs.stat(root, { bigint: true }))
  if (!current()) stale()
  const prior = p.rows(
    "select id,device,inode from kit_sources where kind='disk' and location=?",
    root,
  )[0]
  if (prior) {
    if (!options.reapprove || (prior.device === identity.dev && prior.inode === identity.ino)) return prior.id
    // A macOS volume can acquire a different device number. Reapprove the same
    // configured directory explicitly and keep its index, citations and grants.
    if (root !== path || prior.inode !== identity.ino)
      throw Error('This is a different directory. Remove the old source and approve the replacement separately.')
    return p.tx(() => {
      if (p.rows("select 1 from kit_jobs where source=? and state='running'", prior.id).length)
        throw Error('Wait for indexing to finish, then reapprove the homebase.')
      p.run("update kit_sources set device=?,birth=?,state='queued',issue=null where id=?", identity.dev, birth, prior.id)
      const job = queue(p, prior.id)
      const receipt = { source: prior.id, path: root, previousDevice: prior.device, device: identity.dev, inode: identity.ino, job }
      p.run(
        'insert into kit_receipts values(?,?,?,?,?,?,?)',
        'owner', 'toolkit', prior.id, randomUUID(), hash(JSON.stringify(receipt)), 'toolkit.homebase.reapprove', JSON.stringify(receipt),
      )
      return prior.id
    })
  }
  if (options.reapprove) throw Error('There is no existing homebase source to reapprove. Use Index homebase.')
  const id = randomUUID()
  p.run(
    "insert into kit_sources(id,kind,label,location,device,inode,birth) values(?,'disk',?,?,?,?,?)",
    id,
    basename(root),
    root,
    identity.dev,
    identity.ino,
    birth,
  )
  queue(p, id)
  return id
}
type RenamePreview = {
  id: string
  label: string
  from: string
  selected: string
  to: string
  device: number
  inode: number
  token: string
  expires: number
}
const pendingRenames = new WeakMap<Pack, RenamePreview>()

async function renameDestination(p: Pack, s: Row, selected: string) {
  const to = await approvedRoot(p, selected)
  if (!inManagedHomebase(to, storedManagedHomebase(p))) checkRemotePath(to)
  if (to === s.location) throw Error('Choose the new location of this source.')
  const old = await fs.stat(s.location).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null
    throw e
  })
  if (old?.dev === s.device && old?.ino === s.inode)
    throw Error('The original source still resolves at its current location.')
  const identity = await fs.stat(to)
  if ((await fs.realpath(selected)) !== to || (await fs.realpath(to)) !== to)
    throw Error('The selected destination changed. Choose it again.')
  if (identity.dev !== s.device || identity.ino !== s.inode)
    throw Error('The destination is not the original mount. A changed-device transfer requires a trusted host receipt and is not supported here.')
  if (p.rows("select 1 from kit_sources where kind='disk' and location=?", to).length)
    throw Error('The destination is already mounted in this Pack.')
  return to
}

export async function previewSourceRename(p: Pack, id: string, selected: string) {
  const s = p.one("select * from kit_sources where kind='disk' and id=?", id)
  const to = await renameDestination(p, s, selected)
  const token = randomUUID()
  pendingRenames.set(p, {
    id, label: s.label, from: s.location, selected, to,
    device: s.device, inode: s.inode, token, expires: Date.now() + 300_000,
  })
  return { token, label: s.label, from: s.location, to }
}

export async function confirmSourceRename(p: Pack, token: string) {
  const proposal = pendingRenames.get(p)
  if (!proposal || proposal.token !== token || proposal.expires <= Date.now())
    throw Error('This move confirmation is no longer current. Choose the destination again.')
  pendingRenames.delete(p)
  const current = () => {
    const s = p.one("select * from kit_sources where kind='disk' and id=?", proposal.id)
    if (s.location !== proposal.from || s.device !== proposal.device || s.inode !== proposal.inode)
      throw Error('The selected source changed. Review the move again.')
    return s
  }
  const source = current()
  if ((await renameDestination(p, source, proposal.selected)) !== proposal.to)
    throw Error('The approved destination changed. Choose it again.')
  return p.tx(() => {
    current()
    if (proposal.expires <= Date.now()) throw Error('This move confirmation expired.')
    if (p.rows("select 1 from kit_jobs where source=? and state='running'", source.id).length)
      throw Error('Wait for indexing to finish or cancel indexing before moving this source.')
    p.run('update kit_sources set location=?,label=? where id=?', proposal.to, basename(proposal.to), source.id)
    // The Toolkit mount is distinct from the Pack workspace setting. Do not
    // auto-enroll a replacement at the former homebase while that setting is unchanged.
    p.run('update kit_homebase_index set source=null,automatic=0,excluded=1,issue=null where source=?', source.id)
    const job = queue(p, source.id)
    const receipt = { source: source.id, from: proposal.from, to: proposal.to, confirmedAt: Date.now(), job }
    p.run(
      'insert into kit_receipts values(?,?,?,?,?,?,?)',
      'owner', 'toolkit', source.id, token, hash(JSON.stringify(receipt)), 'toolkit.source.rename', JSON.stringify(receipt),
    )
    return receipt
  })
}

export function queue(p: Pack, source: string) {
  p.one('select id from kit_sources where id=?', source)
  const live = p.rows(
    "select id from kit_jobs where source=? and state in ('queued','running')",
    source,
  )[0]
  if (live) return live.id
  const id = randomUUID()
  const enqueue = () => {
    p.run(
      "insert into kit_jobs(id,source,state,created) values(?,?,'queued',?)",
      id,
      source,
      Date.now(),
    )
    p.run("update kit_sources set state='queued',issue=null where id=?", source)
  }
  if (p.db.isTransaction) enqueue()
  else p.tx(enqueue)
  return id
}

export async function mountedRoot(p: Pack, s: Row) {
  try {
    const root = await approvedRoot(p, s.location)
    const stat = await fs.stat(root)
    if (root !== s.location || stat.dev !== s.device || stat.ino !== s.inode)
      throw new SourceMountUnavailable(s)
    return root
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
      throw new SourceMountUnavailable(s, missingMount)
    throw error
  }
}
export async function gitRevision(root: string) {
  // Read Git metadata as data. No repository hooks, configs or filters are executed.
  try {
    let git = join(root, '.git')
    if ((await fs.lstat(git)).isFile()) {
      const pointer = await safeFile(root, git, 4096)
      const match = /^gitdir: (.+)/.exec(pointer.body)
      if (!match) return ''
      git = resolve(root, match[1])
      if (!/\/\.git\/worktrees\/[^/]+$/.test(git)) return ''
    }
    const head = (await safeFile(git, join(git, 'HEAD'), 1024)).body.trim()
    if (!head.startsWith('ref: refs/'))
      return /^[0-9a-f]{40,64}$/.test(head) ? head : ''
    const ref = head.slice(5)
    if (ref.includes('..')) return head
    const common = git.includes('/.git/worktrees/')
      ? git.slice(0, git.indexOf('/.git/worktrees/') + 5)
      : git
    let rev = ''
    try {
      rev = (await safeFile(common, join(common, ref), 256)).body.trim()
    } catch {
      try {
        const refs = (
          await safeFile(common, join(common, 'packed-refs'), 1024 * 1024)
        ).body
        rev =
          refs
            .split('\n')
            .find((line) => line.split(' ')[1] === ref)
            ?.split(' ')[0] ?? ''
      } catch {}
    }
    return head + ' ' + (/^[0-9a-f]{40,64}$/.test(rev) ? rev : '')
  } catch {
    return ''
  }
}
export type Freshness = {
  branch: string
  commit: string
  upstream: string
  ahead: number
  behind: number
  fetchedAt: number | null
}
const freshnessCache = new Map<string, { at: number; value: Freshness | null }>()
const gitData = (root: string, args: string[]) =>
  promisify(execFile)('git', [...plainGit, '-C', root, ...args], {
    timeout: 4000,
    maxBuffer: 64 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  }).then((r) => r.stdout.trim())
const freshnessKey = (s: Row) => [s.location, s.branch ?? '', s.commit_hash ?? ''].join('\0')
export async function indexFreshness(s: Row): Promise<Freshness | null> {
  const branch = String(s.branch ?? ''),
    commit = String(s.commit_hash ?? '')
  if (
    s.kind !== 'disk' ||
    !/^[0-9a-f]{40,64}$/.test(commit) ||
    !/^[\w][\w./-]*$/.test(branch) ||
    branch.includes('..')
  )
    return null
  const key = freshnessKey(s),
    hit = freshnessCache.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.value
  let value: Freshness | null = null
  try {
    const upstream = await gitData(s.location, ['for-each-ref', '--format=%(upstream:short)', 'refs/heads/' + branch])
    if (upstream && !upstream.startsWith('-')) {
      const [ahead, behind] = (
        await gitData(s.location, ['rev-list', '--left-right', '--count', commit + '...' + upstream, '--'])
      ).split(/\s+/).map(Number)
      const common = resolve(s.location, await gitData(s.location, ['rev-parse', '--git-common-dir']))
      const fetched = await fs.stat(join(common, 'FETCH_HEAD')).catch(() => null)
      if (Number.isInteger(ahead) && Number.isInteger(behind))
        value = { branch, commit, upstream, ahead, behind, fetchedAt: fetched ? Math.floor(fetched.mtimeMs) : null }
    }
  } catch {}
  freshnessCache.set(key, { at: Date.now(), value })
  return value
}
export function knownFreshness(s: Row) {
  const hit = freshnessCache.get(freshnessKey(s))
  if (!hit || Date.now() - hit.at >= 60_000) void indexFreshness(s)
  return hit?.value ?? null
}
export function freshnessFact(f: Freshness | null | undefined) {
  if (!f?.behind) return ''
  return 'Indexed ' + f.branch + '@' + f.commit.slice(0, 8) + ' is ' + f.behind + ' commit' + (f.behind === 1 ? '' : 's') +
    ' behind ' + f.upstream + (f.fetchedAt ? ' (remote refs fetched ' + new Date(f.fetchedAt).toISOString().slice(0, 16) + 'Z)' : '') + '.'
}
export function freshnessNote(f: Freshness | null | undefined) {
  const fact = freshnessFact(f)
  return fact && fact + ' Files added upstream since then are absent from this index. Say so rather than concluding they do not exist; the owner can update the homebase checkout.'
}
type Entry = {
  path: string
  load: () => Promise<{ body: string; stamp: number }>
}
const indexedPackText = (body: string) => scrub(body).slice(0, 32000)
export function indexedMemoryVersion(p: Pack, id: string, observedHash: string) {
  const row = p.rows(`select v.version,v.title,v.body from kit_memory m join kit_versions v
    on v.memory=m.id and v.version=m.head where m.id=? and m.visibility='shared' and v.state='active'`,id)[0]
  if (row && hash(indexedPackText(row.title+'\n'+row.body)) === observedHash) return row.version as number
}
export function vaultCitation(p: Pack, path: string, observedHash: string) {
  const ref = p.rows(
    'select d.id,d.name,v.id version,v.hash,v.body from knowledge_docs d join knowledge_versions v on v.id=d.head where d.active=1 and d.name=?',
    path,
  )[0]
  if (!ref || hash(indexedPackText(ref.body)) !== observedHash) stale()
  return {
    id: String(ref.id),
    name: String(ref.name),
    version: String(ref.version),
    hash: String(ref.hash),
  }
}
async function packageName(root:string, dir:string) {
  try {
    const name = JSON.parse((await safeFile(root, join(dir, 'package.json'))).body).name
    return typeof name === 'string' && name ? name : undefined
  } catch {
    return undefined
  }
}
export async function nestedCheckout(root:string, dir:string, entries:{name:string; isFile():boolean; isDirectory():boolean}[], rootPackage?:string) {
  const git = entries.find(e => e.name === '.git')
  if (git?.isDirectory()) return true
  if (git?.isFile()) {
    const pointer = await fs.readFile(join(dir, '.git'), 'utf8').catch(() => '')
    if (!/^gitdir:.*[\\/]modules[\\/]/m.test(pointer)) return true
  }
  return !!rootPackage && entries.some(e => e.name === 'package.json' && e.isFile()) && await packageName(root, dir) === rootPackage
}
export const scratchFolder = (name: string) => {
  const suffix = /^[\w-]+\.([A-Za-z0-9]{6})$/.exec(name)?.[1]
  return !!suffix && /[A-Z]/.test(suffix) && /[a-z0-9]/.test(suffix) && !/^[A-Z]?[a-z]+$/.test(suffix)
}
export async function visitSourceFiles(root:string, visit:(file:string)=>Promise<void>, { signal, onGraph, enter }: {signal?:AbortSignal; onGraph?:(dir:string)=>void; enter?:(dir:string)=>boolean} = {}) {
  type IgnoreRule = {directory:string; matcher:ReturnType<typeof ignore>}
  const rootPackage = await packageName(root, root)
  async function walk(dir:string, inherited:IgnoreRule[]) {
    signal?.throwIfAborted()
    if (await fs.realpath(dir) !== dir) return
    const entries=await fs.readdir(dir,{withFileTypes:true})
    if (dir !== root && await nestedCheckout(root, dir, entries, rootPackage)) return
    let rules=inherited
    if(entries.some(e=>e.name==='.gitignore' && e.isFile())) {
      const file=await safeFile(root,join(dir,'.gitignore'))
      rules=[...inherited,{directory:dir,matcher:ignore().add(file.body)}]
    }
    for(const e of entries) {
      signal?.throwIfAborted()
      const repositoryMetadata = dir === root && e.name === '.github' && e.isDirectory()
      if(e.isSymbolicLink() || (!repositoryMetadata && exclude.test(e.name)))continue
      const f=join(dir,e.name)
      let ignored=false
      for(const rule of rules){
        const match=rule.matcher.test(relative(rule.directory,f)+(e.isDirectory()?'/':''))
        if(match.ignored) ignored=true
        else if(match.unignored) ignored=false
      }
      if(ignored)continue
      if(e.name==='graphify-out' && e.isDirectory()) {onGraph?.(relative(root,dir)||'.');continue}
      if(e.isDirectory()) { if(!scratchFolder(e.name) && (!enter || enter(f))) await walk(f,rules) }
      else if(e.isFile()) await visit(f)
    }
  }
  await walk(root,[])
}
async function inventory(
  p: Pack,
  s: Row,
  signal?: AbortSignal,
): Promise<{ files: Entry[]; branch: string; graphDirs?: string[] }> {
  if (s.kind === 'disk') {
    const root = await mountedRoot(p, s)
    const files: Entry[] = []
    const graphDirs: string[] = []
    if ((await fs.stat(root)).isFile()) files.push({ path: basename(root), load: () => safeFile(root, root) })
    else await visitSourceFiles(root,async f=>{
      if (!formats.has(extname(f).toLowerCase())) return
      const stat=await fs.lstat(f).catch(e=>{if(e.code==='ENOENT')return null;throw e})
      if(stat?.isFile() && stat.nlink===1 && stat.size<=262144) files.push({path:relative(root,f),load:()=>safeFile(root,f)})
    }, {signal,onGraph:dir=>graphDirs.push(dir)})
    files.sort((a, b) => a.path.localeCompare(b.path))
    return { files, branch: await gitRevision(root), graphDirs: (await fs.stat(root)).isDirectory() ? graphDirs.sort() : undefined }
  }
  let rows: Row[]
  if (s.kind === 'vault') {
    p.knowledge.sync()
    rows = p.rows(
      'select d.name path,v.body,v.at stamp from knowledge_docs d join knowledge_versions v on v.id=d.head where d.active=1',
    )
  } else if (s.kind === 'memory') {
    rows = p.rows(
      "select m.id path,v.title || char(10) || v.body body,v.at stamp from kit_memory m join kit_versions v on v.memory=m.id and v.version=m.head where m.visibility='shared' and v.state='active' order by m.id",
    )
  } else if (s.kind === 'history') {
    rows = p.rows(
      "select e.id path,json_extract(e.body,'$.text') body,e.at stamp from events e join active_threads h on h.id=e.thread where h.id=? and e.kind='text' and not exists(select 1 from hidden_messages x where x.event=e.id) order by e.rowid desc limit 500",
      s.location,
    )
  } else
    rows = p.rows(
      'select id path,label body,0 stamp from artifacts where id=?',
      s.location,
    )
  return {
    branch: '',
    files: rows.map((r) => ({
      path: r.path,
      load: async () => ({
        body: indexedPackText(String(r.body ?? '')),
        stamp: r.stamp,
      }),
    })),
  }
}
function chunks(body: string) {
  const rows: { line: number; text: string }[] = []
  let chunk = '',
    start = 1
  for (const [i, line] of body.split('\n').entries()) {
    if (chunk.length + line.length > 1300 && chunk) {
      rows.push({ line: start, text: chunk })
      start = i + 1
      chunk = ''
    }
    chunk += line.slice(0, 1600) + '\n'
  }
  if (chunk.trim()) rows.push({ line: start, text: chunk })
  return rows
}
const active = new WeakMap<
  Pack,
  { id: string; controller: AbortController; promise: Promise<void> }
>()
export function cancelJob(p: Pack, id: string) {
  const a = active.get(p)
  if (a?.id === id) a.controller.abort()
  const cancel = () => {
    const row = p.one('select * from kit_jobs where id=?', id)
    if (!['queued', 'running'].includes(row.state)) return
    p.run(
      "update kit_jobs set state='cancelled',finished=? where id=?",
      Date.now(),
      id,
    )
    p.run(
      "update kit_sources set state='stale',issue='Indexing cancelled. Reindex to resume.' where id=?",
      row.source,
    )
  }
  if (p.db.isTransaction) cancel()
  else p.tx(cancel)
}
export function tick(p: Pack) {
  const live = active.get(p)
  if (live) return live.promise
  const job = p.rows(
    "select * from kit_jobs where state in ('queued','running') order by created limit 1",
  )[0]
  if (!job) return Promise.resolve()
  const controller = new AbortController()
  const promise = index(p, job, controller.signal).finally(() =>
    active.delete(p),
  )
  active.set(p, { id: job.id, controller, promise })
  return promise
}
async function index(p: Pack, job: Row, signal: AbortSignal) {
  const s = p.one('select * from kit_sources where id=?', job.source)
  try {
    p.run("update kit_jobs set state='running',phase='scan' where id=?", job.id)
    p.run("update kit_sources set state='indexing' where id=?", s.id)
    const list = await inventory(p, s, signal),
      keys = new Set<string>(),
      fingerprint = createHash('sha256')
    fingerprint.update(list.branch)
    let count = 0
    p.run(
      "update kit_jobs set phase='files',total=?,done=0 where id=?",
      list.files.length,
      job.id,
    )
    for (const f of list.files) {
      signal.throwIfAborted()
      const { body, stamp } = await f.load(),
        rev = hash(body)
      keys.add(f.path)
      fingerprint.update(JSON.stringify([f.path, rev]))
      const old = p.rows(
        'select hash from kit_files where source=? and path=?',
        s.id,
        f.path,
      )[0]
      if (old?.hash !== rev)
        p.tx(() => {
          p.run('delete from kit_files where source=? and path=?', s.id, f.path)
          p.run(
            'insert into kit_files values(?,?,?,?,?)',
            s.id,
            f.path,
            rev,
            body,
            stamp,
          )
          for (const c of chunks(body))
            p.run(
              'insert into kit_chunks(source,path,line,text,content_hash) values(?,?,?,?,?)',
              s.id,
              f.path,
              c.line,
              c.text,
              hash(c.text),
            )
        })
      count++
      if(count % 32 === 0 || count===list.files.length) {
        p.run('update kit_jobs set done=? where id=?',count,job.id)
        await yieldHost()
      }
    }
    signal.throwIfAborted()
    for (const f of p.rows('select path from kit_files where source=?', s.id))
      if (!keys.has(f.path))
        p.run('delete from kit_files where source=? and path=?', s.id, f.path)
    const model = modelFor(p)
    const revision=fingerprint.digest('hex')
    const branchName=list.branch.startsWith('ref: ') ? list.branch.split(' ')[1].replace(/^refs\/heads\//,'') : null
    const head=list.branch.split(' ').at(-1)||null
    // Publish a complete lexical snapshot before the slower vector phase.
    p.tx(()=>{
      p.run("update kit_sources set branch=?,commit_hash=?,revision=?,indexed=?,state='degraded',issue=? where id=?",branchName,head,revision,Date.now(),model?'Keyword search is ready. Building semantic search.':null,s.id)
      p.run("update kit_jobs set phase='embeddings',vector_total=(select count(*) from kit_chunks where source=?),vector_done=(select count(*) from kit_chunks where source=? and model=?) where id=?",s.id,s.id,model?.digest??'',job.id)
    })
    const repositoryGraph = async (digest: string) => {
      if (!list.graphDirs) return
      p.run("update kit_jobs set phase='graph' where id=?", job.id)
      const {refreshRepositoryGraph} = await import('./repository-graph.ts')
      try {
        await refreshRepositoryGraph(p,s.id,s.location,revision,list.graphDirs,digest,signal)
        p.run('delete from kit_graph_failures where source=?',s.id)
      } catch (error) {
        signal.throwIfAborted()
        p.run('insert or replace into kit_graph_failures values(?,?)',s.id,'Could not refresh repository relationships. Reindex this source to retry.')
      }
    }
    // Publish structural relationships while a new embedding generation is running.
    const incomplete = p.one('select vector_done < vector_total pending from kit_jobs where id=?',job.id).pending
    if (!model || incomplete) await repositoryGraph('')
    if (model) p.run("update kit_jobs set phase='embeddings' where id=?",job.id)
    let issue = ''
    if (model) {
      try {
        let cursor=0
        for (;;) {
          signal.throwIfAborted()
          const batch = p.rows(
            'select rowid,path,line,text from kit_chunks where source=? and rowid>? and model is not ? order by rowid limit 32',
            s.id,
            cursor,
            model.digest,
          )
          if (!batch.length) break
          cursor=batch.at(-1)!.rowid
          const byHash = new Map(batch.map((r) => [hash(r.text), r.text]))
          const cached = new Map(
            p
              .rows(
                'select hash,vector from kit_vectors where source=? and model=? and hash in (select value from json_each(?))',
                s.id,
                model.digest,
                JSON.stringify([...byHash.keys()]),
              )
              .map((v) => [String(v.hash), v.vector as Buffer]),
          )
          const missing = [...byHash].filter(([key]) => !cached.has(key))
          if (missing.length) {
            const vectors = await localEmbeddings.embed(
              model,
              missing.map(([, text]) => text),
              'document',
            )
            signal.throwIfAborted()
            if (
              vectors.length !== missing.length ||
              vectors.some(
                (v) =>
                  v.length !== model.dimensions || !v.every(Number.isFinite),
              )
            )
              throw Error()
            missing.forEach(([key], i) =>
              cached.set(
                key,
                Buffer.from(Float32Array.from(vectors[i]).buffer),
              ),
            )
          }
          if (modelFor(p)?.digest !== model.digest) stale()
          p.tx(() => {
            for (const [h] of missing)
              p.run(
                'insert or replace into kit_vectors values(?,?,?,?)',
                s.id,
                h,
                model.digest,
                cached.get(h)!,
              )
            for (const c of batch)
              p.run(
                'update kit_chunks set vector=null,model=?,content_hash=? where source=? and path=? and line=?',
                model.digest,
                hash(c.text),
                s.id,
                c.path,
                c.line,
              )
            p.run('update kit_jobs set vector_done=vector_done+? where id=?',batch.length,job.id)
          })
        }
      } catch (e) {
        signal.throwIfAborted()
        issue = embeddingFailure(e) + ' Keyword search is available. The Pack automatically retries indexing.'
      }
    }
    if (model && !issue) await repositoryGraph(model.digest)
    p.run('update kit_chunks set vector=null where source=? and vector is not null and exists(select 1 from kit_vectors v where v.source=kit_chunks.source and v.hash=kit_chunks.content_hash and v.model=kit_chunks.model)',s.id)
    p.run('delete from kit_vectors where source=? and (model is not ? or not exists(select 1 from kit_chunks c where c.source=kit_vectors.source and c.content_hash=kit_vectors.hash))',s.id,model?.digest??null)
    if (!model)
      p.run(
        'update kit_chunks set vector=null,model=null where source=? and model is not null',
        s.id,
      )
    p.tx(() => {
      p.run(
        'update kit_sources set branch=?,commit_hash=?,state=?,revision=?,indexed=?,issue=? where id=?',
        branchName,
        head,
        issue ? 'degraded' : 'ready',
        revision,
        Date.now(),
        issue || null,
        s.id,
      )
      p.run(
        "update kit_jobs set state='completed',finished=? where id=?",
        Date.now(),
        job.id,
      )
    })
  } catch (e) {
    if (signal.aborted) return
    p.run(
      "update kit_sources set state='failed',issue=? where id=?",
      e instanceof KitError
        ? e.message
        : 'Source disconnected or unreadable. Reconnect it and reindex.',
      s.id,
    )
    p.run(
      "update kit_jobs set state='failed',finished=? where id=?",
      Date.now(),
      job.id,
    )
  }
}
export function allowedSources(p: Pack, c: Principal) {
  return p.rows(
    "select s.* from kit_sources s where (owner is null or (owner=? and ?=1)) and (s.kind!='memory' or not exists(select 1 from kit_disabled where tool='memory.search')) and not exists(select 1 from kit_denials d where d.member in(select value from json_each(?)) and (d.resource=s.id or (s.kind='memory' and d.resource='memory.search')))",
    c.member,
    Number(c.privateAccess),
    JSON.stringify(c.audience),
  )
}
export function sourceUnavailable(): never {
  // Use the same response for unknown, private and revoked source IDs.
  throw new KitError('denied','This assignment cannot read the requested source or file. Use an approved source from toolkit.list or ask the owner to share the evidence.','context')
}

export function getSource(p: Pack, c: Principal, id: string, pinnedRead = false) {
  const s = allowedSources(p, c).find((x) => x.id === id)
  if (!s) sourceUnavailable()
  if (s.kind === 'disk' && ['failed','stale'].includes(s.state) && [replacedMount,missingMount].includes(s.issue))
    throw new SourceMountUnavailable(s,s.issue)
  if (!['ready', 'degraded'].includes(s.state) && !(pinnedRead && ['queued','indexing'].includes(s.state)))
    throw new KitError(
      'stale',
      'Source is ' + s.state + '. Check indexing in Toolkit → Sources.',
    )
  return s
}

// A parent index may contain separately mounted files or directories. A read
// through the parent depends on each mount along that path. An explicitly
// selected deeper source starts its own chain.
export function nestedSourceMounts(p: Pack,s: Row): {id:string;path:string;owner:string|null}[] {
  if (s.kind !== 'disk') return []
  return p.rows("select id,location,owner from kit_sources where kind='disk' order by id")
    .filter(mount=>mount.location!==s.location && inside(s.location,mount.location))
    .map(mount=>({id:mount.id,path:relative(s.location,mount.location),owner:mount.owner}))
}
export function sourcePathResources(p: Pack,s: Row,path: string): string[] {
  return [s.id,...nestedSourceMounts(p,s).filter(mount=>inside(mount.path,path)).map(mount=>mount.id)]
}
export function deniedSourcePaths(p: Pack,c: Principal,s: Row): string[] {
  const allowed = new Set(allowedSources(p,c).map(source=>source.id))
  return nestedSourceMounts(p,s).filter(mount=>!allowed.has(mount.id)).map(mount=>mount.path).sort()
}

export function sharedDeniedSourcePaths(p: Pack,s: Row): string[] {
  const restricted = new Set(p.rows('select d.resource from kit_denials d join active_agents a on a.id=d.member').map(row=>row.resource))
  return nestedSourceMounts(p,s).filter(mount=>mount.owner || restricted.has(mount.id)).map(mount=>mount.path).sort()
}

export function indexedPathAllowed(path: string,denied: readonly string[]) {
  return !denied.some(prefix=>inside(prefix,path))
}

export function checkSourcePath(p:Pack,c:Principal,s:Row,path:string,resources?:Set<string>) {
  const dependencies = sourcePathResources(p,s,path)
  const allowed = new Set(allowedSources(p,c).map(source=>source.id))
  if (dependencies.some(id=>!allowed.has(id))) sourceUnavailable()
  for (const id of dependencies) resources?.add(id)
}

export function checkIndexedFile(p: Pack,c: Principal,s: Row,path: string,rev?: string,resources?:Set<string>) {
  const current = getSource(p,c,s.id,true)
  if (current.kind!==s.kind || current.location!==s.location || current.device!==s.device || current.inode!==s.inode)
    stale()
  checkSourcePath(p,c,current,path,resources)
  const row = p.rows('select path,hash from kit_files where source=? and path=?',s.id,path)[0]
  if (!row || rev && row.hash!==rev)
    throw new KitError('stale','The indexed file reference is missing or changed. Search the approved source or check the exact file path for a fresh hash.')
  return row
}

export function checkSourceRead(p: Pack,c: Principal,a: Row) {
  const s = getSource(p,c,a.source,!!(a.hash || a.revision))
  if (!a.hash && !a.revision)
    throw new KitError('stale','Provide the file hash or working tree revision from the original result.')
  if (a.revision && s.revision!==a.revision)
    throw new KitError('stale','This workspace revision has changed. Use a fresh authorized search or source listing.')
  checkIndexedFile(p,c,s,a.path,a.hash)
  return s
}

export async function resolveIndexedPath(p: Pack, c: Principal, path: string) {
  const mount = p.rows("select * from kit_sources where kind='disk' order by length(location) desc,id")
    .find(source => inside(source.location, path))
  if (!mount || !allowedSources(p,c).some(source => source.id === mount.id)) return {status:'unshared'} as const
  const source = getSource(p,c,mount.id,true)
  let name = relative(source.location,path)
  if (!name) {
    const root = await mountedRoot(p,source)
    const stat = await fs.stat(root)
    c.guard()
    getSource(p,c,source.id,true)
    if (!stat.isFile()) return {status:'not_file'} as const
    name = basename(root)
  }
  const file = p.rows('select hash from kit_files where source=? and path=?',source.id,name)[0]
  return file
    ? {status:'ready', input:{source:source.id,path:name,hash:file.hash}} as const
    : {status:'not_indexed'} as const
}

export async function readFile(
  p: Pack,
  c: Principal,
  s: Row,
  path: string,
  rev?: string,
  resources?: Set<string>,
) {
  const indexed = checkIndexedFile(p,c,s,path,rev)
  const row = p.rows('select * from kit_files where source=? and path=? and hash=?',s.id,path,indexed.hash)[0]
  if (!row) stale()
  let current
  try {
    if (s.kind === 'disk') {
      const root = await mountedRoot(p, s)
      const f = (await fs.stat(root)).isFile() ? root : join(root, path)
      current = await safeFile(root, f)
    } else {
      const item = (await inventory(p, s)).files.find((f) => f.path === path)
      if (item) current = await item.load()
    }
  } catch (error) {
    if (error instanceof SourceMountUnavailable) {
      c.guard()
      checkIndexedFile(p,c,s,path,row.hash,resources)
      throw error
    }
  }
  c.guard()
  checkIndexedFile(p,c,s,path,row.hash,resources)
  if (!current || hash(current.body) !== row.hash) {
    queue(p, s.id)
    stale()
  }
  return row
}
export async function checkTree(p: Pack, s: Row) {
  const list = await inventory(p, s)
  const fp = createHash('sha256').update(list.branch)
  for (const f of list.files)
    fp.update(JSON.stringify([f.path, hash((await f.load()).body)]))
  if (fp.digest('hex') !== s.revision) {
    queue(p, s.id)
    stale()
  }
}
export async function search(
  p: Pack,
  c: Principal,
  a: Row,
  signal: AbortSignal,
  resources?: Set<string>,
) {
  const sources = a.source
    ? [getSource(p, c, a.source)]
    : allowedSources(p, c).filter((s) =>
        ['ready', 'degraded'].includes(s.state),
      )
  const ids = sources.map((s) => s.id)
  const deniedPaths = new Map(sources.map(s=>[s.id,deniedSourcePaths(p,c,s)]))
  const filter =
    ' from kit_chunks c join kit_files f using(source,path) where c.source in (select value from json_each(?)) and (? is null or lower(c.path) like ?) and f.stamp>=?'
  const bindings = [
    JSON.stringify(ids),
    a.extension ?? null,
    '%.' + String(a.extension ?? '').replace(/^\./, ''),
    a.since ?? 0,
  ]
  const model = modelFor(p),
    query = String(a.query).toLowerCase(),
    words = query.match(/[\p{L}\d_.$-]+/gu) ?? []
  let vector: number[] | undefined
  if (
    model &&
    p.rows(
      'select 1' + filter + ' and c.model=? limit 1',
      ...bindings,
      model.digest,
    ).length
  ) {
    try {
      const [candidate] = await localEmbeddings.embed(model, [a.query], 'query')
      if (
        candidate?.length === model.dimensions &&
        candidate.every(Number.isFinite) &&
        Math.hypot(...candidate) > 0
      )
        vector = candidate
    } catch {}
  }
  type Candidate = { r: Row; score: number }
  let lexical: Candidate[] = [],
    semantic: Candidate[] = [],
    cursor = 0
  const best = (list: Candidate[]) =>
    list.sort((x, y) => y.score - x.score).slice(0, 120)
  const norm = vector ? Math.hypot(...vector) : 0
  for (;;) {
    signal.throwIfAborted()
    const batch = p.rows(
      'select c.rowid cursor,c.source,c.path,c.line,c.text,c.model,c.content_hash,coalesce(v.vector,c.vector) vector,f.hash' +
        filter.replace(' where ', ' left join kit_vectors v on v.source=c.source and v.hash=c.content_hash and v.model=c.model where ') +
        ' and c.rowid>? order by c.rowid limit 96',
      ...bindings,
      cursor,
    )
    if (!batch.length) break
    for (const row of batch) {
      if (!indexedPathAllowed(row.path,deniedPaths.get(row.source)!)) continue
      const { vector: blob, ...r } = row,
        text = (r.path + '\n' + r.text).toLowerCase()
      const score =
        (text.includes(query) ? 5 : 0) +
        words.reduce((n, w) => n + Number(text.includes(w)), 0)
      if (score) lexical.push({ r, score })
      if (
        vector &&
        norm &&
        r.model === model?.digest &&
        blob?.byteLength === vector.length * 4
      ) {
        const similarity = embeddingSimilarity(vector, norm, blob)
        if (similarity >= 0.44) semantic.push({ r, score: similarity })
      }
    }
    lexical = best(lexical)
    semantic = best(semantic)
    cursor = batch.at(-1)!.cursor
    if (batch.length < 96) break
    await yieldHost()
  }
  const scores = new Map<Row, number>()
  for (const list of [lexical, semantic])
    list.forEach(({ r }, i) =>
      scores.set(r, (scores.get(r) ?? 0) + 1 / (30 + i)),
    )
  const start = a.offset ?? 0,
    ranked = [...scores].sort((a, b) => b[1] - a[1])
  const hits = []
  for (const [r] of ranked.slice(start, start + 10)) {
    const s = sources.find((s) => s.id === r.source)!
    await readFile(p, c, s, r.path, r.hash)
    hits.push({
      source: s.id,
      project: s.label,
      path: r.path,
      line: r.line,
      hash: r.hash,
      revision: s.revision,
      indexed: s.indexed,
      branch: s.branch,
      commit: s.commit_hash,
      snippet: r.text.slice(0, 850),
      ...(s.kind==='disk' ? {relationships:p.rows(`select case when e.a=? then e.b else e.a end path,e.relation,e.origin,e.detail
        from kit_graph_edges e join kit_graph_snapshot g on g.source=e.source and g.revision=?
        where e.source=? and (e.a=? or e.b=?) and e.a!=e.b limit 3`,r.path,s.revision,s.id,r.path,r.path).filter(edge=>indexedPathAllowed(edge.path,deniedPaths.get(s.id)!))} : {}),
    })
  }
  const freshness = []
  for (const s of sources.filter((s) => s.kind === 'disk')) {
    const f = await indexFreshness(s)
    if (f?.behind) freshness.push({ source: s.id, project: s.label, ...f, note: freshnessNote(f) })
  }
  c.guard()
  const currentMounts = new Map<string,ReturnType<typeof nestedSourceMounts>>()
  for (const s of sources) {
    const current = getSource(p,c,s.id,true)
    if (current.kind!==s.kind || current.location!==s.location || current.device!==s.device || current.inode!==s.inode) stale()
    if (JSON.stringify(deniedSourcePaths(p,c,current))!==JSON.stringify(deniedPaths.get(s.id))) sourceUnavailable()
    currentMounts.set(s.id,nestedSourceMounts(p,current))
  }
  for (const hit of hits) {
    const source = sources.find(s=>s.id===hit.source)!
    checkIndexedFile(p,c,source,hit.path,hit.hash,resources)
    for (const edge of hit.relationships ?? []) checkSourcePath(p,c,source,edge.path,resources)
  }
  // Other ranked matches can influence which results or next page is returned.
  // Include only actual ranking inputs, not every source searched.
  for (const [row] of ranked) {
    resources?.add(row.source)
    for (const mount of currentMounts.get(row.source)!)
      if (inside(mount.path,row.path)) resources?.add(mount.id)
  }
  for (const fact of freshness) resources?.add(fact.source)
  return {
    mode: vector ? 'hybrid' : 'lexical',
    hits,
    next: ranked.length > start + 10 ? start + 10 : null,
    ...(freshness.length ? { freshness } : {}),
  }
}
