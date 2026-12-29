import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const documentation = (path) =>
  path === 'README.md' || path === 'CONTRIBUTING.md' ||
  (path !== 'docs/Wolfpack_Agent_Prompts.md' && /^docs\/.+\.md$/.test(path))
const renderer = (path) => path === 'index.html' || path.startsWith('ui/')
const ios = (path) => path.startsWith('ios/')
// Only dedicated server tests already run by test:server belong in this lane.
// Shared tests and fixtures still require full coverage.
const serverTests = new Set([
  'tests/server-events.test.ts',
  'tests/server-hardening.test.ts',
  'tests/server-handoff.test.ts',
  'tests/server-supervision.test.ts',
  'tests/server-recovery.test.ts',
  'tests/server.test.ts',
])
const server = (path) => path.startsWith('server/') || serverTests.has(path)
const runnable = new Set(['renderer', 'ios', 'server', 'full'])
const areas = { renderer: ['ui', 'index.html'], ios: ['ios'] }

export function selectChecks(paths, hasServerSuite) {
  if (!paths.length) return 'full'
  const code = paths.filter((path) => !documentation(path))
  if (!code.length) return 'docs'
  if (code.every(renderer)) return 'renderer'
  if (code.every(ios)) return 'ios'
  if (hasServerSuite && code.every(server)) return 'server'
  return 'full'
}

export function verifyChecks(scope, selection, checks) {
  if (selection !== 'success') throw new Error('CI could not select the required checks.')
  if (scope === 'docs' && checks === 'skipped') return
  if (runnable.has(scope) && checks === 'success') return
  throw new Error('The checks required for ' + (scope || 'this change') + ' finished with ' + checks + '.')
}

// The producer and consumer report independently through GitHub job outputs.
// A local fallback still requires any definitive Linux failure to fail CI.
export function verifyFlyReceipts(early, result, produced, consumed, failedBeforeDispatch) {
  if (early === '0' && result === 'skipped' && !produced && !consumed) return
  if (early === '1' && result === 'failure' && failedBeforeDispatch === '1' && !produced && consumed === 'local') return
  if (early !== '1' || result !== 'success') throw Error('Early Fly checks finished with ' + result + '.')
  if (produced !== 'local' && !(typeof produced === 'string' && produced.length === 64 && /^[a-f0-9]+$/.test(produced))) throw Error('Missing or invalid Fly producer receipt.')
  if (consumed !== 'local' && consumed !== produced) throw Error('Mac and Fly receipt digests do not match.')
}

const importSpecifier = /(?:from\s+|import\(\s*|require\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g

function imports(repo, file) {
  const found = []
  for (const match of readFileSync(join(repo, file), 'utf8').matchAll(importSpecifier)) {
    const target = relative(repo, resolve(dirname(join(repo, file)), match[1]))
    const hit = [target, target + '.ts', target + '.tsx', target + '/index.ts'].find(
      (candidate) => /\.(ts|tsx|cjs|mjs|js)$/.test(candidate) && existsSync(join(repo, candidate)),
    )
    if (hit) found.push(hit)
  }
  return found
}

export function areaTests(scope, repo = process.cwd()) {
  const names = areas[scope]
  if (!names) throw new Error('No test area for ' + scope + '.')
  const mention = new RegExp('(^|[^\\w.-])(' + names.map((name) => name.replace('.', '\\.')).join('|') + ')(?![\\w-])', 'm')
  const inside = (file) => names.some((name) => file === name || file.startsWith(name + '/'))
  const cache = new Map()
  const edges = (file) => cache.get(file) ?? cache.set(file, imports(repo, file)).get(file)
  const mentions = (file) => mention.test(readFileSync(join(repo, file), 'utf8'))
  return readdirSync(join(repo, 'tests')).filter((name) => name.endsWith('.test.ts')).map((name) => 'tests/' + name).filter((test) => {
    const seen = new Set([test]), queue = [test]
    while (queue.length) {
      const file = queue.pop()
      if (inside(file) || (file.startsWith('tests/') && mentions(file))) return true
      for (const target of edges(file)) if (!seen.has(target)) { seen.add(target); queue.push(target) }
    }
    return false
  }).sort()
}

export const usesAreaTests = (scope) => Object.hasOwn(areas, scope)

function changedPaths() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') return []
  try {
    // GitHub checks out the proposed merge with main as its first parent.
    // Treat renames as removal plus addition so both paths count.
    const parents = execFileSync('git', ['show', '-s', '--format=%P', 'HEAD'], { encoding: 'utf8' }).trim().split(' ')
    if (parents.length !== 2) return []
    return execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', 'HEAD^1', 'HEAD', '--'], {
      encoding: 'utf8',
    }).split('\0').filter(Boolean)
  } catch {
    return []
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (process.argv[2] === 'select') {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
    console.log(selectChecks(changedPaths(), Boolean(manifest.scripts?.['test:server'])))
  } else if (process.argv[2] === 'tests') {
    console.log(areaTests(process.argv[3]).join(' '))
  } else if (process.argv[2] === 'verify') {
    const { CI_SCOPE, CI_SELECTION_RESULT, CI_CHECKS_RESULT } = process.env
    verifyChecks(CI_SCOPE, CI_SELECTION_RESULT, CI_CHECKS_RESULT)
    const { CI_FLY_EARLY, CI_FLY_RESULT, CI_FLY_PRODUCED, CI_FLY_CONSUMED } = process.env
    if (CI_FLY_RESULT !== undefined) verifyFlyReceipts(CI_FLY_EARLY, CI_FLY_RESULT, CI_FLY_PRODUCED, CI_FLY_CONSUMED, process.env.CI_FLY_SETUP_FAILED)
    console.log(CI_SCOPE === 'docs' ? 'Documentation only. Code checks were skipped.' : 'Applicable checks passed.')
  } else throw new Error('Choose select, tests or verify.')
}
