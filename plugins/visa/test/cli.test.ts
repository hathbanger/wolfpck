import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../../../runtime/store.ts'
import { accountToolkit } from '../../../runtime/toolkit/adapters.ts'
import { toolId } from '../../../runtime/toolkit/contracts.ts'
import { invoke, ownerPrincipal } from '../../../runtime/toolkit/host.ts'
import { activate, importExtension, registerExtensionResolver } from '../../../runtime/extensions/registry.ts'

registerExtensionResolver()
activate(await importExtension(join(import.meta.dirname, '..'), { settings: {}, allPacks: true }))

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-visa-kit-'))
  const p = new Pack(join(base, 'packs'), randomUUID(), 'North')
  const add = (name: string) => p.one('select owner from threads where id=?', p.agent(name, 'Designer', 'W', { provider: 'ollama', model: 'qwen3:8b' })).owner as string
  return { p, base, a: add('Alice'), b: add('Bob') }
}
const visaCli = toolId('visa.cli')

test('Visa CLI reads are offered to different agents and Slack, and reject payment or shared purchase history', async () => {
  const {p,base,a,b}=fixture()
  try {
    const owner=ownerPrincipal(p,a)
    const slack={...owner,actor:'agent' as const,externalConversation:true}
    for (const principal of [slack,ownerPrincipal(p,b),{...slack,privateAccess:false,goalRecipient:true}])
      assert.ok(accountToolkit(p,principal,AbortSignal.timeout(1000)).tools.some(tool=>tool.id===visaCli))
    const pay=await invoke(p,slack,visaCli,{action:'pay'})
    assert.equal(pay.outcome,'failed')
    const history=await invoke(p,{...slack,privateAccess:false},visaCli,{action:'history'})
    assert.equal(history.outcome,'denied')
    const invalid=await invoke(p,slack,visaCli,{action:'discover',target:'http://example.test'})
    assert.equal(invalid.outcome,'failed')
    assert.match(invalid.summary,/public HTTPS/)
  } finally { p.db.close(); rmSync(base,{recursive:true,force:true}) }
})

test('Visa CLI exposes discovery and scoped payment evidence without forwarding credential fields', async () => {
  const {visaCliArgs,visaCliResult}=await import('../lib/cli.ts')
  assert.deepEqual(visaCliArgs({action:'tasks',taskId:'task-12'}),[
    'read','{"service":"taskmarket","action":"status","args":{"task_id":"task-12"}}',
  ])
  const output=visaCliResult('discover',{
    ok:true, results:[{name:'Merchant',url:'https://example.test/item?q=alpha&api_key=private-fixture',
      method:'GET',listed_price:{micros:'5000',asset:'OUSD'},token:'secret-value'}],
    headers:{authorization:'Bearer private-fixture'},
  })
  assert.ok('results' in output)
  assert.equal(output.results?.[0]?.url,'https://example.test/item?q=alpha')
  assert.equal(output.results?.[0]?.untrusted,true)
  const serialized=JSON.stringify(output)
  assert.doesNotMatch(serialized,/private-fixture|secret-value|authorization/)
  assert.match(serialized,/"micros":"5000"/)
  const status=visaCliResult('status',{ok:true,state:'paid',payment:{id:'payment-id',state:'paid',receipt:{credential:'hidden'}}})
  assert.ok('payment' in status)
  assert.equal(status.payment?.hasReceipt,true)
  assert.doesNotMatch(JSON.stringify(status),/credential|hidden/)
})
