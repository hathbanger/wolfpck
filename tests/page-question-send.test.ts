import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { pageHtml } from '../server/pages/render.ts'

class Element extends EventTarget {
  hidden = true
  disabled = false
  textContent = ''
  value = ''
  children: (Element | string)[] = []

  append(...children: (Element | string)[]) {
    this.children.push(...children)
  }

  replaceChildren(...children: (Element | string)[]) {
    this.children = children
  }

  setAttribute() {}
  querySelector() {
    return new Element()
  }
  focus() {}
}

test('Pages keeps Send busy until an answer or error arrives', async () => {
  const token = 'a'.repeat(48)
  const pathname = '/p/' + token
  const url = 'https://pages.example' + pathname
  const html = pageHtml(
    { token, title: 'Reader requests', summary: 'A sample page', author: 'HathBot', published: 0, sections: [] },
    { url, markdown: url + '.md', json: url + '.json' },
    'fixture',
    true,
    undefined,
    true,
  )
  const formHtml = /<form id="wp-composer"[^>]*>([\s\S]*?)<\/form>/.exec(html)?.[1]
  const button = new Element()
  button.textContent = /<button[^>]*>([^<]+)<\/button>/.exec(formHtml ?? '')?.[1] ?? ''
  const input = new Element()
  const form = Object.assign(new Element(), { querySelector: (tag: string) => (tag === 'button' ? button : input) })
  const status = new Element()
  const transcript = new Element()
  const elements: Record<string, Element> = { 'wp-composer': form, 'wp-status': status, 'wp-transcript': transcript }
  for (const [, id] of html.matchAll(/\bid="(wp-[a-z-]+)"/g)) {
    elements[id] ??= new Element()
  }
  const requests: { action: string; key?: string; text?: string }[] = []
  const responses: ((response: Response) => void)[] = []
  const scripts = html.matchAll(/<script nonce="fixture">([\s\S]*?)<\/script>/g)
  for (const [, script] of scripts) {
    runInNewContext(script, {
      document: {
        getElementById: (id: string) => elements[id] ?? null,
        querySelectorAll: () => [],
        createElement: () => new Element(),
        createTextNode: (text: string) => text,
      },
      location: { pathname },
      window: { addEventListener() {} },
      crypto,
      setInterval: () => 1,
      fetch: (path: string, init: RequestInit) => {
        assert.equal(path, pathname + '/interact')
        assert.equal(init.method, 'POST')
        requests.push(JSON.parse(String(init.body)))
        const { promise, resolve } = Promise.withResolvers<Response>()
        responses.push(resolve)
        return promise
      },
    })
  }
  const respond = async (response: Response) => {
    const resolve = responses.shift()
    assert.ok(resolve)
    resolve(response)
    await new Promise<void>((done) => setImmediate(done))
  }
  const state = { lead: 'HathBot', messages: [] }
  await respond(Response.json(state))
  assert.equal(form.hidden, false)
  assert.equal(button.textContent, 'Send')

  const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }))
  input.value = 'Who can read this page?'
  submit()
  assert.equal(button.disabled, true)
  submit()
  assert.deepEqual(
    requests.map(({ action }) => action),
    ['read', 'ask'],
  )
  assert.equal(status.textContent, 'Waiting for a reply…')
  assert.equal(button.textContent, 'Sending…')

  await respond(
    Response.json({ ...state, messages: [{ author: 'HathBot', question: input.value, answer: 'The named readers.' }] }),
  )
  assert.equal(button.disabled, false)
  assert.equal(button.textContent, 'Send')
  assert.equal(input.value, '')
  assert.equal(status.textContent, '')
  assert.equal(((transcript.children.at(-1) as Element).children.at(-1) as Element).textContent, 'The named readers.')

  input.value = 'Can I add a reader?'
  submit()
  assert.equal(button.textContent, 'Sending…')
  await respond(new Response(null, { status: 409 }))
  assert.equal(button.disabled, false)
  assert.equal(button.textContent, 'Send')
  assert.equal(input.value, 'Can I add a reader?')
  assert.equal(status.textContent, 'Couldn’t load the reply. Try sending again.')
  submit()
  assert.deepEqual(requests.at(-1), requests.at(-2))
  await respond(Response.json(state))
})
