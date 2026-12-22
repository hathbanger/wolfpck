import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCanvas, GlobalFonts, loadImage, Path2D } from '@napi-rs/canvas'
import { Marked } from 'marked'
import { commands } from '../../runtime/command-surface.ts'
import { productMarkBounds, productMarkPath, productMarkPathElement } from '../../runtime/product-mark.ts'
import { publicBrand } from '../../runtime/public-brand.ts'
import { animatedProductMark } from '../product-motion.mjs'
import { coats, exits, formatPlayer, map, pack, roles, trails } from './demos.mjs'
import { apiReference, cliReference, commandReference, toolReference } from './reference.mjs'

const here = fileURLToPath(new URL('./', import.meta.url))
const repo = fileURLToPath(new URL('../../', import.meta.url))
const origin = 'https://docs.wolfpck.app'
const github = 'https://github.com/hathbanger/wolfpck'
const fontFile = createRequire(import.meta.url).resolve('@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2')
const order = ['index', 'start', 'agents', 'how-it-works', 'packs', 'chats', 'work', 'permissions', 'models', 'pages-and-apps', 'devices', 'extensions', 'server', 'troubleshooting']
const groups = ['Start', 'Understand', 'Use', 'Connect', 'Reference']

const esc = text => String(text).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
const slug = text => text.toLowerCase().replace(/<[^>]+>|&[a-z]+;/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
const ticks = text => esc(text).replace(/`([^`]+)`/g, '<code>$1</code>')
const rich = text => ticks(text).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
const cell = text => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ')
const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map(row => `| ${row.map(cell).join(' | ')} |`)].join('\n')
const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${productMarkPathElement(publicBrand.mark)}</svg>`
const heroSource = animatedProductMark('<svg class="hero-wolf" viewBox="0 0 64 64" aria-hidden="true" data-wolf>', 'currentColor')
const heroStyle = heroSource.match(/<style>([\s\S]*?)<\/style>/)[1]
const hero = heroSource.replace(/<style>[\s\S]*?<\/style>/, '')
const wolf = color => `<svg class="wolf coat-${color}" viewBox="0 0 64 64" aria-hidden="true"><use href="#wolf"/></svg>`
const colorOf = Object.fromEntries(pack.map(member => [member.name, member.color]))
const who = name => (name === 'you' ? '<span class="you" aria-hidden="true"></span>' : wolf(colorOf[name]))

function tabs(id, label, items, className = '') {
  return `<div class="tabs ${className}" data-tabs>
<div class="tablist" role="tablist" aria-label="${esc(label)}">${items.map((item, index) => `<button type="button" role="tab" id="${id}-tab-${item.id}" aria-controls="${id}-${item.id}" aria-selected="${index === 0}"${item.attributes ?? ''}${index ? ' tabindex="-1"' : ''}>${item.tab}</button>`).join('')}</div>
${items.map((item, index) => `<div class="panel" role="tabpanel" id="${id}-${item.id}" aria-labelledby="${id}-tab-${item.id}"${index ? '' : ' data-on'}>${item.panel}</div>`).join('\n')}
</div>`
}

function demoSet(context) {
  const { commandRows, pages } = context
  const open = commandRows.filter(row => row.route === 'POST /v1/command')
  const allowed = roles.map((role, index) => ({ ...role, count: open.filter(row => roles.findIndex(item => item.id === row.role) <= index).length }))
  return {
    trail: {
      html: () => `<section class="trail" aria-label="Example: a Pack at work" data-trail>
<div class="trail-bar"><p>Pick an ask. Watch it travel.</p><button type="button" class="quiet" data-replay hidden>Replay</button></div>
${tabs('trail', 'Example asks', trails.map(trail => ({
    id: trail.id, tab: esc(trail.label),
    panel: `<div class="trail-heads" aria-hidden="true"><span>In the chat</span><span>In the server</span></div><ol class="steps">${trail.steps.map(([name, text, under, tool]) => `<li${name === 'you' ? ' class="mine"' : ''}><div class="say">${who(name)}<div><b>${name === 'you' ? 'You' : name}</b><p>${esc(text)}</p></div></div><div class="under"><p>${esc(under)}</p>${tool ? `<a href="/reference/tools#${tool}"><code>${tool}</code></a>` : ''}</div></li>`).join('')}</ol>`,
  })))}
<p class="fine">A scripted example, using real tool names.</p></section>`,
      md: () => `## Example\n\n${trails[0].steps.map(([name, text, under, tool]) => `- **${name === 'you' ? 'You' : name}:** ${text} (${under}${tool ? ` Tool: \`${tool}\`.` : ''})`).join('\n')}`,
    },
    contents: {
      html: () => `<div class="contents">${groups.map(group => `<section><h3>${group}</h3><ul>${pages.filter(page => page.group === group && page.path !== '/').map(page => `<li><a href="${page.path}">${esc(page.nav)}</a><span>${esc(page.short)}</span></li>`).join('')}</ul></section>`).join('')}</div>`,
      md: () => pages.filter(page => page.path !== '/').map(page => `- [${page.nav}](${page.path}): ${page.short}`).join('\n'),
    },
    exits: {
      html: () => tabs('exit', 'Exit codes', exits.map(exit => ({ id: String(exit.code), tab: `<code>${exit.code}</code><span>${exit.label}</span>`, panel: `<p><strong>${ticks(exit.meaning)}</strong></p><p>${ticks(exit.next)}</p>` })), 'exits'),
      md: () => table(['Exit', 'Meaning', 'Do next'], exits.map(exit => [`\`${exit.code}\``, exit.meaning, exit.next])),
    },
    formats: {
      html: () => tabs('format', 'Group formats', formatPlayer.map(format => ({
        id: format.id, tab: esc(format.label),
        panel: `<p class="best"><strong>${esc(format.label)}.</strong> ${esc(format.best)}.</p><ol class="turns">${format.turns.map(([name, text]) => `<li>${wolf(colorOf[name])}<div><b>${name}${name === pack[0].name ? ' <i>leads</i>' : ''}</b><span>${esc(text)}</span></div></li>`).join('')}</ol>`,
      })), 'formats'),
      md: () => table(['Format', 'Good for', 'Who speaks'], formatPlayer.map(format => [`**${format.label}**`, format.best, format.hint])),
    },
    map: {
      html: () => tabs('map', 'Parts of Wolfpack', map.map(node => ({
        id: node.id, tab: `<b>${esc(node.label)}</b><span>${ticks(node.items)}</span>`, attributes: ` class="${node.side}"`,
        panel: `<p><strong>${esc(node.label)}.</strong> ${ticks(node.text)} <a href="${node.link[0]}">${node.link[1]}</a></p>`,
      })), 'map'),
      md: () => map.map(node => `- **${node.label}** (${node.items}): ${node.text}`).join('\n'),
    },
    roles: {
      html: () => `<ol class="ladder">${allowed.map(role => `<li><code>${role.id}</code><p>${esc(role.text)}</p><a href="/reference/commands?role=${role.id}"><meter min="0" max="${open.length}" value="${role.count}" aria-label="${role.count} of ${open.length} actions"></meter>${role.count} of ${open.length} actions</a></li>`).join('')}</ol>`,
      md: () => table(['Role', 'Can', 'Actions'], allowed.map(role => [`\`${role.id}\``, role.text, `${role.count} of ${open.length}`])),
    },
  }
}

function highlight(code, lang) {
  if (lang === 'text' || !lang) return esc(code)
  const pattern = lang === 'sh'
    ? /(?<string>"[^"]*"|'[^']*')|(?<comment>(?:^|(?<=\s))#[^\n]*)|(?<flag>(?<=\s)--?[a-z][\w-]*)/gm
    : /(?<string>"[^"\n]*"|'[^'\n]*'|`[^`]*`)|(?<comment>\/\/[^\n]*)|(?<flag>\b(?:import|from|export|default|const|return|async|await)\b)/g
  let out = ''
  let last = 0
  for (const match of code.matchAll(pattern)) {
    const kind = Object.entries(match.groups).find(([, value]) => value !== undefined)[0]
    out += `${esc(code.slice(last, match.index))}<span class="${kind}">${esc(match[0])}</span>`
    last = match.index + match[0].length
  }
  return out + esc(code.slice(last))
}

function render(markdown, images) {
  const toc = []
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens)
        const id = slug(inner)
        if (depth === 2) toc.push({ id, text: inner })
        return `<h${depth} id="${id}"><a href="#${id}">${inner}</a></h${depth}>\n`
      },
      code({ text, lang }) {
        return `<div class="code"><pre tabindex="0"${lang === 'text' ? ' class="wrap"' : ''}><code>${highlight(text, lang)}</code></pre><button type="button" class="copy" data-copy hidden>Copy</button></div>\n`
      },
      table(token) {
        const heads = token.header.map(item => this.parser.parseInline(item.tokens))
        return `<table class="cols-${heads.length}"><thead><tr>${heads.map(head => `<th scope="col">${head}</th>`).join('')}</tr></thead><tbody>${token.rows.map(row => `<tr>${row.map((item, index) => `<td data-label="${heads[index].replace(/<[^>]+>/g, '')}">${this.parser.parseInline(item.tokens)}</td>`).join('')}</tr>`).join('')}</tbody></table>\n`
      },
      text(token) {
        return token.tokens ? this.parser.parseInline(token.tokens) : (token.escaped ? token.text : esc(token.text)).replace(/(?<=\w)(?:'|&#39;)(?=\w)/g, '’')
      },
      image({ href, text }) {
        const size = images[href]
        if (!size) throw new Error(`Unknown image ${href}`)
        return `<img src="${href}" alt="${esc(text)}" width="${size.width}" height="${size.height}" loading="lazy" decoding="async">`
      },
    },
  })
  return { html: marked.parse(markdown), toc }
}

function readPage(name) {
  const source = readFileSync(join(here, 'content', `${name}.md`), 'utf8')
  const [, front, body] = source.match(/^---\n([\s\S]+?)\n---\n([\s\S]+)$/)
  const page = { name, path: name === 'index' ? '/' : `/${name}`, ask: [], body: body.trim(), kind: 'guide' }
  for (const line of front.split('\n')) {
    if (line.startsWith('  - ')) page.ask.push(line.slice(4))
    else { const at = line.indexOf(':'); if (line.slice(at + 1).trim()) page[line.slice(0, at)] = line.slice(at + 1).trim() }
  }
  page.heading ??= page.title
  page.sources = page.sources?.split(', ') ?? []
  return page
}

export function checkClaims(text, verbs, toolIds, where) {
  for (const [, line] of text.matchAll(/^\s*wolfpack (?:--json )?([a-z][\w-]*(?: [a-z]+)?)/gm)) {
    const [first, second] = line.split(' ')
    if (!verbs.has(first)) throw new Error(`${where}: no such command: wolfpack ${first}`)
    if (first === 'run' && second && !Object.keys(commands).some(action => action.startsWith(second))) throw new Error(`${where}: no such action: ${line}`)
    if (first === 'ext' && second && !verbs.has(`ext ${second}`)) throw new Error(`${where}: no such command: wolfpack ${line}`)
  }
  for (const [, action] of text.matchAll(/wolfpack run ([A-Za-z]+)/g)) if (!commands[action]) throw new Error(`${where}: no such action: ${action}`)
  for (const [, inline] of text.matchAll(/`wolfpack ([a-z-]+)[^`]*`/g)) if (!verbs.has(inline)) throw new Error(`${where}: no such command: wolfpack ${inline}`)
  const spaces = new Set([...toolIds].map(id => id.split('.')[0]))
  for (const [id, space] of text.matchAll(/\b([a-z]+)\.[a-z]+(?:_[a-z]+)*\b(?![\w(/.])/g)) {
    if (spaces.has(space) && !toolIds.has(id) && !/\.(md|json|ts|app|dev|com)$/.test(id)) throw new Error(`${where}: no such tool: ${id}`)
  }
}

const badge = role => `<code class="role ${role}">${role}</code>`
const filter = (label, extra = '') => `<form class="filter" data-filter hidden role="search"><label><span>${label}</span><input type="search" name="q" autocomplete="off" spellcheck="false"></label>${extra}<output></output></form>`

function referencePages({ commandRows, toolRows, cliRows, apiRows }) {
  const sections = rows => [...new Set(rows.map(row => row.section))]
  const make = (name, page) => ({ name: `reference/${name}`, path: `/reference/${name}`, group: 'Reference', kind: 'reference', heading: page.title, ...page })
  return [
    make('cli', {
      title: 'Command line', nav: 'Command line', short: 'Every wolfpack command.', sources: ['docs/CLI.md', 'server/ctl.ts'],
      description: `All ${cliRows.length} forms of the wolfpack command, straight from its own help.`,
      ask: ['Write the wolfpack command that does what I describe next.'],
      intro: 'The installed app gives you `wolfpack`. In a source checkout, `node server/ctl.ts` takes the same commands. Add `--json` for JSON. `@file` reads a value from a file, and `@-` from stdin.',
      html: filter('Filter commands') + sections(cliRows).map(section => `<section data-group><h2 id="${slug(section)}"><a href="#${slug(section)}">${section}</a></h2><dl class="entries">${cliRows.filter(row => row.section === section).map(row => `<div data-entry id="${slug(row.usage.split(/ [[(<-]/)[0])}"><dt><code>${esc(row.usage)}</code></dt><dd>${esc(row.description)}</dd></div>`).join('')}</dl></section>`).join(''),
      md: sections(cliRows).map(section => `## ${section}\n\n${cliRows.filter(row => row.section === section).map(row => `- \`${row.usage}\`: ${row.description}`).join('\n')}`).join('\n\n'),
      toc: sections(cliRows).map(section => ({ id: slug(section), text: section })),
    }),
    make('commands', {
      title: 'Server actions', nav: 'Server actions', short: 'Everything the app can do, with the role it needs.', sources: ['runtime/command-surface.ts', 'server/roles.ts'],
      description: `All ${commandRows.length} actions a client can send to the Wolfpack server, with the device role each one needs.`,
      ask: ['Find the action I need for what I describe next, and show me how to call it.'],
      intro: 'Send one with `wolfpack run <action> --pack "My Pack" --arg key=value`, or over [HTTP](/reference/api). Actions marked *desktop* need this Mac’s own credential. Read-only actions change nothing.',
      html: `${filter('Filter actions', `<label><span>What can this role send?</span><select name="role"><option value="">Any role</option>${roles.map(role => `<option>${role.id}</option>`).join('')}</select></label>`)}<table class="rows"><thead><tr><th scope="col">Action</th><th scope="col">Role</th><th scope="col">Kind</th></tr></thead><tbody>${commandRows.map(row => { const desktop = row.route.includes('desktop'); return `<tr data-entry id="${row.action}" data-role="${desktop ? 'control' : row.role}"><td><code>${row.action}</code></td><td>${desktop ? '<code class="role">desktop</code>' : badge(row.role)}</td><td>${row.read ? 'Read' : 'Write'}</td></tr>` }).join('')}</tbody></table>`,
      md: table(['Action', 'Role', 'Kind', 'Route'], commandRows.map(row => [`\`${row.action}\``, row.role, row.read ? 'read' : 'write', row.route])),
      toc: [],
    }),
    make('tools', {
      title: 'Agent tools', nav: 'Agent tools', short: 'What agents can be allowed to use.', sources: ['runtime/toolkit/contracts.ts', 'docs/Toolkit.md'],
      description: `The ${toolRows.length} built-in tools a Wolfpack agent can be granted, with their arguments and permissions.`,
      ask: ['Which tools should an agent with the role I describe next have, and which should it not?'],
      intro: 'Agents call these, not you. Which ones an agent gets depends on its grants and the task. Extensions add more. Full input schemas are in [tools.json](/reference/tools.json).',
      html: filter('Filter tools') + [...new Set(toolRows.map(row => row.group))].map(group => `<section data-group><h2 id="${group}"><a href="#${group}">${group}</a></h2><dl class="entries">${toolRows.filter(row => row.group === group).map(row => `<div data-entry id="${row.id}"><dt><code>${row.id}</code> <span class="kind">${esc(row.permission)}</span></dt><dd>${rich(row.description)}${row.arguments.length ? `<p class="args">${row.arguments.map(arg => `<code>${arg.name}${arg.required ? '' : '?'}</code>`).join(' ')}</p>` : ''}</dd></div>`).join('')}</dl></section>`).join(''),
      md: toolRows.map(row => `### ${row.id}\n\nPermission: ${row.permission}. Arguments: ${row.arguments.map(arg => `\`${arg.name}${arg.required ? '' : '?'}\``).join(', ') || 'none'}.\n\n${row.description}`).join('\n\n'),
      toc: [],
    }),
    make('api', {
      title: 'HTTP API', nav: 'HTTP API', short: 'Routes, tokens and live events.', sources: ['docs/Server.md', 'server/api.ts'],
      description: 'The Wolfpack server’s HTTP routes: sign in, send an action, follow live events.',
      ask: ['Write a small client that pairs, sends a message and follows live events, refreshing its token correctly.'],
      intro: `On the same Mac, prefer [the command line](/agents). Use HTTP for your own client.

## Three calls that matter

\`\`\`sh
curl "$WOLFPACK_URL/v1/pair" -H "Content-Type: application/json" \\
  -d '{"code":"<from wolfpack pair>","name":"My client"}'
curl "$WOLFPACK_URL/v1/command" -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" -d '{"action":"packs","args":{}}'
curl -N "$WOLFPACK_URL/v1/events" -H "Authorization: Bearer $TOKEN"
\`\`\`

- An access token lasts 15 minutes. On \`token_expired\`, call \`/v1/devices/refresh\` **once** and retry.
- Each refresh token works once. Using an old one again revokes the device.
- Each device can send 240 requests in a burst, refilling at 40 a second. After a 429, wait for \`Retry-After\`.
- \`changed\` events say something moved. Fetch the state again; they aren’t replayed.`,
      html: ['Client routes', 'Console routes'].map((title, index) => `<h2 id="${slug(title)}"><a href="#${slug(title)}">${title}</a></h2>${index ? '<p>These need the Mac’s own credential.</p>' : ''}<dl class="entries">${apiRows.filter(row => row.console === Boolean(index)).map(row => `<div data-entry><dt>${row.routes.map(route => `<code><b>${route.method}</b> ${esc(route.path)}</code>`).join(' ')}</dt><dd>${rich(row.purpose)}</dd></div>`).join('')}</dl>`).join(''),
      md: ['Client routes', 'Console routes'].map((title, index) => `## ${title}\n\n${apiRows.filter(row => row.console === Boolean(index)).map(row => `- ${row.routes.map(route => `\`${route.method} ${route.path}\``).join(', ')}: ${row.purpose}`).join('\n')}`).join('\n\n'),
      toc: ['Three calls that matter', 'Client routes', 'Console routes'].map(text => ({ id: slug(text), text })),
    }),
  ]
}

const absolute = markdown => markdown.replace(/\]\((\/[^)\s]*)\)/g, (_, link) => {
  const [path, hash] = link.split('#')
  const file = /\.[a-z]+$/.test(path) ? path : path === '/' ? '/index.md' : `${path}.md`
  return `](${origin}${file}${hash ? `#${hash}` : ''})`
})

function jsonLd(page, date) {
  const url = `${origin}${page.path}`
  const publisher = { '@type': 'Organization', name: 'Wolfpack', url: 'https://wolfpck.app/', logo: `${origin}/apple-touch-icon.png` }
  const article = page.path === '/'
    ? { '@type': 'WebSite', name: 'Wolfpack docs', url, description: page.description, publisher }
    : { '@type': 'TechArticle', headline: page.title, description: page.description, url, mainEntityOfPage: url, image: `${origin}/og/${page.name.replace('/', '-')}.png`, inLanguage: 'en', ...(date ? { dateModified: date } : {}), author: publisher, publisher, isPartOf: { '@type': 'WebSite', name: 'Wolfpack docs', url: `${origin}/` } }
  const graph = [article]
  if (page.path !== '/') graph.push({ '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Wolfpack docs', item: `${origin}/` }, { '@type': 'ListItem', position: 2, name: page.title, item: url }] })
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')
}

function shell(page, pages, date) {
  const index = pages.indexOf(page)
  const [before, after] = [pages[index - 1], pages[index + 1]]
  const title = page.path === '/' ? 'Wolfpack docs: your team of AI agents on a Mac' : `${page.title} · Wolfpack docs`
  const image = `${origin}/og/${page.name.replace('/', '-')}.png`
  const md = page.path === '/' ? '/index.md' : `${page.path}.md`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(page.description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f8fcff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#101824" media="(prefers-color-scheme: dark)">
<script src="/theme.js"></script>
<link rel="canonical" href="${origin}${page.path}">
<link rel="alternate" type="text/markdown" href="${md}" title="This page as Markdown">
<link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt">
<link rel="preload" href="/instrument-sans.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/brand.css">
<link rel="stylesheet" href="/docs.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:type" content="${page.path === '/' ? 'website' : 'article'}">
<meta property="og:site_name" content="Wolfpack docs">
<meta property="og:title" content="${esc(page.title)}">
<meta property="og:description" content="${esc(page.description)}">
<meta property="og:url" content="${origin}${page.path}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(page.title)}. Wolfpack docs.">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${jsonLd(page, date)}</script>
<script type="module" src="/docs.js"></script>${page.path === '/' ? '\n<script defer src="/wolf-motion.js"></script>' : ''}
</head>
<body class="${page.path === '/' ? 'home' : page.kind}">
<svg width="0" height="0" class="defs" aria-hidden="true"><symbol id="wolf" viewBox="0 0 64 64">${productMarkPathElement('currentColor')}</symbol></svg>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<a class="brand" href="/" aria-label="Wolfpack docs, home"><svg viewBox="0 0 64 64" aria-hidden="true"><use href="#wolf"/></svg><b>Wolfpack</b><span>Docs</span></a>
<button type="button" class="find" data-find hidden><span>Search</span><kbd>⌘K</kbd></button>
<button type="button" class="menu" popovertarget="rail">Menu</button>
</header>
<div class="shell">
<nav id="rail" popover aria-label="Docs">
${groups.map(group => `<section><h2>${group}</h2><ul>${pages.filter(item => item.group === group).map(item => `<li><a href="${item.path}"${item === page ? ' aria-current="page"' : ''}>${esc(item.nav)}</a></li>`).join('')}</ul></section>`).join('\n')}
<p><a href="https://wolfpck.app/">wolfpck.app</a><a href="${github}">GitHub</a></p>
<label class="theme-picker" hidden>Theme <select data-theme-picker><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
</nav>
<main id="main">
<article>
<header class="lead">
${page.path === '/' ? hero : ''}
<h1>${esc(page.heading)}</h1>
<p class="lede">${esc(page.description)}</p>
<div class="reader" role="group" aria-label="Read this page as" data-reader hidden><button type="button" aria-pressed="true" data-view="person">Person</button><button type="button" aria-pressed="false" data-view="agent">Agent</button><span data-size></span></div>
</header>
<div class="prose" data-person>
${page.html}
</div>
<div class="raw" data-agent hidden><div class="code"><pre tabindex="0"><code></code></pre><button type="button" class="copy" data-copy>Copy</button></div></div>
</article>
<section class="deeper" aria-labelledby="deeper" data-ask data-page="${origin}${md}">
<h2 id="deeper">Want more? Ask your agent.</h2>
<p>These pages are short on purpose. Your agent can read this one and take it from there.</p>
<div class="asks">${page.ask.map(ask => `<button type="button" data-question hidden>${esc(ask)}</button>`).join('')}</div>
<label for="prompt">Prompt</label>
<textarea id="prompt" rows="3" spellcheck="false">Read ${origin}${md}. ${esc(page.ask[0])}</textarea>
<div class="send"><button type="button" class="button" data-copy-prompt hidden>Copy prompt</button><a data-open="https://claude.ai/new?q=" href="https://claude.ai/new" rel="noreferrer">Open in Claude</a><a data-open="https://chatgpt.com/?q=" href="https://chatgpt.com/" rel="noreferrer">Open in ChatGPT</a></div>
</section>
<footer>
<nav class="pager" aria-label="Previous and next">${before ? `<a rel="prev" href="${before.path}"><span>Before</span>${esc(before.nav)}</a>` : '<span></span>'}${after ? `<a rel="next" href="${after.path}"><span>Next</span>${esc(after.nav)}</a>` : ''}</nav>
<p>${page.sources.length ? `The long version: ${page.sources.map(source => `<a href="${github}/blob/main/${source}">${source}</a>`).join(', ')}. ` : ''}<a href="${md}">This page as Markdown</a>.</p>
</footer>
</main>
<aside>${page.toc.length > 1 ? `<nav aria-label="On this page" data-toc><h2>On this page</h2><ul>${page.toc.map(item => `<li><a href="#${item.id}">${item.text}</a></li>`).join('')}</ul></nav>` : ''}</aside>
</div>
<dialog id="search" aria-label="Search the docs"><form method="dialog"><input type="search" placeholder="Search guides, commands, tools" aria-label="Search" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="results"><button>Close</button></form><ul id="results" role="listbox" aria-label="Results"></ul><p role="status"></p></dialog>
</body>
</html>
`
}

function drawCard(page) {
  const canvas = createCanvas(1200, 630)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = publicBrand.canvas
  ctx.fillRect(0, 0, 1200, 630)
  ctx.save()
  ctx.translate(830, 190)
  ctx.scale(560 / productMarkBounds.size, 560 / productMarkBounds.size)
  ctx.translate(-productMarkBounds.x, -productMarkBounds.y)
  ctx.fillStyle = publicBrand.mark
  ctx.fill(new Path2D(productMarkPath), 'evenodd')
  ctx.restore()
  ctx.fillStyle = publicBrand.quiet
  ctx.font = '600 30px "Wolfpack Brand"'
  ctx.fillText('Wolfpack docs', 80, 110)
  ctx.fillStyle = publicBrand.ink
  ctx.font = '700 84px "Wolfpack Brand"'
  ctx.letterSpacing = '-3px'
  const lines = ['']
  for (const word of page.heading.split(' ')) {
    const next = `${lines.at(-1)} ${word}`.trim()
    if (ctx.measureText(next).width > 740 && lines.at(-1)) lines.push(word)
    else lines[lines.length - 1] = next
  }
  lines.forEach((line, index) => ctx.fillText(line, 76, 250 + index * 90))
  return canvas.toBuffer('image/png')
}

async function buildImages(output) {
  const images = {}
  mkdirSync(join(output, 'img'), { recursive: true })
  for (const name of ['mason', 'build']) {
    const source = await loadImage(join(repo, 'docs/readme', `${name}.png`))
    const canvas = createCanvas(source.width, source.height)
    canvas.getContext('2d').drawImage(source, 0, 0)
    writeFileSync(join(output, 'img', `${name}.webp`), canvas.toBuffer('image/webp', 86))
    images[`/img/${name}.webp`] = { width: source.width, height: source.height }
  }
  return images
}

const changed = file => {
  try { return execFileSync('git', ['log', '-1', '--format=%cs', '--', file], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' }
}

export async function buildDocs(output) {
  mkdirSync(join(output, 'reference'), { recursive: true })
  mkdirSync(join(output, 'og'), { recursive: true })
  const names = readdirSync(join(here, 'content')).filter(name => name.endsWith('.md')).map(name => name.slice(0, -3))
  for (const name of names) if (!order.includes(name)) throw new Error(`Add ${name} to the page order`)
  const data = { commandRows: commandReference(), toolRows: toolReference(), cliRows: cliReference(), apiRows: apiReference() }
  if (data.cliRows.length < 40 || data.apiRows.length < 30) throw new Error('The CLI help or API table no longer parses')
  const verbs = new Set(data.cliRows.flatMap(row => [row.verb, row.usage.split(/ [[(<-]/)[0]]))
  const toolIds = new Set(data.toolRows.map(row => row.id))

  const images = await buildImages(output)
  const guides = order.map(readPage)
  const pages = [...guides, ...referencePages(data)]
  for (const page of pages) page.short ??= page.description.match(/^.+?[.:](?=\s|$)/)[0].replace(/:$/, '.')
  const demos = demoSet({ ...data, pages })
  for (const trail of trails) for (const [, , , tool] of trail.steps) if (tool && !toolIds.has(tool)) throw new Error(`The ${trail.id} example names a missing tool: ${tool}`)

  const links = new Set([...pages.map(page => page.path), '/llms.txt', '/llms-full.txt', '/skill.md', '/reference/commands.json', '/reference/tools.json', '/reference/cli.json', ...Object.keys(images)])
  for (const page of pages) {
    const body = page.body ?? page.intro
    if (page.kind === 'guide') checkClaims(body, verbs, toolIds, page.name)
    for (const [, link] of body.matchAll(/\]\((\/[^)#\s]*)/g)) if (!links.has(link)) throw new Error(`${page.name}: broken link ${link}`)
    for (const source of body.split(`${github}/blob/main/`).slice(1).map(rest => rest.match(/^[^)#\s]+/)[0])) if (!existsSync(join(repo, source))) throw new Error(`${page.name}: missing source ${source}`)
    for (const source of page.sources) if (!existsSync(join(repo, source))) throw new Error(`${page.name}: missing source ${source}`)
    const { html, toc } = render(body, images)
    page.html = html.replace(/<!-- demo:([a-z]+) -->/g, (_, name) => demos[name].html()) + (page.html ?? '')
    page.toc ??= toc
    const plain = body.replace(/<!-- demo:([a-z]+) -->/g, (_, name) => demos[name].md())
    page.markdown = absolute(`# ${page.heading}\n\n> ${page.description}\n\n${plain}${page.md ? `\n\n${page.md}` : ''}\n\n---\n\n${page.sources.length ? `Sources: ${page.sources.map(source => `${github}/blob/main/${source}`).join(', ')}\n` : ''}All pages: ${origin}/llms.txt\n`)
  }

  const write = (path, text) => { mkdirSync(dirname(join(output, path)), { recursive: true }); writeFileSync(join(output, path), text) }
  const json = value => `${JSON.stringify(value)}\n`
  GlobalFonts.registerFromPath(fontFile, 'Wolfpack Brand')
  const sitemap = []
  for (const page of pages) {
    const date = changed(page.kind === 'guide' ? `site/docs/content/${page.name}.md` : page.sources.at(0))
    write(`${page.name}.html`, shell(page, pages, date))
    write(`${page.name}.md`, page.markdown)
    write(`og/${page.name.replace('/', '-')}.png`, drawCard(page))
    sitemap.push(`<url><loc>${origin}${page.path}</loc>${date ? `<lastmod>${date}</lastmod>` : ''}</url>`)
  }

  const lost = { name: '404', path: '/404', group: '', kind: 'guide', title: 'Not here', heading: 'The trail goes cold.', description: 'There’s no page at this address. Search, or start from the overview.', nav: '', sources: [], ask: ['Find the page I was looking for in the Wolfpack docs.'], toc: [], html: '<p><a href="/">Back to the overview</a></p>' }
  write('404.html', shell(lost, [...pages, lost], '').replace('<link rel="canonical" href="https://docs.wolfpck.app/404">', '<meta name="robots" content="noindex">').replaceAll('/404.md', '/index.md'))

  const skill = readFileSync(join(here, 'skill.md'), 'utf8')
  checkClaims(skill, verbs, toolIds, 'skill.md')
  write('skill.md', skill)
  write('llms.txt', `# Wolfpack\n\n> ${guides[0].description}\n\nWolfpack runs on a Mac with Apple silicon. Operate it with the \`wolfpack\` command on that Mac. If you are an agent, read ${origin}/agents.md first. These docs are also a read-only MCP server at ${origin}/mcp.\n\n${groups.map(group => `## ${group}\n\n${pages.filter(page => page.group === group).map(page => `- [${page.title}](${origin}${page.path === '/' ? '/index' : page.path}.md): ${page.description}`).join('\n')}`).join('\n\n')}\n\n## Optional\n\n- [All guides in one file](${origin}/llms-full.txt)\n- [Installable skill](${origin}/skill.md)\n- [CLI as JSON](${origin}/reference/cli.json)\n- [Server actions as JSON](${origin}/reference/commands.json)\n- [Agent tools as JSON, with input schemas](${origin}/reference/tools.json)\n- [Source code](${github})\n`)
  write('llms-full.txt', guides.map(page => page.markdown.replace(/\n---\n[\s\S]*$/, '').trim()).join('\n\n---\n\n') + `\n\n---\n\nReference: ${origin}/reference/cli.md, ${origin}/reference/commands.md, ${origin}/reference/tools.md, ${origin}/reference/api.md\n`)
  write('reference/cli.json', json(data.cliRows))
  write('reference/commands.json', json(data.commandRows.map(({ words: _, ...row }) => row)))
  write('reference/tools.json', json(data.toolRows))
  write('pages.json', json(pages.map(page => ({ path: page.path, title: page.title, description: page.description }))))

  const clean = text => text.replace(/```\w*\n?|[*`>#|]|\]\([^)]*\)|\[|---/g, ' ').replace(/\s+/g, ' ').trim()
  const entries = []
  for (const page of guides) {
    const parts = page.markdown.replace(/\n---\n[\s\S]*$/, '').split(/\n(?=## )/)
    parts.forEach((part, index) => {
      const title = index ? part.match(/^## (.+)/)[1] : page.title
      entries.push({ kind: 'guide', title, page: page.title, url: index ? `${page.path}#${slug(title)}` : page.path, text: clean(index ? part.replace(/^## .+/, '') : part.replace(/^# .+/, '')) })
    })
  }
  for (const page of pages.filter(item => item.kind === 'reference')) entries.push({ kind: 'reference', title: page.title, page: 'Reference', url: page.path, text: page.description })
  for (const row of data.cliRows) entries.push({ kind: 'cli', title: `wolfpack ${row.usage.split(/ [[(<-]/)[0]}`, page: 'Command line', url: `/reference/cli#${slug(row.usage.split(/ [[(<-]/)[0])}`, text: row.description })
  for (const row of data.toolRows) entries.push({ kind: 'tool', title: row.id, page: 'Agent tools', url: `/reference/tools#${row.id}`, text: row.description.slice(0, 260) })
  for (const row of data.commandRows) entries.push({ kind: 'action', title: row.action, page: 'Server actions', url: `/reference/commands#${row.action}`, text: `Needs ${row.role}. ${row.read ? 'Read-only' : 'Changes state'}.` })
  write('search.json', json(entries))

  write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemap.join('\n')}\n</urlset>\n`)
  write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`)
  write('speculation.json', json({ prefetch: [{ where: { and: [{ href_matches: '/*' }, { not: { href_matches: '/*.*' } }] }, eagerness: 'moderate' }] }))
  write('brand.css', readFileSync(join(here, '../public/brand.css')))
  write('theme.js', `document.documentElement.classList.add('js');\naddEventListener('pagereveal', event => { event.viewTransition?.ready.catch(() => {}); event.viewTransition?.finished.catch(() => {}) });\n${readFileSync(join(here, '../public/theme.js'), 'utf8')}`)
  write('wolf-motion.js', readFileSync(join(here, '../public/wolf-motion.js')))
  write('docs.css', `${Object.entries(coats).map(([name, [coat]]) => `.coat-${name} { color: ${coat}; }`).join('\n')}\n${readFileSync(join(here, 'assets/docs.css'), 'utf8')}\n${heroStyle}`)
  for (const name of ['docs.js', 'search.js']) copyFileSync(join(here, 'assets', name), join(output, name))
  copyFileSync(fontFile, join(output, 'instrument-sans.woff2'))
  write('favicon.svg', mark)
  const icon = createCanvas(180, 180)
  const ctx = icon.getContext('2d')
  ctx.fillStyle = publicBrand.canvas
  ctx.fillRect(0, 0, 180, 180)
  ctx.translate(22, 22)
  ctx.scale(136 / productMarkBounds.size, 136 / productMarkBounds.size)
  ctx.translate(-productMarkBounds.x, -productMarkBounds.y)
  ctx.fillStyle = publicBrand.mark
  ctx.fill(new Path2D(productMarkPath), 'evenodd')
  write('apple-touch-icon.png', icon.toBuffer('image/png'))
  return pages
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = join(here, 'dist')
  rmSync(output, { recursive: true, force: true })
  const pages = await buildDocs(output)
  console.log(`Built ${pages.length} pages in ${output}`)
}
