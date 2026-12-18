import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  version: { type: 'string' },
  repo: { type: 'string', default: process.env.WOLFPACK_RELEASE_REPO || process.env.GITHUB_REPOSITORY },
} })
if (!values.repo) throw Error('Pass --repo <owner/name> or set WOLFPACK_RELEASE_REPO.')
const version = values.version || JSON.parse(readFileSync('package.json', 'utf8')).version
const dir = resolve('.build/release', version)
const manifestPath = join(dir, 'latest.json')
if (!existsSync(manifestPath)) throw Error(`No release at ${dir}. Run npm run release:mac first.`)
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
if (manifest.version !== version) throw Error(`latest.json is for ${manifest.version}, not ${version}`)

const tag = 'v' + version
const gh = (...argv) => execFileSync('gh', [...argv, '--repo', values.repo], { stdio: 'inherit' })
let exists = true
try { execFileSync('gh', ['release', 'view', tag, '--repo', values.repo], { stdio: 'ignore' }) } catch { exists = false }
if (!exists) gh('release', 'create', tag, '--target', manifest.commit, '--title', 'Wolfpack ' + version, '--notes',
  `Apple silicon, macOS ${manifest.minimumMacOS} or later.\n\nInstall: \`curl -fsSL https://wolfpck.app/install | sh\``)
const assets = [...Object.values(manifest.files).map(f => join(dir, f.name)), join(dir, 'SHA256SUMS'), manifestPath]
gh('release', 'upload', tag, ...assets, '--clobber')
console.log(`Published Wolfpack ${version} (${manifest.commit.slice(0, 8)}) to ${values.repo} ${tag}.`)
