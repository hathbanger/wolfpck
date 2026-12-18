import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, dirname } from 'node:path'
import test from 'node:test'

const repo = join(import.meta.dirname, '..')
const sources = (dir: string): string[] =>
  readdirSync(join(repo, dir), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.(ts|tsx|cjs|mjs|js)$/.test(e.name) && !e.parentPath.includes('node_modules'))
    .map((e) => relative(repo, join(e.parentPath, e.name)))

function imports(file: string) {
  const text = readFileSync(join(repo, file), 'utf8')
  return [...text.matchAll(/(?:from\s+|import\(\s*|require\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) =>
    relative(repo, resolve(dirname(join(repo, file)), m[1])),
  )
}

function violations(dir: string, refused: (target: string) => boolean) {
  return sources(dir).flatMap((file) => imports(file).filter(refused).map((target) => `${file} -> ${target}`))
}

const under = (...dirs: string[]) => (target: string) => dirs.some((d) => target === d || target.startsWith(d + '/'))

// What the desktop shell may load from the runtime: shared constants and its own native helpers, never the runtime itself.
const desktopMayUse = new Set([
  'runtime/chief-intake-wire.ts',
  'runtime/command-surface.ts',
  'runtime/exports.ts',
  'runtime/file-downloads.ts',
  'runtime/key-custody.ts',
  'runtime/master-key.ts',
  'runtime/provider-env-file.cjs',
  'runtime/secrets.ts',
  'runtime/toolkit/evidence-url.ts',
  'runtime/upload-types.ts',
])

test('the runtime does not reach into the server, the desktop shell or the UI', () => {
  assert.deepEqual(violations('runtime', under('server', 'desktop', 'ui')), [])
})

test('the server does not depend on the desktop shell or the UI', () => {
  assert.deepEqual(violations('server', under('desktop', 'ui')), [])
})

test('the desktop shell reaches the runtime only through wolfpackd', () => {
  assert.deepEqual(violations('desktop', (t) => under('runtime', 'server', 'ui')(t) && !desktopMayUse.has(t)), [])
})

test('the UI never loads the server, the desktop shell or the runtime engine', () => {
  const engine = ['runtime/service.ts', 'runtime/engine.ts', 'runtime/store.ts', 'runtime/broker.ts', 'runtime/secrets.ts', 'runtime/host.ts']
  assert.deepEqual(violations('ui', (t) => under('server', 'desktop')(t) || engine.includes(t)), [])
})
