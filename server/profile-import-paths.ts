import { lstatSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

export function statEntry(path: string) {
  try { return lstatSync(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function projectedPath(path: string): string {
  if (statEntry(path)) return realpathSync(path)
  return join(projectedPath(dirname(path)), basename(path))
}

function contains(parent: string, child: string) {
  if (parent === child) return true
  const identity = statEntry(parent)
  for (let current = child; ; current = dirname(current)) {
    if (identity && statEntry(current)) {
      const candidate = statSync(current)
      if (candidate.dev === identity.dev && candidate.ino === identity.ino) return true
    }
    if (current === dirname(current)) return false
  }
}

export function importPaths(profile: string, root: string, temporary: string) {
  const source = realpathSync(resolve(profile))
  if (!statSync(source).isDirectory()) throw Error('Expected a Wolfpack desktop profile directory')
  const destination = projectedPath(resolve(root))
  const temp = realpathSync(temporary)
  if (contains(source, destination) || contains(destination, source) || contains(source, temp)) {
    throw Error('The profile, server root and helper session must not overlap the source profile')
  }
  return { source, destination, temp }
}
