import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { rendererIdentityFile } from './build-identity.ts'
import { readBuildIdentity } from '../runtime/version.ts'

assert.equal(process.argv.length, 3, 'Usage: node scripts/check-mac-package-identity.mjs <Wolfpack.app>')
const resources = resolve(process.argv[2], 'Contents', 'Resources')
const app = join(resources, 'app')
const dist = join(app, 'dist')
const renderer = readBuildIdentity(join(dist, rendererIdentityFile))
const assets = join(dist, 'assets')
const quote = "[\"'`]"
const definesSource = new RegExp(`\\bsourceFingerprint${quote}?\\s*:\\s*${quote}${renderer.sourceFingerprint}${quote}`)
assert.ok(readdirSync(assets).some(file => file.endsWith('.js') && definesSource.test(readFileSync(join(assets, file), 'utf8'))),
  'The renderer JavaScript does not report the packaged source fingerprint')
const { started, ...runtime } = JSON.parse(execFileSync(join(resources, 'wolfpack-node'), ['--input-type=module', '-e',
  `import { buildInfo } from './runtime/version.ts'; console.log(JSON.stringify(buildInfo()))`], {
  cwd: app,
  env: { ...process.env, WOLFPACK_COMMIT: 'different' },
  encoding: 'utf8',
}))
assert.ok(started > 0)
assert.deepEqual(runtime, renderer)
console.log('Packaged renderer and runtime agree:', JSON.stringify(runtime))
