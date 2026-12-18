import fs from 'node:fs'
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function within(root: string, path: string) {
  const fromRoot = relative(root, path)
  return !fromRoot || (fromRoot !== '..' && !fromRoot.startsWith('..' + sep) && !isAbsolute(fromRoot))
}

// The service supplies PATH, not the Pack. Still reject checkout locations
// and paths that another local user could replace, including symlink targets.
export function hostExecutable(candidates: string[], workspaces: string[] = []) {
  const blocked = workspaces.filter((root) => isAbsolute(root) && resolve(root) !== '/').flatMap((root) => {
    try { return [resolve(root), fs.realpathSync(root)] } catch { return [resolve(root)] }
  })
  const uid = process.getuid?.()
  function trusted(path: string, directory: boolean, hops: number, homebrewPrefix?: string): string | undefined {
    if (hops > 40 || blocked.some((root) => within(root, path))) return
    const parent = dirname(path)
    if (parent !== path) {
      const target = trusted(parent, true, hops + 1, homebrewPrefix)
      if (!target) return
      if (target !== parent) return trusted(join(target, relative(parent, path)), directory, hops + 1, homebrewPrefix)
    }
    const info = fs.lstatSync(path)
    if (info.isSymbolicLink()) {
      const target = fs.readlinkSync(path)
      // Only leading parent steps can be collapsed without skipping a directory.
      if (target.replace(/^(?:\.\.\/)+/, '').split(sep).includes('..')) return
      return trusted(resolve(parent, target), directory, hops + 1, homebrewPrefix)
    }
    // macOS's built-in admin group can own system installation directories.
    if ((info.uid !== 0 && info.uid !== uid) || (info.mode & 0o002) ||
        ((info.mode & 0o020) && !(process.platform === 'darwin' && info.gid === 80))) return
    if (!directory) return info.isFile() ? path : undefined
    if (!info.isDirectory() || (path !== homebrewPrefix &&
        fs.lstatSync(join(path, '.git'), { throwIfNoEntry: false }))) return
    return path
  }
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) continue
    try {
      const path = resolve(candidate)
      // Standard Apple Silicon Homebrew keeps its own Git metadata at the
      // installation prefix. Only commands from its host bin directory qualify.
      const homebrewPrefix = process.platform === 'darwin' && dirname(path) === '/opt/homebrew/bin'
        ? '/opt/homebrew' : undefined
      const target = trusted(path, false, 0, homebrewPrefix)
      if (target && target === fs.realpathSync(path)) {
        fs.accessSync(target, fs.constants.X_OK)
        // Preserve the launch name for wrappers that dispatch on argv[0].
        return path
      }
    } catch { /* Missing or inaccessible candidates are not usable. */ }
  }
}

export function hostPathExecutable(names: string[], workspaces: string[] = [], fallback: string[] = []) {
  const bins = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  return hostExecutable([...bins.flatMap((bin) => names.map((name) => join(bin, name))), ...fallback], workspaces)
}

// The macOS /usr/bin/git shim asks xcrun to select a developer tool. The
// isolated PR runner can use the installed binary without touching xcrun's cache.
export function appleDeveloperGit() {
  if (process.platform !== 'darwin') return
  return hostExecutable([
    '/Library/Developer/CommandLineTools/usr/bin/git',
    '/Applications/Xcode.app/Contents/Developer/usr/bin/git',
  ])
}
