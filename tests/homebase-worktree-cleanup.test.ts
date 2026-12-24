import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { oneDeviceTmp } from './fixtures/one-device.ts'

function fixture(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(oneDeviceTmp(),'audit-lifecycle-'))); const id = 'fixture'; const path = join(home,'.build','ephemeral',id)
  const git = (...args:string[]) => execFileSync('git',['-C',home,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  git('init','-b','main'); writeFileSync(join(home,'source'),'retain me');git('add','source');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-m','initial')
  const head = git('rev-parse','HEAD');git('update-ref','refs/remotes/origin/main',head);git('worktree','add','-b','ephemeral/'+id,path)
  const control = join(home,'.git','wolfpack-ephemeral');mkdirSync(control,{mode:0o700})
  const lease = {version:1,path,branch:'refs/heads/ephemeral/'+id,head,expiresAt:Date.now()-1,checkedAt:Date.now(),released:true,exclusiveMaintenance:true,noExternalConsumers:true}
  const save = () => writeFileSync(join(control,id+'.json'),JSON.stringify(lease),{mode:0o600});save()
  const cli = (mode:string,...args:string[]) => JSON.parse(execFileSync(process.execPath,[resolve('scripts/homebase-worktree-cleanup.ts'),mode,home,id,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}))
  return {home,id,path,control,cli,git,head,lease,save}
}

test('review token binds exact eligibility; execution preserves refs and retry is observation only',t=>{
  const {home,path,cli,git,head,lease,save} = fixture(t); const refs = git('show-ref'); const pre = cli('preview'); assert.equal(pre.status,'eligible for owner review');assert.ok(existsSync(path))
  assert.throws(()=>cli('apply','0'.repeat(64)),/stale or different approval/)
  writeFileSync(join(path,'untracked'),'preserve');assert.throws(()=>cli('apply',pre.token),/dirty, ignored or untracked/);rmSync(join(path,'untracked'))
  git('worktree','lock',path);assert.throws(()=>cli('preview'),/unlocked/);git('worktree','unlock',path)
  lease.released=false;save();assert.throws(()=>cli('preview'),/owner release/);lease.released=true;save()
  const link=join(home,'node_modules');symlinkSync(path,link);assert.throws(()=>cli('preview'),/dependency/);rmSync(link)
  mkdirSync(join(path,'empty'));assert.throws(()=>cli('preview'),/non-tracked/);rmSync(join(path,'empty'),{recursive:true})
  git('branch','another');assert.throws(()=>cli('apply',pre.token),/stale/);git('branch','-D','another')
  const current = cli('preview');const post = cli('apply',current.token);assert.equal(post.status,'verified removed');assert.equal(post.head,head);assert.equal(git('show-ref'),refs);assert.ok(!existsSync(path));assert.ok(!git('worktree','list','--porcelain').includes(path));assert.deepEqual(cli('apply',current.token),post)
})

test('failed Git removal leaves an intent; even after the obstruction clears apply does not replay', {skip:process.getuid?.() === 0 || process.platform === 'win32'},t=>{
  const {cli,path,control,id,git} = fixture(t);const pre=cli('preview');const refs=git('show-ref');const parent=dirname(path)
  chmodSync(parent,0o500)
  try { assert.throws(()=>cli('apply',pre.token)); assert.ok(existsSync(join(control,id+'.intent'))) } finally { chmodSync(parent,0o700) }
  assert.throws(()=>cli('apply',pre.token),/incomplete effects/);assert.equal(git('show-ref'),refs);assert.ok(existsSync(path))
})
