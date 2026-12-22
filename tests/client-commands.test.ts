import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { commands, runtimeCommands } from '../runtime/command-surface.ts'
import { swiftCommands, swiftPath } from '../scripts/generate-client-commands.ts'
import { swiftModels, swiftSnapshot, swiftSnapshotPath, swiftType } from '../scripts/generate-client-snapshot.ts'
import { agentRow, eventRow, packSnapshot } from '../runtime/pack-snapshot.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))

function files(folder: string, extensions: string[]): string[] {
  return readdirSync(join(repo, folder), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension)))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.includes('/.build/') && !path.includes('/node_modules/'))
}

function called(paths: string[], call: RegExp): Map<string, string> {
  const names = new Map<string, string>()
  for (const path of paths)
    for (const match of readFileSync(path, 'utf8').matchAll(call)) if (!names.has(match[1])) names.set(match[1], path.slice(repo.length))
  return names
}

test('the Swift command list matches the command table', () => {
  assert.equal(readFileSync(swiftPath, 'utf8'), swiftCommands(), 'Run `npm run generate:client-commands`.')
})

test('the Swift snapshot models match the snapshot contract', () => {
  assert.equal(readFileSync(swiftSnapshotPath, 'utf8'), swiftSnapshot(), 'Run `npm run generate:client-snapshot`.')
  for (const { name, schema, required, optional } of swiftModels)
    for (const key of [...required, ...optional]) assert.ok(key in schema.shape, `${name}.${key}`)
  assert.equal(swiftType(agentRow.shape.color, 'color'), 'String')
  assert.equal(swiftType(eventRow.shape.hidden, 'hidden'), 'Int')
  assert.equal(swiftType(eventRow.shape.at, 'at'), 'Double')
  assert.equal(swiftType(packSnapshot.shape.pack, 'pack'), 'JSONValue')
})

test('the iPhone app only calls commands a paired device may run', () => {
  const calls = called(files('ios', ['.swift']), /\bcommand\(\s*"([A-Za-z]+)"/g)
  assert.ok(calls.size > 50)
  const unknown = [...calls].filter(([name]) => !runtimeCommands.has(name)).map(([name, path]) => `${name} (${path})`)
  assert.deepEqual(unknown, [])
})

test('the renderer only calls commands the table or the desktop shell defines', () => {
  const shell = readFileSync(join(repo, 'desktop/main.cjs'), 'utf8') + readFileSync(join(repo, 'ui/api.ts'), 'utf8')
  const local = new Set([...shell.matchAll(/\baction\s*===\s*'([A-Za-z]+)'|\bcase\s+'([A-Za-z]+)'|^\s*'?([A-Za-z]+)'?\s*[:,]/gm)].map((match) => match[1] ?? match[2] ?? match[3]))
  const calls = called(files('ui', ['.ts', '.tsx']), /\bcommand\(\s*'([A-Za-z]+)'/g)
  assert.ok(calls.size > 100)
  const unknown = [...calls].filter(([name]) => !(name in commands) && !local.has(name)).map(([name, path]) => `${name} (${path})`)
  assert.deepEqual(unknown, [])
})
