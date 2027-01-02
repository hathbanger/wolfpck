export const autoMergeLimits = {
  maxSourceFiles: 3,
  maxSourceLines: 80,
} as const

export type AutoMergeFile = {
  path: string
  added: number
  deleted: number
  removed?: boolean
}

export type AutoMergeCandidate = {
  draft: boolean
  slipId?: string
  ciPassed: boolean
  reproPassed: boolean
  /** The engineer's final report text, checked for unresolved unknowns. */
  report: string
  files: ReadonlyArray<AutoMergeFile>
}

export type AutoMergeVerdict = {
  allowed: boolean
  reasons: string[]
}

const isTestFile = (path: string) => path.startsWith('tests/')

const isAllowedPath = (path: string) =>
  isTestFile(path) ||
  /^\.changeset\/[^/]+\.md$/u.test(path) ||
  /^runtime\/workshop\/[^/]+\.ts$/u.test(path) ||
  path === 'ui/WorkshopHome.tsx'

const hardDenyPatterns: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\.github\//u, 'touches GitHub workflows or config'],
  [
    /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/u,
    'touches dependencies or lockfile',
  ],
  [/(?:^|\/)migrations?(?:\/|\.ts$)/iu, 'touches database migrations'],
  [/(?:^|\/)deploy/iu, 'touches deployment configuration'],
  [/^runtime\/workshop\/auto-merge-policy\.ts$/u, 'cannot modify the auto-merge gate itself'],
  [/^runtime\/workshop\/permissions?-/u, 'touches Workshop permissions'],
  [/^runtime\/workshop\/owner-handoffs\.ts$/u, 'touches owner handoffs'],
  [/^runtime\/toolkit\/owner-execution\.ts$/u, 'touches owner execution boundaries'],
  [/^runtime\/credential-redaction\.ts$/u, 'touches credential redaction'],
  [
    /(?:^|[/_.-])(?:auth|policy|security|grant|approval|secret|handoff)s?(?:[/_.-]|$)/iu,
    'touches a security or policy boundary',
  ],
]

const ambiguityPatterns: ReadonlyArray<readonly [RegExp, string]> = [
  [/\brecords?\s+don['’]?t\s+establish\b/iu, 'report leaves root cause unestablished'],
  [
    /\b(?:couldn['’]?t|unable\s+to)\s+(?:reproduce|confirm|establish|determine|verify)\b/iu,
    'report states something could not be verified',
  ],
  [/\bunclear\s+(?:why|cause|whether)\b/iu, 'report notes an unclear cause'],
  [/\bnot\s+(?:yet\s+)?reproduced\b/iu, 'failure was not reproduced'],
  [/\bstill\s+unmerged\b/iu, 'report notes the referenced fix is still unmerged'],
]

function normalizePath(raw: string): string | null {
  const path = raw.replace(/^\.\//u, '').trim()
  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) return null
  return path
}

/**
 * Pure, fail-closed allowlist gate for deciding whether a Gauge PR is safe to
 * auto-merge and deploy. Returns every blocking reason so callers can show an
 * auditable explanation when a PR stays human-gated.
 */
export function canAutoMerge(
  candidate: AutoMergeCandidate,
  extraSensitive?: (paths: string[]) => string[],
): AutoMergeVerdict {
  const reasons: string[] = []
  const add = (reason: string) => {
    if (!reasons.includes(reason)) reasons.push(reason)
  }

  if (candidate.draft) add('PR is still a draft')
  if (!candidate.slipId?.trim()) add('PR is not linked to a single slip or incident ID')
  if (!candidate.ciPassed) add('required CI checks have not passed')
  if (!candidate.reproPassed) add('disposable-Pack reproduction has not passed')
  if (!candidate.files.length) add('PR diff is empty')

  let sourceFiles = 0
  let sourceLines = 0

  const normalizedPaths: string[] = []
  for (const file of candidate.files) {
    const path = normalizePath(file.path)
    if (!path) {
      add(`unsafe file path: ${file.path}`)
      continue
    }
    normalizedPaths.push(path)
    if (![file.added, file.deleted].every((count) => Number.isSafeInteger(count) && count >= 0)) {
      add(`${path} has invalid line counts`)
      continue
    }

    let denied = false
    for (const [pattern, why] of hardDenyPatterns) {
      if (pattern.test(path)) {
        add(`${path} ${why}`)
        denied = true
        break
      }
    }
    if (denied) continue

    if (!isAllowedPath(path)) {
      add(`${path} is outside the auto-merge allowlist`)
      continue
    }

    if (isTestFile(path)) {
      if (file.removed || (file.added === 0 && file.deleted > 0)) add(`${path} deletes tests`)
      continue
    }

    sourceFiles++
    sourceLines += file.added + file.deleted
  }

  if (extraSensitive && normalizedPaths.length) {
    for (const path of extraSensitive(normalizedPaths)) {
      add(`${path} touches a sensitive file`)
    }
  }

  if (sourceFiles > autoMergeLimits.maxSourceFiles)
    add(`changes ${sourceFiles} source files (max ${autoMergeLimits.maxSourceFiles})`)
  if (sourceLines > autoMergeLimits.maxSourceLines)
    add(`changes ${sourceLines} non-test lines (max ${autoMergeLimits.maxSourceLines})`)

  for (const [pattern, why] of ambiguityPatterns) {
    if (pattern.test(candidate.report)) add(why)
  }

  return { allowed: reasons.length === 0, reasons }
}
