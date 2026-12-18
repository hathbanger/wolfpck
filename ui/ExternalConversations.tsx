import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowLeft, ChevronRight, X } from 'lucide-react'
import type { ExternalConversationMessage, ExternalConversationSummary, ExternalConversations as ConversationPage } from '../runtime/external-conversations.ts'
import { api } from './api'
import { Dialog } from './Chrome'
import { ExternalForward, type ExternalForwardAttempt } from './ExternalForward'
import './external-conversations.css'

type Message = Omit<ExternalConversationMessage, 'sender' | 'delivery' | 'position'> & { sender?: string; delivery?: 'confirmed' | 'unverified'; position?: number }
type Page = Omit<ConversationPage, 'messages'> & { messages: Message[] }
type ForwardSource = { conversation: string; row: Message }

function useLiveConversations(conversation?: string) {
  const [data,setData] = useState<Page>()
  const [error,setError] = useState('')
  useEffect(()=>{
    let reading=false, stopped=false, timer: number|undefined
    const refresh=async()=>{
      if (stopped || reading || document.hidden) return
      reading=true
      try {
        const page: Page=await api.command('externalConversations',{conversation,historicalReplies:true})
        if (!stopped) { setData(page); setError('') }
      } catch (failure) {
        if (!stopped) setError((failure as Error).message)
      } finally {
        reading=false
        if (!stopped && !document.hidden) timer=window.setTimeout(()=>void refresh(),2000)
      }
    }
    const visibility=()=>{
      window.clearTimeout(timer)
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange',visibility)
    void refresh()
    return ()=>{
      stopped=true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange',visibility)
    }
  },[conversation])
  return {data,error}
}

const date = new Intl.DateTimeFormat(undefined,{dateStyle:'short',timeStyle:'short'})

export function ExternalConversations({close,attempts}: {
  close:()=>void
  attempts:Map<string,ExternalForwardAttempt>
}) {
  const [view,setView] = useState<{selected?:ExternalConversationSummary; returnTo?:string}>({})
  const {selected,returnTo}=view
  const title=useRef<HTMLHeadingElement>(null)
  const pendingReturn=useRef(false)
  const [forward,setForward]=useState<ForwardSource>()
  const forwardKey=forward && JSON.stringify([forward.conversation,forward.row.id])

  // The title exists even while either pane is loading. Move focus only on navigation.
  useLayoutEffect(()=>{title.current?.focus({preventScroll:true})},[view])

  return <><Dialog label="External conversations" className="external-conversations-dialog" close={close}>
    <section className="external-conversations">
      <header>
        <div><h2 tabIndex={-1} ref={title} onBlur={()=>{pendingReturn.current=false}}>{selected?.participant ?? 'External conversations'}</h2>
          <p>{selected ? `${selected.pack} · ${selected.agent} · Telegram` : 'Read-only · Telegram'}</p>
        </div>
        {selected && <button className="external-icon external-back" type="button" aria-label="All external conversations" onClick={()=>{
          pendingReturn.current=true
          setView({returnTo:selected.id})
        }}><ArrowLeft size={20}/></button>}
        <button className="external-icon" type="button" aria-label="Close external conversations" onClick={close}><X size={20}/></button>
      </header>
      {selected ? <ExternalTranscript key={selected.id} selected={selected} forward={row=>setForward({conversation:selected.id,row})}/> : <ConversationList select={row=>setView({selected:row})} returnTo={returnTo} fallback={title} pending={pendingReturn}/>}
    </section>
  </Dialog>
    {forward && forwardKey && <ExternalForward source={{conversation:forward.conversation,message:forward.row.id}}
      text={forward.row.text} direction={forward.row.direction} pending={attempts.get(forwardKey)}
      remember={attempt=>{
        if (attempt) attempts.set(forwardKey,attempt)
        else attempts.delete(forwardKey)
      }} close={()=>setForward(undefined)}/>}
  </>
}

function ConversationList({select,returnTo,fallback,pending}: {
  select:(row:ExternalConversationSummary)=>void
  returnTo?:string
  fallback:RefObject<HTMLHeadingElement|null>
  pending:RefObject<boolean>
}) {
  const {data,error}=useLiveConversations()
  const target=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{
    if (!pending.current || (!data && !error)) return
    // First result only. Never chase a missing row on later polls or take focus
    // from someone who moved on while the directory was loading.
    pending.current=false
    if (document.activeElement===fallback.current) target.current?.focus()
  },[data,error,fallback,pending])

  if (error) return <p className="external-state" role="alert">{error}</p>
  if (!data) return <p className="external-state" role="status">Loading conversations…</p>
  if (!data.conversations.length) return <p className="external-state">No outside users have messaged a connected Telegram bot yet.</p>
  return <ul className="external-list" aria-label="External users">
    {data.conversations.map(row=><li key={row.id}><button type="button" ref={row.id===returnTo ? target : undefined} onClick={()=>select(row)}>
      <span><strong>{row.participant}</strong><small>{row.pack} · {row.agent}</small></span>
      {row.at!=null && <time dateTime={new Date(row.at).toISOString()}>{date.format(row.at)}</time>}
      <ChevronRight size={16} aria-hidden="true"/>
    </button></li>)}
  </ul>
}

function mergeMessages(a: Message[], b: Message[]) {
  const known=new Map(a.map(row=>[row.id,row]))
  for (const row of b) known.set(row.id,row)
  return [...known.values()].sort((first,second)=>
    ((first.position ?? (Number(first.id) || 0)) - (second.position ?? (Number(second.id) || 0))) ||
    first.id.localeCompare(second.id,'en',{numeric:true}))
}

function ExternalTranscript({selected,forward}: {selected:ExternalConversationSummary; forward:(row:Message)=>void}) {
  const {data,error}=useLiveConversations(selected.id)
  const [history,setHistory]=useState<Message[]>([])
  const [before,setBefore]=useState<number|null>()
  const [olderError,setOlderError]=useState('')
  const [fetching,setFetching]=useState(false)
  const region=useRef<HTMLDivElement>(null)
  const earlier=useRef<HTMLButtonElement>(null)
  const follow=useRef(true)
  const height=useRef<number|undefined>(undefined)
  const cursor=before===undefined ? data?.before : before
  const active=data?.conversations.some(row=>row.id===selected.id)
  const messages=mergeMessages(history,data?.messages??[])
  useEffect(()=>{
    if (!data || !active) return
    setHistory(rows=>mergeMessages(rows,data.messages))
    setBefore(previous=>previous===undefined ? data.before : previous)
  },[data,active])
  const latest=messages.at(-1)?.id

  useLayoutEffect(()=>{
    if (!region.current) return
    if (height.current !== undefined) {
      region.current.scrollTop+=region.current.scrollHeight-height.current
      height.current=undefined
    } else if (follow.current) region.current.scrollTop=region.current.scrollHeight
  },[latest,before])

  async function loadEarlier() {
    if (!cursor || fetching) return
    setFetching(true)
    setOlderError('')
    try {
      const page: Page=await api.command('externalConversations',{conversation:selected.id,before:cursor,historicalReplies:true})
      height.current=region.current?.scrollHeight
      follow.current=false
      setHistory(rows=>mergeMessages(page.messages,rows))
      if (page.before==null && earlier.current===document.activeElement) region.current?.focus({preventScroll:true})
      setBefore(page.before)
    } catch (failure) { setOlderError((failure as Error).message) }
    finally { setFetching(false) }
  }

  if (error) return <p className="external-state" role="alert">{error}</p>
  if (!data) return <p className="external-state" role="status">Loading messages…</p>
  if (!active) return <p className="external-state">This conversation is unavailable.</p>
  return <div className="external-transcript" ref={region} role="region" aria-label="Conversation messages" tabIndex={0} onScroll={()=>{
    const scroller=region.current
    if (scroller) follow.current=scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop<50
  }}>
    {cursor!=null && <button className="external-previous" type="button" ref={earlier} aria-disabled={fetching} onClick={()=>void loadEarlier()}>{fetching ? 'Loading…' : 'Load earlier messages'}</button>}
    {olderError && <p role="alert">{olderError}</p>}
    <ol aria-label="Messages">
      {messages.map(row=><li key={row.id} data-direction={row.direction}>
        <small>{row.direction==='outgoing' ? 'Reply from ' : 'Message from '}{row.sender ?? (row.direction==='incoming' ? selected.participant : selected.agent)}
          {row.delivery==='unverified' && ' · Delivery unverified'}
          {row.at!=null && <> · <time dateTime={new Date(row.at).toISOString()}>{date.format(row.at)}</time></>}
        </small>
        <p>{row.text}</p>
        <button type="button" className="external-forward-action" onClick={event=>{
          event.currentTarget.focus({preventScroll:true})
          forward(row)
        }} aria-label={`Forward ${row.direction==='outgoing' ? 'reply' : 'message'} from ${row.sender ?? (row.direction==='incoming' ? selected.participant : selected.agent)}${row.at!=null ? `, ${date.format(row.at)}` : ''}`}>Forward</button>
      </li>)}
    </ol>
    {!messages.length && <p className="external-state">No messages available.</p>}
  </div>
}
