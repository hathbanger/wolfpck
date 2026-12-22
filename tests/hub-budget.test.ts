import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parseSync } from 'vite'

type Budget = { lines: number; instead: string; functions?: Record<string, number> }
const budget: Record<string, Budget> = JSON.parse(
  readFileSync(new URL('./fixtures/hub-budget.json', import.meta.url), 'utf8'),
)
const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

function functionLines(path: string) {
  const text = source(path)
  const lines = new Map<string, number>()
  const add = (name: string, node: { start: number; end: number }) =>
    lines.set(name, text.slice(node.start, node.end).split('\n').length)
  for (const statement of parseSync(path, text).program.body) {
    const node =
      statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement
    if (node?.type === 'FunctionDeclaration' && node.id) add(node.id.name, node)
    if (node?.type === 'ClassDeclaration' && node.id)
      for (const member of node.body.body)
        if (member.type === 'MethodDefinition' && member.key.type === 'Identifier')
          add(node.id.name + '.' + member.key.name, member)
  }
  return lines
}

test('the hub files stay within their line budget', () => {
  const over = Object.entries(budget).flatMap(([path, { lines, instead }]) => {
    const actual = source(path).split('\n').length - 1
    return actual > lines ? [`${path} has ${actual} lines; its budget is ${lines}. Put new code in ${instead}.`] : []
  })
  assert.deepEqual(over, [], 'See "Hub files have a line budget" in CONTRIBUTING.md.')
})

test('the hub functions stay within their line budget', () => {
  const over = Object.entries(budget).flatMap(([path, { functions = {}, instead }]) => {
    const actual = functionLines(path)
    return Object.entries(functions).flatMap(([name, lines]) => {
      const length = actual.get(name)
      if (length === undefined) return [`${path} has no ${name}. Move its budget to where it lives now.`]
      return length > lines
        ? [`${name} in ${path} has ${length} lines; its budget is ${lines}. Put new code in ${instead}.`]
        : []
    })
  })
  assert.deepEqual(over, [], 'See "Hub files have a line budget" in CONTRIBUTING.md.')
})
