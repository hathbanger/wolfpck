import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const web = 'https://github.com/fixture/project.git'
export const url = 'https://github.com/fixture/project/pull/17'
const env = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
}
export const many = Array.from({ length: 20 }, (_, at) => `many/f${at}.mjs`)
export const lines = (name: string) => `export const a = '${name}'\n${'//\n'.repeat(12)}// end\n`

/** A real repository behind a pretend GitHub: pull request 17 brings `feature` into `staging` and conflicts with it. */
export function mergeRemote(dir: string) {
  const repo = join(dir, 'homebase')
  const remote = join(dir, 'remote.git')
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('/usr/bin/git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString()
  git(dir, 'init', '-qb', 'staging', repo)
  git(dir, 'init', '-q', '--bare', remote)
  git(repo, 'remote', 'add', 'origin', web)
  const commit = (branch: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'change')
    git(repo, 'push', '-q', remote, 'HEAD:refs/heads/' + branch)
    return git(repo, 'rev-parse', 'HEAD').trim()
  }
  const all = (text: string) => Object.fromEntries(many.map((path) => [path, `export const v = '${text}'\n`]))
  const cut = commit('staging', {
    'package.json': '{}',
    'a.mjs': lines('start'),
    'extra.mjs': 'export const extra = 0\n',
    'check.test.mjs': "import assert from 'node:assert/strict';import {a} from './a.mjs';assert.ok(a)\n",
    '.npmrc': 'color=true\n',
    ...all('start'),
  })
  git(repo, 'checkout', '-qb', 'feature')
  const head = commit('feature', {
    'a.mjs': lines('mine'),
    'extra.mjs': 'export const extra = 1\n',
    '.npmrc': 'color=false\n',
    ...all('mine'),
  })
  git(repo, 'checkout', '-q', 'staging')
  const target = commit('staging', { 'a.mjs': lines('theirs'), '.npmrc': 'color=always\n', ...all('theirs') })
  const tip = (branch: string) => git(remote, 'rev-parse', branch).trim()
  const seen = { pushes: 0 }
  const commands = async (file: string, args: string[], cwd: string) => {
    if (file === '/usr/bin/git') {
      if (args.includes('push')) seen.pushes++
      return git(cwd, ...args.map((arg) => (arg === web ? remote : arg))).trim()
    }
    const at = String(args[3])
    const repository = { full_name: 'fixture/project', default_branch: 'main' }
    if (at.endsWith('/pulls/17'))
      return JSON.stringify({
        number: 17,
        node_id: 'pr',
        state: 'open',
        changed_files: 23,
        base: { ref: 'staging', sha: cut, repo: repository },
        head: { ref: 'feature', sha: tip('feature'), repo: repository },
      })
    if (at.endsWith('/branches/staging')) return JSON.stringify({ commit: { sha: tip('staging') } })
    if (at.includes('/compare/')) return JSON.stringify({ merge_base_commit: { sha: cut } })
    const [, kind, sha] = /\/git\/(trees|blobs)\/([0-9a-f]{40})/.exec(at) ?? []
    if (kind === 'trees') {
      const rows = git(remote, 'ls-tree', ...(at.includes('recursive=1') ? ['-r', '-t'] : []), sha).trim().split('\n')
      const tree = rows.map((row) => {
        const [meta, path] = row.split('\t')
        const [mode, type, id] = meta.split(' ')
        return { path, mode, type, sha: id }
      })
      return JSON.stringify({ sha, tree, truncated: false })
    }
    if (kind === 'blobs') {
      const text = git(remote, 'cat-file', 'blob', sha)
      return JSON.stringify({ sha, size: text.length, encoding: 'base64', content: Buffer.from(text).toString('base64') })
    }
    throw Error('unexpected request ' + args.join(' '))
  }
  return { repo, remote, git, commit, commands, head, target, tip, seen }
}
