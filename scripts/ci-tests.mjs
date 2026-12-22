import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'
import { globalSetup, globalTeardown } from '../tests/fixtures/pack-template-setup.ts'

// Timings affect priority only. The caller supplies every path to execute.
const estimates = new Map([
  ['tests/terminal-chat-cli.test.ts', 95000],
  ['tests/slack.test.ts', 90000],
  ['tests/integrations.test.ts', 45000],
  ['tests/server-handoff.test.ts', 18000],
  ['tests/desktop-connection.test.ts', 15000],
  ['tests/backup-worker.test.ts', 14000],
])

function loadTimings() {
  let fd
  try {
    fd = openSync(join(homedir(), '.wolfpack/ci-test-times.json'), constants.O_RDONLY | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.size > 4096 || (stat.mode & 0o777) !== 0o600) return
    const data = JSON.parse(readFileSync(fd, 'utf8'))
    const age = Date.now() - data.at
    if (
      data.v !== 1 ||
      typeof data.sha !== 'string' ||
      !/^[a-f0-9]{40}$/.test(data.sha) ||
      !Number.isSafeInteger(data.at) ||
      age < 0 ||
      age > 7 * 86400000 ||
      !Array.isArray(data.timings) ||
      !data.timings.length ||
      data.timings.length > 16
    )
      return
    const values = new Map()
    for (const { file, ms } of data.timings) {
      if (
        typeof file !== 'string' ||
        !/^tests\/[a-z0-9-]{1,60}\.test\.ts$/.test(file) ||
        values.has(file) ||
        !Number.isSafeInteger(ms) ||
        ms < 1 ||
        ms > 150000
      )
        return
      values.set(file, ms)
    }
    return { sha: data.sha, values }
  } catch {
    // A cold runner or an unavailable profile uses the built-in order.
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

const [count, ...files] = process.argv.slice(2)
const workers = Number(count)
if (!Number.isSafeInteger(workers) || workers < 1 || !files.length)
  throw Error('Expected a positive worker count and one or more test files.')
if (files.length === 1 && files[0] === '--server') {
  // The checked-in server suite is the source of truth. Reject any other
  // command form instead of accidentally running a subset of its files.
  const command = JSON.parse(readFileSync('package.json', 'utf8')).scripts['test:server']
  const prefix =
    'node --test-global-setup=./tests/fixtures/pack-template-setup.ts --import ./tests/fixtures/use-pack-template.ts --test '
  if (!command.startsWith(prefix)) throw Error('Update the CI runner for the new test:server invocation.')
  files.splice(0, 1, ...command.slice(prefix.length).trim().split(/\s+/))
}
if (!files.every((file) => /^tests\/[a-zA-Z0-9._-]+\.test\.ts$/.test(file)))
  throw Error('Expected a list of test files in tests/.')
if (
  process.env.WOLFPACK_FLY_CI === '1' &&
  process.env.GITHUB_ACTIONS === 'true' &&
  existsSync(new URL('../private/fly-ci/check.mjs', import.meta.url)) &&
  files.length >= 24
) {
  const { check } = await import('../private/fly-ci/check.mjs')
  process.exitCode = 1
  if (await check(workers, files)) process.exitCode = 0
} else {
  const profile = loadTimings()
  const weight = (file) => profile?.values.get(file) ?? estimates.get(file) ?? 0
  files.sort((a, b) => weight(b) - weight(a))
  const samples = files.filter((file) => profile?.values.has(file)).length
  console.log(
    'Running %d files with %d workers. %s',
    files.length,
    workers,
    samples ? 'Fly timings for ' + samples + ' files from ' + profile.sha.slice(0, 12) : 'Built-in priorities',
  )
  console.log('Starting with', files.slice(0, workers).join(' '))

  // The CLI sorts globs alphabetically. The programmatic runner preserves this
  // order, keeps process isolation and starts a new file as each slot frees up.
  process.exitCode = 1
  globalSetup()
  try {
    const stream = run({ files, concurrency: workers, execArgv: ['--import', './tests/fixtures/use-pack-template.ts'] })
    let passed = false
    stream.on('test:summary', (summary) => {
      if (summary.file === undefined) passed = summary.success && summary.counts.tests > 0
    })
    await pipeline(stream.compose(spec), process.stdout, { end: false })
    if (passed) process.exitCode = 0
  } finally {
    globalTeardown()
  }
}
