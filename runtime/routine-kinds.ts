import { z } from 'zod'

export const sentryRoutine = 'sentry-pr-triage'
export const githubRoutine = 'github-issue-triage'
export const routineKind = z
  .enum([sentryRoutine, githubRoutine])
  .default(sentryRoutine)
export const routineTitles = {
  [sentryRoutine]: 'Sentry & open PRs',
  [githubRoutine]: 'GitHub issue triage',
}
export const codeGardenInstruction =
  'Code garden round. In the homebase run `npm run garden`. Pick the strongest proven finding: one weed, one tilling fix or the top seed. Make the change on a branch, run the typecheck and tests, and open a pull request with the proof line, the check output, the net line count and, for a removal, the revert command. Reply with the pull request link and a short herbarium note: what you pulled, planted or composted, and why.'
