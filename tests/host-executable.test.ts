import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { hostExecutable, hostPathExecutable } from '../runtime/toolkit/host-executable.ts'

test('discovers host executables without selecting cwd, a worktree, or writable paths', (t) => {
  const dirs = ['/', '/host', '/host/bin', '/host/project', '/host/worktree', '/host/shared']
  const files = ['/host/bin/gh', '/host/bin/wrapper', '/host/project/gh', '/host/worktree/.git', '/host/worktree/gh', '/host/shared/gh']
  const links = { '/host/bin/chromium': '/host/bin/wrapper', '/host/bin/flyctl': '/host/worktree/gh', '/host/bin/railway': '/host/shared/gh' } as Record<string, string>
  t.mock.method(fs, 'lstatSync', (path: string) => {
    if (!dirs.includes(path) && !files.includes(path) && !links[path]) return undefined
    return {
      uid: 0,
      gid: 0,
      mode: path === '/host/shared' ? 0o777 : 0o755,
      isSymbolicLink: () => !!links[path],
      isFile: () => files.includes(path),
      isDirectory: () => dirs.includes(path),
    }
  })
  t.mock.method(fs, 'readlinkSync', (path: string) => links[path])
  t.mock.method(fs, 'realpathSync', (path: string) => links[path] ?? path)
  t.mock.method(fs, 'accessSync', (path: string) => assert.ok(files.includes(path)))
  const previous = process.env.PATH
  try {
    process.env.PATH = '.:bin::/host/project:/host/worktree:/host/shared:/host/bin'
    assert.equal(hostPathExecutable(['gh'], ['/host/project']), '/host/bin/gh')
    assert.equal(hostPathExecutable(['chromium']), '/host/bin/chromium')
    assert.equal(hostPathExecutable(['railway', 'flyctl']), undefined)
    assert.equal(hostExecutable(['/host/bin', 'bin/gh']), undefined)
    process.env.PATH = '.:bin:'
    assert.equal(hostPathExecutable(['gh']), undefined)
    assert.equal(hostPathExecutable(['gh'], [], ['/host/bin/gh']), '/host/bin/gh')
  } finally {
    if (previous === undefined) delete process.env.PATH
    else process.env.PATH = previous
  }
})

test('discovers Homebrew commands while rejecting nested and selected checkouts', {
  skip: process.platform !== 'darwin',
}, (t) => {
  const prefix = '/opt/homebrew'
  const cellar = prefix + '/Cellar'
  const bin = prefix + '/bin'
  const formulaBin = cellar + '/gh/2.106.1/bin'
  const nestedCheckout = prefix + '/project'
  const dirs = ['/', '/opt', prefix, bin, cellar, cellar + '/gh', cellar + '/gh/2.106.1', formulaBin, nestedCheckout]
  const files = [formulaBin + '/gh', nestedCheckout + '/gh', prefix + '/.git', nestedCheckout + '/.git']
  const links: Record<string, string> = {
    [bin + '/gh']: formulaBin + '/gh',
    [bin + '/checkout-gh']: nestedCheckout + '/gh',
  }
  t.mock.method(fs, 'lstatSync', (path: string) => {
    if (!dirs.includes(path) && !files.includes(path) && !links[path]) return undefined
    return {
      uid: 0, gid: 80, mode: 0o775,
      isSymbolicLink: () => !!links[path],
      isFile: () => files.includes(path),
      isDirectory: () => dirs.includes(path),
    }
  })
  t.mock.method(fs, 'readlinkSync', (path: string) => links[path])
  t.mock.method(fs, 'realpathSync', (path: string) => links[path] ?? path)
  t.mock.method(fs, 'accessSync', (path: string) => assert.ok(files.includes(path)))
  assert.equal(hostExecutable([bin + '/gh']), bin + '/gh')
  assert.equal(hostExecutable([bin + '/gh'], [prefix]), undefined)
  assert.equal(hostExecutable([bin + '/checkout-gh']), undefined)
  assert.equal(hostExecutable([nestedCheckout + '/gh']), undefined)
})
