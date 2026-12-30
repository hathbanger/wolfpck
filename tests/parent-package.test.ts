import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { commandPolicy } from '../runtime/sandbox/seatbelt.ts'
import { tempDir } from './fixtures/pack.ts'

const options = { skip: process.platform !== 'darwin' }

/** top/middle/work is the workspace. Nothing above it belongs to the command. */
function place(t: TestContext) {
  const top = realpathSync(tempDir(t))
  const scratch = realpathSync(tempDir(t))
  const file = (path: string, text: string) => {
    mkdirSync(dirname(join(top, path)), { recursive: true })
    writeFileSync(join(top, path), text)
    return join(top, path)
  }
  file('middle/work/readme', 'here')
  const root = join(top, 'middle', 'work')
  const run = (program: string, args: string[], excluded: string[] = []) =>
    spawnSync(
      '/usr/bin/sandbox-exec',
      ['-p', commandPolicy(program, scratch, { root, excluded }, true), program, ...args],
      { cwd: root, encoding: 'utf8', env: { HOME: scratch, TMPDIR: scratch, PATH: '/usr/bin:/bin' } },
    )
  return { top, root, file, run, read: (path: string, excluded?: string[]) => run('/bin/cat', [path], excluded) }
}

test('a script runs in a workspace without a package.json when a folder above has one', options, (t) => {
  const f = place(t)
  f.file('middle/package.json', '{"name":"above"}')
  f.file('middle/work/part.js', 'module.exports = 1')
  f.file('middle/work/main.js', "require('./part.js'); console.log('ran')")
  f.file('middle/work/typed.ts', "const word: string = 'typed'; console.log(word)")
  f.file('middle/work/a.test.js', "require('node:test')('works', () => {})")
  const node = realpathSync(process.execPath)
  for (const [args, said] of [
    [['main.js'], /^ran$/m],
    [['typed.ts'], /^typed$/m],
    [['--test'], /pass 1/],
  ] as const) {
    const { stdout, stderr } = f.run(node, [...args])
    assert.match(stdout, said, stderr)
  }
})

test('only the package.json files right above the workspace open, and only for reading', options, (t) => {
  const f = place(t)
  const near = f.file('middle/package.json', 'near')
  const far = f.file('package.json', 'far')
  assert.equal(f.read(near).stdout, 'near')
  assert.equal(f.read(far).stdout, 'far')
  assert.equal(f.read(near, [near]).stdout, '', 'a file the Pack keeps out stays out')
  const shut = (path: string, why: string) => {
    const { status, stdout, stderr } = f.read(path)
    assert.notEqual(status, 0, why)
    assert.equal(stdout, '', why)
    assert.match(stderr, /Operation not permitted/, why)
  }
  shut(f.file('middle/package-lock.json', 'x'), 'another file beside it')
  shut(f.file('middle/package.json.bak', 'x'), 'a longer name')
  shut(f.file('middle/other/package.json', 'x'), 'another project beside the workspace')
  for (const script of [`echo x >> '${near}'`, `rm '${near}'`, `mv '${near}' '${near}.old'`]) {
    assert.match(f.run('/bin/sh', ['-c', script]).stderr, /Operation not permitted/, script)
  }
  assert.equal(f.read(near).stdout, 'near')
  for (const dir of [f.top, dirname(near)]) assert.equal(f.run('/bin/ls', [dir]).stdout, '', 'no listing')
})

test('a package.json above that is a link or a folder shows nothing', options, (t) => {
  const link = place(t)
  symlinkSync(link.file('private-notes', 'PRIVATE'), join(link.top, 'middle', 'package.json'))
  assert.equal(link.read(join(link.top, 'middle', 'package.json')).stdout, '')
  const folder = place(t)
  folder.file('middle/package.json/private-notes', 'PRIVATE')
  const listed = folder.run('/bin/ls', [join(folder.top, 'middle', 'package.json')])
  assert.equal(listed.stdout, '')
  assert.match(listed.stderr, /Operation not permitted/)
})

test('a workspace inside a folder for credentials opens nothing above it', options, (t) => {
  const top = realpathSync(tempDir(t))
  const root = join(top, '.aws', 'work')
  mkdirSync(root, { recursive: true })
  const path = join(top, '.aws', 'package.json')
  writeFileSync(path, 'PRIVATE')
  const policy = commandPolicy('/bin/cat', realpathSync(tempDir(t)), { root, excluded: [] }, true)
  assert.equal(spawnSync('/usr/bin/sandbox-exec', ['-p', policy, '/bin/cat', path], { encoding: 'utf8' }).stdout, '')
})
