// Run from a disposable checkout with locked dependencies and Playwright Chromium installed.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const node = process.execPath
const started = Date.now()
for (const args of [
  ['node_modules/vite/bin/vite.js', 'build'],
  ['node_modules/vite/bin/vite.js', 'build', '--config', 'vite.council-watch.config.ts'],
  ['scripts/build-app-frame.mjs'],
])
  execFileSync(node, args, { stdio: 'inherit', timeout: 180000 })

const files = ['tests/console-passkey.test.ts', 'tests/passkeys.test.ts']
const tap = execFileSync(node, ['--test', '--test-reporter=tap', ...files], { encoding: 'utf8', timeout: 180000 })
process.stdout.write(tap)
const count = (name) => Number(tap.match(new RegExp('^# ' + name + ' (\\d+)$', 'm'))?.[1])
if (!(count('tests') > 0) || count('pass') !== count('tests') || count('fail') !== 0 || count('skipped') !== 0)
  throw Error('Browser coverage incomplete. Verify Chromium and the built console.')
const artifacts = [
  'dist/console.html',
  'dist/index.html',
  'dist/council-watch/council-watch.html',
  'dist/agent-frame.js',
]
console.log(
  JSON.stringify({
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    platform: process.platform,
    arch: process.arch,
    tests: count('tests'),
    elapsedMs: Date.now() - started,
    artifacts: Object.fromEntries(
      artifacts.map((file) => [file, createHash('sha256').update(readFileSync(file)).digest('hex')]),
    ),
  }),
)
