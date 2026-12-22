import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'

type Tool = { id: string; input: { type: string; properties?: Record<string, unknown> } }
type Env = { ASSETS: { fetch(request: Request): Promise<Response> } }
const load = (path: string) => import(String(new URL(path, import.meta.url)))
const { buildDocs, checkClaims } = (await load('../site/docs/build.mjs')) as {
  buildDocs(output: string): Promise<{ path: string; kind: string }[]>
  checkClaims(text: string, verbs: Set<string>, tools: Set<string>, where: string): void
}
const { default: worker } = (await load('../site/docs/worker.js')) as {
  default: { fetch(request: Request, env: Env): Promise<Response> }
}

const output = mkdtempSync(join(tmpdir(), 'wolfpck-docs-'))
let pages: { path: string; kind: string }[] = []
const files = (folder = output): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)],
  )
const file = (path: string) => join(output, path === '/' ? 'index.html' : `${path}.html`)
const env: Env = {
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url)
      const path =
        existsSync(join(output, pathname)) && pathname !== '/' && /\.[a-z0-9]+$/.test(pathname)
          ? join(output, pathname)
          : file(pathname)
      return existsSync(path)
        ? new Response(readFileSync(path), { headers: { 'Content-Type': 'text/html' } })
        : new Response(null, { status: 404 })
    },
  },
}
const get = (path: string, accept = 'text/html') =>
  worker.fetch(new Request(`https://docs.wolfpck.app${path}`, { headers: { Accept: accept } }), env)
const rpc = async (body: unknown) =>
  worker.fetch(new Request('https://docs.wolfpck.app/mcp', { method: 'POST', body: JSON.stringify(body) }), env)
const call = async (name: string, args: object) =>
  (
    (await (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json()) as {
      result: { isError?: boolean; content: { text: string }[] }
    }
  ).result

before(async () => {
  pages = await buildDocs(output)
})
after(() => rmSync(output, { recursive: true, force: true }))

test('every internal link and anchor in the docs lands somewhere', () => {
  const ids = new Map(
    pages.map((page) => [
      page.path,
      new Set([...readFileSync(file(page.path), 'utf8').matchAll(/ id="([^"]+)"/g)].map((match) => match[1])),
    ]),
  )
  for (const page of pages) {
    const html = readFileSync(file(page.path), 'utf8')
    for (const [, href] of html.matchAll(/ href="((?:\/|#)[^"]*)"/g)) {
      const url = new URL(href!, `https://docs.wolfpck.app${page.path}`)
      const known = ids.get(url.pathname)
      assert.ok(known || existsSync(join(output, url.pathname)), `${page.path} links to missing ${href}`)
      if (known && url.hash)
        assert.ok(
          known.has(decodeURIComponent(url.hash.slice(1))) || url.hash === '#wolf',
          `${page.path} links to missing anchor ${href}`,
        )
    }
  }
})

test('every page can be found and read by search engines and agents', () => {
  const llms = readFileSync(join(output, 'llms.txt'), 'utf8')
  const sitemap = readFileSync(join(output, 'sitemap.xml'), 'utf8')
  for (const page of pages) {
    const markdown = page.path === '/' ? '/index.md' : `${page.path}.md`
    const html = readFileSync(file(page.path), 'utf8')
    assert.ok(llms.includes(`https://docs.wolfpck.app${markdown})`), page.path)
    assert.ok(sitemap.includes(`<loc>https://docs.wolfpck.app${page.path}</loc>`), page.path)
    assert.equal(html.match(/<h1>/g)?.length, 1, page.path)
    assert.match(html, /<meta name="description" content="[^"]{20,200}">/)
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)![1]!) as {
      '@graph': { url?: string }[]
    }
    assert.equal(data['@graph'][0]!.url, `https://docs.wolfpck.app${page.path}`)
    const text = readFileSync(join(output, markdown), 'utf8')
    assert.match(text, /^# /)
    assert.doesNotMatch(text, /<!--|\]\(\//)
  }
})

test('guides stay short', () => {
  for (const page of pages.filter((item) => item.kind === 'guide')) {
    const words = readFileSync(join(output, page.path === '/' ? 'index.md' : `${page.path}.md`), 'utf8').split(
      /\s+/,
    ).length
    assert.ok(words < 900, `${page.path} has ${words} words. Cut it, or move detail to docs/.`)
  }
})

test('a page that names a missing command, action or tool stops the build', () => {
  const verbs = new Set(['chat', 'run', 'ext', 'ext install'])
  const tools = new Set(['team.consult'])
  checkClaims(
    '```sh\nwolfpack chat\nwolfpack run routineState\nwolfpack ext install x\n```\n`team.consult`',
    verbs,
    tools,
    'page',
  )
  assert.throws(() => checkClaims('wolfpack talk', verbs, tools, 'page'), /no such command/)
  assert.throws(() => checkClaims('wolfpack run inventedAction', verbs, tools, 'page'), /no such action/)
  assert.throws(() => checkClaims('wolfpack ext borrow x', verbs, tools, 'page'), /no such command/)
  assert.throws(() => checkClaims('Use `team.telepathy` here', verbs, tools, 'page'), /no such tool/)
})

test('agents get Markdown and browsers get pages from the same address', async () => {
  const chrome = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  const page = await get('/agents', chrome)
  assert.match(page.headers.get('Content-Type')!, /text\/html/)
  assert.equal(page.headers.get('Vary'), 'Accept')
  assert.match(page.headers.get('Link')!, /<\/agents\.md>; rel="alternate"; type="text\/markdown"/)
  for (const accept of ['text/markdown', 'text/markdown, text/html;q=0.9, */*;q=0.1']) {
    const answer = await get('/agents', accept)
    assert.match(answer.headers.get('Content-Type')!, /text\/markdown/)
    assert.match(await answer.text(), /^# Hello, agent\./)
  }
  assert.match((await get('/agents', 'text/html, text/markdown;q=0.5')).headers.get('Content-Type')!, /text\/html/)
  assert.match(await (await get('/', 'text/markdown')).text(), /^# Your agent team/)
  const missing = await get('/nope', '*/*')
  assert.equal(missing.status, 404)
  assert.match(await missing.text(), /llms\.txt/)
  assert.equal((await get('/nope')).status, 404)
  const moved = await get('/start/')
  assert.equal(moved.status, 301)
  assert.equal(moved.headers.get('Location'), 'https://docs.wolfpck.app/start')
})

test('the docs MCP server lists, searches and reads, and rejects bad input', async () => {
  const hello = (await (
    await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
  ).json()) as { result: { protocolVersion: string } }
  assert.equal(hello.result.protocolVersion, '2025-06-18')
  assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
  assert.match(
    (await call('search_docs', { query: 'how do I merge a PR' })).content[0]!.text.split('\n')[0]!,
    /work#asking-is-approving/,
  )
  assert.match(
    (await call('search_docs', { query: 'exit code 124' })).content[0]!.text.split('\n')[0]!,
    /branch-on-the-exit-code/,
  )
  assert.match((await call('read_page', { path: 'https://docs.wolfpck.app/models.md' })).content[0]!.text, /^# Models/)
  assert.equal((await call('read_page', { path: '/../secrets' })).isError, true)
  assert.equal((await call('get_tool_schema', { id: 'team.nope' })).isError, true)
  assert.match((await call('get_tool_schema', { id: 'team.consult' })).content[0]!.text, /"permission"/)
  assert.equal(
    (await worker.fetch(new Request('https://docs.wolfpck.app/mcp', { method: 'POST', body: '{' }), env)).status,
    400,
  )
  assert.equal((await worker.fetch(new Request('https://docs.wolfpck.app/mcp'), env)).status, 405)
})

test('reference data covers the real catalog and names nothing private', () => {
  const tools = JSON.parse(readFileSync(join(output, 'reference/tools.json'), 'utf8')) as Tool[]
  assert.ok(tools.length > 100)
  assert.ok(tools.every((tool) => tool.input.type === 'object'))
  const list = new URL('../private/export/forbidden.txt', import.meta.url)
  if (!existsSync(list)) return
  const banned = new RegExp(
    readFileSync(list, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .join('|'),
    'i',
  )
  for (const path of files().filter((name) => /\.(html|md|txt|json|js|css|xml|svg)$/.test(name))) {
    assert.equal(readFileSync(path, 'utf8').match(banned)?.[0], undefined, path)
  }
})
