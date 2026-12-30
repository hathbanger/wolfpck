import type { ToolHandler } from './index.ts'
import { runIntegration } from '../integrations.ts'
import { storedConnector,diagnostics } from '../host.ts'
import { clipSummary,extensionTool } from '../../extensions/registry.ts'
import { sentryMcp } from '../sentry-mcp.ts'
import { toolGrantDenial } from '../access.ts'
import { digest as hashCodingInput } from '../coding/local.ts'
import { randomUUID } from 'node:crypto'
import {
deny,
KitError,
toolSpec
} from '../contracts.ts'
import { access,broker,extensionToolContext,type InvokeState } from '../host.ts'
import { callConnected,connectServer } from '../../mcp-connections.ts'

export async function sentryMcpTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "sentry.mcp" | import("../contracts.ts").ExtensionToolId
      const config = inv.p.rows('select target,revision from kit_integrations where tool=?',t)[0]
      if (!config) throw new KitError('setup_required','Connect Sentry MCP in Edit Pack.')
      if (inv.a.action === 'evidence') {
        const evidence = inv.p.rows(`select e.kind,e.bytes from kit_evidence e join kit_activity k on k.id=e.invocation
          where e.id=? and e.member=? and e.session=? and e.expires>? and k.tool='sentry.mcp'
            and not (context_expired(e.id) or context_expired(k.id) or context_expired(k.run))`,
        inv.a.id ?? '',inv.c.member,inv.c.session,Date.now())[0]
        if (!evidence || evidence.kind !== 'text/plain') deny()
        const text = Buffer.from(evidence.bytes).toString('utf8')
        const offset = inv.a.offset ?? 0
        inv.result.data = {text:text.slice(offset,offset+16000)}
        inv.result.next = offset+16000<text.length ? offset+16000 : null
        inv.result.summary = 'Sentry MCP evidence'
      } else {
        inv.integrationRevision = config.revision
        const data = await sentryMcp(config.target,inv.a,inv.c,inv.signal,{
          resolution(resolutions) { inv.sentryOutcomes = resolutions },
          authorizeWrite(name,args) {
            access(inv.p,inv.c,t)
            const ordered = JSON.stringify([config.target,name,args],(_,value) => value && typeof value === 'object' && !Array.isArray(value)
              ? Object.fromEntries(Object.entries(value).sort(([first],[second]) => first.localeCompare(second))) : value)
            const fingerprint = hashCodingInput(ordered)
            const scope = [inv.c.member,inv.c.session,inv.c.root]
            inv.p.tx(() => {
              const previous = inv.p.rows(`select token,result from kit_receipts where member=? and session=? and root=?
                and kind='sentry.mcp' and fingerprint=? and result in ('ok','running','unknown')`,...scope,fingerprint)[0]
              if (previous) throw new KitError(previous.result === 'ok' ? 'conflict' : 'unknown',
                'This assignment already attempted that Sentry write. Read the destination before retrying.')
              inv.p.run("insert into kit_receipts values(?,?,?,?,?,'sentry.mcp','running')",...scope,inv.key,fingerprint)
            })
            inv.remoteWrite = {service:'Sentry',receipt:'sentry.mcp'}
          },
          save(artifact) {
            access(inv.p,inv.c,t)
            const id = randomUUID()
            inv.p.run('insert into kit_evidence values(?,?,?,?,?,?,?)',id,inv.key,inv.c.member,inv.c.session,artifact.kind,artifact.bytes,
              Date.now()+inv.settings.retention*86400000)
            inv.result.artifacts.push(id)
            return id
          },
        })
        inv.result.data = data
        inv.result.summary = data.summary
      }
    }

export async function extensionCallTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as import("../contracts.ts").ExtensionToolId
      const run = extensionTool(t)
      if (!run) deny()
      const out = await run.spec.run(inv.a,extensionToolContext(inv.p,inv.c,t,inv.signal))
      access(inv.p,inv.c,t)
      inv.result.data = out.data
      inv.result.summary = clipSummary(out.summary)
      if (out.provenance) inv.result.provenance = out.provenance
      if (out.outcome === 'failed') inv.result.outcome = 'failed'
    }

async function integrationTool(inv: InvokeState) {
  const { p, a, signal, result } = inv, t = inv.tool as Parameters<typeof runIntegration>[0]
      const config=p.rows('select target,revision from kit_integrations where tool=?',t)[0]
      if(!config) throw new KitError('setup_required','Connect this integration in Edit Pack.')
      inv.integrationRevision=config.revision
      const data=await runIntegration(t,config.target,a,signal,resolutions => { inv.sentryOutcomes = resolutions })
      result.data=data
      result.summary=data.provider+' · '+data.items.length+' results'
      result.provenance=data.items.map((item:{url:string})=>item.url).filter(Boolean)
}

async function diagnosticsIssuesTool(inv: InvokeState) {
  const { p, a, signal, result } = inv
      result.data = await storedConnector(p, 'sentry', { deployment: a.deployment, since: a.since }, signal)
}

async function diagnosticsQueryTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      result.data = diagnostics(p, c, a)
}

const connectionCall = (inv: InvokeState) => ({
  p: inv.p, c: inv.c, signal: inv.signal, broker,
  guard: () => {
    access(inv.asker ?? inv.p,inv.c,inv.tool)
    if (inv.asker && toolGrantDenial(inv.p,inv.tool,[])) throw new KitError('denied',inv.tool+' is switched off for this Pack.','grant',undefined,{code:'pack_off'})
    inv.signal.throwIfAborted()
  },
})

async function mcpConnectTool(inv: InvokeState): Promise<'settled'> {
  const data = await connectServer(connectionCall(inv),inv.a)
  inv.result.data = data
  inv.result.provenance = [data.server]
  inv.result.summary = data.state === 'asked'
    ? 'Nothing is connected yet. The owner has a card for this, and this job resumes when they finish it.'
    : 'Connected with '+data.tools.length+' tools. Find them with tools.find and run them with tools.call.'
  return 'settled'
}

export async function connectedCallTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, result } = inv
  const data = await callConnected({...connectionCall(inv),tool:inv.tool,input:inv.a,writing(fingerprint) {
    const scope = [c.member,c.session,c.root]
    p.tx(() => {
      if (p.rows(`select 1 from kit_receipts where member=? and session=? and root=? and kind='mcp' and fingerprint=?
        and result in ('running','unknown')`,...scope,fingerprint).length)
        throw new KitError('unknown','This job already sent this change and never heard back. Read the destination before trying again.')
      p.run("insert into kit_receipts values(?,?,?,?,?,'mcp','running')",...scope,inv.key,fingerprint)
    })
    inv.remoteWrite = {service:toolSpec(inv.tool).provider,receipt:'mcp'}
  }})
  result.data = data
  result.provenance = ['https://'+data.host]
  if (data.state === 'asked') {
    result.summary = 'Nothing was sent. The owner has this exact call on a card. After a yes, call this tool again with the same input.'
    return 'settled'
  }
  if (data.failed) result.outcome = 'failed'
  result.summary = data.failed ? clipSummary('The service refused: '+data.text) : toolSpec(inv.tool).provider+' answered'+(data.truncated ? '. The answer was cut, so ask for less at once.' : '')
  if (data.write) return 'settled'
}

export const providersHandlers = {
  'mcp.connect': mcpConnectTool,
  'sentry.mcp': sentryMcpTool,
  'sentry.issues': integrationTool,
  'gog.mail': integrationTool,
  'gog.calendar': integrationTool,
  'gog.drive': integrationTool,
  'bird.posts': integrationTool,
  'diagnostics.issues': diagnosticsIssuesTool,
  'diagnostics.query': diagnosticsQueryTool,
} satisfies Record<string, ToolHandler>
