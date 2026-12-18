import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { exited, launch } from './fixtures/wolfpackd.ts'
import { sentryReviewFixture } from './fixtures/sentry-pr-review.ts'

test('only local control can import a reviewed receipt into the configured Pack', {timeout:20_000}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-sentry-receipt-'))
  const homebase = mkdtempSync(join(tmpdir(), 'wolfpack-acme-homebase-'))
  t.after(() => rmSync(homebase, {recursive:true, force:true}))
  execFileSync('git', ['init', '-q', homebase])
  execFileSync('git', ['-C', homebase, 'remote', 'add', 'origin', 'https://github.com/Acme-Labs/Acme-mono.git'])
  const server = launch(root)
  t.after(async () => {
    const stopped = exited(server.child)
    server.child.kill('SIGTERM')
    await stopped
    rmSync(root, {recursive:true, force:true})
  })
  const {port} = await server.listening
  const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const post = (path: string, value: unknown, credential = control) => fetch(`http://127.0.0.1:${port}${path}`, {
    method:'POST', headers:{authorization:`Bearer ${credential}`, 'content-type':'application/json'},
    body:JSON.stringify(value), signal:AbortSignal.timeout(6000),
  })
  const command = (action: string, args: object) => post('/v1/command', {action,args})
  const result = async (response: Promise<Response>) => {
    const r = await response, body = await r.json()
    assert.equal(r.status, 200, JSON.stringify(body))
    return body.result
  }
  const pack = await result(command('createPack', {name:'Acme fixture',workspace:{homebase}}))
  const other = await result(command('createPack', {name:'Other fixture'}))
  const receipt = sentryReviewFixture(pack)
  const submit = (args: unknown, credential?: string) => post('/v1/desktop/command', {action:'importSentryPrReviewReceipt',args}, credential)
  const {code} = await (await post('/v1/pairing-codes', {role:'viewer'})).json()
  const {access} = await (await post('/v1/pair', {code,name:'Viewer'}, '')).json()
  assert.ok(access)
  assert.equal((await submit({pack,receipt}, access)).status,403)
  assert.equal((await command('importSentryPrReviewReceipt', {pack,receipt})).status,403)
  assert.equal((await submit({pack,receipt:{...receipt,pack:randomUUID()}})).status,400)
  assert.equal((await submit({pack:other,receipt:{...receipt,pack:other}})).status,400)
  const file = join(root,'receipt.json')
  writeFileSync(file, JSON.stringify(receipt))
  for (let attempt = 0; attempt < 2; attempt++) {
    const output = execFileSync(process.execPath, [join(import.meta.dirname,'../server/ctl.ts'),'--root',root,'sentry-review-receipt',pack,file], {encoding:'utf8',timeout:16_000})
    assert.deepEqual(JSON.parse(output),{pack,receipt:receipt.receipt,checkedAt:receipt.checkedAt,pairs:5})
  }
  assert.equal((await submit({pack,receipt:{...receipt,receipt:randomUUID()}})).status,400)
  const view = await result(command('packDashboard', {pack}))
  assert.equal(view.sentryPrReviews.receipt,receipt.receipt)
  assert.equal(view.sentryPrReviews.openPrs,3)
  assert.equal(view.sentryPrReviews.expected,1)
  assert.equal(view.sentryPrReviews.provider,'unavailable')
  assert.deepEqual(view.outcomes,[])
  assert.equal((await result(command('packDashboard', {pack:other}))).sentryPrReviews,null)
  // The trusted import is Pack/repository scoped for any configured repository.
  const repository = 'fixture-org/another-project'
  execFileSync('git', ['-C', homebase, 'remote', 'set-url', 'origin', 'https://github.com/'+repository+'.git'])
  assert.equal((await result(command('packDashboard', {pack}))).sentryPrReviews,null)
  assert.equal((await submit({pack,receipt})).status,400)
  const next = {...receipt, repository, receipt:randomUUID(), checkedAt:Date.now(), rows:receipt.rows.map(row=>({
    ...row, issue:row.issue.replace('ACME-', 'PROJECT-'),
    issueUrl:row.issueUrl?.replace('ACME-', 'PROJECT-'),
    prUrl:row.prUrl.replace(/acme-labs\/acme-mono/i,repository),
    evidenceUrl:row.evidenceUrl.replace(/acme-labs\/acme-mono/i,repository),
  }))}
  const imported = await submit({pack,receipt:next})
  assert.equal(imported.status,200,JSON.stringify(await imported.json()))
  assert.equal((await result(command('packDashboard', {pack}))).sentryPrReviews.repository,repository)
})
