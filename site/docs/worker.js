import { search } from './assets/search.js'

const canonical = 'https://docs.wolfpck.app'
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const security = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
}
const types = {
  md: 'text/markdown; charset=utf-8', txt: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
}
const open = { 'Access-Control-Allow-Origin': '*' }

export function prefersMarkdown(accept = '') {
  const quality = type => {
    for (const part of accept.toLowerCase().split(',')) {
      const [name, ...params] = part.trim().split(';')
      if (name.trim() !== type) continue
      const q = params.map(param => param.trim()).find(param => param.startsWith('q='))
      return q ? Number(q.slice(2)) || 0 : 1
    }
    return 0
  }
  const markdown = Math.max(quality('text/markdown'), quality('text/x-markdown'))
  return markdown > 0 && markdown >= quality('text/html')
}

const asset = (env, path) => env.ASSETS.fetch(new Request(new URL(path, canonical)))
const markdownPath = path => (path === '/' ? '/index.md' : `${path}.md`)

async function load(env, path) {
  const response = await asset(env, path)
  if (!response.ok) throw new Error(`Missing ${path}`)
  return response.json()
}

const tools = [
  {
    name: 'search_docs', title: 'Search the Wolfpack docs',
    description: 'Search the guides, CLI commands, server actions and agent tools. Returns links and short excerpts. Follow with read_page.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 200 }, limit: { type: 'integer', minimum: 1, maximum: 20, default: 8 } }, required: ['query'], additionalProperties: false },
  },
  {
    name: 'read_page', title: 'Read a Wolfpack docs page',
    description: 'Read one page as Markdown. Pass a path such as /agents, or a URL from search_docs. Pass / for the overview.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['path'], additionalProperties: false },
  },
  {
    name: 'get_tool_schema', title: 'Get an agent tool’s arguments',
    description: 'Get the description, permission and JSON input schema of one Wolfpack agent tool, such as team.consult.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 100 } }, required: ['id'], additionalProperties: false },
  },
].map(tool => ({ ...tool, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }))

const text = (value, isError = false) => ({ content: [{ type: 'text', text: value }], ...(isError ? { isError } : {}) })

async function callTool(env, name, input = {}) {
  if (name === 'search_docs') {
    if (typeof input.query !== 'string' || !input.query.trim()) return text('Pass a query.', true)
    const limit = Math.min(20, Math.max(1, Math.trunc(Number(input.limit) || 8)))
    const found = search(await load(env, '/search.json'), input.query.slice(0, 200), limit)
    if (!found.length) return text(`Nothing matches “${input.query.slice(0, 200)}”. Try fewer words, or read_page with /.`)
    return text(found.map(hit => `- [${hit.title}](${canonical}${hit.url}) (${hit.page}): ${hit.text.slice(0, 220)}`).join('\n'))
  }
  if (name === 'read_page') {
    let path
    try { path = new URL(String(input.path ?? ''), canonical).pathname } catch { return text('That isn’t a path.', true) }
    path = path.replace(/\.(md|html)$/, '').replace(/\/+$/, '') || '/'
    if (path === '/index') path = '/'
    const pages = await load(env, '/pages.json')
    if (!pages.some(page => page.path === path)) return text(`No page at ${path}. Pages: ${pages.map(page => page.path).join(', ')}`, true)
    return text(await (await asset(env, markdownPath(path))).text())
  }
  if (name === 'get_tool_schema') {
    const catalog = await load(env, '/reference/tools.json')
    const found = catalog.find(tool => tool.id === input.id)
    if (found) return text(JSON.stringify(found, null, 2))
    const near = catalog.filter(tool => tool.id.includes(String(input.id ?? '').split('.')[0])).slice(0, 12)
    return text(`No tool called ${String(input.id).slice(0, 100)}.${near.length ? ` Close: ${near.map(tool => tool.id).join(', ')}` : ''}`, true)
  }
  return null
}

async function answer(env, message) {
  const { id, method, params } = message ?? {}
  const fail = (code, reason) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message: reason } })
  if (message?.jsonrpc !== '2.0' || typeof method !== 'string') return fail(-32600, 'Invalid request')
  if (id === undefined) return null
  const reply = result => ({ jsonrpc: '2.0', id, result })
  if (method === 'initialize') return reply({
    protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
    capabilities: { tools: {} },
    serverInfo: { name: 'wolfpack-docs', title: 'Wolfpack docs', version: '1.0.0', websiteUrl: canonical },
    instructions: 'Read-only docs for Wolfpack, a persistent team of AI agents on a Mac. Start with search_docs, then read_page. To operate a Pack, run the wolfpack command on the user’s Mac: read /agents.',
  })
  if (method === 'ping') return reply({})
  if (method === 'tools/list') return reply({ tools })
  if (method === 'tools/call') {
    const result = await callTool(env, params?.name, params?.arguments)
    return result ? reply(result) : fail(-32602, `Unknown tool: ${String(params?.name).slice(0, 100)}`)
  }
  return fail(-32601, `Unknown method: ${method.slice(0, 100)}`)
}

async function mcp(request, env) {
  const headers = {
    ...open, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return new Response(`This is an MCP server. Connect with Streamable HTTP, or read ${canonical}/agents.md\n`, { status: 405, headers: { ...headers, Allow: 'POST, OPTIONS', 'Content-Type': types.txt } })
  const body = await request.text()
  if (body.length > 65_536) return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }, { status: 413, headers })
  let message
  try { message = JSON.parse(body) } catch { return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }, { status: 400, headers }) }
  if (Array.isArray(message)) return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send one message at a time' } }, { status: 400, headers })
  const result = await answer(env, message)
  return result ? Response.json(result, { headers }) : new Response(null, { status: 202, headers })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    let path = url.pathname
    if (path === '/mcp') return mcp(request, env)
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed\n', { status: 405, headers: { ...security, Allow: 'GET, HEAD' } })
    const tidy = path.replace(/(\/index)?(\.html)?\/*$/, '') || '/'
    if (tidy !== path && !/\.(md|json|txt|xml)$/.test(path)) return Response.redirect(new URL(tidy + url.search, url), 301)

    const page = !/\.[a-z0-9]+$/i.test(path)
    const markdown = page && prefersMarkdown(request.headers.get('Accept') ?? '')
    if (markdown) path = markdownPath(path)
    let response = await env.ASSETS.fetch(new Request(new URL(path, url), { headers: request.headers }))
    const headers = new Headers(response.headers)
    for (const [name, value] of Object.entries(security)) headers.set(name, value)

    if (response.status === 404 || path === '/404') {
      const plain = markdown || !page || !(request.headers.get('Accept') ?? '').includes('text/html')
      headers.set('Cache-Control', 'no-store')
      if (page) headers.set('Vary', 'Accept')
      headers.set('Content-Type', plain ? types.md : 'text/html; charset=utf-8')
      const body = plain ? `# Not found\n\nThere is no page at \`${url.pathname.replace(/[^\w./-]/g, '').slice(0, 120)}\`. Every page is listed at ${canonical}/llms.txt\n` : (await asset(env, '/404')).body
      return new Response(request.method === 'HEAD' ? null : body, { status: 404, headers })
    }

    const type = types[path.split('.').pop()]
    if (type) { headers.set('Content-Type', type); headers.set('Access-Control-Allow-Origin', '*') }
    if (page && !markdown) headers.set('Content-Type', 'text/html; charset=utf-8')
    if (page) {
      const clean = url.pathname
      headers.set('Vary', 'Accept')
      headers.set('Link', `<${canonical}${clean}>; rel="canonical", <${markdownPath(clean)}>; rel="alternate"; type="text/markdown", </llms.txt>; rel="llms-txt"`)
    } else if (path.endsWith('.md') && path !== '/skill.md') {
      headers.set('Link', `<${canonical}${path.replace(/(\/index)?\.md$/, '') || '/'}>; rel="canonical"`)
    }
    if (path === '/speculation.json') headers.set('Content-Type', 'application/speculationrules+json')
    if (page && !markdown) headers.set('Speculation-Rules', '"/speculation.json"')
    headers.set('Cache-Control', /\.(woff2|png|webp|svg)$/.test(path) ? 'public, max-age=86400' : 'public, max-age=0, must-revalidate')
    return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers })
  },
}
