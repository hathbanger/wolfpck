import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { KitError } from './contracts.ts'
import { run } from './coding/local.ts'
import { findNpmCli } from './npm-trust.ts'
import { confinedBytes, safeJson } from './sources.ts'

export type TrustedPackageLock = (oid: string, file?: 'package-lock.json' | 'pnpm-lock.yaml') => Promise<boolean>

const unavailable = (detail: string) => new KitError('setup_required', detail)
const dependencyGroups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const
const entries = (versions: Record<string, string> = {}) => Object.entries(versions).sort(([a], [b]) => a.localeCompare(b))
const subpath = (path: string) => '(subpath ' + JSON.stringify(path) + ')'
const literal = (path: string) => '(literal ' + JSON.stringify(path) + ')'

export async function stageNpmTestDependencies(root: string, signal: AbortSignal, trustedLock: TrustedPackageLock) {
  const target = join(root, 'node_modules')
  if (await fs.lstat(target).catch(() => null))
    throw unavailable('The staged tree contains its own node_modules.')
  const { bytes } = await confinedBytes(root, join(root, 'package-lock.json'), 8 * 1024 * 1024)
  const oid = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
  if (!(await trustedLock(oid, 'package-lock.json')))
    throw unavailable('The npm dependency lock differs from its trusted base. Verify the changed dependencies separately.')
  const lock = JSON.parse(bytes.toString())
  const pinned = lock.packages?.['']
  const manifest = await safeJson(root, join(root, 'package.json'), 1024 * 1024)
  if (
    ![2, 3].includes(lock.lockfileVersion) || !pinned || pinned.workspaces || manifest.workspaces ||
    Object.values(lock.packages).some((item: any) => item?.link || item?.resolved?.startsWith('file:'))
  )
    throw unavailable('The npm test runner needs a registry-only lock for a single package.')
  for (const group of dependencyGroups) {
    if (JSON.stringify(entries(manifest[group])) !== JSON.stringify(entries(pinned[group])))
      throw unavailable('The staged npm manifest does not match the trusted dependency lock.')
  }

  const node = await fs.realpath(process.execPath)
  const cli = await findNpmCli()
  const cache = await fs.realpath(join(userInfo().homedir, '.npm', '_cacache')).catch(() => null)
  if (!cli || !cache)
    throw unavailable('The npm CLI or its local offline cache is unavailable on this Mac.')
  const stage = await fs.mkdtemp(join(dirname(root), 'npm-test-'))
  try {
    // Install from a data-only manifest. Neither the checkout nor npm user
    // configuration is readable by the installer.
    await fs.writeFile(join(stage, 'package.json'), JSON.stringify({
      name: pinned.name, version: pinned.version, private: true,
      ...Object.fromEntries(dependencyGroups.map(group => [group, pinned[group]])),
    }))
    await fs.writeFile(join(stage, 'package-lock.json'), bytes)
    const readable = [dirname(dirname(cli)), cache, stage, '/System', '/usr/lib', '/usr/share']
    const policy = '(version 1)(deny default)(import "system.sb")(allow process-fork sysctl-read file-read-metadata)' +
      '(allow file-read* ' + readable.map(subpath).join(' ') +
      ' ' + [node, '/dev/null', '/dev/urandom'].map(literal).join(' ') + ')' +
      '(allow file-write* ' + subpath(stage) + ' (literal "/dev/null"))' +
      '(allow process-exec ' + literal(node) + ')'
    const result = await run('/usr/bin/sandbox-exec', ['-p', policy, node, cli,
      'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
      '--userconfig=' + join(stage, 'empty-user'), '--globalconfig=' + join(stage, 'empty-global'),
      '--cache=' + dirname(cache), '--logs-max=0', '--no-update-notifier',
    ], stage, signal, false, {
      HOME: stage, TMPDIR: stage, PATH: '/usr/bin:/bin', CI: '1',
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    })
    if (result.code)
      throw unavailable('Locked offline npm install failed. Check this Mac’s npm cache and setup.')
    await fs.rename(join(stage, 'node_modules'), target)
  } finally {
    await fs.rm(stage, { recursive: true, force: true })
  }
}
