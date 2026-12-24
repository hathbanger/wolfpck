import assert from 'node:assert/strict'
import { existsSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import test from 'node:test'
import { callTool } from '../server/console/tools.ts'
import { routeLabel } from '../server/http.ts'
import { packStats } from '../server/pack-stats.ts'
import { telemetry } from '../server/telemetry.ts'
import { telemetryStore } from '../server/telemetry-store.ts'
import { darwinAvailable, parseVmStat, systemMemory } from '../server/system-memory.ts'
import { Pack } from '../runtime/store.ts'
import { exited, launch, serverEnv, wolfpackd } from './fixtures/wolfpackd.ts'
import { tempDir } from './fixtures/pack.ts'
import { seedCloudUsage } from './fixtures/cloud-usage.ts'
import {setPackEnabled} from '../runtime/extensions/install.ts'

test('telemetry aggregates latency, keeps per-second timelines and nests spans', async (t) => {
  const tel = await telemetry({ version: 'test' })
  t.after(() => tel.close())
  for (const ms of [1, 2, 3, 4, 100]) tel.record('demo.duration', ms, { op: 'a' })
  tel.record('demo.duration', 7, { op: 'b' }, true)
  const [a] = tel.series('demo.duration').filter((s) => s.labels.op === 'a')
  assert.equal(a.count, 5)
  assert.equal(a.p50, 3)
  assert.equal(a.max, 100)
  assert.equal(a.perMinute, 5)
  assert.equal(tel.series('demo.duration').find((s) => s.labels.op === 'b')!.errors, 1)
  const line = tel.timeline('demo.duration', undefined, 5)
  assert.equal(line.length, 5)
  assert.equal(line.at(-1)!.count, 6)
  await tel.span('outer', {}, () => tel.timed('inner.duration', { k: 'v' }, async () => 1, 'inner'))
  await assert.rejects(tel.timed('inner.duration', { k: 'v' }, async () => { throw Error('boom') }, 'inner'))
  const recent = tel.spans(10)
  const outer = recent.find((x) => x.name === 'outer')!
  const inner = recent.find((x) => x.name === 'inner' && x.status !== 'error')!
  const failed = recent.find((x) => x.name === 'inner' && x.status === 'error')!
  assert.equal(failed.status, 'error')
  assert.equal(failed.error, 'boom')
  assert.equal(inner.parentId, outer.spanId, 'child spans attach to the active span')
  assert.equal(tel.series('inner.duration')[0].errors, 1)
  let n = 0
  tel.gauge('demo.gauge', () => ++n)
  tel.sample()
  tel.sample()
  assert.deepEqual(tel.gaugeHistory('demo.gauge').map(([, v]) => v), [1, 2])
})

test('telemetry rolls series and gauges up into minutes that survive a reopen', async (t) => {
  const dir = tempDir(t, 'wp-telemetry-')
  const file = join(dir, 'telemetry.sqlite')
  const first = await telemetry({ version: 'test', store: file })
  for (const ms of [1, 2, 3, 4, 100]) first.record('demo.duration', ms, { op: 'a' })
  first.record('demo.duration', 7, { op: 'b' }, true)
  first.count('demo.calls', { op: 'a' }, 3)
  let n = 0
  first.gauge('demo.gauge', () => (n += 2))
  first.sample()
  first.sample()
  await first.close()

  const second = await telemetry({ version: 'test', store: file })
  t.after(() => second.close())
  const a = second.series('demo.duration').find((s) => s.labels.op === 'a')!
  assert.equal(a.count, 5)
  assert.equal(a.p50, 3)
  assert.equal(a.max, 100)
  assert.equal(second.series('demo.duration').find((s) => s.labels.op === 'b')!.errors, 1)
  assert.equal(second.series('demo.calls')[0].count, 3)
  second.record('demo.duration', 5, { op: 'a' })
  assert.equal(second.series('demo.duration').find((s) => s.labels.op === 'a')!.count, 6)
  const minutes = second.minuteTimeline('demo.duration', undefined, 3600)
  assert.equal(minutes.reduce((sum, b) => sum + b.count, 0), 6)
  assert.equal(minutes.reduce((sum, b) => sum + b.errors, 0), 1)
  assert.ok(minutes.every((b) => b.t % 60 === 0))
  assert.equal(second.minuteTimeline('demo.duration', { op: 'b' }, 3600).reduce((sum, b) => sum + b.count, 0), 1)
  const [[, avg]] = second.gaugeMinutes('demo.gauge', 3600)
  assert.equal(avg, 3)
  assert.equal(second.stored()?.retentionDays, 7)
})

test('the telemetry store prunes minutes and series past retention', (t) => {
  const dir = tempDir(t, 'wp-telemetry-')
  const store = telemetryStore(join(dir, 'telemetry.sqlite'), { keepSeconds: 3600 })
  t.after(() => store.close())
  const now = 10_000_000_000
  const old = now - 7200_000
  const row = (key: string, t: number) => ({ key, t: Math.floor(t / 60000) * 60, count: 1, errors: 0, sum: 1, max: 1 })
  const totals = (key: string) => ({ key, name: 'x', labels: JSON.stringify({ k: key }), unit: 'ms', count: 1, errors: 0, sum: 1, max: 1, samples: [1] })
  store.write({ totals: [totals('old')], minutes: [row('old', old)], gauges: [{ name: 'g', unit: '1', t: Math.floor(old / 60000) * 60, n: 1, sum: 1, min: 1, max: 1 }] }, old)
  store.write({ totals: [totals('new')], minutes: [row('new', now)], gauges: [{ name: 'g', unit: '1', t: Math.floor(now / 60000) * 60, n: 1, sum: 2, min: 2, max: 2 }] }, now)
  store.prune(now)
  assert.deepEqual(store.totals().map((s) => s.key), ['new'])
  assert.equal(store.minutes('x', undefined, 0, now).length, 1)
  assert.deepEqual(store.gaugeMinutes('g', 0, now).map(([, v]) => v), [2])
})

test('console history and series survive a wolfpackd restart', async (t) => {
  const root = tempDir(t, 'wolfpackd-telemetry-')
  const get = async (port: number, path: string) => {
    const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: 'Bearer ' + token } })
    assert.equal(res.status, 200)
    return res.json()
  }
  const commands = async (port: number) =>
    ((await get(port, '/v1/console/series?name=wolfpack.command.duration')) as { labels: { action: string }; count: number }[]).find((s) => s.labels.action === 'version')?.count ?? 0
  const before = launch(root, serverEnv)
  t.after(() => before.child.kill('SIGKILL'))
  const { port } = await before.listening
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  for (let i = 0; i < 4; i++)
    await fetch(`http://127.0.0.1:${port}/v1/command`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'version', args: {} }) })
  assert.equal(await commands(port), 4)
  while (!(await get(port, '/v1/console/gauges/process.memory.rss?seconds=60')).length) await new Promise((r) => setTimeout(r, 100))
  before.child.kill('SIGTERM')
  await exited(before.child)

  const after = launch(root, serverEnv)
  t.after(async () => {
    after.child.kill('SIGTERM')
    await exited(after.child)
  })
  const next = await after.listening
  assert.equal(await commands(next.port), 4)
  const history = await get(next.port, '/v1/console/history?seconds=3600')
  assert.equal(history.step, 60)
  assert.ok(history.timelines.commands.reduce((sum: number, b: { count: number }) => sum + b.count, 0) >= 4)
  assert.ok(history.gauges['process.memory.rss'].length >= 1)
  const overview = await get(next.port, '/v1/console/overview')
  assert.equal(overview.server.telemetry.file, join(root, 'server', 'telemetry.sqlite'))
})

const vmStat = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   135478.
Pages active:                                1640427.
Pages inactive:                              1610249.
Pages speculative:                             28556.
Pages throttled:                                   0.
Pages wired down:                             351875.
Pages purgeable:                               22611.
"Translation faults":                      351143343.
File-backed pages:                           1434797.
Pages occupied by compressor:                 371058.
Swapouts:                                          0.
`

test('macOS available memory counts free, inactive, speculative and purgeable pages', async () => {
  const stat = parseVmStat(vmStat)!
  assert.equal(stat.pageSize, 16384)
  assert.equal(stat.pages['pages inactive'], 1610249)
  assert.equal(stat.pages['translation faults'], 351143343)
  assert.equal(darwinAvailable(stat), (135478 + 1610249 + 28556 + 22611) * 16384)
  assert.equal(parseVmStat('garbage'), undefined)
  assert.equal(darwinAvailable({ pageSize: 4096, pages: { 'pages active': 1 } }), undefined)

  const calls: string[] = []
  const mem = systemMemory({ platform: 'darwin', run: async (file) => (calls.push(file), file.endsWith('vm_stat') ? vmStat : '2\n') })
  await mem.ready
  mem.stop()
  assert.deepEqual(calls.sort(), ['/usr/bin/vm_stat', '/usr/sbin/sysctl'])
  assert.equal(mem.available(), (135478 + 1610249 + 28556 + 22611) * 16384)
  assert.equal(mem.pressure(), 2)

  const linux = systemMemory({ platform: 'linux', run: async () => { throw Error('not called') } })
  await linux.ready
  assert.ok(linux.available() > 0)
  assert.equal(linux.pressure(), undefined)
})

test('route labels collapse parameters', () => {
  assert.equal(routeLabel(/^\/v1\/devices\/([0-9a-f-]{36})$/), '/v1/devices/:id')
  assert.equal(routeLabel(/^\/healthz$/), '/healthz')
  assert.equal(routeLabel(/^\/v1\/console\/packs\/([0-9a-f-]{36})\/tables\/([\w]+)$/), '/v1/console/packs/:id/tables/:id')
})

test('Pack stats count every table and the SQL console stays read-only', (t) => {
  const dir = tempDir(t, 'wp-stats-')
  const id = crypto.randomUUID()
  const pack = new Pack(dir, id, 'Stats')
  pack.agent('Tally', 'Review', 'T', { provider: 'ollama', model: 'fixture' })
  pack.db.close()
  const stats = packStats(dir)
  const s = stats.stat(id)
  assert.equal(s.name, 'Stats')
  assert.ok(s.tables.length > 100)
  assert.equal(s.tables.find((x) => x.name === 'agents')!.rows, 1)
  assert.equal(stats.query(id, 'select count(*) n from agents').rows[0].n, 1)
  for (const bad of ['delete from agents', "attach database '/etc/passwd' as x", 'pragma table_info(agents)', 'select 1; delete from agents', 'insert into agents default values'])
    assert.throws(() => stats.query(id, bad), /read-only/, bad)
  assert.throws(() => stats.query(id, 'with x as (select 1) delete from agents'), /readonly|read-only|attempt to write/i)
  assert.equal(stats.query(id, 'select count(*) n from agents').rows[0].n, 1)
  assert.throws(() => stats.stat('../../etc'), /No such Pack/)
})

test('assistant tools stay inside the checkout and away from secrets', async () => {
  const deps = {} as Parameters<typeof callTool>[2]
  const ctx = { approve: async () => {}, afterTurn: () => {}, signal: new AbortController().signal }
  await assert.rejects(callTool('read_file', { path: '../../etc/passwd' }, deps, ctx), /inside the Wolfpack checkout|does not exist/)
  await assert.rejects(callTool('read_file', { path: 'node_modules/zod/package.json' }, deps, ctx), /generated or vendored/)
  await assert.rejects(callTool('read_file', { path: '.env' }, deps, ctx), /secrets|does not exist/)
  await assert.rejects(callTool('git', { command: 'push' }, deps, ctx), /Invalid input/)
  await assert.rejects(callTool('git', { command: 'show', args: ['HEAD; rm -rf /'] }, deps, ctx), /needs a commit/)
  await assert.rejects(callTool('nope', {}, deps, ctx), /Unknown tool/)
  const file = (await callTool('read_file', { path: 'package.json', limit: 3 }, deps, ctx)) as { text: string; totalLines: number }
  assert.match(file.text, /^1\t\{/)
  assert.ok(file.totalLines > 3)
})

test('the console API is authenticated and reports the live server', async (t) => {
  const s = await wolfpackd(t)
  const pack = await s.command('createPack', { name: 'Console' })
  await s.command('packs')
  const get = (path: string, token = s.token) => fetch(s.url + path, { headers: { authorization: 'Bearer ' + token } })
  assert.equal((await get('/v1/console/overview', 'wrong')).status, 401)
  const post = (path: string, body: unknown, token = s.token) =>
    fetch(s.url + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const { code } = await (await post('/v1/pairing-codes', {})).json()
  const phone = await (await post('/v1/pair', { code, name: 'Phone' }, '')).json()
  for (const path of ['/v1/console/overview', '/v1/console/agent/chats', '/v1/console/agent/approvals', '/v1/console/logs'])
    assert.equal((await get(path, phone.token)).status, 403, path)
  assert.equal((await post('/v1/console/agent', { message: 'hi' }, phone.token)).status, 403)
  symlinkSync(join(s.root, 'absent-browser-lock'), join(s.root, 'SingletonCookie'))
  const o = await (await get('/v1/console/overview')).json()
  assert.equal(o.server.runtime, 'ready')
  assert.equal(typeof o.disk.SingletonCookie, 'number')
  assert.ok(o.gauges.some((g: { name: string }) => g.name === 'process.cpu.percent'))
  assert.ok(o.commands.some((c: { labels: { action: string } }) => c.labels.action === 'createPack'))
  assert.equal(o.packs[0].name, 'Console')
  const q = await fetch(`${s.url}/v1/console/packs/${pack}/query`, { method: 'POST', headers: { authorization: 'Bearer ' + s.token, 'content-type': 'application/json' }, body: JSON.stringify({ sql: 'select name from pack' }) })
  assert.deepEqual((await q.json()).rows, [{ name: 'Console' }])
  const traces = await (await get('/v1/console/traces?limit=50')).json()
  assert.ok(traces.some((x: { name: string }) => x.name === 'command createPack'))
  const page = await fetch(s.url + '/console/')
  assert.ok(page.status === 200 || page.status === 404)
  if (page.status === 200) assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/)
  const logs = await (await get('/v1/console/logs?limit=10')).json()
  assert.ok(Array.isArray(logs))
  assert.equal(readFileSync(join(s.root, 'server', 'control.token'), 'utf8').trim(), s.token)
})

test('the usage API reports billed spend and API-equivalent value, and the price table persists', async (t) => {
  const s = await wolfpackd(t)
  const pack = await s.command('createPack', { name: 'Spend' })
  const get = async (path: string, token = s.token) => fetch(s.url + path, { headers: { authorization: 'Bearer ' + token } })
  const post = (path: string, body: unknown, token = s.token) =>
    fetch(s.url + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const db = new DatabaseSync(join(s.root, 'packs', pack, 'state.sqlite'))
  db.exec('pragma busy_timeout=5000')
  const insert = db.prepare(`insert into model_usage(id,at,surface,provider,model,tier,input,cached,output,reasoning,total,outcome,measured,cost) values(?,?,?,?,?,'standard',?,?,?,?,?,'ok',1,?)`)
  insert.run(randomUUID(), Date.now() - 60_000, 'task', 'anthropic', 'claude-opus-5-5', 1_000_000, 500_000, 100_000, 40_000, 1_100_000, null)
  insert.run(randomUUID(), Date.now() - 60_000, 'handoff', 'codex-account', 'gpt-6.2-sol', 2_000_000, 1_000_000, 10_000, 2_000, 2_010_000, null)
  insert.run(randomUUID(), Date.now() - 60_000, 'chat', 'openrouter', 'qwen/qwen-4-max', 1_000, 0, 10, 0, 1_010, 0.25)
  db.close()
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)

  const before = await (await get('/v1/console/usage?hours=24')).json()
  near(before.totals.billed, (500_000 * 4 + 500_000 * 0.2 + 100_000 * 20) / 1e6 + 0.25)
  assert.equal(before.totals.equivalent, 0)
  assert.equal(before.totals.unpriced, 2_010_000)
  for (const level of ['byModel', 'byMember', 'bySurface', 'byTier', 'byPack', 'series', 'topTasks'])
    for (const row of before[level]) for (const f of ['billed', 'equivalent', 'unpriced']) assert.equal(typeof row[f], 'number', `${level}.${f}`)
  assert.equal(before.byModel.find((m: { provider: string }) => m.provider === 'codex-account').billing, 'subscription')
  near(before.spend.today.billed, before.totals.billed)
  near(before.spend.month.billed, before.totals.billed)
  assert.equal(before.spend.week.unpriced, 2_010_000)
  assert.equal(before.budget, null)

  const prices = await (await get('/v1/console/prices')).json()
  assert.equal(prices.path, join(s.root, 'server', 'prices.json'))
  assert.ok(prices.prices.some((p: { model: string; source: string }) => p.model === 'claude-sonnet-5-5' && p.source === 'default'))
  assert.equal(prices.billing['codex-account'], 'subscription')

  const bad = await post('/v1/console/prices', { prices: { 'codex-account': { 'gpt-6.2-sol': { input: -1, cached: 0, output: 1 } } } })
  assert.equal(bad.status, 400)
  assert.match((await bad.json()).error, /input/)
  assert.equal(existsSync(join(s.root, 'server', 'prices.json')), false)
  const { code } = await (await post('/v1/pairing-codes', {})).json()
  const phone = await (await post('/v1/pair', { code, name: 'Phone' }, '')).json()
  assert.equal((await get('/v1/console/prices', phone.token)).status, 403)
  assert.equal((await post('/v1/console/prices', { monthlyBudgetUsd: 1 }, phone.token)).status, 403)

  const saved = await post('/v1/console/prices', { prices: { 'codex-account': { 'gpt-6.2-sol': { input: 1, cached: 0.1, output: 8 } } }, monthlyBudgetUsd: 1 })
  assert.equal(saved.status, 200)
  assert.equal((await saved.json()).monthlyBudgetUsd, 1)
  assert.equal(JSON.parse(readFileSync(join(s.root, 'server', 'prices.json'), 'utf8')).prices['codex-account']['gpt-6.2-sol'].output, 8)

  const after = await (await get('/v1/console/usage?hours=24')).json()
  near(after.totals.billed, before.totals.billed)
  near(after.totals.equivalent, (1_000_000 * 1 + 1_000_000 * 0.1 + 10_000 * 8) / 1e6)
  assert.equal(after.totals.unpriced, 0)
  near(after.byPack[0].equivalent, after.totals.equivalent)
  assert.equal(after.budget.exceeded, true)
  near(after.budget.billedMonth, after.totals.billed)
  // The gauge is sampled on a timer, so it can briefly report the value from before the rows existed.
  let gauge: { value?: number } | undefined
  const sampled = () => Math.abs((gauge?.value ?? NaN) - after.totals.billed) < 1e-9
  for (let i = 0; i < 50 && !sampled(); i++) {
    gauge = ((await (await get('/v1/console/overview')).json()).gauges as { name: string; value?: number }[]).find((g) => g.name === 'wolfpack.spend.billed_month_usd')
    if (!sampled()) await new Promise((r) => setTimeout(r, 100))
  }
  near(gauge!.value!, after.totals.billed)
  const logs = await (await get('/v1/console/logs?contains=budget_exceeded')).json()
  assert.equal(logs.length, 1)
  assert.equal(logs[0].budgetUsd, 1)
})

test('owner operating cost ledger and usage rollup include Workshop and Command Center', async t=>{
  const s=await wolfpackd(t)
  const normal=await s.command('createPack',{name:'Cost Project'})
  const workshop=await s.command('workshopAlpha')
  const center=await s.command('commandCenterSetup')
  const headers={authorization:'Bearer '+s.token,'content-type':'application/json'}
  const get=(path:string,token=s.token)=>fetch(s.url+path,{headers:{authorization:'Bearer '+token}})
  const post=(path:string,body:unknown,token=s.token)=>fetch(s.url+path,{method:'POST',headers:{...headers,authorization:'Bearer '+token},body:JSON.stringify(body)})
  for(const pack of [normal,workshop.pack,center.pack]) {
    const db=new DatabaseSync(join(s.root,'packs',pack,'state.sqlite'))
    db.exec('pragma busy_timeout=5000')
    db.prepare(`insert into model_usage(id,at,surface,provider,model,tier,input,cached,output,reasoning,total,outcome,measured,cost) values(?,?,?,?,?,'standard',?,?,?,?,?,'ok',1,?)`)
      .run(randomUUID(),Date.now()-1000,'task','openrouter','fixture',100,0,20,0,120,.5)
    db.close()
  }
  const usage=await(await get('/v1/console/usage?hours=24')).json()
  assert.deepEqual(new Set(usage.byPack.map((p:{label:string})=>p.label)),new Set(['Cost Project','Workshop','Command Center']))
  assert.equal(usage.totals.calls,3)
  assert.equal(usage.totals.billed,1.5)
  const now=Date.now()
  const row={id:'fixture-plan',vendor:'Provider',label:'Subscription',scope:'shared',category:'subscription',kind:'recurring',amount:200,currency:'USD',cadence:'monthly',startsAt:now-1000,source:{type:'receipt',reference:'fixture source',checkedAt:now}}
  const cloudUsage={month:new Date(now).toISOString().slice(0,7),updated:now,rows:[
    {scope:'organization',providerUsd:0.31,checked:now,machines:2,seconds:260,estimateUsd:0.027,pending:1},
    {scope:'trial',providerUsd:null,checked:null,machines:0,seconds:0,estimateUsd:0,pending:0},
  ]}
  const saveUsage=await seedCloudUsage(s.root,normal,cloudUsage)
  const saved=await post('/v1/console/costs',{entries:[row]})
  assert.equal(saved.status,200)
  const view=await(await get('/v1/console/costs')).json()
  assert.deepEqual(view.cloudUsage,cloudUsage)
  assert.deepEqual((await s.command('commandCenterCost')).cloudUsage,cloudUsage)
  const hidden=async()=>{
    assert.equal((await s.command('commandCenterCost')).cloudUsage,undefined)
    assert.equal((await(await get('/v1/console/costs')).json()).cloudUsage,undefined)
  }
  saveUsage({...cloudUsage,unexpected:'private'})
  await hidden()
  saveUsage(cloudUsage)
  setPackEnabled(s.root,'flymeter',normal,false)
  await hidden()
  setPackEnabled(s.root,'flymeter',normal,true)
  assert.deepEqual((await s.command('commandCenterCost')).cloudUsage,cloudUsage)
  writeFileSync(join(s.root,'server','flyworker.json'),JSON.stringify({pack:normal,app:'another'}))
  await hidden()
  assert.equal(view.report.pool.runRateMonthly,200)
  assert.equal(view.report.unallocated.runRateMonthly,200)
  assert.equal(view.report.attributed.runRateMonthly,0)
  assert.deepEqual(view.file,{entries:[row]})
  assert.equal((await post('/v1/console/costs',{entries:[row,row]})).status,400)
  assert.deepEqual((await(await get('/v1/console/costs')).json()).file,view.file)
  const {code}=await(await post('/v1/pairing-codes',{})).json()
  const phone=await(await post('/v1/pair',{code,name:'Cost phone'},'')).json()
  assert.equal((await get('/v1/console/costs',phone.token)).status,403)
  assert.equal((await post('/v1/console/costs',{entries:[]},phone.token)).status,403)
})
