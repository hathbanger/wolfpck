import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const base = process.argv[2] ?? 'HEAD^1'
let changed = []
try {
  changed = git('diff', '--name-only', '--diff-filter=AMR', base, 'HEAD')
    .split('\n')
    .filter((path) => path && existsSync(path))
} catch {
  console.log('No base commit to compare with; skipping the format check.')
  process.exit(0)
}
if (!changed.length) process.exit(0)
try {
  execFileSync('npx', ['prettier', '--check', '--ignore-unknown', ...changed], { stdio: 'inherit' })
} catch {
  console.error('Run `npx prettier --write` on the files above.')
  process.exit(1)
}
