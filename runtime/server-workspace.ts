import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { githubSlug } from './team-evidence.ts'
import { managedHomebase, PackSetupError, resolveWorkspace } from './pack-config.ts'
import { environment, ghBin, type ProviderCommand } from './toolkit/github-repository.ts'

const exec = promisify(execFile)
async function gitRun(bin: string, args: string[], cwd: string) {
  const result = await exec(bin, args, { cwd, env: environment(), timeout: 120_000, maxBuffer: 128 * 1024 })
  return result.stdout
}

export async function provisionServerWorkspace(
  packsDir: string, id: string, raw: Record<string, unknown>, run: ProviderCommand = gitRun,
) {
  const input = typeof raw.repositoryUrl === 'string' ? raw.repositoryUrl.trim() : ''
  const slug = /^https:\/\/github\.com\//i.test(input) && githubSlug(input)
  if (!slug) throw new PackSetupError('Enter an HTTPS GitHub repository URL.')
  if (raw.homebase) throw new PackSetupError('Choose either a local homebase or a GitHub repository URL.')

  const repo = 'https://github.com/' + slug + '.git'
  const target = managedHomebase(packsDir, id)
  const parent = dirname(target)
  await mkdir(parent, { mode: 0o700, recursive: true })
  if (await realpath(parent) !== parent)
    throw new PackSetupError('The server workspace directory points outside the profile.')
  const staging = await mkdtemp(join(parent, '.clone-'))
  try {
    const gh = await ghBin().catch(() => undefined)
    const checkout = join(staging, 'repository')
    await run('/usr/bin/git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'init.templateDir=',
      '-c', 'http.followRedirects=false', '-c', 'credential.helper=',
      ...(gh ? ['-c', 'credential.https://github.com.helper=!' + gh + ' auth git-credential'] : []),
      'clone', '--quiet', '--no-recurse-submodules', '--', repo, checkout,
    ], staging).catch(() => {
      throw new PackSetupError('Couldn’t clone this repository. Check the URL and GitHub access on the server.')
    })
    if (await realpath(checkout) !== checkout || !(await stat(join(checkout, '.git'))).isDirectory())
      throw new PackSetupError('Git did not return a usable server checkout.')
    // The generated Pack ID is the only final path. Failed validation leaves no workspace to adopt.
    await rename(checkout, target)
    try {
      const resolved = resolveWorkspace({ ...raw, homebase: target }, packsDir, { path: target, repository: repo })
      return { ...resolved, discard: () => rm(target, { recursive: true, force: true }) }
    } catch (error) {
      await rm(target, { recursive: true, force: true })
      throw error
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
