import { parse } from 'yaml'

const exact = /^\d+\.\d+\.\d+(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?$/i

// Read only the project's importer. Other workspace packages can depend on a
// different version of the same library.
export function pnpmVersion(text: string, library: string): string | null {
  const importers = /^importers:\s*\n((?:[ \t]+[^\n]*\n|\r?\n)*)/m.exec(text)
  if (!importers) return null
  const local = parse(importers[1], { maxAliasCount: 0 })?.['.']
  for (const group of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
  ]) {
    const entry = local?.[group]?.[library]
    const locked = typeof entry === 'string' ? entry : entry?.version
    if (typeof locked === 'string') {
      const version = locked.split('(')[0]
      if (exact.test(version)) return version
    }
  }
  return null
}

// Both classic and modern Yarn lock entries have a selector heading followed
// by a version field. Match the Pack root's declared selector exactly.
export function yarnVersion(
  text: string,
  library: string,
  selector: string,
): string | null {
  let selected = false
  for (const line of text.split(/\r?\n/)) {
    if (/^[^\s#].*:\s*$/.test(line)) {
      selected = line
        .trim()
        .slice(0, -1)
        .replaceAll('"', '')
        .split(/,\s*/)
        .some(
          (key) =>
            key === library + '@' + selector ||
            key === library + '@npm:' + selector,
        )
    } else if (selected) {
      const field = /^  version(?::\s*|\s+)"?([^"\s]+)"?\s*$/.exec(line)
      if (field && exact.test(field[1])) return field[1]
    }
  }
  return null
}
