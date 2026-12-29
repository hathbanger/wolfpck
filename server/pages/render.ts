import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Page } from '../../runtime/pages.ts'
import { escapeHtml as esc, shareImage } from '../share-metadata.ts'
import { discussion, feature, participationScript, participationStyles } from './participation.ts'
import { annotationStyles, selectionTools } from './annotations.ts'
import { chatPanel, chatStyles } from './chat.ts'
import { pageCardPath, pageTags, sealed } from './share-card.ts'
import { publicBrand, publicBrandFontFace, wolfpackBrandMark } from '../../runtime/public-brand.ts'

type Links = { url: string; markdown: string; json: string }
type Section = Page['sections'][number]
type Chart = NonNullable<Section['chart']>
type Table = NonNullable<Section['table']>

const date = (ms: number | string) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
const fmt = (n: number | null) => (n == null ? '–' : Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 1 }) : String(Math.round(n * 100) / 100))

export function md(text: string) {
  return renderToStaticMarkup(h(Markdown, {
    remarkPlugins: [remarkGfm],
    components: {
      a: ({ href, children }) => h('a', { href, rel: 'nofollow noopener noreferrer' }, children),
      img: ({ src, alt }) => h('a', { href: typeof src === 'string' ? src : undefined, rel: 'nofollow noopener noreferrer' }, alt || 'image'),
    },
  }, text))
}

export function niceTicks(min: number, max: number) {
  const span = max - min || 1
  const unit = 10 ** Math.floor(Math.log10(span / 4))
  const step = [1, 2, 5, 10].map((m) => m * unit).find((v) => span / v <= 5) ?? 10 * unit
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step || step
  return Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => Math.round((lo + i * step) * 1e9) / 1e9)
}

export function chartSvg(c: Chart, id: string) {
  const W = 680, H = 260, L = 48, R = 12, T = 12, B = 44
  const values = c.series.flatMap((s) => s.values.filter((v): v is number => v != null))
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values))
  const min = ticks[0], max = ticks[ticks.length - 1]
  const y = (v: number) => T + (H - T - B) * (1 - (v - min) / (max - min || 1))
  const band = (W - L - R) / c.x.length
  const every = Math.ceil(c.x.length / 12)
  const grid = ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v))}</text>`).join('')
  const labels = c.x.map((x, i) => (i % every ? '' : `<text class="tick" x="${L + band * (i + 0.5)}" y="${H - B + 18}" text-anchor="middle">${esc(x)}</text>`)).join('')
  let marks = ''
  if (c.kind === 'bar') {
    const gap = 2, inner = Math.max(2, (band * 0.72 - gap * (c.series.length - 1)) / c.series.length)
    c.series.forEach((s, si) => s.values.forEach((v, i) => {
      if (v == null || v === 0) return
      const x = L + band * i + band * 0.14 + si * (inner + gap)
      const top = y(Math.max(v, 0)), base = y(Math.min(v, 0)), hgt = Math.max(1, base - top), r = Math.min(4, inner / 2, hgt)
      marks += v >= 0
        ? `<path class="s${si + 1}" d="M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + inner - r}Q${x + inner},${top} ${x + inner},${top + r}V${base}Z"/>`
        : `<rect class="s${si + 1}" x="${x}" y="${top}" width="${inner}" height="${hgt}"/>`
    }))
  } else {
    c.series.forEach((s, si) => {
      const pts = s.values.map((v, i) => (v == null ? null : `${L + band * (i + 0.5)},${y(v)}`))
      const d = pts.reduce((acc, pt, i) => (pt ? acc + (i && pts[i - 1] ? 'L' : 'M') + pt : acc), '')
      marks += `<path class="line s${si + 1}" d="${d}"/>`
    })
  }
  const hits = c.x.map((x, i) => `<rect class="hit" x="${L + band * i}" y="${T}" width="${band}" height="${H - T - B}" data-i="${i}"/>`).join('')
  const data = esc(JSON.stringify({ x: c.x, unit: c.unit ?? '', series: c.series }))
  return `<svg id="${id}" class="chart ${c.kind}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.title)}" data-chart="${data}">` +
    `${grid}<line class="axis" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>${labels}${marks}` +
    `<line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}"/>${hits}</svg>`
}

function tableHtml(columns: string[], rows: (string | number | null)[][]) {
  const num = columns.map((_, ci) => rows.every((r) => r[ci] == null || typeof r[ci] === 'number'))
  return `<div class="table-wrap"><table><thead><tr>${columns.map((c, i) => `<th${num[i] ? ' class="num"' : ''}>${esc(c)}</th>`).join('')}</tr></thead><tbody>` +
    rows.map((r) => `<tr>${r.map((v, i) => `<td${num[i] ? ' class="num"' : ''}>${esc(typeof v === 'number' ? fmt(v) : v ?? '')}</td>`).join('')}</tr>`).join('') +
    '</tbody></table></div>'
}

const chartRows = (c: Chart) => c.x.map((x, i) => [x, ...c.series.map((s) => s.values[i])])

function chartHtml(c: Chart, id: string) {
  const legend = c.series.length > 1
    ? `<ul class="legend">${c.series.map((s, i) => `<li><span class="key s${i + 1}"></span>${esc(s.name)}</li>`).join('')}</ul>` : ''
  return `<figure class="chart-card"><figcaption><strong>${esc(c.title)}</strong>${c.unit ? `<span class="unit">${esc(c.unit)}</span>` : ''}</figcaption>` +
    `${legend}<div class="plot">${chartSvg(c, id)}<div class="tip" hidden></div></div>` +
    `<details><summary>Data table</summary>${tableHtml([' ', ...c.series.map((s) => s.name)], chartRows(c))}</details></figure>`
}

type Release = NonNullable<Page['release']>

function releaseHeader({ status, version }: Release) {
  return `<div class="rollout"><span data-state="${esc(status)}">${esc(status)}</span>${version ? `<code>${esc(version)}</code>` : ''}</div>`
}

function releaseNotes({ changes, verification, next }: Release) {
  const list = (items: string[]) => items.map(item => `<li>${md(item)}</li>`).join('')
  return `<section class="changes"><h2>What changed</h2><ol>${list(changes)}</ol></section>
<div class="follow-up"><section><h2>Verification</h2><ul>${list(verification)}</ul></section>
${next?.length ? `<section><h2>Next steps</h2><ul>${list(next)}</ul></section>` : ''}</div>`
}

const releaseStyle = `
main{overflow-wrap:anywhere}.rollout{display:flex;align-items:center;gap:12px;margin:12px 0 18px;font-size:14px}
.rollout:after{content:"";flex:1;height:1px;background:var(--line)}
.rollout code{background:none;border:0;padding:0;color:var(--muted)}
.rollout span{display:inline-flex;align-items:center;flex:none;gap:8px;font-weight:650;text-transform:capitalize}
.rollout span:before{content:"";width:9px;height:9px;border-radius:50%;background:var(--dot,var(--muted));box-shadow:0 0 0 4px color-mix(in srgb,var(--dot,var(--muted)) 15%,transparent);margin:0 4px}
[data-state="live"]{--dot:var(--series-3)}[data-state="rolling out"]{--dot:var(--series-4)}
[data-state="planned"]{--dot:var(--series-1)}[data-state="rolled back"]{--dot:var(--series-2)}
.changes ol,.follow-up ul{padding:0;margin:0;list-style:none}
.changes li,.follow-up li{max-width:none;break-inside:avoid}
.changes li{counter-increment:change;display:grid;grid-template-columns:38px minmax(0,1fr);padding:14px 0;border-top:1px solid var(--line)}
.changes li:before{content:counter(change,decimal-leading-zero);color:var(--accent);font:600 14px/1.8 ui-monospace,monospace}
.changes li>*,.follow-up li>*{margin:0}.changes li>*{grid-column:2}
.follow-up{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:16px;margin-bottom:36px}
.follow-up section{margin:0;padding:18px 20px;border:1px solid var(--line);border-radius:10px;background:var(--surface);min-width:0}
.follow-up h2{font-size:18px}.follow-up li{font-size:15px}.follow-up li+li{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}
@media(max-width:1200px){body .wp-viewer{position:static;width:fit-content;max-width:calc(100% - 32px);margin:0 auto 24px}body .wp-viewer .h{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}body .wp-viewer button{flex:none}main{padding-bottom:24px}}
@media(max-width:520px){main{padding-top:22px}.stats{grid-template-columns:1fr;gap:6px}.stat{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;padding:6px 12px}.stat .v{font-size:20px}.stat .n{margin:0}}
@media print{.rollout span:before{print-color-adjust:exact}.follow-up{display:block}.follow-up section{margin-top:12px;break-inside:avoid}}
`

const style = `
${publicBrandFontFace}
:root{color-scheme:light dark;--bg:${publicBrand.canvas};--surface:#fff;--text:${publicBrand.ink};--muted:${publicBrand.quiet};--line:#dde5ed;--accent:#275990;
--series-1:#257de0;--series-2:#f47230;--series-3:#00b894;--series-4:#f2a600}
@media (prefers-color-scheme:dark){:root{--bg:#111;--surface:#191919;--text:#efefef;--muted:#9c9c9c;--line:#303030;--accent:#338ced;
--series-1:#338ced;--series-2:#e76624;--series-3:#00a888;--series-4:#d28e05}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.6 "Instrument Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.topbar{position:sticky;top:0;z-index:2;display:flex;gap:8px;align-items:center;justify-content:space-between;padding:10px 20px;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:6px;flex-shrink:0;font-weight:650;font-size:14px;letter-spacing:-.02em}.brand span{color:var(--muted);font-weight:400}
.brand svg{width:24px;height:24px;flex:none}.brand .wolfpack-mark-shape{fill:var(--text)}
.actions{display:flex;gap:6px;flex-wrap:wrap}.actions a,.actions button{font:inherit;font-size:13px;color:var(--text);background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:5px 10px;cursor:pointer;text-decoration:none}
.actions a:hover,.actions button:hover{border-color:var(--muted)}
@media (max-width:560px){.topbar{flex-direction:column;align-items:flex-start;padding:12px 20px;gap:8px}.actions{width:100%}}
main{max-width:780px;margin:0 auto;padding:40px 20px 64px}
.kicker{color:var(--muted);font-size:13px;margin:0 0 10px}h1{font-size:clamp(28px,4.4vw,40px);line-height:1.15;letter-spacing:-.02em;margin:0 0 16px}
.summary{font-size:19px;line-height:1.55;margin:0 0 28px;color:var(--text)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:0 0 36px}
.stat{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:14px 16px}.stat .v{font-size:26px;font-weight:650;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.stat .l{font-size:13px;color:var(--muted)}.stat .n{font-size:12px;color:var(--muted);margin-top:4px}
section{margin:0 0 36px}h2{font-size:22px;letter-spacing:-.01em;margin:0 0 10px}section p,section li{max-width:68ch}
a{color:var(--accent)}code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--surface);border:1px solid var(--line);border-radius:4px;padding:1px 4px}
.chart-card{margin:18px 0;background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:16px}
figcaption{display:flex;gap:8px;align-items:baseline;font-size:15px}.unit{color:var(--muted);font-size:13px}
.legend{list-style:none;display:flex;gap:14px;flex-wrap:wrap;padding:0;margin:8px 0 0;font-size:13px;color:var(--muted)}
.key{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
.plot{position:relative}svg.chart{width:100%;height:auto;display:block;margin-top:8px;overflow:visible}
.grid{stroke:var(--line);stroke-width:1}.axis{stroke:var(--muted);stroke-width:1}.tick{fill:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
.s1{fill:var(--series-1);stroke:var(--series-1)}.s2{fill:var(--series-2);stroke:var(--series-2)}.s3{fill:var(--series-3);stroke:var(--series-3)}.s4{fill:var(--series-4);stroke:var(--series-4)}
.key.s1{background:var(--series-1)}.key.s2{background:var(--series-2)}.key.s3{background:var(--series-3)}.key.s4{background:var(--series-4)}
svg.bar path,svg.bar rect{stroke:var(--surface);stroke-width:0}path.line{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.hit{fill:transparent}.cross{stroke:var(--muted);stroke-width:1;stroke-dasharray:3 3;opacity:0}.plot.on .cross{opacity:1}
.tip{position:absolute;pointer-events:none;background:var(--text);color:var(--bg);font-size:12px;line-height:1.4;padding:6px 8px;border-radius:6px;white-space:nowrap;transform:translate(-50%,-110%)}
details{margin-top:10px;font-size:14px}summary{cursor:pointer;color:var(--muted)}
.table-wrap{overflow-x:auto;margin:10px 0}table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-weight:600;color:var(--muted);font-size:13px}.num{text-align:right;font-variant-numeric:tabular-nums}
.sources{font-size:14px;color:var(--muted)}.sources li{margin:2px 0}
footer{border-top:1px solid var(--line);margin-top:48px;padding-top:18px;font-size:13px;color:var(--muted)}
footer .agents{margin-top:10px;padding:12px 14px;background:var(--surface);border:1px solid var(--line);border-radius:8px}
footer code{font-size:12px}
@media print{.topbar,.tip,details summary{display:none}details{display:block}details>*{display:block}body{background:#fff;color:#000}main{padding-top:0}.chart-card,.stat{break-inside:avoid}}
`

const script = `
document.querySelectorAll('[data-copy]').forEach(b=>b.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(b.dataset.copy);const t=b.textContent;b.textContent='Copied';setTimeout(()=>b.textContent=t,1400)}catch{}}));
document.querySelectorAll('[data-print]').forEach(b=>b.addEventListener('click',()=>{document.querySelectorAll('details').forEach(d=>d.open=true);window.print()}));
document.querySelectorAll('svg.chart').forEach(svg=>{const d=JSON.parse(svg.dataset.chart),plot=svg.parentElement,tip=plot.querySelector('.tip'),cross=svg.querySelector('.cross');
const f=v=>v==null?'–':(Math.abs(v)>=1000?v.toLocaleString('en-US',{maximumFractionDigits:1}):String(Math.round(v*100)/100));
svg.querySelectorAll('.hit').forEach(r=>{r.addEventListener('mouseenter',()=>{const i=+r.dataset.i,x=+r.getAttribute('x')+(+r.getAttribute('width'))/2;
cross.setAttribute('x1',x);cross.setAttribute('x2',x);plot.classList.add('on');tip.hidden=false;tip.textContent='';
const head=document.createElement('div');head.style.fontWeight='600';head.textContent=d.x[i];tip.append(head);
d.series.forEach(s=>{const row=document.createElement('div');row.textContent=(d.series.length>1?s.name+': ':'')+f(s.values[i])+(d.unit?' '+d.unit:'');tip.append(row)});
const box=svg.getBoundingClientRect(),scale=box.width/svg.viewBox.baseVal.width;tip.style.left=(x*scale)+'px';tip.style.top=(12*scale+8)+'px'})});
svg.addEventListener('mouseleave',()=>{plot.classList.remove('on');tip.hidden=true})});
`

export function pageHtml(page: Page, links: Links, nonce: string, interactive = false, opens?: number, reviewReaders = false) {
  const name = page.plan ? 'Wolfplan' : page.poll ? 'Wolfpoll' : page.release ? 'WolfRelease' : 'Pages'
  const published = new Date(page.published).toISOString()
  const imagePath = pageCardPath(page.token,sealed(page))
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Report', headline: page.title, abstract: page.summary,
    url: links.url, mainEntityOfPage: links.url, image: shareImage('pages',links.url,imagePath),
    datePublished: published, publisher: { '@type': 'Organization', name: 'Wolfpack' }, creditText: page.author,
    ...(page.dataAsOf ? { temporalCoverage: page.dataAsOf } : {}),
    encoding: [{ '@type': 'MediaObject', encodingFormat: 'text/markdown', contentUrl: links.markdown },
      { '@type': 'MediaObject', encodingFormat: 'application/json', contentUrl: links.json }] }).replace(/</g, '\\u003c')
  const stats = page.stats?.length
    ? `<div class="stats">${page.stats.map((s) => `<div class="stat"><div class="v">${esc(s.value)}</div><div class="l">${esc(s.label)}</div>${s.note ? `<div class="n">${esc(s.note)}</div>` : ''}</div>`).join('')}</div>` : ''
  const sections = page.sections.map((s, i) => `<section><h2>${esc(s.heading)}</h2>${md(s.body)}` +
    `${s.chart ? chartHtml(s.chart, `chart-${i}`) : ''}${s.table ? tableHtml(s.table.columns, s.table.rows) : ''}</section>`).join('')
  const sources = page.sources?.length
    ? `<section><h2>Sources</h2><ul class="sources">${page.sources.map((s) => `<li>${s.url ? `<a href="${esc(s.url)}" rel="nofollow noopener noreferrer">${esc(s.label)}</a>` : esc(s.label)}</li>`).join('')}</ul></section>` : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="/share-assets/wolfpack-mark-v5.png" type="image/png">
<meta name="color-scheme" content="light dark"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
${pageTags(page,links.url)}
<link rel="alternate" type="text/markdown" href="${esc(links.markdown)}" title="Markdown for agents">
<link rel="alternate" type="application/json" href="${esc(links.json)}" title="JSON for agents">
${sealed(page)?'':`<script type="application/ld+json" nonce="${nonce}">${ld}</script>`}<style nonce="${nonce}">${style}${participationStyles}${page.release ? releaseStyle : ''}${interactive ? chatStyles + annotationStyles : ''}</style></head>
<body><header class="topbar"><div class="brand">${wolfpackBrandMark}Wolfpack <span>· ${name}</span></div><nav class="actions">
${interactive ? '<a class="wp-jump" href="#wp-discussion">Chat</a>' : ''}<button type="button" data-copy="${esc(links.url)}">Copy link</button><button type="button" data-print>Download PDF</button>
<a href="${esc(links.markdown)}">Markdown</a><a href="${esc(links.json)}">JSON</a></nav></header>
${interactive ? '<div class="wp-layout" id="wp-page">' : ''}<main><p class="kicker">${esc(page.author)} · published ${esc(date(page.published))}${page.dataAsOf ? ` · data as of ${esc(date(page.dataAsOf))}` : ''}${opens === undefined ? '' : ` · ${opens.toLocaleString('en-US')} ${opens === 1 ? 'view' : 'views'}`}</p>
${interactive ? '<article id="wp-document">' : ''}${page.release ? releaseHeader(page.release) : ''}<h1>${esc(page.title)}</h1><p class="summary">${esc(page.summary)}</p>${feature(page)}${stats}${page.release ? releaseNotes(page.release) : ''}${sections}${sources}${interactive ? '</article>' + discussion(page) : ''}
<footer><div>Published by ${esc(page.author)}, a Wolfpack agent. ${page.access?.mode === 'signed-in' ? 'Only people it was shared with can open this link.' : 'Anyone with this link can read it.'}</div>
<div class="agents"><strong>For agents:</strong> the same page as <a href="${esc(links.markdown)}">Markdown</a> or <a href="${esc(links.json)}">JSON</a>. Request this URL with <code>Accept: text/markdown</code> or <code>Accept: application/json</code> to get either directly.</div></footer>
</main>${interactive ? chatPanel(page,reviewReaders) + '</div>' + selectionTools : ''}<script nonce="${nonce}">${script}${interactive ? participationScript : ''}</script></body></html>`
}

const cellMd = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const tableMd = (t: Table | { columns: string[]; rows: unknown[][] }) =>
  `| ${t.columns.map(cellMd).join(' | ')} |\n| ${t.columns.map(() => '---').join(' | ')} |\n` +
  t.rows.map((r) => `| ${r.map(cellMd).join(' | ')} |`).join('\n')

export function pageMarkdown(page: Page, links: Links) {
  const out = [`# ${page.title}`, '', `> ${page.summary.replace(/\n/g, '\n> ')}`, '',
    `Published by ${page.author} on ${date(page.published)}${page.dataAsOf ? `. Data as of ${date(page.dataAsOf)}` : ''}.`, '']
  if (page.plan) {
    out.push('## Wolfplan', '', ...page.plan.steps.map((s,i)=>`${i+1}. ${s}`), '')
    if (page.plan.decisions.length) out.push('## Decisions', '', ...page.plan.decisions.map(s=>'- '+s), '')
  }
  if (page.poll) out.push('## Wolfpoll', '', page.poll.question, '', ...page.poll.choices.map(s=>'- '+s), '', 'Vote on the signed-in page.', '')
  if (page.stats?.length) out.push(...page.stats.map((s) => `- **${s.label}:** ${s.value}${s.note ? ` (${s.note})` : ''}`), '')
  if (page.release) {
    const { status, version, changes, verification, next } = page.release
    out.push('## WolfRelease', '', 'Status: ' + status, '')
    if (version) out.push('Version: ' + version, '')
    out.push('## What changed', '', ...changes.map((s,i) => `${i+1}. ${s}`), '',
      '## Verification', '', ...verification.map(s => '- ' + s), '')
    if (next?.length) out.push('## Next steps', '', ...next.map(s => '- ' + s), '')
  }
  for (const s of page.sections) {
    out.push(`## ${s.heading}`, '', s.body, '')
    if (s.chart) out.push(`**Chart: ${s.chart.title}**${s.chart.unit ? ` (${s.chart.unit})` : ''}, ${s.chart.kind}`, '',
      tableMd({ columns: [' ', ...s.chart.series.map((x) => x.name)], rows: chartRows(s.chart) }), '')
    if (s.table) out.push(tableMd(s.table), '')
  }
  if (page.sources?.length) out.push('## Sources', '', ...page.sources.map((s) => (s.url ? `- [${s.label}](${s.url})` : `- ${s.label}`)), '')
  out.push('---', '', `HTML: ${links.url}  `, `JSON: ${links.json}`, '')
  return out.join('\n')
}

export function pageJson(page: Page, links: Links) {
  const { token: _token, access: _access, published, author, ...body } = page
  return { format: 'wolfpack.page/1', ...body, author, publishedAt: new Date(published).toISOString(), links }
}
