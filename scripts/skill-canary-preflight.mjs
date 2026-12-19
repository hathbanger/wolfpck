// Fixture adapters only. This record cannot be imported as a skill comparison.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { openSync, closeSync, writeFileSync, readFileSync, fsyncSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const output = process.argv[2]
if (!output || process.argv.length !== 3) throw Error('Usage: node scripts/skill-canary-preflight.mjs NEW_RECEIPT.json')
const cwd = fileURLToPath(new URL('../', import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
const fixtures = [
  ['candidate-review-handoff', 'tests/toolkit.test.ts', 'a named specialist reads the assigned PR diff and returns one verified GitHub review'],
  ['desktop-renderer', 'tests/desktop-verification.test.ts', 'desktop proof is opt-in and keeps captures scoped through agent calls, PR export and revocation'],
]
// Reserve before execution: interrupted receipts require inspection, never silent replay.
const fd = openSync(output, 'wx', 0o600)
try {
  const trials = fixtures.map(([fixture, path, title]) => {
    const source = readFileSync(new URL('../' + path, import.meta.url))
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^' + title + '$', path], { cwd, encoding: 'utf8', timeout: 90000 })
    const tap = r.stdout || ''
    const pass = r.status === 0 && tap.split(/\r?\n/).includes('ok 1 - ' + title) && /^# pass 1$/m.test(tap) && /^# skipped 0$/m.test(tap)
    return { fixture, path, fixtureDigest: sha(source), pass, exit: r.status, signal: r.signal, outputDigest: sha(tap) }
  })
  const body = JSON.stringify({ kind: 'fixture-adapter-preflight/v1', revision, runner: sha(readFileSync(fileURLToPath(import.meta.url))), node: process.version, trials, skillVerdict: 'unmeasured' }, null, 2) + '\n'
  writeFileSync(fd, body); fsyncSync(fd)
  if (!trials.every(t => t.pass)) process.exitCode = 1
} finally { closeSync(fd) }
