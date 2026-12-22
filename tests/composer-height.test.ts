import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Script } from 'node:vm'

test('the chat composer shrinks when an accepted attachment clears its wrapped caption without changing the draft', () => {
  // Exercise the renderer's actual value binding and layout effect with a small
  // textarea stand-in. React runs layout effects after committing the value.
  const read = (file: string) => readFileSync(new URL('../ui/app/' + file, import.meta.url), 'utf8')
  const source = read('useComposer.ts')
  const value = read('ComposerDock.tsx').match(/ref=\{composer\}[\s\S]*?\bvalue=\{([^}]+)\}/)?.[1]
  const sizing = source.match(/useLayoutEffect\(\(\) => \{\n    const field = composer\.current[\s\S]*?\n  \}, \[[^\n]*\]\)/)?.[0]
  const declaration = source.match(/^  const composerValue = .+$/m)?.[0] ?? ''
  assert.ok(value && sizing, 'find the chat textarea value and layout effect')
  const commit = new Script(`${declaration}\ncomposer.current.value = ${value}\n${sizing}`)
  const field = {
    value: '',
    style: { height: '' },
    get scrollHeight() { return 33 + 20 * Math.max(0, Math.ceil(this.value.length / 24) - 1) },
  }
  let previous: unknown[] | undefined
  const render = (draft: string, pendingFile?: { caption: string }) => commit.runInNewContext({
    draft, pendingFile, page: 'Chats', thread: 'agent', showCouncilResults: false,
    composer: { current: field },
    useLayoutEffect(effect: () => void, dependencies: unknown[]) {
      if (!previous || dependencies.some((value, index) => !Object.is(value, previous?.[index]))) effect()
      previous = dependencies
    },
  })
  const caption = 'A caption long enough to wrap across multiple lines in a compact chat.'
  render('')
  const oneLine = field.style.height
  assert.equal(oneLine, '33px')
  render(caption)
  const wrapped = field.style.height
  assert.ok(parseInt(wrapped, 10) > parseInt(oneLine, 10))
  render('', { caption })
  assert.equal(field.value, caption)
  assert.equal(field.style.height, wrapped)
  render('')
  assert.equal(field.value, '')
  assert.equal(field.style.height, oneLine)
})
