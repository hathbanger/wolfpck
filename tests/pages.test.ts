import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadImage } from '@napi-rs/canvas'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { listPages, publishPage, revokePage } from '../runtime/pages.ts'
import { sessionAllows, type Principal } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { router } from '../server/http.ts'
import { shareAssetRoutes } from '../server/share-metadata.ts'
import { funnelUrl } from '../server/daemon.ts'
import { niceTicks, pageHtml, pageJson, pageMarkdown } from '../server/pages/render.ts'
import { pageRoutes, pageStore } from '../server/pages/routes.ts'
import { tempDir } from './fixtures/pack.ts'

const model = { provider: 'ollama', model: 'fixture' } as const

const report = {
  title: 'Failed builds, last 24h: <script>alert(1)</script>',
  summary: 'Seven builds failed, most on one flaky desktop proof. The rest stopped on tool input errors that now retry by themselves.',
  stats: [{ label: 'Failed builds', value: '7', note: 'of 41 started' }, { label: 'Retried', value: '15' }],
  sections: [
    {
      heading: 'When they failed',
      body: 'Failures cluster after the **22:12** restart.\n\n<img src=x onerror=alert(2)>\n\n[run log](https://github.com/org/repo/actions)',
      chart: { kind: 'bar' as const, title: 'Failures per hour', unit: 'builds', x: ['20:00', '21:00', '22:00'], series: [{ name: 'Failed', values: [1, 2, 4] }, { name: 'Retried', values: [0, 3, 12] }] },
    },
    {
      heading: 'Who they are',
      body: 'Grouped by cause.',
      table: { columns: ['Cause', 'Builds'], rows: [['team.consult input | success', 5], ['No closing PR', 2]] },
    },
  ],
  sources: [{ label: 'Wolfpack Pack database', url: 'https://example.com/source' }],
  dataAsOf: '2026-12-12T00:10:00Z',
}

function pack() {
  const root = mkdtempSync(join(tmpdir(), 'pages-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Pages')
  const thread = p.agent('Tally', 'Triage', 'T', model)
  const member = p.one('select owner from threads where id=?', thread).owner as string
  return { root, p, member }
}

test('an agent publishes a page that lists with public links and disappears when revoked', (t) => {
  const { root, p, member } = pack()
  t.after(() => { p.db.close(); rmSync(root, { recursive: true, force: true }) })
  process.env.WOLFPACK_PAGE_BASE = 'https://box.tail9.ts.net'
  t.after(() => { delete process.env.WOLFPACK_PAGE_BASE })
  const page = publishPage(p, member, null, report)
  assert.match(page.token, /^[a-f0-9]{48}$/)
  assert.equal(page.url, `https://box.tail9.ts.net/p/${page.token}`)
  assert.equal(page.markdown, page.url + '.md')
  assert.equal(page.json, page.url + '.json')
  const listed = listPages(p)
  assert.equal(listed.length, 1)
  assert.equal(listed[0].author, 'Tally')
  assert.equal(listPages(p, randomUUID()).length, 0)
  assert.equal(revokePage(p, page.token), true)
  assert.equal(listPages(p).length, 0)
})

test('a page refuses credentials and malformed charts', (t) => {
  const { root, p, member } = pack()
  t.after(() => { p.db.close(); rmSync(root, { recursive: true, force: true }) })
  assert.throws(() => publishPage(p, member, null, { ...report, summary: 'The deploy used token ghp_abcdefghijklmnopqrstuvwxyz0123456789 for twenty minutes.' }), /credential-like text/)
  const bad = structuredClone(report)
  bad.sections[0].chart!.series[0].values = [1, 2]
  assert.throws(() => publishPage(p, member, null, bad), /one value per x label/)
  assert.equal(p.rows('select 1 from pages').length, 0)
})

test('every format escapes agent text and carries the same data', () => {
  const page = { ...report, token: 'a'.repeat(48), author: 'Tally <b>', published: Date.parse('2026-12-12T00:12:00Z') }
  const links = { url: 'https://x.ts.net/p/' + 'a'.repeat(48), markdown: 'https://x.ts.net/p/' + 'a'.repeat(48) + '.md', json: 'https://x.ts.net/p/' + 'a'.repeat(48) + '.json' }
  const html = pageHtml(page, links, 'NONCE')
  assert.doesNotMatch(html, /<script>alert/)
  assert.doesNotMatch(html, /<img/)
  assert.doesNotMatch(html, /Tally <b>/)
  assert.match(html, /<h1>Failed builds, last 24h: &#60;script&#62;alert\(1\)&#60;\/script&#62;<\/h1>/)
  assert.doesNotMatch(html, /V217/)
  assert.equal((html.match(/<script(?![^>]*nonce="NONCE")/g) ?? []).length, 0)
  assert.equal((html.match(/<style(?![^>]*nonce="NONCE")/g) ?? []).length, 0)
  assert.match(html, /<link rel="alternate" type="text\/markdown"/)
  assert.match(html, /<meta property="og:title" content="Failed builds[^"<]+&#60;script&#62;/)
  assert.ok(html.includes(`<meta property="og:image" content="${links.url}/card-v6.jpg">`))
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/)
  assert.ok(html.includes(`<link rel="canonical" href="${links.url}">`))
  assert.match(html, /<meta property="article:published_time" content="2026-12-12T00:12:00.000Z">/)
  assert.match(html, /"@type":"Report"/)
  assert.match(html, /<svg id="chart-0" class="chart bar"/)
  assert.match(html, /<details><summary>Data table<\/summary>/)
  assert.match(html, /rel="nofollow noopener noreferrer"/)
  const md = pageMarkdown(page, links)
  assert.match(md, /^# Failed builds/)
  assert.match(md, /\| 22:00 \| 4 \| 12 \|/)
  assert.match(md, /team\.consult input \\\| success/)
  assert.match(md, /- \*\*Failed builds:\*\* 7 \(of 41 started\)/)
  const json = pageJson(page, links)
  assert.equal(json.format, 'wolfpack.page/1')
  assert.equal(json.publishedAt, '2026-12-12T00:12:00.000Z')
  assert.deepEqual(json.sections[0].chart?.series[1].values, [0, 3, 12])
  assert.equal('token' in json, false)
})

test('the public port serves HTML, Markdown and JSON by link and hides revoked pages', async (t) => {
  const { root, p, member } = pack()
  const store = pageStore(join(root, 'packs'))
  const server = createServer(router([...shareAssetRoutes(), ...pageRoutes(store, () => 'https://box.tail9.ts.net')]))
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => { server.close(); store.close(); p.db.close(); rmSync(root, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const { token } = publishPage(p, member, null, report)
  const html = await fetch(`${base}/p/${token}`)
  assert.equal(html.status, 200)
  assert.match(html.headers.get('content-type')!, /text\/html/)
  const csp = html.headers.get('content-security-policy')!
  assert.match(csp, /default-src 'none'/)
  assert.match(csp, /font-src 'self'/)
  const font = await fetch(`${base}/share-assets/instrument-sans-v1.woff2`)
  assert.equal(font.headers.get('content-type'), 'font/woff2')
  assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0,4).toString(), 'wOF2')
  assert.equal((await fetch(`${base}/share-assets/wolfpack-mark-v5.png`)).headers.get('content-type'), 'image/png')
  assert.equal((await fetch(`${base}/share-assets/unknown.woff2`)).status,404)
  const nonce = csp.match(/'nonce-([^']+)'/)![1]
  const body = await html.text()
  assert.match(body, new RegExp(`<script nonce="${nonce.replace(/[+/=]/g, '\\$&')}">`))
  assert.match(body, /Copy link/)
  assert.equal(html.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.match(html.headers.get('link')!, /rel="alternate"; type="text\/markdown"/)
  const md = await fetch(`${base}/p/${token}.md`)
  assert.match(md.headers.get('content-type')!, /text\/markdown/)
  assert.match(await md.text(), new RegExp(`HTML: https://box.tail9.ts.net/p/${token}`))
  const negotiated = await fetch(`${base}/p/${token}`, { headers: { accept: 'application/json' } })
  assert.equal((await negotiated.json()).title, report.title)
  assert.equal((await fetch(`${base}/p/${'b'.repeat(48)}`)).status, 404)
  assert.equal((await fetch(`${base}/p/../packs`)).status, 404)
  revokePage(p, token)
  assert.equal((await fetch(`${base}/p/${token}.json`)).status, 404)
})

test('agent-written preview copy appears in the unfurl and its revocable JPEG', async t => {
  const {root,p,member} = pack()
  const store = pageStore(join(root,'packs'))
  const server = createServer(router(pageRoutes(store,() => 'https://pages.wolfpck.dev')))
  await new Promise<void>(ok => server.listen(0,'127.0.0.1',ok))
  t.after(() => { server.close(); store.close(); p.db.close(); rmSync(root,{recursive:true,force:true}) })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const preview = {title:'Why builds failed after the restart',description:'Seven failures clustered after 22:12. One desktop check accounted for most of them.'}
  const {token} = publishPage(p,member,null,{...report,preview})
  const head = await (await fetch(`${base}/p/${token}`)).text()
  assert.ok(head.includes(`<meta property="og:title" content="${preview.title}">`))
  assert.ok(head.includes(`<meta name="twitter:description" content="${preview.description}">`))
  assert.ok(head.includes(`<meta property="og:image" content="https://pages.wolfpck.dev/p/${token}/card-v6.jpg">`))
  assert.match(head, /<h1>Failed builds, last 24h:/)
  const card = `${base}/p/${token}/card-v6.jpg`
  const image = await fetch(card)
  assert.equal(image.headers.get('content-type'),'image/jpeg')
  assert.equal(image.headers.get('cache-control'),'no-store')
  const rendered = await loadImage(Buffer.from(await image.arrayBuffer()))
  assert.equal(rendered.width,1200)
  assert.equal(rendered.height,630)
  assert.equal((await fetch(card,{method:'HEAD'})).headers.get('content-length'),image.headers.get('content-length'))
  const old = publishPage(p,member,null,report)
  const oldImage = await fetch(`${base}/p/${old.token}/card-v2.jpg`)
  assert.equal(oldImage.status,200)
  assert.notDeepEqual(Buffer.from(await oldImage.arrayBuffer()),Buffer.from(await (await fetch(card)).arrayBuffer()))
  assert.ok(revokePage(p,token))
  assert.equal((await fetch(card)).status,404)
  assert.equal((await fetch(card,{method:'HEAD'})).status,404)
})

test('the Page card renderer recovers in the same process when artwork becomes available', async t => {
  const project = join(import.meta.dirname,'..')
  const fixture = tempDir(t, 'wolfpack-card-recovery-')
  for (const dir of ['server/pages','server/share-assets','runtime']) mkdirSync(join(fixture,dir),{recursive:true})
  for (const file of ['server/pages/share-card.ts','server/share-metadata.ts','server/share-assets/wolfpack-pages-art-v5.jpg','server/share-assets/instrument-sans-v1.woff2','runtime/public-brand.ts','runtime/wolf-mark.ts','runtime/product-mark.ts']) {
    copyFileSync(join(project,file),join(fixture,file))
  }
  symlinkSync(join(project,'node_modules'),join(fixture,'node_modules'),'dir')
  const renderer = await import(pathToFileURL(join(fixture,'server/pages/share-card.ts')).href)
  await assert.rejects(() => renderer.pageCard(renderer.defaultPagePreview))
  copyFileSync(join(project,'server/share-assets/wolfpack-mark-v5.png'),join(fixture,'server/share-assets/wolfpack-mark-v5.png'))
  const image = await loadImage(await renderer.pageCard(renderer.defaultPagePreview))
  assert.deepEqual([image.width,image.height],[1200,630])
})

test('chart ticks land on whole steps', () => {
  assert.deepEqual(niceTicks(0, 5), [0, 1, 2, 3, 4, 5])
  assert.deepEqual(niceTicks(0, 12), [0, 5, 10, 15])
  assert.deepEqual(niceTicks(0, 0.3), [0, 0.1, 0.2, 0.3])
  assert.deepEqual(niceTicks(-4, 9), [-5, 0, 5, 10])
})

test('Tailscale Funnel addresses come from the machine DNS name', () => {
  assert.equal(funnelUrl({ Self: { DNSName: 'andrews-macbook-pro.tail9c1971.ts.net.' } }), 'https://andrews-macbook-pro.tail9c1971.ts.net')
  assert.equal(funnelUrl({}), undefined)
})

test('every agent session may publish pages; owners and app drafts may not', () => {
  const base: Principal = { actor: 'agent', member: 'm', session: 's', run: 'r', root: 'o', guard: () => {}, audience: [], privateAccess: true }
  assert.equal(sessionAllows(base, 'pages.publish'), true)
  assert.equal(sessionAllows(base, 'pages.list'), true)
  for (const session of [{ privateAccess: false }, { scheduled: true }, { goalRecipient: true }, { council: true },
    { issueBuild: { task: 't', url: 'u', repository: 'r' } }, { batchReview: { url: 'u', head: 'h' } }, { reviewId: 'r' },
    { care: { watch: 'w', url: 'u', task: 't' } }, { monitorAssist: true }])
    assert.equal(sessionAllows({ ...base, ...session }, 'pages.publish'), true, JSON.stringify(session))
  assert.equal(sessionAllows({ ...base, actor: 'owner' }, 'pages.publish'), false)
  assert.equal(sessionAllows({ ...base, appDraft: 'a' }, 'pages.publish'), false)
  assert.equal(sessionAllows({ ...base, buildConversation: true }, 'pages.publish'), false)
})

test('an owner-chat agent publishes through the toolkit and reads the page back over HTTP', async (t) => {
  const { root, p, member } = pack()
  const store = pageStore(join(root, 'packs'))
  const server = createServer(router(pageRoutes(store, () => undefined)))
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => { server.close(); store.close(); p.db.close(); rmSync(root, { recursive: true, force: true }) })
  const thread = p.one('select id from threads where owner=? and peer is null', member).id
  const task = p.tx(()=>acceptConversationMessage(p,thread,randomUUID(),'Publish a public Wolfpack Page about yesterday’s failed builds.',{connectedOwner:true})).id
  p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
  const segment = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", segment, thread, task)
  const caller = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
  const preview = {title:'Why builds failed after the restart',description:'Most failures came from a flaky desktop check.'}
  const published = await invoke(p, caller, 'pages.publish', {...report,preview})
  assert.equal(published.outcome, 'ok', published.summary)
  const data = published.data as { token: string; url: string }
  assert.equal(p.one('select task from pages where token=?', data.token).task, task)
  const listed = await invoke(p, caller, 'pages.list', { mine: true })
  assert.equal((listed.data as { pages: unknown[] }).pages.length, 1)
  const refused = await invoke(p, caller, 'pages.publish', { ...report, sections: [{ heading: 'Keys', body: 'Bearer abcdefghijklmnopqrstuvwxyz' }] })
  assert.notEqual(refused.outcome, 'ok')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const md = await (await fetch(`${base}/p/${data.token}.md`)).text()
  assert.match(md, /^# Failed builds/)
  const page = await (await fetch(`${base}/p/${data.token}`)).text()
  assert.ok(page.includes(`<meta property="og:title" content="${preview.title}">`))
  assert.ok(page.includes(`<meta name="twitter:description" content="${preview.description}">`))
})

test('every agent can read its Pack history with read-only SQL, without credentials', async (t) => {
  const { root, p, member } = pack()
  t.after(() => { p.db.close(); rmSync(root, { recursive: true, force: true }) })
  publishPage(p, member, null, report)
  const thread = p.one('select id from threads where owner=? and peer is null', member).id
  const task = p.message(thread, 'How many tasks ran today?')
  p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
  const segment = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", segment, thread, task)
  const caller = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
  const schema = await invoke(p, caller, 'pack.schema', {})
  assert.equal(schema.outcome, 'ok', schema.summary)
  assert.ok((schema.data as { tables: { table: string }[] }).tables.some((x) => x.table === 'tasks'))
  const pages = await invoke(p, caller, 'pack.schema', { table: 'pages' })
  assert.deepEqual((pages.data as any).tables[0].columns.find((c: any) => c.name === 'token'), { name: 'token', type: 'TEXT', primaryKey: true, hidden: true })
  const counted = await invoke(p, caller, 'pack.query', { sql: "select state, count(*) n from tasks group by state" })
  assert.equal(counted.outcome, 'ok', counted.summary)
  assert.ok((counted.data as any).rows.some((r: any) => r.state === 'running' && r.n === 1))
  const hidden = await invoke(p, caller, 'pack.query', { sql: 'with x as (select token, upper(token) u, title from pages) select * from x' })
  assert.deepEqual((hidden.data as any).rows, [{ token: null, u: null, title: report.title }])
  const canary = 'fixture_unresolved_name_canary'
  const recover = await invoke(p, caller, 'pack.query', { sql: 'select ' + canary + ' from pages' })
  assert.equal(recover.outcome, 'failed')
  const {repair} = recover.data as {repair:{issue:string;table:string;columns:string[]}}
  assert.equal(repair.issue, 'missing_column')
  assert.equal(repair.table, 'pages')
  assert.ok(repair.columns.includes('title'))
  assert.ok(!repair.columns.includes('token'))
  assert.ok(!JSON.stringify(recover).includes(canary))
  const failure = p.one('select detail from toolkit_failures where invocation=?',recover.id)
  assert.match(failure.detail, /revise and retry/)
  assert.ok(!failure.detail.includes(canary))
  const corrected = await invoke(p, caller, 'pack.query', { sql: 'select title from pages' })
  assert.deepEqual((corrected.data as any).rows, [{title:report.title}])
  const misspelled = await invoke(p, caller, 'pack.query', { sql: 'select state from taskss' })
  assert.equal(misspelled.outcome, 'failed')
  assert.equal((misspelled.data as any).repair.issue, 'missing_table')
  assert.ok((misspelled.data as any).repair.matchingTables.includes('tasks'))
  const complex = await invoke(p, caller, 'pack.query', {
    sql: 'select t.status from tasks t join events e on t.id=e.task',
  })
  assert.equal(complex.outcome, 'failed')
  assert.deepEqual(complex.data, {repair:{issue:'missing_column',next:{tool:'pack.schema',input:{}}}})
  const other = new Pack(join(root,'packs'),randomUUID(),'Unrelated')
  other.run('create table query_other_pack_only (fixture text)')
  other.db.close()
  const outside = await invoke(p, caller, 'pack.query', { sql: 'select * from query_other_pack_onl' })
  assert.equal(outside.outcome, 'failed')
  assert.deepEqual(outside.data, {repair:{issue:'missing_table',next:{tool:'pack.schema',input:{}}}})
  p.run('insert into kit_denials values(?,?)', caller.member, 'pack.schema')
  const deniedRepair = await invoke(p, caller, 'pack.query', { sql: 'select status from tasks' })
  assert.equal(deniedRepair.outcome, 'failed')
  assert.equal(deniedRepair.data, null)
  assert.equal((await invoke(p, caller, 'pack.query', {sql:'select state from tasks'})).outcome, 'ok')
  p.run('delete from kit_denials where member=? and resource=?', caller.member, 'pack.schema')
  for (const sql of ["delete from pages", "select 1; delete from pages", "select * from pragma_table_info('pages')", "select load_extension('x')", "attach 'x' as y"]) {
    const refused = await invoke(p, caller, 'pack.query', { sql })
    assert.notEqual(refused.outcome, 'ok', sql)
    assert.equal(refused.data, null, sql)
  }
  assert.equal(p.rows('select 1 from pages').length, 1)
  const capped = await invoke(p, caller, 'pack.query', { sql: 'with recursive n(i) as (select 1 union all select i+1 from n where i < 1000) select i from n', limit: 5 })
  assert.equal((capped.data as any).rows.length, 5)
  assert.equal((capped.data as any).truncated, true)
})

test('the chat opens Wolfpack page links', async () => {
  const { externalEvidenceUrl } = await import('../runtime/toolkit/evidence-url.ts')
  const token = 'a'.repeat(48)
  for (const url of [`http://127.0.0.1:57835/p/${token}`, `https://andrews-macbook-pro.tail9c1971.ts.net/p/${token}.md`, `https://sheryl-x.ngrok-free.dev/p/${token}.json`])
    assert.equal(externalEvidenceUrl(url), true, url)
  for (const url of [`http://127.0.0.1:57835/v1/command`, `http://localhost:1/p/${token}`, `https://evil.com/p/${token}`, `http://127.0.0.1:57835/p/${token}/../x`])
    assert.equal(externalEvidenceUrl(url), false, url)
})

test('Workshop owner can unpublish only the exact requested Page; older Pages remain reachable by cursor', async t => {
  const dir=mkdtempSync(join(tmpdir(),'workshop-pages-'))
  const packs=new Set<Pack>()
  const {createWorkshop, developmentCheckout, connectWorkshop}=await import('../runtime/workshop/workspace.ts')
  const p=createWorkshop(dir,packs,developmentCheckout)
  connectWorkshop(packs)
  const {installReviews}=await import("../runtime/workshop/reviews.ts");installReviews(p)
  const thread=p.agent('Page tester','Test Pages','P',model)
  const member=p.one('select owner from threads where id=?',thread).owner
  const store=pageStore(dir)
  const server=createServer(router(pageRoutes(store,()=>undefined)))
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok))
  t.after(()=>{server.close();store.close();for(const pack of packs)pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const pages=Array.from({length:52},()=>publishPage(p,member,null,report))
  const target=pages[0].token
  const task=acceptConversationMessage(p,thread,randomUUID(),'Unpublish Page '+target,{peopleOwner:true,connectedOwner:true},true).id
  p.run("update tasks set state='running' where id=?",task)
  const run=randomUUID();p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,thread,task)
  const caller=agentPrincipal(p,p.one('select * from tasks where id=?',task),run)
  const first=await invoke(p,caller,'pages.list',{limit:50})
  const rows=(first.data as {pages:{token:string}[]}).pages
  const last=await invoke(p,caller,'pages.list',{limit:50,before:rows.at(-1)!.token})
  assert.equal(new Set([...rows,...(last.data as {pages:{token:string}[]}).pages].map(r=>r.token)).size,52)
  assert.equal(sessionAllows({...caller,workshopMember:false},'pages.unpublish'),false)
  assert.equal(sessionAllows({...caller,workHandoff:true},'pages.unpublish'),false)
  const wrong=await invoke(p,caller,'pages.unpublish',{token:pages[1].token});assert.equal(wrong.outcome,'denied',wrong.summary)
  const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/p/`
  assert.equal((await fetch(url+target)).status,200)
  const done=await invoke(p,caller,'pages.unpublish',{token:target});assert.equal(done.outcome,'ok',done.summary)
  for(const suffix of ['','.md','.json'])assert.equal((await fetch(url+target+suffix)).status,404)
  assert.equal((await fetch(url+pages[1].token)).status,200)
})
