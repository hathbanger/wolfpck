import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal, toolkitCommand } from '../runtime/toolkit/host.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { sentryMcp, sentryWritesAllowed } from '../runtime/toolkit/sentry-mcp.ts'

const scope = 'https://mcp.sentry.dev/mcp/demo'
const signal = new AbortController().signal

test('Sentry MCP discovers every provider page and calls methods with the connected scope', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-sentry-mcp-'))
  const pack = new Pack(dir,crypto.randomUUID(),'Fixture Pack')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('DomBot','Engineer','D',{provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const owner = ownerPrincipal(pack,member)
  const agent = {...owner, actor:'agent' as const}
  const use = (context=agent) => accountToolkit(pack,context,signal).tools.some(tool => tool.id === 'sentry.mcp')
  assert.equal(use(),false)
  const stored = await toolkitCommand(pack,'toolkitConfigureIntegration',{tool:'sentry.mcp',target:scope})
  assert.equal(stored.find((row:{tool:string})=>row.tool==='sentry.mcp').configured,true)
  assert.equal(use(),true)
  assert.equal(use({...agent,externalConversation:true}),true)

  const read = {name:'get_sentry_resource',description:'Read an issue or event',
    inputSchema:{type:'object' as const,properties:{url:{type:'string'}}},annotations:{readOnlyHint:true}}
  const change = {name:'update_issue',description:'Change an issue status',
    inputSchema:{type:'object' as const,properties:{issueId:{type:'string'},status:{type:'string'},regionUrl:{type:'string'}}},
    annotations:{readOnlyHint:false,destructiveHint:true}}
  const calls: unknown[] = []
  const approvals: unknown[] = []
  const evidence: {kind:string;bytes:Buffer}[] = []
  const connect: NonNullable<Parameters<typeof sentryMcp>[5]> = async (org, project, _, mode, operation) => {
    assert.equal(org,'demo')
    assert.equal(project,'')
    assert.equal(mode,'all')
    return operation({
      listTools:async page => page?.cursor ? {tools:[change]} : {tools:[read],nextCursor:'rest'},
      callTool:async args => {
        calls.push(args)
        return {content:[
          {type:'text',text:JSON.stringify({result:'ok',authorization:'fixture-auth','payload':'x'.repeat(17000)})},
          {type:'image',mimeType:'image/png',data:'iVBORw0KGgo='},
        ]}
      },
    })
  }
  const hooks = {
    authorizeWrite:(name:string,args:object) => approvals.push({name,args}),
    save:(artifact:{kind:string;bytes:Buffer}) => { evidence.push(artifact); return String(evidence.length) },
  }
  const run = (input:object, context=agent) => sentryMcp(scope,input,context,signal,hooks,connect)
  const listed = await run({}, {...agent,externalConversation:true})
  assert('items' in listed)
  assert.deepEqual(listed.items.map(({name,sessionAllowed})=>[name,sessionAllowed]),[[read.name,true],[change.name,false]])
  assert.equal(listed.total,2)
  const described = await run({action:'describe',name:change.name})
  assert('inputSchema' in described)
  assert.deepEqual(described.inputSchema,change.inputSchema)

  const url='./invalid'
  await assert.rejects(run({action:'call',name:read.name,arguments:{url}}),/connected Sentry organization/)
  await assert.rejects(run({action:'call',name:'unknown'}),/catalog/)
  const fields = {issueId:'WEB-A1',status:'resolved'}
  for (const context of [owner,{...agent,externalConversation:true},{...agent,readOnlyTask:true},
    {...agent,goalRecipient:true},{...agent,scheduled:true}]) {
    assert.equal(sentryWritesAllowed(context),false)
    await assert.rejects(sentryMcp(scope,{action:'call',name:change.name,arguments:fields},context,signal,hooks,connect),/private owner task/)
  }
  await assert.rejects(run({action:'call',name:change.name,arguments:{...fields,regionUrl:'https://other.example.com'}}),/configured Sentry organization/)
  assert.equal(calls.length,0)
  assert.equal(approvals.length,0)

  const mutating = await run({action:'call',name:change.name,arguments:fields})
  assert.deepEqual(approvals,[{name:change.name,args:fields}])
  assert.deepEqual(calls,[{name:change.name,arguments:fields}])
  assert('truncated' in mutating)
  assert.equal(mutating.truncated,true)
  assert.deepEqual(evidence.map(x=>x.kind),['image/png','text/plain'])
  assert.doesNotMatch(evidence[1].bytes.toString(),/fixture-auth/)
  assert.match(evidence[1].bytes.toString(),/\[redacted\]/)
  const direct = await run({action:'call',name:read.name,arguments:{url:'https://demo.sentry.io/issues/123'}})
  assert('tool' in direct)
  assert.equal(direct.tool.mode,'read')
  assert.equal(approvals.length,1)
  await toolkitCommand(pack,'toolkitAccess',{resource:'sentry.mcp',member,enabled:false})
  assert.equal(use(),false)
})

test('Sentry MCP reports provider resolution activity, never the status write alone', async t => {
  const dir = mkdtempSync(join(tmpdir(),'sentry-mcp-outcomes-'))
  const pack = new Pack(dir,crypto.randomUUID(),'Support')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('HathBot','Triage','H',{provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const caller = {...ownerPrincipal(pack,member),actor:'agent' as const}
  const proofs: unknown[] = []
  const shape = {type:'object' as const,properties:{issueId:{type:'string'}}}
  const tools = [
    {name:'update_issue',description:'Update issue',inputSchema:shape,annotations:{readOnlyHint:false}},
    {name:'get_issue_activity',description:'Read activity',inputSchema:shape,annotations:{readOnlyHint:true}},
  ]
  const now=Date.now()
  const connect: NonNullable<Parameters<typeof sentryMcp>[5]> = async (_org,_project,_signal,_mode,use) => use({
    listTools:async()=>({tools}),
    callTool:async ({name}) => ({
      content:[{type:'text',text:JSON.stringify(name === 'update_issue' ? {status:'resolved'} : {
        organizationSlug:'demo',issueId:'123',issueUrl:'https://demo.sentry.io/issues/123',
        activity:[{id:'400',type:'set_resolved',dateCreated:new Date(now).toISOString()}],
      })}],
    }),
  })
  const hooks = {authorizeWrite:()=>{},save:()=>'',resolution:(rows:unknown[])=>proofs.push(...rows)}
  const invoke = (name:string) => sentryMcp(scope,{action:'call',name,arguments:{issueId:'123'}},caller,signal,hooks,connect)
  await invoke('update_issue')
  assert.deepEqual(proofs,[])
  await invoke('get_issue_activity')
  assert.deepEqual(proofs,[{key:'demo/400',url:'https://demo.sentry.io/issues/123',title:'Sentry issue 123',at:now}])
})
