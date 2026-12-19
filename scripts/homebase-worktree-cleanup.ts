// Local owner/maintenance CLI only. Never called by the automatic audit or agent tools.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, opendirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, dirname, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
function requireFact(ok: unknown, why: string): asserts ok { if (!ok) throw Error(why) }
function git(home: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return execFileSync('git', ['--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','-C',home,...args], {env, encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']})
}
function inside(root: string, p: string) { return p === root || p.startsWith(root + sep) }
function readLocal(file: string) {
  const s = lstatSync(file)
  requireFact(s.isFile() && s.nlink === 1 && s.uid === process.getuid?.() && !(s.mode & 0o077) && s.size < 8192,'expected private owner-only regular record')
  return JSON.parse(readFileSync(file,'utf8'))
}
function hasEntry(path: string) { try { lstatSync(path); return true } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e } }
function registry(home: string) {
  return git(home,'worktree','list','--porcelain','-z').split('\0\0').filter(Boolean).map(row => row.split('\0'))
}
function verifyCheckoutFiles(path: string) {
  const tracked = new Set(git(path,'ls-files','-z').split('\0').filter(Boolean)); const dirs = new Set<string>()
  for (const file of tracked) for (let dir = dirname(file); dir !== '.' && !dirs.has(dir); dir = dirname(dir)) dirs.add(dir)
  const dev = lstatSync(path).dev; const pending = ['']; let count = 0
  while (pending.length) {
    const prefix = pending.pop()!; const handle = opendirSync(join(path,prefix))
    try { for (let e = handle.readSync(); e; e = handle.readSync()) {
      requireFact(++count < 100000,'checkout inspection limit')
      const name = join(prefix,e.name); const stat = lstatSync(join(path,name)); requireFact(stat.dev === dev,'nested mount')
      if (name === '.git' && stat.isFile()) continue
      if (stat.isDirectory() && dirs.has(name)) pending.push(name)
      else requireFact((stat.isFile() || stat.isSymbolicLink()) && tracked.delete(name),'non-tracked directory or special file')
    } } finally { handle.closeSync() }
  }
  requireFact(!tracked.size,'missing tracked path')
}
function dependencies(home: string, target: string) {
  // Complete in-scope walk or refusal. Never silently treat a sampling cap, external
  // dependency directory or unreadable/broken link as a clean dependency graph.
  const dirs = [home]; const dev = lstatSync(home).dev; let count = 0; const until = Date.now()+5000
  while (dirs.length) {
    const dir = dirs.pop()!; const handle = opendirSync(dir)
    try { for (let e = handle.readSync(); e; e = handle.readSync()) {
      requireFact(++count <= 100000 && Date.now() <= until,'dependency coverage limit; no removal')
      const p = join(dir,e.name); if (e.name === '.git' || p === target) continue
      if (e.isSymbolicLink()) { const destination = realpathSync(p); requireFact(inside(home,destination) && !inside(target,destination),'incoming or external dependency; no removal') }
      if (e.isDirectory()) { requireFact(lstatSync(p).dev === dev,'mount boundary; no removal'); dirs.push(p) }
    } } finally { handle.closeSync() }
  }
}
export function cleanup(home: string, id?: string, approval?: string) {
  home = realpathSync(home)
  requireFact(git(home,'rev-parse','--show-toplevel').trimEnd() === home,'expected repository root')
  const db = join(home,'.git'); requireFact(lstatSync(db).isDirectory() && realpathSync(db) === db,'primary checkout required')
  const control = join(db,'wolfpack-ephemeral'); const inventory = registry(home)
  requireFact(inventory[0]?.[0] === 'worktree ' + home,'primary registry mismatch')
  if (!id) return {registered:inventory.length, managedRecords:hasEntry(control),status:'inventory only; no approval or removal'}
  requireFact(/^[a-z0-9][a-z0-9-]{0,63}$/.test(id),'invalid lease id')
  const controlStat = lstatSync(control)
  requireFact(realpathSync(control) === control && controlStat.isDirectory() && controlStat.uid === process.getuid?.() && !(controlStat.mode & 0o077),'expected private owner-controlled lease directory')
  const lease = readLocal(join(control,id+'.json')); const path = join(home,'.build','ephemeral',id)
  const branch = 'refs/heads/ephemeral/'+id
  requireFact(lease.version === 1 && lease.path === path && lease.branch === branch && /^[0-9a-f]{40,64}$/.test(lease.head) && Number.isSafeInteger(lease.expiresAt) && lease.expiresAt <= Date.now(),'lease identity or expiry mismatch')
  requireFact(lease.released === true && lease.exclusiveMaintenance === true && lease.noExternalConsumers === true,'owner release, exclusive maintenance and external dependency clearance required')
  requireFact(Number.isSafeInteger(lease.checkedAt) && lease.checkedAt <= Date.now() && Date.now()-lease.checkedAt <= 15*60000,'owner activity/dependency checks are stale')
  const refs = digest(git(home,'show-ref')); const intent = join(control,id+'.intent'); const row = inventory.find(r => r[0] === 'worktree '+path)
  if (hasEntry(intent)) {
    const receipt = readLocal(intent)
    requireFact(receipt.head === lease.head && receipt.refs === refs && git(home,'rev-parse','--verify',branch).trim() === lease.head,'refs changed after intent; reconcile manually')
    requireFact(!row && !hasEntry(path),'previous intent has incomplete effects; inspect manually, never replay')
    return {status:'verified removed',path,head:lease.head,refs}
  }
  requireFact(row && row.includes('HEAD '+lease.head) && row.includes('branch '+branch) && !row.some(f=>/^(locked|prunable|bare|detached)( |$)/.test(f)),'not the released, unlocked registered checkout')
  requireFact(realpathSync(path) === path && git(path,'rev-parse','--show-toplevel').trimEnd() === path && git(path,'symbolic-ref','HEAD').trimEnd() === branch && git(home,'rev-parse','--verify',branch).trim() === lease.head,'changed path or branch')
  requireFact(realpathSync(git(path,'rev-parse','--path-format=absolute','--git-common-dir').trimEnd()) === db,'worktree belongs to another repository')
  const admin = realpathSync(git(path,'rev-parse','--absolute-git-dir').trimEnd())
  requireFact(dirname(admin) === join(db,'worktrees') && !['index.lock','MERGE_HEAD','REBASE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_LOG','rebase-merge','rebase-apply','sequencer'].some(n=>hasEntry(join(admin,n))),'ongoing Git operation or unexpected administrative directory')
  requireFact(inventory.every(r=> { const p = r[0].slice(9); return inside(home,p) && (p === path || !inside(path,p)) }), 'other or nested worktree outside dependency coverage')
  requireFact(!git(path,'status','--porcelain=v1','-z','--ignored=matching','--untracked-files=all','--ignore-submodules=none'),'dirty, ignored or untracked data')
  requireFact(git(path,'ls-files','-v','-z').split('\0').every(f=>!f || f.startsWith('H ')) && !git(path,'ls-files','--stage').split('\n').some(l=>l.startsWith('160000 ')), 'special index state or submodule')
  const base = git(home,'rev-parse','--verify','refs/remotes/origin/main^{commit}').trim(); git(home,'merge-base','--is-ancestor',lease.head,base)
  verifyCheckoutFiles(path)
  dependencies(home,path)
  const token = digest({lease,refs,base,inventory}); const preview = {path,branch,head:lease.head,base,refs,token}
  if (!approval) return {status:'eligible for owner review',...preview}
  requireFact(approval === token,'stale or different approval; preview again')
  writeFileSync(intent,JSON.stringify(preview),{flag:'wx',mode:0o600,flush:true})
  git(home,'worktree','remove','--',path) // No force, branch removal, prune, or recursive filesystem deletion.
  return cleanup(home,id)
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode,home,id,token,...extra] = process.argv.slice(2)
  requireFact(home && !extra.length && ((mode === 'preview' && !token) || (mode === 'apply' && id && /^[0-9a-f]{64}$/.test(token ?? ''))),'usage: preview HOME [ID] | apply HOME ID REVIEWED_TOKEN')
  console.log(JSON.stringify(cleanup(home,id,mode === 'apply' ? token : undefined),null,2))
}
