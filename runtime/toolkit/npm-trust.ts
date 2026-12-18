import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { userInfo, tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { safeJson } from './sources.ts'
import { projectDirectory } from './github-repository.ts'
import { KitError, scrub, type Row, type Principal } from './contracts.ts'
import type { Pack } from '../store.ts'

const exec = promisify(execFile)
export async function findNpmCli(home = userInfo().homedir) {
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin']
  const nvm = join(home, '.nvm/versions/node')
  for (const v of (await fs.readdir(nvm).catch(() => [] as string[]))
    .filter((v) => /^v[0-9.]+$/.test(v))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true })))
    dirs.push(join(nvm, v, 'bin'))
  for (const dir of dirs) {
    const path = await fs.realpath(join(dir, 'npm')).catch(() => null)
    if (path?.endsWith('/npm/bin/npm-cli.js')) return path
  }
}

export async function npmTrust(
  p: Pack,
  c: Principal,
  a: Row,
  signal: AbortSignal,
  resources: Set<string>,
) {
  const manifest = async () => {
    const dir = await projectDirectory(p, c, a, resources)
    const file = join(dir, 'package.json')
    const pkg = await safeJson(dir, file, 512 * 1024).catch(() => null)
    if (
      !pkg ||
      typeof pkg.name !== 'string' ||
      !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(pkg.name) ||
      pkg.name.length > 214
    )
      throw new KitError(
        'setup_required',
        'Choose the package directory containing its named package.json.',
      )
    return pkg.name as string
  }
  const name = await manifest()
  const home = userInfo().homedir
  const npm = await findNpmCli()
  if (!npm)
    throw new KitError(
      'setup_required',
      'Install npm with support for npm trust list.',
    )
  const registry = 'https://registry.npmjs.org/'
  const scratch = await fs.mkdtemp(join(tmpdir(), 'wolfpack-registry-'))
  try {
    const { stdout } = await exec(
      process.execPath,
      [npm, 'trust', 'list', name, '--json', '--registry=' + registry],
      {
        cwd: scratch,
        env: {
          HOME: home,
          PATH: '/usr/bin:/bin',
          CI: '1',
          NPM_CONFIG_UPDATE_NOTIFIER: 'false',
          NPM_CONFIG_CACHE: scratch,
          NPM_CONFIG_LOGS_MAX: '0',
          NPM_CONFIG_FETCH_RETRIES: '0',
          NPM_CONFIG_IGNORE_SCRIPTS: 'true',
        },
        signal,
        timeout: 17000,
        maxBuffer: 131072,
      },
    )
    if ((await manifest()) !== name)
      throw new KitError(
        'stale',
        'The package manifest changed during the read.',
      )
    return {
      package: name,
      registry,
      settings:
        scrub(stdout.trim()).slice(0, 8000) ||
        'No trusted publishers returned.',
      checkedAt: Date.now(),
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof KitError) throw e
    const diagnostic = e as { stderr?: string; stdout?: string }
    const msg = [diagnostic.stderr, diagnostic.stdout].join(' ')
    if (/E401|ENEEDAUTH|EOTP/i.test(msg))
      throw new KitError(
        'setup_required',
        'npm requires an authenticated account with access to trusted publishers for ' +
          name +
          '. Sign in on this Mac with npm login --registry=https://registry.npmjs.org/ using an account with package access, then retry the read.',
      )
    if (/E40[34]|403|404/i.test(msg))
      throw new KitError(
        'setup_required',
        'npm could not read trusted publishers for ' +
          name +
          '. Check the signed-in npm account and package access.',
      )
    throw new KitError(
      'failed',
      'Could not read npm trusted publishers. Check CLI support for npm trust list and registry connectivity.',
    )
  } finally {
    await fs.rm(scratch, { recursive: true, force: true })
  }
}
