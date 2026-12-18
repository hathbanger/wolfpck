const pathReference = /`([\w.-]+(?:\/[\w.-]+)+\.[a-z0-9]+)(?::\d+(?:-\d+)?)?`/gi

export function issueBuildScope(body: string, inferred?: string[]) {
  const section = /^#{1,6}[ \t]+Files[ \t]*\r?\n([\s\S]*?)(?=^#{1,6}[ \t]|(?![\s\S]))/im.exec(body)?.[1]
  const lines = section?.split(/\r?\n/).map(line => line.trim()).filter(Boolean) ?? []
  const declared = lines.map(line => /^[-*][ \t]+`((?:[\w.-]+\/)*[\w.-]+\.[a-z0-9]+)(?::\d+(?:-\d+)?)?`(?:[ \t]+\(new\))?$/i.exec(line)?.[1].toLowerCase())
  if (declared.length && declared.every(file => file && !file.split('/').some(part => part === '.' || part === '..')))
    return JSON.stringify({ files: [...new Set(declared)] })
  const paths = inferred ?? [...body.matchAll(pathReference)].map(match => match[1].toLowerCase())
  return paths.length ? JSON.stringify([...new Set(paths)]) : null
}

function readScope(value: string | null | undefined): { files: string[]; declared: boolean } {
  if (!value) return { files: [], declared: false }
  if (!value.startsWith('{') && !value.startsWith('[')) return { files: [value], declared: false }
  try {
    const scope = JSON.parse(value)
    if (Array.isArray(scope)) return { files: scope, declared: false }
    if (Array.isArray(scope?.files) && scope.files.length) return { files: scope.files, declared: true }
  } catch {}
  return { files: [], declared: false }
}

export function issueBuildsConflict(
  lane: string | null | undefined, scope: string | null | undefined,
  activeLane: string | null | undefined, activeScope: string | null | undefined,
) {
  const next = readScope(scope), active = readScope(activeScope)
  return next.files.some(file => active.files.includes(file)) ||
    (lane === 'lead' && activeLane === 'lead' && (!next.declared || !active.declared))
}
