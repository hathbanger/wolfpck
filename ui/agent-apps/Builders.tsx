import { startVisibleInterval } from '../visible-interval'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, Circle, CirclePause, Clock3, GitPullRequest, Hammer, MessageCircle, Send, X } from 'lucide-react'
import { Button } from '../Button'
import { ChatReply } from '../ChatReply'
import { Face } from '../Chrome'
import { RightSidebar } from '../RightSidebar'
import { api } from '../cards'
import { message } from './useAgentApps'
import { buildFilters, buildsPage, type BuildFilter, type BuildTone } from './builders-list'
import './builders.css'

type Build = { id: string; state: string; url: string; pr?: string; blocker?: string; closedAt?: number; current?: boolean;
  assignee: {id:string;name:string}; lane?: 'fast'|'lead'; review?: {name:string;phase:string;verdict?:string;state?:string}; repair?:string; recoveryState?:string;
  waitingStatus?: string | null; unassigned?:boolean; preflight?:'scope'|'branch'|'dependency'|'triage' }
type Detail = Build & {
  available: boolean
  batch?: string
  backlogLead?: string
  hasSavedDraft?: boolean
  pending?: string
  transcript: {id:string; speaker:string; text:string}[]
  output: {seq:number; stream:string; line:string}[]
  tools: {id:string; tool:string; outcome:string}[]
}
type QueueEntry = {batch:string;url:string;reason:string}
type State = {builds:Build[];detail?:Detail;queue?:{rows:QueueEntry[];used:number;slots:number}}
const number = (url?:string) => url?.split('/').at(-1)
const preflightStatus = {dependency:'Waiting for dependency',scope:'Outside backlog scope',branch:'Different target branch',triage:'Needs triage'}
function buildStatus(build: Build): {tone: BuildTone; label: string; Icon: typeof Check} {
  return build.closedAt ? {tone:'closed', label:'Closed', Icon:Check} :
    build.preflight ? {tone:'deferred',label:preflightStatus[build.preflight],Icon:Clock3} :
    build.repair ? {tone:'running',label:build.repair+' fixing',Icon:Hammer} :
    build.review && build.review.verdict!=='ready' ? {tone:'pr',label:build.review.name+(build.review.verdict ? ' · Needs attention' : ' reviewing'),Icon:GitPullRequest} :
    build.waitingStatus ? {tone:'neutral',label:build.waitingStatus,Icon:Clock3} :
    build.pr && build.review?.phase==='builder' ? {tone:'pr',label:'Awaiting triage review',Icon:GitPullRequest} :
    build.pr ? {tone:'pr', label:'PR open', Icon:GitPullRequest} :
    build.blocker ? {tone:'held', label:'Blocked', Icon:CirclePause} :
    build.state==='running' ? {tone:'running', label:'Building', Icon:Circle} :
    build.state==='waiting_for_input' ? {tone:'input', label:'Needs input', Icon:MessageCircle} :
    build.state==='waiting_for_approval' ? {tone:'input', label:'Needs approval', Icon:CirclePause} :
    build.state==='completed' ? {tone:'completed', label:'Completed', Icon:Check} :
    {tone:'neutral', label:build.state.replaceAll('_',' '), Icon:Clock3}
}
function BuildStatus({status: {tone,label,Icon}}: {status: ReturnType<typeof buildStatus>}) {
  return <span className="builders-status" data-tone={tone}>
    <Icon size={12} aria-hidden="true"/>{label}
  </span>
}

export function Builders({pack,thread,member,close}:{
  pack:string;thread:string;member:string;close:()=>void
}) {
  const [state,setState]=useState<State>()
  const [selected,select]=useState<string>()
  const [filter,setFilter]=useState<BuildFilter>('unfinished')
  const [builder,setBuilder]=useState('')
  const [query,setQuery]=useState('')
  const [page,setPage]=useState(1)
  const [tab,setTab]=useState<'chat'|'output'>('chat')
  const [draft,edit]=useState('')
  const [error,fail]=useState('')
  const [sending,setSending]=useState(false)
  const [recovering,setRecovering]=useState(false)
  const consoleRef=useRef<HTMLPreElement>(null)
  const following=useRef(true)
  const listRef=useRef<HTMLButtonElement|null>(null)
  const request=useRef<{build:string;text:string;id:string}|undefined>(undefined)
  useEffect(()=>{
    let live=true,busy=false
    async function refresh() {
      if (busy) return
      busy=true
      try {
        const next:State=await api.command('issueBuilders',{pack,thread,build:selected})
        if (live) setState(next)
      } catch (e) { if (live) fail(message(e)) }
      finally { busy=false }
    }
    void refresh()
    const stopPolling = startVisibleInterval(refresh, 750, { pack })
    return () => { live = false; stopPolling() }
  },[pack,thread,selected])
  const detail=state?.detail?.id===selected ? state?.detail : undefined
  const searchRef=useRef<HTMLInputElement>(null)
  const builders = [...new Map((state?.builds ?? []).map(({assignee})=>[assignee.id,assignee])).values()]
    .sort((a,b)=>a.name.localeCompare(b.name))
  function resetFilters() { setFilter('unfinished');setBuilder('');setQuery('');setPage(1) }
  const result=buildsPage((state?.builds ?? []).map(build=>{
    const status=buildStatus(build)
    const activity = build.recoveryState==='running' || build.review?.state==='running' ? 'working' as const
      : build.recoveryState==='queued' || build.review?.state==='queued' ? 'queued' as const : undefined
    return {build,status,activity,tone:status.tone,state:build.state,preflight:build.preflight,current:build.preflight==='scope' ? false : build.current,
      builder:build.assignee.id,search:`${number(build.url)} ${build.assignee.name}`}
  }),filter,builder,query,page)
  useEffect(()=>{
    if (state && page!==result.page) setPage(result.page)
  },[state,page,result.page])
  const lastOutput=detail?.output.at(-1)?.seq
  const questionPending=['queued','running'].includes(detail?.pending ?? '')
  const triageActive=['queued','running','waiting_for_input','waiting_for_approval','waiting_for_teammate','review_pending'].includes(detail?.recoveryState ?? '')
  useEffect(()=>{
    if (tab==='output' && following.current && consoleRef.current)
      consoleRef.current.scrollTop=consoleRef.current.scrollHeight
  },[tab,lastOutput,selected])

  async function send() {
    if (!detail || !draft.trim() || sending || questionPending) return
    const text=draft.trim()
    if (request.current?.text!==text || request.current.build!==detail.id)
      request.current={build:detail.id,text,id:crypto.randomUUID()}
    fail('')
    setSending(true)
    try {
      await api.command('issueBuilderMessage',{pack,thread,build:detail.id,text,request:request.current.id})
      edit('')
      request.current=undefined
      setState(current=>current?.detail?.id===detail.id
        ? {...current,detail:{...current.detail,pending:'queued'}} : current)
    } catch (e) { fail(message(e)) }
    finally {setSending(false)}
  }
  async function recover(resume: boolean) {
    if (!detail?.batch || recovering || triageActive) return
    const {batch,url,id}=detail
    setRecovering(true)
    fail('')
    try {
      const result = resume
        ? await api.command('issueBuildRetry',{pack,batch,issue:url,build:id})
        : await api.command('issueBatchRecover',{pack,batch,issue:url})
      if (resume && result!==true) throw new Error('This build has changed. Reopen it from the current queue.')
      setState(current=>current?.detail?.id===id
        ? {...current,detail:resume ? {...current.detail,state:'queued',blocker:undefined} :
            {...current.detail,recoveryState:'queued'}} : current)
    } catch (e) { fail(message(e)) }
    finally {setRecovering(false)}
  }
  function choose(id?:string) {
    if (sending) return
    select(id)
    fail('')
    edit('')
    setTab('chat')
    following.current=true
    if (!id) requestAnimationFrame(()=>(listRef.current ?? searchRef.current)?.focus())
  }
  return <RightSidebar label="Builders" className="builders-sidebar" defaultWidth={410} close={close}>
    <header className="builders-header">
      {selected && <Button variant="ghost" aria-label="Back to builders" onClick={()=>choose()}><ArrowLeft size={17}/></Button>}
      <Hammer size={16} aria-hidden="true"/>
      <h2>{detail ? 'Issue #'+number(detail.url) : 'Builders'}</h2>
      <Button variant="ghost" aria-label="Close Builders" onClick={close}><X size={17}/></Button>
    </header>
    {error && <p className="builders-error" role="alert">{error}</p>}
    {!selected ? <>
      {state?.queue && state.queue.slots>0 && <details className="builders-readiness">
        <summary>{state.queue.used} / {state.queue.slots} build slots in use</summary>
        {state.queue.rows.length>0 ? <ul aria-label="Issue readiness">
          {state.queue.rows.map(item=><li key={item.batch+'/'+item.url}>
            <strong>#{number(item.url)}</strong> {item.reason}
          </li>)}
        </ul> : <p>No unassigned or blocked issues.</p>}
      </details>}
      <div className="builders-filters" role="group" aria-label="Filter issue builds">
        <input ref={searchRef} type="search" aria-label="Search issues or builders" placeholder="Issue # or builder"
          value={query} onChange={event=>{setQuery(event.currentTarget.value);setPage(1)}}/>
        <label className="builders-page-size">Status
          <select aria-label="Status" value={filter} onChange={event=>{setFilter(event.currentTarget.value as BuildFilter);setPage(1)}}>
            {Object.entries(buildFilters).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="builders-page-size">Builder
          <select aria-label="Builder" value={builder} onChange={event=>{setBuilder(event.currentTarget.value);setPage(1)}}>
            <option value="">All builders</option>
            {builder && !builders.some(a=>a.id===builder) && <option value={builder}>Unavailable builder</option>}
            {builders.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
      </div>
      <div className="builders-content" key={JSON.stringify([filter,builder,query,result.page])}>
      {!state ? <p>Loading builds…</p> : !state.builds.length ? <p>Builds will appear here when Bolt picks up an issue.</p> : !result.total ?
        <><p>No builds match these filters.</p><Button onClick={resetFilters}>Reset filters</Button></> :
        <ul className="builders-list" aria-label="Issue builds">{result.rows.map(({build,status},index)=> {
          const identity = <span className="builders-identity">
            <span className="builders-issue">Issue #{number(build.url)}</span>
            {!build.unassigned && <span className="builders-assignee"><Face agent={build.assignee}/><span>{build.assignee.name} · {build.lane==='fast'?'Fast builder':build.lane==='lead'?'Lead builder':'Builder'}</span></span>}
            {build.preflight && <span className="builders-assignee">{build.blocker}</span>}
          </span>
          return <li key={build.id}>{build.unassigned ? <div className="builders-unassigned">{identity}<BuildStatus status={status}/></div> :
            <button type="button" ref={index===0?listRef:undefined} onClick={()=>choose(build.id)}>
              {identity}<BuildStatus status={status}/><ChevronRight className="builders-chevron" size={15} aria-hidden="true"/>
            </button>}</li>
        })}</ul>}
      </div>
      {result.pages>1 && <nav className="builders-pagination" aria-label="Build pages">
        <Button variant="ghost" disabled={result.page===1} onClick={()=>setPage(result.page-1)}>Previous</Button>
        <small role="status">{result.start+1}–{result.end} of {result.total} builds</small>
        <Button variant="ghost" disabled={result.page===result.pages} onClick={()=>setPage(result.page+1)}>Next</Button>
      </nav>}
    </> : detail ? <>
      <div className="builders-toolbar">
        <BuildStatus status={buildStatus(detail)}/>
        <div role="group" aria-label="Build view">
          <Button variant="ghost" aria-pressed={tab==='chat'} onClick={()=>setTab('chat')}>Chat</Button>
          <Button variant="ghost" aria-pressed={tab==='output'} onClick={()=>setTab('output')}>Output</Button>
        </div>
      </div>
      {tab==='chat' ? <>
        <div className="builders-content builders-chat" aria-label="Build conversation">
          {detail.blocker && <div>
            <p>{detail.blocker}</p>
            {!detail.preflight && detail.batch && Boolean(detail.current) && !detail.closedAt && !detail.pr && !triageActive &&
              ['completed','blocked','interrupted'].includes(detail.state) &&
              <Button onClick={()=>void recover(true)} disabled={recovering}>{detail.hasSavedDraft ? 'Resume saved draft' : 'Resume this build'}</Button>}
            {!detail.preflight && detail.batch && detail.backlogLead && (triageActive
              ? <small role="status">{detail.backlogLead} has the triage request.</small>
              : <Button onClick={()=>void recover(false)} disabled={recovering}>
                Have {detail.backlogLead} handle it
              </Button>)}
          </div>}
          {detail.pr && <ChatReply before={null} text={'[Open PR #'+number(detail.pr)+']('+detail.pr+')'}
            agentReply initiallyExpanded sharedOnly={false} pack={pack} member={member} onError={fail}/>}
          {detail.transcript.map(entry=><article key={entry.id}>
            <strong>{entry.speaker}</strong>
            <ChatReply before={null} text={entry.text} agentReply initiallyExpanded={entry.speaker!=='Wolfpack'}
              sharedOnly={false} pack={pack} member={member} onError={fail}/>
          </article>)}
        </div>
        {detail.available && <form className="builders-composer" onSubmit={event=>{event.preventDefault();void send()}}>
          {questionPending && <small role="status">Question queued for the builder.</small>}
          <div><input aria-label="Ask the builder" placeholder="Ask about this build…" value={draft} maxLength={1600}
            onChange={event=>edit(event.currentTarget.value)}/>
            <Button aria-label="Send to builder" variant="ghost" type="submit"
              disabled={!draft.trim() || sending || questionPending}><Send size={15}/></Button>
          </div>
        </form>}
      </> : <div className="builders-content builders-output">
        {detail.output.length ? <pre ref={consoleRef} aria-label="Live build output" tabIndex={0}
          onScroll={event=>{const el=event.currentTarget;following.current=el.scrollHeight-el.scrollTop-el.clientHeight<30}}>
          {detail.output.map(entry=><span key={entry.seq} data-stream={entry.stream}>{entry.line+'\n'}</span>)}
        </pre> : <p>Captured test and command output will appear here.</p>}
        {!!detail.tools.length && <details><summary>Toolkit activity</summary><ul>{detail.tools.map(tool=><li key={tool.id}>
          <code>{tool.tool}</code><span>{tool.outcome.replaceAll('_',' ')}</span>
        </li>)}</ul></details>}
      </div>}
    </> : <div className="builders-content"><p>Loading build…</p></div>}
  </RightSidebar>
}
