import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { sourceGuards, sourceTextAssertions } from './fixtures/source-guards.ts'

const baseline: Record<string, number> = JSON.parse(readFileSync(new URL('./fixtures/source-guard-baseline.json', import.meta.url), 'utf8'))

test('assertions on source text are recognised however the file was read', () => {
  assert.equal(sourceTextAssertions(`
    const view = readFileSync(new URL('../ios/App/Root.swift', import.meta.url), 'utf8')
    const body = view.slice(view.indexOf('var body'))
    assert.match(view, /Button/)
    assert.doesNotMatch(body, /Sheet/)
    assert.ok(body.includes('Text'))
  `), 3)
  assert.equal(sourceTextAssertions(`
    const read = (file: string) => readFileSync(new URL('../ui/' + file, import.meta.url), 'utf8')
    const chat = read('Chat.tsx')
    assert.match(chat, /useState/)
  `), 1)
  assert.equal(sourceTextAssertions(`
    const html = readFileSync(join(output, 'index.html'), 'utf8')
    const reply = await send('hello')
    assert.match(html, /<title>/)
    assert.match(reply.text, /hello/)
  `), 0)
})

test('no test adds an assertion on source text', () => {
  const current = sourceGuards(fileURLToPath(new URL('..', import.meta.url)))
  const grown = Object.entries(current).filter(([file, count]) => count > (baseline[file] ?? 0))
    .map(([file, count]) => `${file}: ${baseline[file] ?? 0} -> ${count}`)
  assert.deepEqual(grown, [],
    'Assert on behaviour, not on the text of a source file: a rename or reformat breaks a text match without changing what the code does. ' +
    'See "Test behaviour, not source text" in CONTRIBUTING.md.')
  const shrunk = Object.entries(baseline).filter(([file, count]) => (current[file] ?? 0) < count)
    .map(([file, count]) => `${file}: ${count} -> ${current[file] ?? 0}`)
  assert.deepEqual(shrunk, [], 'Lower these counts in tests/fixtures/source-guard-baseline.json so they cannot come back.')
})
