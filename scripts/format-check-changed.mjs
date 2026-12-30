import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const commit = (...args) => {
  try {
    return git(...args).trim() || undefined
  } catch {
    return undefined
  }
}
const resolve = (name) => commit('rev-parse', '--verify', '--quiet', name + '^{commit}')
const ci = process.env.GITHUB_ACTIONS === 'true'

// CI checks out the pull request merged into main, so its first parent is main. A merge made anywhere else says nothing
// about main. There the whole branch counts, because an earlier commit can hold the unformatted file.
function chooseBase() {
  const given = process.argv[2]
  if (given) return { base: resolve(given), name: given }
  if (ci && resolve('HEAD^2')) return { base: resolve('HEAD^1'), name: 'the first parent of the merge commit' }
  const shared = commit('merge-base', 'origin/main', 'HEAD')
  if (shared) return { base: shared, name: 'the merge base with origin/main' }
  // A run started by hand in CI has only the last commits of its branch.
  return ci ? { base: resolve('HEAD^1'), name: 'the previous commit only' } : { name: 'origin/main' }
}

const { base, name } = chooseBase()
if (!base) {
  if (ci && !process.argv[2]) {
    console.log('No base commit to compare with; skipping the format check.')
    process.exit(0)
  }
  console.error(
    `Nothing was checked: no base commit found for ${name}. Run \`git fetch origin main\`, or pass a base: \`npm run format:check:changed -- <commit>\`.`,
  )
  process.exit(1)
}
const changed = git('diff', '--name-only', '--diff-filter=AMR', '-z', base, 'HEAD')
  .split('\0')
  .filter((path) => path && existsSync(path))
console.log(
  `Format check: ${changed.length} changed ${changed.length === 1 ? 'file' : 'files'} since ${base.slice(0, 9)} (${name}).`,
)
if (!changed.length) process.exit(0)
try {
  execFileSync('npx', ['prettier', '--check', '--ignore-unknown', ...changed], { stdio: 'inherit' })
} catch {
  console.error('Run `npx prettier --write` on the files above.')
  process.exit(1)
}
