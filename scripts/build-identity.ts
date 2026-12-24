import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { checkoutBuild, readBuildIdentity, type SourceIdentity } from '../runtime/version.ts'

export const packagedSourcePaths = [
  'desktop', 'runtime', 'server', 'profile-fence',
  'docs/Wolfpack_Agent_Prompts.md', 'docs/Council_Seat_Interview.md',
  'ui/variants', 'package.json', 'package-lock.json',
]

// Include actual source files, even when untracked. Exclude generated outputs
// and installed dependencies; this is a source identity, not a binary digest.
export const sourceInputPaths = [
  ...packagedSourcePaths.filter(path => path !== 'ui/variants'),
  'ui', 'public', 'console', 'chrome', 'scripts', 'native', 'macos',
  'brand/wolfpack-product.svg',
  'index.html', 'notification-face.html', 'browser.html', 'console.html', 'council-watch.html',
  'vite.config.ts', 'vite.council-watch.config.ts', 'tsconfig.json',
]
export const rendererIdentityFile = 'renderer-build.json'

export function sourceBuildIdentity(root: string): SourceIdentity {
  const hash = createHash('sha256')
  function add(path: string) {
    const file = join(root, path)
    const stat = lstatSync(file)
    if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) {
        if (name !== '.DS_Store') add(`${path}/${name}`)
      }
    } else if (stat.isFile()) {
      hash.update(JSON.stringify([path, createHash('sha256').update(readFileSync(file)).digest('hex')]) + '\n')
    } else {
      throw Error(`Cannot fingerprint Wolfpack source input ${path}: expected a regular file or directory.`)
    }
  }
  for (const path of [...sourceInputPaths].sort()) add(path)
  return { ...checkoutBuild(root), sourceFingerprint: hash.digest('hex') }
}

export function requireMatchingRenderer(root: string, dist = join(root, 'dist')): SourceIdentity {
  let renderer: SourceIdentity
  try {
    renderer = readBuildIdentity(join(dist, rendererIdentityFile))
  } catch (cause) {
    throw Error('Cannot read the renderer build identity. Run npm run build before packaging.', { cause })
  }
  const source = sourceBuildIdentity(root)
  if (renderer.sourceFingerprint !== source.sourceFingerprint || renderer.version !== source.version ||
      renderer.commit !== source.commit || renderer.dirty !== source.dirty) {
    throw Error('The renderer was built from different source inputs. Run npm run build before packaging.')
  }
  return renderer
}
