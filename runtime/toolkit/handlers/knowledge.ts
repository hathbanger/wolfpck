import type { ToolHandler } from './index.ts'
import { inspectCode,lookupDocs } from '../workspace.ts'
import { homeSource } from '../coding/local.ts'
import { packGuide } from '../../knowledge-guide.ts'
import { recordCareRead } from '../../github-watches.ts'
import { projectLookup } from '../project.ts'
import { githubItemLink } from '../evidence-url.ts'
import { notePullHead } from '../moved-pulls.ts'
import { JobBudgetError } from '../../store.ts'
import {
deny,
KitError,
type Row
} from '../contracts.ts'
import {
allowedSources,
getSource,
checkTree,
checkIndexedFile,
checkSourceRead,
mountedRoot,
readFile,
search,
queue
} from '../sources.ts'
import { readCheckoutRevision } from '../../team-evidence.ts'
import { memory } from '../memory.ts'
import { access,running,broker,type InvokeState } from '../host.ts'

export async function councilReadSourceTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "council.read_source" | import("../contracts.ts").ExtensionToolId
      access(inv.p,inv.c,'source.read')
      const source = homeSource(inv.p,inv.c)
      running.get(inv.key)!.source = source.id
      inv.projectResources.add('source.read')
      inv.projectResources.add(source.id)
      const root = await mountedRoot(inv.p,source)
      const checkScope = () => {
        access(inv.p,inv.c,t)
        access(inv.p,inv.c,'source.read')
        if (homeSource(inv.p,inv.c).id !== source.id) deny()
        const allowed = new Set(allowedSources(inv.p,inv.c).map(mount => mount.id))
        const location = root+'/'+inv.a.path
        if (inv.p.rows("select id,location from kit_sources where kind='disk'").some(mount =>
          !allowed.has(mount.id) && (location === mount.location || location.startsWith(mount.location+'/')))) deny()
      }
      checkScope()
      const data = await readCheckoutRevision(root,inv.a.path,inv.a.revision,inv.a.base,inv.a.from ?? 1,inv.a.lines ?? 80,inv.signal)
      await mountedRoot(inv.p,source)
      checkScope()
      inv.result.data = data
      inv.result.summary = (data.base ? 'Diff for ' : 'Read ')+data.path+' at '+data.revision.slice(0,12)
      const ref = 'git/'+data.revision+'/'+data.path
      inv.result.provenance = data.base
        ? [ref,'git/'+data.base+'/'+data.path]
        : [data.to ? ref+'#L'+data.from+'-'+data.to : ref]
    }

export async function projectContextTool(inv: InvokeState): Promise<void> {
      const t = inv.tool as "project.context" | "github.issues"
      const readEnv = broker ? (root:string) => broker!('projectEnvironment',{homebase:root}) : undefined
      const data = await projectLookup(inv.p,inv.c,t as 'project.context' | 'github.issues',inv.a,inv.signal,readEnv,inv.projectResources)
      inv.result.data = data
      if ('issues' in data && data.issues) {
        for (const item of data.issues) {
          const pull = githubItemLink(item.url)
          if (pull?.kind === 'PR' && item.tracking?.head)
            notePullHead(inv.p,inv.c,pull.repo,{number:pull.number,head:item.tracking.head,open:item.state === 'OPEN',fork:item.fork === true})
        }
        if (inv.c.care) {
          access(inv.p,inv.c,'github.issues')
          recordCareRead(inv.p,inv.c,data)
        }
        inv.result.provenance = [data.searchUrl || data.tracker!, ...data.issues.map((i:{url:string})=>i.url)]
      } else inv.result.provenance = ['Pack homebase']
    }

export async function knowledgeLibrarianTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const task = inv.librarianPreparation?.task ?? inv.p.rows(`select t.* from tasks t join segments s on s.task=t.id
        where s.id=? and t.thread=? and t.owner=?`, inv.c.run, inv.c.session, inv.c.member)[0]
      if (!task) throw new KitError('stale','Ask the Librarian from an active agent task.')
      const { consultPackLibrarian } = await import('../../librarian-consultation.ts')
      const library = await consultPackLibrarian(inv.p,task,inv.c,inv.a.question,inv.signal,undefined,inv.key,source=>{
        inv.projectResources.add(source)
        inv.projectResources.add('knowledge.search')
        inv.projectResources.add('source.read')
      }).catch(error=>{
        if (error instanceof JobBudgetError) throw new KitError('limited',error.message)
        throw error
      })
      inv.result.data = library
      inv.result.summary = library.state==='answered' ? 'The Pack Librarian answered with the available project evidence.' : library.reason
    }

export async function knowledgeGuideTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const guide = packGuide(inv.p)
      const entries = inv.a.entry ? guide.entries.filter(e => e.key === inv.a.entry) : guide.entries
      if (inv.a.entry && !entries.length) throw new KitError('stale','This guide entry changed. List the guide again.')
      for (const entry of entries) {
        if (entry.refs.length) {
          access(inv.p,inv.c,'source.read')
          access(inv.p,inv.c,'knowledge.search')
          inv.projectResources.add('source.read')
          inv.projectResources.add('knowledge.search')
        }
        for (const ref of entry.refs) {
          const source = getSource(inv.p,inv.c,ref.source,true)
          checkIndexedFile(inv.p,inv.c,source,ref.path,ref.hash,inv.projectResources)
          inv.projectResources.add(ref.source)
          inv.result.provenance.push(ref.source+'/'+ref.path+'#'+ref.hash)
        }
        if (entry.key==='layout' || entry.group==='Code map')
          for (const id of guide.resources) {getSource(inv.p,inv.c,id,true);inv.projectResources.add(id)}
        if (entry.group === 'Team memory') {
          access(inv.p,inv.c,'memory.search')
          inv.projectResources.add('memory.search')
          inv.projectResources.add(entry.key)
          for (const s of inv.p.rows("select id from kit_sources where kind='memory'")) inv.projectResources.add(s.id)
          inv.result.provenance.push(entry.key+'@'+entry.version)
        }
      }
      inv.result.data = {state:guide.state, entries:entries.map(e=>({...e,text:inv.a.entry ? e.text : e.text.slice(0,160)}))}
      inv.result.summary = entries.length+' Pack guide entries'
    }

export async function knowledgeVaultSearchTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const permitted = () => {
        if (!allowedSources(inv.p, inv.c).some((s) => s.id === 'vault')) deny()
      }
      permitted()
      const hits = await inv.p.semantic.search(inv.a.query)
      permitted()
      inv.result.data = hits
      inv.result.provenance = hits.map((h) => 'vault/' + h.id + '@' + h.version)
    }

export async function knowledgeSearchTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const data = await search(inv.p, inv.c, inv.a, inv.signal,inv.projectResources)
      inv.result.data = data
      inv.result.next = data.next
      inv.result.summary = (data.hits.length + ' matches · ' + data.mode +
        (data.freshness ? ' · ' + data.freshness[0].note : '')).slice(0, 600)
      inv.result.provenance = data.hits.map(
        (h) => h.source + '/' + h.path + '#' + h.hash,
      )
    }

export async function sourceReadTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      const s = checkSourceRead(inv.p,inv.c,inv.a)
      if (inv.a.revision) await checkTree(inv.p,s)
      const f = await readFile(inv.p,inv.c,s,inv.a.path,inv.a.hash,inv.projectResources),
        line = inv.a.line ?? 1
      if (inv.a.revision) checkSourceRead(inv.p,inv.c,inv.a)
      inv.result.data = {
        source: s.id,
        path: f.path,
        hash: f.hash,
        line,
        text: f.body
          .split('\n')
          .slice(line - 1, line + 29)
          .join('\n')
          .slice(0, 4200),
      }
      inv.result.provenance = [s.id + '/' + f.path + '#' + f.hash]
    }

export async function memoryTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      if (inv.a.action === 'promote') access(inv.p, inv.c, 'memory.write')
      inv.result.data = await memory(inv.p, inv.c, t, inv.a, inv.key, inv.token)
      if (t !== 'memory.search') {
        const index = inv.p.rows(
          "select s.id from kit_sources s join kit_memory m on m.id=? where s.kind='memory' and m.visibility='shared'",
          (inv.result.data as Row).id,
        )[0]
        if (index) queue(inv.p, index.id)
      }
    }

async function repoIndexTool(inv: InvokeState) {
  const { p, c, a, signal, result, projectResources, tool: t } = inv
      const guard=()=>{access(p,c,t); access(p,c,'source.read'); signal.throwIfAborted()}
      const { repoIndex } = await import('../repo-index.ts')
      result.data=await repoIndex(p,c,t,a,signal,guard,projectResources)
      result.summary=t+' completed'
}

async function codeInspectTool(inv: InvokeState) {
  const { p, c, a, signal, result, projectResources } = inv
      result.data = await inspectCode(p, c, a, signal,projectResources)
}

async function docsLookupTool(inv: InvokeState) {
  const { p, c, a, result, projectResources } = inv
      result.data = await lookupDocs(p, c, a,projectResources)
}

export const knowledgeHandlers = {
  'index.status': repoIndexTool,
  'index.coverage': repoIndexTool,
  'index.refresh': repoIndexTool,
  'graph.refresh': repoIndexTool,
  'graph.query': repoIndexTool,
  'project.context': projectContextTool,
  'knowledge.librarian': knowledgeLibrarianTool,
  'knowledge.guide': knowledgeGuideTool,
  'knowledge.search': (inv) => (inv.originalVaultFormat ? knowledgeVaultSearchTool(inv) : knowledgeSearchTool(inv)),
  'source.read': sourceReadTool,
  'code.inspect': codeInspectTool,
  'memory.search': memoryTool,
  'memory.write': memoryTool,
  'memory.update': memoryTool,
  'docs.lookup': docsLookupTool,
} satisfies Record<string, ToolHandler>
