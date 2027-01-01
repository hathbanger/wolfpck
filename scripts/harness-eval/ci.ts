import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const lifecycle = new Set([
  'runtime/run-stops.ts',
  'runtime/restart-recovery.ts',
  'runtime/pack-recovery.ts',
  'runtime/unknown-writes.ts',
  'runtime/engine.ts',
  'runtime/store.ts',
  'runtime/fast-conversation.ts',
  'runtime/conversation-work.ts',
  'runtime/commands/transaction.ts',
  'runtime/turn/failure.ts',
  'runtime/turn/settle.ts',
  'runtime/toolkit/access.ts',
  'runtime/toolkit/source-recovery.ts',
  'scripts/harness-eval/lifecycle.ts',
])
const harness = new Set([
  'runtime/agent-instructions.ts',
  'runtime/managed-context.ts',
  'runtime/subscription-recovery.ts',
  'runtime/apps/watch-care.ts',
  'runtime/workshop/watch-engineering.ts',
  'runtime/workshop/archived-replay.ts',
  'runtime/github-watches.ts',
  'runtime/apps/repair-verification.ts',
  'runtime/apps/repair-learning.ts',
  'runtime/apps/repair-outcomes.ts',
  'runtime/learned-rules.ts',
  'docs/Wolfpack_Agent_Prompts.md',
  'runtime/prompts.ts',
  'runtime/work-brief.ts',
  'runtime/providers.ts',
  'runtime/codex-account.ts',
  'runtime/binding.ts',
  'runtime/question-screen.ts',
  'runtime/taught-catch.ts',
  'runtime/taught-judge.ts',
  'runtime/taught-lessons.ts',
  'runtime/taught-stops.ts',
  'runtime/taught-words.ts',
  'runtime/open-questions.ts',
  'runtime/unanswered-questions.ts',
  'runtime/settled-questions.ts',
  'runtime/durable-goals.ts',
  'runtime/owner-goal-assessment.ts',
  'runtime/work-proof.ts',
  'runtime/goal-consultation.ts',
  'runtime/work-handoffs.ts',
  'runtime/consultation.ts',
  'runtime/parallel-consultations.ts',
  '.github/workflows/ci.yml',
  '.github/workflows/harness-eval.yml',
])
const areas = ['runtime/toolkit/', 'runtime/turn/', 'runtime/authority/', 'scripts/harness-eval/']

export function selectSuite(paths: string[]) {
  if (paths.some((path) => lifecycle.has(path))) return 'release'
  if (
    paths.some(
      (path) =>
        harness.has(path) || /^runtime\/model-[^/]+\.ts$/.test(path) || areas.some((area) => path.startsWith(area)),
    )
  )
    return 'matched'
  return 'none'
}

export function plan(base: string, head: string, cwd = process.cwd()) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 << 20 })
  const baseline = git('merge-base', base, head).trim()
  if (!/^[0-9a-f]{40}$/.test(baseline)) throw Error('Could not identify the harness baseline.')
  // Use the entire PR, including deletions and both sides of renames.
  const paths = git('diff', '--name-only', '--no-renames', '-z', baseline, head, '--').split('\0')
  return { baseline, suite: selectSuite(paths) }
}

export function verifyHarness(suite: string, result: string, head: string, checkedHead: string) {
  if (suite === 'none' && result === 'skipped') return
  if ((suite === 'matched' || suite === 'release') && result === 'success' && head && checkedHead === head) return
  if (result === 'success') throw Error('No passing harness comparison for the current PR head.')
  throw Error(`Harness eval for ${suite || 'unknown scope'} finished with ${result || 'no result'}.`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { CI_BASE, CI_HEAD, GITHUB_OUTPUT, HARNESS_SUITE, HARNESS_RESULT } = process.env
  if (process.argv[2] === 'plan' && CI_BASE && CI_HEAD && GITHUB_OUTPUT) {
    const { baseline, suite } = plan(CI_BASE, CI_HEAD)
    console.log(`Harness eval for ${baseline}..${CI_HEAD} selects ${suite}.`)
    appendFileSync(GITHUB_OUTPUT, `baseline=${baseline}\nsuite=${suite}\n`)
  } else if (process.argv[2] === 'verify')
    verifyHarness(HARNESS_SUITE ?? '', HARNESS_RESULT ?? '', CI_HEAD ?? '', process.env.HARNESS_CHECKED_HEAD ?? '')
  else throw Error('Choose plan with the base and head commits, or verify with the CI result.')
}
