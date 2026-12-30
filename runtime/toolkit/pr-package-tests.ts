import { packageFetchPolicy, packageTestPolicy, run as runSandbox } from '../sandbox.ts'
import { hostFetchBlocker, installLockedPackages, MissingLockedPackage, missingPackageCode } from './pr-package-store.ts'
// Package tests use the same staged tree as the single-file runner. Only the package manager's
// installation steps can read a package cache. Repository build scripts and tests run separately.
import { run as runIsolatedProcess } from './coding/local.ts'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { parse } from 'yaml'
import { failure, KitError, scrub } from './contracts.ts'
import { withNpmDiskReserve, type TrustedPackageLock } from './pr-npm-tests.ts'
import { confinedBytes, safeJson } from './sources.ts'
import { packageOf } from './pr-test-command.ts'
import { changedLock, LeftToCi, suiteFailure } from './pr-test-output.ts'
import type { BuildOutput } from '../issue-builder-view.ts'

const unavailable = (detail: string) => new KitError('setup_required', detail)
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const suiteFile = /\.(?:[cm]?[jt]s|[jt]sx)$/
const importerPath = /^(?:[a-zA-Z0-9_@-][\w.@-]*\/)*[a-zA-Z0-9_@-][\w.@-]*$/

// pnpm resolves file: from the importer. Stage only files from the disposable
// checkout so install remains independent of the owner's working directory.
export async function stageLocalPackage(root: string, installer: string, importer: string, name: string, specifier: string, importers: string[]) {
  const source = resolve(root, importer, specifier.slice(5))
  const location = relative(root, source)
  const problem = (why: string) => unavailable(`Cannot stage ${name} (${specifier}) from ${importer}: ${why}.`)
  if (!source.startsWith(root + '/') || (await fs.realpath(source).catch(() => '')) !== source)
    throw problem('the dependency must exist inside the staged revision without following links')
  const destination = join(installer, location)
  const stat = await fs.lstat(source)
  if (stat.isFile() && source.endsWith('.tgz')) {
    await fs.mkdir(dirname(destination), { recursive: true })
    await fs.writeFile(destination, (await confinedBytes(root, source, 16 * 1024 * 1024)).bytes)
    return
  }
  if (!stat.isDirectory() || !importerPath.test(location) ||
      location.split('/').some(part => part === 'node_modules') ||
      importers.some(id => id === location || id.startsWith(location + '/')))
    throw problem('expected a vendored package directory or a .tgz archive')
  await safeJson(root, join(source, 'package.json'), 1024 * 1024)
  let remainingBytes = 64 * 1024 * 1024
  let remainingEntries = 8192
  async function copyDirectory(from: string, to: string) {
    await fs.mkdir(to, { recursive: true })
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      if (--remainingEntries < 0) throw problem('the directory exceeds the package staging limit')
      const file = join(from, entry.name), dest = join(to, entry.name)
      if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
        await copyDirectory(file, dest)
      } else if (entry.isFile()) {
        const { bytes } = await confinedBytes(root, file, Math.min(16 * 1024 * 1024, remainingBytes))
        remainingBytes -= bytes.length
        await fs.writeFile(dest, bytes)
        await fs.chmod(dest, (await fs.stat(file)).mode & 0o777)
      } else throw problem('the directory contains a link, installed modules or a non-package entry')
    }
  }
  await copyDirectory(source, destination)
}

async function packageSuite(root: string, path: string) {
  for (
    let dir = dirname(join(root, path));
    dir === root || dir.startsWith(root + '/');
    dir = dirname(dir)
  ) {
    const file = join(dir, 'package.json')
    if (!(await fs.lstat(file).catch(() => null))) continue
    const manifest = await safeJson(root, file, 1024 * 1024)
    const framework = /^(?:pnpm\s+exec\s+)?(jest|vitest)(?:\s|$)/.exec(
      manifest.scripts?.test ?? '',
    )?.[1]
    if (!framework || !packageName.test(manifest.name)) return
    return { dir, framework, name: String(manifest.name) }
  }
}

// Which selected files belong to a Jest or Vitest package, without running them.
export async function packageSuitePaths(root: string, paths: string[]) {
  const selected: string[] = []
  for (const path of paths)
    if (suiteFile.test(path) && (await packageSuite(root, path)))
      selected.push(path)
  return selected
}

// If this lets a repair succeed where it used to stop, raise tests in runtime/apps/repair-restarts.ts so held repairs try again.
// Install the trusted lock into a staged tree. Neither the checkout's scripts nor its package configuration run.
async function stageWorkspace(
  root: string,
  stage: string,
  signal: AbortSignal,
  trustedLock: TrustedPackageLock,
  output?: BuildOutput,
) {
  const phase = { preparing: true }
  const manifest = await safeJson(root, join(root, 'package.json'), 1024 * 1024)
  const version = /^pnpm@(9\.\d+\.\d+)(?:\+sha(?:224|512)\.[0-9a-f]+)?$/.exec(
    manifest.packageManager ?? '',
  )?.[1]
  if (!version)
    throw unavailable(
      'This package suite needs a supported pinned pnpm 9 installation.',
    )
  const { bytes } = await confinedBytes(
    root,
    join(root, 'pnpm-lock.yaml'),
    8 * 1024 * 1024,
  )
  const oid = createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')
  if (!(await trustedLock(oid)))
    throw new LeftToCi(changedLock)
  const lock = parse(bytes.toString())
  if (lock.lockfileVersion !== '9.0' || !lock.importers)
    throw unavailable('This pnpm lockfile cannot prepare the package suite.')
  const node = await fs.realpath(process.execPath)
  // The service HOME is the Wolfpack profile. The user's Corepack cache and pnpm store belong to the OS account.
  const manager = await fs
    .realpath(
      join(userInfo().homedir, '.cache/node/corepack/v1/pnpm', version),
    )
    .catch(() => null)
  const store = await fs
    .realpath(join(userInfo().homedir, 'Library/pnpm/store/v3'))
    .catch(() => null)
  if (!manager)
    throw unavailable('The pinned pnpm version is missing on this Mac.')
  // Only the host's download step writes here. Builds and tests cannot read or write it.
  const cache = join(userInfo().homedir, 'Library/Caches/wolfpack/pnpm-store/v3')
  await fs.mkdir(cache, { recursive: true, mode: 0o700 })
  const fetchedStore = await fs.realpath(cache)
  const installer = join(stage, 'install'),
    home = join(stage, 'home'),
    bin = join(home, 'bin')
  await fs.mkdir(installer)
  await fs.mkdir(bin, { recursive: true })
  await fs.symlink(node, join(bin, 'node'))
  const managerCli = join(manager, 'bin/pnpm.cjs')
  await fs.symlink(managerCli, join(bin, 'pnpm'))
  const importers = Object.keys(lock.importers)
  const workspaceNames = new Set<string>()
  // Generate data-only manifests; installation never loads checkout configuration, hooks or scripts.
  for (const id of importers) {
    if (id !== '.' && !importerPath.test(id))
      throw unavailable('Invalid pnpm workspace directory.')
    const original = await safeJson(
      root,
      join(root, id, 'package.json'),
      1024 * 1024,
    )
    if (id !== '.' && packageName.test(original.name)) workspaceNames.add(original.name)
    const pkg: Record<string, unknown> = {
      name: original.name,
      version: original.version,
      private: true,
      peerDependencies: original.peerDependencies,
      peerDependenciesMeta: original.peerDependenciesMeta,
      dependenciesMeta: original.dependenciesMeta,
    }
    if (id === '.')
      Object.assign(pkg, {
        packageManager: 'pnpm@' + version,
        pnpm: { overrides: original.pnpm?.overrides ?? {} },
      })
    for (const group of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
    ]) {
      const entries = Object.entries(lock.importers[id][group] ?? {}) as [
        string,
        { specifier: string },
      ][]
      // Use the actual requested versions so frozen installation catches manifest drift.
      pkg[group] = original[group] ?? {}
      for (const [name, value] of entries) {
        if (!value.specifier.startsWith('file:')) continue
        await stageLocalPackage(root, installer, id, name, value.specifier, importers)
      }
    }
    await fs.mkdir(join(installer, id), { recursive: true })
    await fs.writeFile(
      join(installer, id, 'package.json'),
      JSON.stringify(pkg),
    )
  }
  await fs.writeFile(join(installer, 'pnpm-lock.yaml'), bytes)
  await fs.writeFile(
    join(installer, 'pnpm-workspace.yaml'),
    'packages: ' + JSON.stringify(importers.filter((id) => id !== '.')),
  )
  const execute = async (args: string[], dir: string, packages?: string, download = false, raw = false) => {
    const install = !!packages
    const readable = [
      manager,
      home,
      install ? installer : root,
      '/System',
      '/usr/lib',
      '/usr/share',
      '/bin',
      '/usr/bin',
      ...(packages ? [packages] : []),
    ]
    const writable = [home, install ? installer : root, ...(download ? [fetchedStore] : [])]
    const policy = download
      ? packageFetchPolicy(node, readable, writable)
      : packageTestPolicy(node, root, readable, writable, install)
    try {
      const result = await runSandbox(policy, {
        argv: [node, managerCli, ...args],
        launch: (command, argv) => runIsolatedProcess(command, argv,
          dir,
          signal,
          false,
          {
            PATH: bin + ':/usr/bin:/bin',
            HOME: home,
            TMPDIR: home,
            CI: '1',
            COREPACK_ENABLE_NETWORK: '0',
            npm_config_manage_package_manager_versions: 'false',
            ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          },
          install ? undefined : output,
        ),
      })
      if (raw) return result
      if (result.code) {
        if (install && result.code === 71 && result.stderr.includes('sandbox_apply: Operation not permitted'))
          throw unavailable('macOS could not start the test sandbox. The offline dependency install did not run.')
        if (install) {
          const code = result.stdout.match(/ERR_PNPM_[A-Z0-9_]+/)?.[0]
          if (download)
            throw unavailable(
              'The host could not download the locked packages (' + (code ?? 'network or setup unavailable') +
                '). Private packages need registry access that the host does not have.',
            )
          if (code && missingPackageCode.test(code)) throw new MissingLockedPackage(code)
          throw unavailable('Frozen offline pnpm install failed (' + (code ?? 'cache or setup unavailable') + ').')
        }
        throw new KitError(
          'failed',
          phase.preparing
            ? 'Workspace dependencies failed to build in the isolated checkout.'
            : 'The selected package test failed in the isolated checkout. ' + scrub((result.stderr || result.stdout).replace(/\x1b\[[0-9;]*m/g, '').trim().replaceAll(root, '.').slice(-1200)),
        )
      }
    } catch (err) {
      signal.throwIfAborted()
      if (err instanceof KitError) throw err
      throw unavailable(
        download
          ? 'Downloading the locked packages did not finish in time. Finished downloads are kept; retry.'
          : 'The isolated package process could not finish. Check the runtime and the package build duration.',
      )
    }
  }
  const run = async (args: string[], dir: string, packages?: string, download = false) => {
    await execute(args, dir, packages, download)
  }
  const script = async (name: string, dir: string) => (await execute(['run', name], dir, undefined, false, true))!
  const npmrc = (await fs.lstat(join(root, '.npmrc')).catch(() => null))
    ? (await confinedBytes(root, join(root, '.npmrc'), 64 * 1024)).bytes.toString()
    : ''
  await installLockedPackages({
    ownerStore: store,
    fetchedStore,
    blocker: hostFetchBlocker(lock, npmrc),
    reset: async () => {
      for (const id of importers)
        await fs.rm(join(installer, id, 'node_modules'), { recursive: true, force: true })
    },
    install: (packages) =>
      run(
        [
          '--offline',
          '--frozen-lockfile',
          '--ignore-scripts',
          '--ignore-pnpmfile',
          '--store-dir',
          dirname(packages),
          '--config.package-import-method=copy',
          'install',
        ],
        installer,
        packages,
      ),
    fetch: () => {
      output?.('status', 'Downloading the locked packages without install scripts')
      return run(
        [
          '--config.store-dir=' + dirname(fetchedStore),
          '--config.ignore-scripts=true',
          '--config.ignore-pnpmfile=true',
          '--config.registry=https://registry.npmjs.org/',
          'fetch',
        ],
        installer,
        fetchedStore,
        true,
      )
    },
  })
  for (const id of importers) {
    const modules = join(installer, id, 'node_modules')
    if (!(await fs.lstat(modules).catch(() => null))) continue
    const dest = join(root, id, 'node_modules')
    if (await fs.lstat(dest).catch(() => null))
      throw unavailable('The staged tree contains its own node_modules.')
    await fs.rename(modules, dest)
  }
  // pnpm's executable shims can refer to the original absolute installation path.
  // Restore those paths as links to the same disposable package tree.
  for (const id of importers) {
    const dest = join(root, id, 'node_modules')
    if (await fs.lstat(dest).catch(() => null))
      await fs.symlink(dest, join(installer, id, 'node_modules'))
  }
  const build = (packages: string[]) =>
    run(
      [
        ...packages.flatMap((name) => ['--filter', name + '^...']),
        '-r',
        '--workspace-concurrency=3',
        'run',
        'build',
      ],
      root,
    )
  const removeModules = async () => {
    for (const id of importers) await fs.rm(join(root, id, 'node_modules'), { recursive: true, force: true })
  }
  return { run, script, home, phase, build, removeModules, workspaceNames }
}

// A plain Node test in a pnpm repository needs the same locked packages, plus its own package's built dependencies.
// buildMissing also builds the package itself, or another workspace package, when a test needs its build output.
export async function stagePnpmTestDependencies(
  root: string,
  path: string,
  signal: AbortSignal,
  trustedLock: TrustedPackageLock,
  output?: BuildOutput,
) {
  const stage = await fs.mkdtemp(join(dirname(root), 'suite-'))
  const clear = () => fs.rm(stage, { recursive: true, force: true })
  try {
    return await withNpmDiskReserve(stage, signal, async (installing) => {
      const { build, run, removeModules, workspaceNames } = await stageWorkspace(root, stage, installing, trustedLock, output)
      const home = await packageOf(root, path)
      if (home && home.dir !== root && packageName.test(home.name ?? '')) await build([home.name!])
      const built = new Set<string>()
      return {
        buildMissing: async (missing: string, tested: string) => {
          const home = await packageOf(root, tested)
          const own = home?.dir !== root ? home?.name : undefined
          const wanted = /^\.{1,2}\//.test(missing) || (missing.startsWith(root + '/') && !missing.includes('/node_modules/'))
            ? own
            : /^(?:@[\w.-]+\/)?[\w.-]+/.exec(missing.split('/node_modules/').at(-1)!)?.[0]
          if (!wanted || !workspaceNames.has(wanted) || built.has(wanted)) return false
          built.add(wanted)
          output?.('status', 'Building ' + wanted)
          await run(['--filter', wanted + (wanted === own ? '' : '...'), '-r', '--workspace-concurrency=3', 'run', 'build'], root)
          return true
        },
        close: async () => {
          await removeModules()
          await clear()
        },
      }
    })
  } catch (error) {
    await clear()
    throw error
  }
}

/** Installs the locked packages once, then builds what a package depends on and runs its own scripts. */
export async function stagePackageScripts(
  root: string,
  signal: AbortSignal,
  trustedLock: TrustedPackageLock,
  output?: BuildOutput,
) {
  const stage = await fs.mkdtemp(join(dirname(root), 'suite-'))
  const { build, script } = await withNpmDiskReserve(stage, signal, (installing) =>
    stageWorkspace(root, stage, installing, trustedLock, output),
  )
  return {
    build: (homes: { dir: string; name?: string }[]) => {
      const names = homes.flatMap(({ dir, name }) => (dir !== root && name && packageName.test(name) ? [name] : []))
      return names.length ? build(names) : Promise.resolve()
    },
    script: (home: { dir: string }, name: string) => script(name, home.dir),
  }
}

export async function runPackageSuites(
  root: string,
  paths: string[],
  signal: AbortSignal,
  trustedLock: TrustedPackageLock,
  record?: (path: string, outcome: string) => void,
  output?: BuildOutput,
  passed?: Set<string>,
) {
  const cases = []
  for (const path of paths) {
    if (!suiteFile.test(path)) continue
    const suite = await packageSuite(root, path)
    if (suite) cases.push({ path, ...suite })
  }
  if (!cases.length) return []
  const stage = await fs.mkdtemp(join(dirname(root), 'suite-'))
  const cleanup = () => fs.rm(stage, { recursive: true, force: true })
  let preparing = true
  try {
    const { run, home, phase, build } = await stageWorkspace(root, stage, signal, trustedLock, output)
    await build([...new Set(cases.map((c) => c.name))])
    preparing = phase.preparing = false
    preparing = false
    for (const c of cases) {
      try {
        const file = relative(c.dir, join(root, c.path))
        const report = join(home, 'test-result.json')
        await fs.rm(report, { force: true })
        await run(
          [
            'exec',
            c.framework,
            ...(c.framework === 'jest'
              ? [
                  '--runInBand',
                  '--runTestsByPath',
                  file,
                  '--json',
                  '--outputFile',
                  report,
                ]
              : [
                  'run',
                  file,
                  '--pool=threads',
                  '--maxWorkers=1',
                  '--reporter=json',
                  '--outputFile',
                  report,
                ]),
          ],
          c.dir,
        )
        const result = await safeJson(home, report, 4 * 1024 * 1024)
        const selected = result.testResults?.find(
          (r: { name: string }) => r.name === join(root, c.path),
        )
        if (
          !selected?.assertionResults?.some(
            (r: { status: string }) => r.status === 'passed',
          ) ||
          result.success !== true
        )
          throw failure(
            'test-failed',
            'The package runner did not confirm a passing test in the selected file.',
          )
        for (const r of selected.assertionResults)
          if (r.status === 'passed') passed?.add(r.title).add(r.fullName)
        record?.(c.path, 'passed')
      } catch (err) {
        signal.throwIfAborted()
        const report = await safeJson(
          home,
          join(home, 'test-result.json'),
          4 * 1024 * 1024,
        ).catch(() => null)
        const missing = report?.testResults?.some((r: { message?: string }) =>
          /Cannot find (?:package|module)|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(
            r.message ?? '',
          ),
        )
        record?.(c.path, missing ? 'missing-dependency' : 'failed')
        if (missing)
          throw unavailable(
            'A dependency imported by the selected test is missing in the isolated checkout.',
          )
        const said = suiteFailure(report, c.path, root)
        if (said) throw said
        throw err
      }
    }
    return cases.map((c) => c.path)
  } catch (err) {
    if (preparing && !signal.aborted && !(err instanceof LeftToCi))
      for (const c of cases)
        record?.(
          c.path,
          err instanceof KitError && err.outcome === 'setup_required'
            ? 'missing-dependency'
            : 'failed',
        )
    throw err
  } finally {
    await cleanup()
  }
}
