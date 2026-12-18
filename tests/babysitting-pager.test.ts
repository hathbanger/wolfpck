import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createElement, Fragment, isValidElement, type ReactNode } from 'react'
import { build } from '../runtime/apps/compiler.ts'
import { templates } from '../runtime/apps/templates.ts'

function* elements(node: ReactNode): Generator<Record<string, any>> {
  if (Array.isArray(node)) {
    for (const child of node) yield* elements(child)
  } else if (isValidElement<{ children?: ReactNode }>(node)) {
    yield node.props
    yield* elements(node.props.children)
  }
}

function text(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return text(node.props.children)
  return typeof node === 'string' || typeof node === 'number' ? String(node) : ''
}

test('the narrow view pages the filtered watch list and passes the selected watch to its actions', async () => {
  const template = templates.babysitting
  const { bundle } = await build(template)
  const state: unknown[] = []
  let hook = 0
  let actions: unknown[] = []
  let preferences = { mode: 'Watching', repo: '' }
  const fixtures = template.fixtures as Array<{ id: string; number: number; repository: string; [key: string]: unknown }>
  const records = fixtures.map(r => ({ ...r, repository: r.number === 48 ? 'example/other' : r.repository, actions: ['Discuss'] }))
  const View = runInNewContext(bundle + ';WolfpackComponent', {
    matchMedia: () => ({ matches: true }),
    React: {
      createElement, Fragment,
      useState(initial: unknown) {
        const i = hook++
        if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
        return [state[i], (value: unknown) => { state[i] = value }]
      },
      useEffect() {},
    },
  })
  function render() {
    hook = 0
    const tree = View({ records, preferences, preview: true,
      savePreferences: async (value: typeof preferences) => { preferences = value },
      rowAction: async (...args: unknown[]) => { actions = args },
    }) as ReactNode
    const all = [...elements(tree)]
    const byLabel = (label: string) => all.find(e => e['aria-label'] === label)!
    const navigation = byLabel('Watch navigation')
    assert.ok(navigation)
    assert.equal(byLabel('Watch list'), undefined)
    return {
      previous: byLabel('Previous watch'), next: byLabel('Next watch'),
      summary: text(navigation.children[1]),
      search: byLabel('Find a watch'), repo: byLabel('Repository'),
      inspector: byLabel('Selected watch'),
      discuss: all.find(e => e.children === 'Discuss'),
      finished: all.find(e => Array.isArray(e.children) && e.children[0] === 'Finished')!,
    }
  }
  let view = render()
  assert.equal(view.previous.disabled, true)
  assert.match(view.summary, /^PR #32.*1 of 3$/)
  view.next.onClick()
  view = render()
  assert.match(view.summary, /^PR #21.*2 of 3$/)
  view.next.onClick()
  view = render()
  assert.equal(view.next.disabled, true)
  assert.match(view.summary, /^Issue #48Document the invite flow3 of 3$/)
  assert.match(text(view.inspector.children), /Document the invite flow/)
  await view.discuss!.onClick()
  assert.equal(actions[0], records.find(r => r.number === 48)!.id)
  assert.equal(actions[1], 'Discuss')
  view.previous.onClick()
  view = render()
  view.search.onChange({ target: { value: 'invite' } })
  view = render()
  assert.match(view.summary, /^Issue #48.*1 of 1$/)
  assert.equal(view.previous.disabled, true)
  assert.equal(view.next.disabled, true)
  view.repo.onChange({ target: { value: 'example/demo' } })
  view = render()
  assert.equal(view.summary, '0 of 0')
  assert.equal(view.previous.disabled, true)
  assert.equal(view.next.disabled, true)
  assert.equal(view.inspector, undefined)
  view.search.onChange({ target: { value: '' } })
  view = render()
  await view.finished.onClick()
  view = render()
  assert.match(view.summary, /^PR #18.*1 of 1$/)
  assert.equal(view.previous.disabled, true)
  assert.equal(view.next.disabled, true)
})
