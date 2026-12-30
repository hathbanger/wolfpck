import { openedBy } from '../../side-origin.ts'
import type { ToolHandler } from './index.ts'
import { swarmBoard } from '../../swarm-board.ts'
import { jobCoordination } from '../../job-coordination.ts'
import { workWatch } from '../../work-watches.ts'
import { recordWorkProof } from '../../work-proof.ts'
import { sideTool } from '../side-tool.ts'
import { workBrief } from '../../work-brief.ts'
import { assignmentBrief } from '../../first-assignment.ts'
import { contextPage } from '../../managed-context.ts'
import { activeIssueBuild } from '../../issue-builder-view.ts'
import {
KitError
} from '../contracts.ts'
import { type InvokeState } from '../host.ts'

export async function assignmentBriefTool(inv: InvokeState): Promise<void> {
      const t = inv.tool
      if (inv.a.section) {
        const current = inv.c.actor === 'agent' && inv.c.contextSection && inv.p.rows(`select 1 from segments s
          join tasks t on t.id=s.task and t.thread=s.thread
          where s.id=? and s.thread=? and t.root=? and t.owner=?
          and not exists(select 1 from segments newer where newer.task=s.task and newer.rowid>s.rowid)`,
          inv.c.run,inv.c.session,inv.c.root,inv.c.member).length
        const text = current ? inv.c.contextSection?.(inv.a.section) : undefined
        if (!text) throw new KitError('denied','That context section is unavailable in this run.')
        const page = contextPage(text, inv.a.offset ?? 0, inv.a.size)
        inv.result.data = page
        inv.result.next = page.next
      } else {
        const task = inv.c.actor==='agent' ? inv.p.rows(`select t.id from segments s join tasks t on t.id=s.task and t.thread=s.thread
          where s.id=? and t.thread=? and t.root=? and t.owner=? and t.state='running'
          and not exists(select 1 from segments newer where newer.task=t.id and newer.rowid>s.rowid)`,inv.c.run,inv.c.session,inv.c.root,inv.c.member)[0] : undefined
        if(inv.c.actor==='agent' && !task) throw new KitError('stale','Use the current assignment run to read its brief.')
        let text = inv.c.care ? inv.p.one('select input from tasks where id=? and thread=? and owner=?',inv.c.care.task,inv.c.session,inv.c.member).input :
          inv.c.actor==='owner' ? inv.p.rows("select a.brief from first_assignments a where a.member=?",inv.c.member)[0]?.brief : assignmentBrief(inv.p,inv.c.member,task!.id,inv.c.session)
        let origin: {task:string;thread:string;events:{id:string;author:string}[]} | undefined
        if (!text && task && inv.c.privateAccess) {
          // A normal owner request also has a brief. Recover only the visible
          // directive in the currently running conversation, never earlier chat
          // history, a hidden request, or an unselected source attachment.
          // A side session's request is the one it was started for. Its goal may be an agent's wording.
          const opened = openedBy(inv.p, inv.p.one('select * from tasks where id=?',task.id))
          const events = inv.p.rows(`select id,author,json_extract(body,'$.text') text from events
            where task=? and thread=? and kind='text' and json_type(body,'$.text')='text'
            and not exists(select 1 from hidden_messages h where h.event=events.id)
            and (author='owner' or (author='system' and (json_type(body,'$.chiefAssignment') is not null
              or json_type(body,'$.alphaAssignment') is not null or json_extract(body,'$.workBrief')=1)))
            order by rowid`,opened.id,opened.thread)
          text = events.map(event=>event.text).join('\n\n')
          if (text) {
            origin={task:opened.id,thread:opened.thread,events:events.map(event=>({id:event.id,author:event.author}))}
            inv.result.summary='Read the current visible directive. There is no Pack builder assignment brief in this session.'
          }
        }
        if(!text) throw new KitError('setup_required','There is no visible assignment brief in this session. Use a named section offered in the current prompt, or request the missing directive.')
        const page = contextPage(text,inv.a.offset??0,inv.a.size??4000)
        inv.result.next=page.next
        const build=inv.c.issueBuild && activeIssueBuild(inv.p,inv.c.issueBuild.task)
        inv.result.data={...page,...(origin && {origin}),...(build && {
          build:{task:build.task,url:build.url,repository:build.repository,base:build.base,assignee:build.assignee,epoch:build.epoch},
        })}
      }
    }

async function workWatchTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      const data = workWatch(p,c,a)
      result.data = data
      result.summary = a.action === 'report' ? a.status === 'done' ? 'Finish condition recorded. The watch has ended.' : 'Watch check recorded.'
        : 'note' in data && data.note ? data.note : a.action === 'start' ? 'Work watch scheduled.' : a.action === 'stop' ? 'Watch stopped.' : data.watches.length+' work watches'
}

async function artifactTool(inv: InvokeState) {
  const { p, c, a, result, tool: t } = inv
      result.data = jobCoordination(p,c,a,t==='work.artifact_publish')
      result.summary = t==='work.artifact_publish' ? 'Artifact saved for this root job.' : 'Read coordination artifacts for this root job.'
}

async function swarmTool(inv: InvokeState) {
  const { p, c, a, result, tool: t } = inv
      result.data = swarmBoard(p,c,t as 'work.swarm_read' | 'work.swarm_post' | 'work.swarm_wait',a)
      result.summary = t==='work.swarm_read' ? 'Read authorized swarm findings.' : t==='work.swarm_post' ? 'Stored a swarm finding.' : 'Checked swarm wait eligibility.'
}

async function workProofTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      result.data = recordWorkProof(p,c,a)
      result.summary = a.action === 'list' ? 'Recent proof records.' :
        a.status === 'confirmed' ? 'Recorded the receiving-side verification.' : 'Recorded an unconfirmed result.'
}

async function workBriefTool(inv: InvokeState) {
  const { p, c, a, result } = inv
      const data = workBrief(p,c,a)
      result.data = data
      result.summary = data.changed ? 'Updated the change brief.' : 'No material changes since the last brief.'
}

export const workHandlers = {
  'work.side': sideTool,
  'work.watch': workWatchTool,
  'work.artifact_publish': artifactTool,
  'work.swarm_read': swarmTool,
  'work.swarm_post': swarmTool,
  'work.swarm_wait': swarmTool,
  'work.artifact_read': artifactTool,
  'work.proof': workProofTool,
  'work.brief': workBriefTool,
  'assignment.brief': assignmentBriefTool,
} satisfies Record<string, ToolHandler>
