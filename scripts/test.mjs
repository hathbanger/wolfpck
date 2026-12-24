// npm test. Uses the owner's installed remote runner when there is one and always
// finishes on this computer otherwise. Set WOLFPACK_TEST_LOCAL=1 to stay local.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { homedir, availableParallelism } from 'node:os'
import { join } from 'node:path'

const files = process.argv.slice(2).map((file) => file.replace(/^\.\//, ''))
if (!files.length)
  files.push(
    ...readdirSync('tests')
      .filter((name) => name.endsWith('.test.ts'))
      .map((name) => 'tests/' + name)
      .sort(),
  )
const workers = process.env.WOLFPACK_TEST_WORKERS || String(Math.max(1, Math.min(4, availableParallelism() - 1)))
const remote = join(homedir(), '.wolfpack/fly-ci/active/private/fly-ci/local.mjs')
const useRemote = process.env.WOLFPACK_TEST_LOCAL !== '1' && process.env.CI !== 'true' && existsSync(remote)
const script = useRemote ? realpathSync(remote) : 'scripts/ci-tests.mjs'
const run = spawnSync(process.execPath, [script, workers, ...files], { stdio: 'inherit' })
process.exitCode = run.status ?? 1
