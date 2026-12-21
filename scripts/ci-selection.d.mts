export function selectChecks(
  paths: readonly string[],
  hasServerSuite: boolean,
): 'docs' | 'renderer' | 'ios' | 'server' | 'full'

export function areaTests(scope: string, repo?: string): string[]

export function usesAreaTests(scope: string): boolean

export function verifyChecks(scope: string, selection: string, checks: string): void
