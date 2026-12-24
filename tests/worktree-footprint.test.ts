import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, writeFileSync, mkdirSync, symlinkSync, linkSync, lstatSync, readlinkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { oneDeviceTmp } from './fixtures/one-device.ts'
import { inspectFootprints } from '../runtime/workshop/worktree-footprint.ts'

test('sample does not count shared files, follow dependencies, or traverse protected checkouts', async t => {
  const home = realpathSync(mkdtempSync(join(oneDeviceTmp(), 'audit-footprint-')))
  t.after(() => rmSync(home, {recursive:true, force:true}))
  const candidate = join(home, 'candidate'); mkdirSync(candidate)
  const active = join(home,'active'); mkdirSync(active)
  const cache = join(candidate,'payload'); writeFileSync(cache,Buffer.alloc(16384,3))
  const shared = join(home,'shared'); writeFileSync(shared,'shared'); linkSync(shared, join(candidate,'shared'))
  symlinkSync('candidate/payload',join(home,'node_modules')); symlinkSync('../candidate',join(active,'hidden'))
  const result = await inspectFootprints(home, [candidate], new Set([active]))
  assert.equal(result.sizes.get(candidate),lstatSync(cache).blocks * 512)
  assert.deepEqual([...result.links.get(candidate)!],['node_modules'])
  assert.equal(readlinkSync(join(home,'node_modules')),'candidate/payload'); assert.equal(lstatSync(shared).nlink,2)
})
