import assert from 'node:assert/strict'
import test from 'node:test'
import { commands, commandNames, runtimeCommands, shellCommands, type CommandSpec } from '../runtime/command-surface.ts'
import { mayRun, operatorCommands, readCommands, roleFor } from '../server/roles.ts'

const table: Record<string, CommandSpec> = commands

test('the command table stays in alphabetical order so parallel additions merge cleanly', () => {
  const names = Object.keys(table)
  assert.deepEqual(names, [...names].sort())
})

test('every command a client can send names the least role that may send it', () => {
  for (const [name, spec] of Object.entries(table)) {
    if (spec.surface === 'internal') continue
    assert.ok(spec.role, `${name} needs a role`)
    assert.equal(roleFor(name), spec.role, name)
  }
})

test('the surface sets, role lists and drain list all come from the one table', () => {
  assert.equal(runtimeCommands.has('toolkitMount') && shellCommands.has('toolkitMount'), true)
  for (const name of [...readCommands, ...operatorCommands]) assert.ok(runtimeCommands.has(name), name)
  for (const name of commandNames((c) => c.surface === 'internal'))
    assert.equal(runtimeCommands.has(name) || shellCommands.has(name), false, name)
  assert.ok(commandNames((c) => c.drainRead).has('snapshot'))
})

test('a name outside the table gets member rights, or owner-only in a protected family', () => {
  assert.equal(roleFor('notACommand'), 'member')
  assert.equal(roleFor('toString'), 'member')
  for (const name of ['therapyFuture', 'extensionFuture', 'workshopDependencyFuture', 'chiefIntakeFuture'])
    assert.equal(mayRun('operator', name), false, name)
})
