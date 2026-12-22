import type { ToolHandler } from './index.ts'
import { executeCoding } from '../coding/dispatch.ts'
import { storedWorkspace } from '../../pack-config.ts'
import { randomUUID } from 'node:crypto'
import {
deny,
type Row
} from '../contracts.ts'
import {
allowedSources
} from '../sources.ts'
import { access,broker,rememberHealth,type InvokeState } from '../host.ts'

export async function codingTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "coding.serena" | "coding.ast_grep" | "coding.semgrep" | "coding.context7"
      const guard=()=>{access(inv.p,inv.c,t);access(inv.p,inv.c,'source.read');inv.signal.throwIfAborted()}
      guard()
      if((inv.a.rewrite!==undefined||inv.a.action==='preview') && (!inv.c.privateAccess||inv.c.goalRecipient))deny()
      const data=await executeCoding(inv.p,inv.c,t,inv.a,inv.key,inv.signal,guard,broker)
      const info:Row=data.data
      const task=inv.c.actor==='agent'?inv.p.one('select task from segments where id=?',inv.c.run).task:null
      inv.result.data={...info,tool:t,pack:inv.p.id,member:inv.c.member,task,run:inv.c.run,worktree:storedWorkspace(inv.p).homebase,durationMs:Date.now()-inv.p.one('select at from kit_activity where id=?',inv.key).at}
      inv.result.summary=data.summary
      inv.result.provenance=[data.source+'#'+(info.revision??'documentation'),...(info.sources??[])]
      inv.projectResources.add('source.read');inv.projectResources.add(data.source)
      const root=inv.p.one('select location from kit_sources where id=?',data.source).location
      for(const mount of allowedSources(inv.p,inv.c))if(mount.kind==='disk' && mount.location.startsWith(root+'/'))inv.projectResources.add(mount.id)
      if(info.preview)inv.result.outcome='waiting_for_authorization'
      else if(info.partial||info.coverage?.skipped||(info.coverage && info.coverage.indexState!=='ready')||info.truncated||info.versionState==='unavailable')inv.result.outcome='partial'
      const artifact=randomUUID()
      inv.p.run('insert into kit_evidence values(?,?,?,?,?,?,?)',artifact,inv.key,inv.c.member,inv.c.session,'application/json',Buffer.from(JSON.stringify(inv.result.data)),Date.now()+inv.settings.retention*86400000)
      inv.result.artifacts=[artifact]
      rememberHealth(inv.p,t,inv.result.outcome==='partial'?'degraded':'ready',data.summary,info.version,data.location,true)
    }

export const codingHandlers = {
  'coding.serena': codingTool,
  'coding.ast_grep': codingTool,
  'coding.semgrep': codingTool,
  'coding.context7': codingTool,
} satisfies Record<string, ToolHandler>
