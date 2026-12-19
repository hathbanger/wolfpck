import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { worktreePreview } from '../runtime/workshop/worktree-preview.ts'

test('registry preview is scoped, bounded and observational', async t => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'audit-registry-')))
  t.after(() => rmSync(tmp, {recursive:true, force:true}))
  const home = join(tmp, 'home'); mkdirSync(home)
  const git = (...args:string[]) => execFileSync('git', ['-C', home, ...args], {encoding:'utf8', stdio:['ignore','pipe','pipe']})
  git('init','-b','main'); writeFileSync(join(home,'payload'), 'fixture'.repeat(2048)); git('add','payload')
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-m','fixture')
  git('update-ref','refs/remotes/origin/main','HEAD')
  assert.equal(await worktreePreview(home), undefined)
  for (const name of ['clean','dirty','locked','active','outside']) git('worktree','add','-b',name,join(name === 'outside' ? tmp : home, name))
  writeFileSync(join(home,'dirty','untracked'),'preserve'); git('worktree','lock',join(home,'locked'))
  symlinkSync(join(home,'clean'),join(home,'node_modules'))
  const before = [git('show-ref'),git('worktree','list','--porcelain','-z')]
  const result = await worktreePreview(home, new Set([home, join(home,'active')]))
  assert.ok(result); assert.match(result.evidence,/6 registered; 6 shown/)
  assert.match(result.evidence,/"clean" @ \w+: clean, merged into local origin\/main; sampled allocation \d+ bytes; observed incoming links: "node_modules"/)
  assert.match(result.evidence,/"dirty" @ \w+: dirty or contains ignored files/)
  assert.match(result.evidence,/"locked" @ \w+: locked/); assert.match(result.evidence,/"active" @ \w+: configured homebase/)
  assert.match(result.evidence,/\[outside\] @ redacted: outside homebase; not inspected/)
  assert.ok(!result.evidence.includes(tmp)); assert.match(result.next,/No deletion/)
  assert.deepEqual([git('show-ref'),git('worktree','list','--porcelain','-z')],before)
})
