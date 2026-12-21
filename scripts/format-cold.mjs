import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'

const marker = '# Not formatted yet.'
const run = (command, args) =>
  execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
const lines = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
const dryRun = process.argv.includes('--dry-run')
const recentCommits = Number(process.env.FORMAT_COLD_COMMITS ?? 200)

const ignore = readFileSync('.prettierignore', 'utf8')
const at = ignore.indexOf(marker)
if (at < 0) throw new Error('.prettierignore has no "' + marker + '" section.')
const head = ignore.slice(0, ignore.indexOf('\n', at) + 1)
const pending = lines(ignore.slice(head.length))

const busy = new Set(lines(run('git', ['log', '-' + recentCommits, '--name-only', '--format=', 'origin/main'])))
for (const number of lines(
  run('gh', ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number', '-q', '.[].number']),
))
  for (const path of lines(run('gh', ['pr', 'view', number, '--json', 'files', '-q', '.files[].path']))) busy.add(path)

const guardText = readdirSync('tests')
  .filter((name) => name.endsWith('.test.ts'))
  .map((name) => readFileSync('tests/' + name, 'utf8'))
  .filter((text) => /\breadFile(?:Sync)?\b/.test(text))
  .join('\n')

const cold = pending.filter((path) => !busy.has(path) && !guardText.includes(basename(path)))
console.log(
  `${pending.length} files not formatted yet; ${cold.length} are cold (no open pull request, unchanged in the last ${recentCommits} commits, not named in a test that reads files).`,
)
if (dryRun || !cold.length) process.exit(0)
for (let i = 0; i < cold.length; i += 100)
  run('npx', ['prettier', '--write', '--ignore-path', '/dev/null', ...cold.slice(i, i + 100)])
const coldSet = new Set(cold)
writeFileSync('.prettierignore', head + pending.filter((path) => !coldSet.has(path)).join('\n') + '\n')
console.log(`Formatted ${cold.length} files. ${pending.length - cold.length} remain in .prettierignore.`)
