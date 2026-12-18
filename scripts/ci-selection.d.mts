export function selectChecks(
  paths: readonly string[],
  hasServerSuite: boolean,
): 'docs' | 'renderer' | 'server' | 'full'

export function verifyChecks(scope: string, selection: string, checks: string): void
