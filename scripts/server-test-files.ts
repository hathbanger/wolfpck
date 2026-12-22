import { readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function serverTestFiles(manifest: { scripts?: Record<string, unknown> } | null) {
  const command = manifest?.scripts?.['test:server']
  const prefix =
    'node --test-global-setup=./tests/fixtures/pack-template-setup.ts --import ./tests/fixtures/use-pack-template.ts --test '
  if (typeof command !== 'string' || !command.startsWith(prefix))
    throw Error('Update the CI runner for the new test:server invocation.')
  const files = command.slice(prefix.length).trim().split(/\s+/)
  if (!files.every((file) => /^tests\/[a-zA-Z0-9._-]+\.test\.ts$/.test(file)) || new Set(files).size !== files.length)
    throw Error('Expected distinct server test files in tests/.')
  return files
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  console.log(serverTestFiles(JSON.parse(readFileSync('package.json', 'utf8'))).join(' '))
