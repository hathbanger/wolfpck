import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Inbox, Layers, MessagesSquare, UserRound } from 'lucide-react'
import { CommandCenterCost } from './CommandCenterCost'
import { ExternalConversations } from './ExternalConversations'
import { useExternalForwardAttempts } from './ServerConnection'
import { PeopleDirectory } from './PeopleDirectory'
import { CommandCenterIcon, PackIcon } from './PackIcon'
import { Button } from './Button'
import { Dialog } from './Chrome'
import { api } from './api'
import { DailyHowl } from './DailyHowl'
import type { DailyHowlView } from '../runtime/daily-howl'
import { startVisibleInterval } from './visible-interval'
import './command-center.css'

type ChatTarget = { pack: string; thread: string; event?: string }
type DeckItem = ChatTarget & {root: string; packName: string; agent: {name: string}; kind: string; ask: string; reason: string; said: string;
  canResume?: boolean; unconfirmed?: {tool: string; count: number}[]; question?: {card: string; version: number; text: string}}
type ClearedItem = {pack: string; packName: string; root: string; ask: string; note: string}
type Work = ChatTarget & {id: string; packName: string; title: string; summary?: string; agent: string; state: string}
type PackCard = {id: string; name: string; icon?: string | null}
type Center = {peoplePending?: number; externalConversations?: boolean; chief?: ChatTarget;
  deck: {items: DeckItem[]; cleared: ClearedItem[]}; packs: PackCard[]; work: Work[]; howl?: DailyHowlView}

export function CommandCenter({ openChat, openPack, canUseChief, canOpenChief }: {
  openChat: (target: ChatTarget) => void; openPack: (id: string) => void; canUseChief: boolean; canOpenChief: () => Promise<boolean>
}) {
  const [data,setData] = useState<Center>()
  const [showPeople,setShowPeople] = useState(false)
  const [showExternal,setShowExternal] = useState(false)
  const externalForwardAttempts = useExternalForwardAttempts()
  const [showDeck,setShowDeck] = useState(false)
  const [showCleared,setShowCleared] = useState(false)
  const [deckError,setDeckError] = useState('')
  const [deckBusy,setDeckBusy] = useState(false)
  const [answer,setAnswer] = useState('')
  const [undo,setUndo] = useState<{root:string;pack:string}>()
  const queue = (data?.deck?.items ?? []).filter(item=>item.kind==='decide'||item.kind==='question')
  const item = queue[0]
  useEffect(()=>{setAnswer('');setDeckError('')},[item?.pack,item?.root,item?.question?.version])
  const [error,setError] = useState('')
  const [settingUpChief,setSettingUpChief] = useState(false)
  const reload = useRef<() => Promise<void>>(async()=>{})
  useEffect(()=>{
    let live=true,reading:Promise<void>|undefined
    const load=()=>reading ??= api.command(canUseChief?'commandCenter':'commandCenterHome',{home:true,workSummaries:true,howl:true}).then((result:Center)=>{
      if(live){setData(result);setError('')}
    }).catch(error=>{
      if(live)setError(error.message)
    }).finally(()=>{reading=undefined})
    reload.current=load
    void load()
    const stop=startVisibleInterval(()=>void load(),15_000,{allPacks:true,refreshOnWake:true})
    return ()=>{live=false;stop()}
  },[canUseChief])

  async function chief() {
    setSettingUpChief(true)
    try {
      if (!await canOpenChief()) return
      openChat(data?.chief ?? await api.command('commandCenterSetup'))
    }
    catch(error){setError((error as Error).message)}
    finally{setSettingUpChief(false)}
  }

  async function resolve(action: string, args: Record<string,unknown>, dropped?: {root:string;pack:string}) {
    setDeckBusy(true)
    setDeckError('')
    try {
      await api.command(action,args)
      setUndo(dropped)
      await reload.current()
    } catch (error) { setDeckError((error as Error).message) }
    finally { setDeckBusy(false) }
  }

  return (
    <section className="command-center panel" aria-label="Command Center">
      {data?.howl && canUseChief ? <>
        {error && <p className="command-center-error" role="alert">{error} <button onClick={()=>void reload.current()}>Retry</button></p>}
        <DailyHowl view={data.howl} packs={data.packs} reload={()=>reload.current()} openChat={openChat} openPack={openPack}
          chief={<button type="button" className="howl-link" disabled={settingUpChief} onClick={()=>void chief()}>Chat with Chief</button>}
          tools={<>
            {data.peoplePending !== undefined && <button type="button" className="howl-link" onClick={()=>setShowPeople(true)}>{data.peoplePending ? `People, ${data.peoplePending} to review` : 'People'}</button>}
            {data.externalConversations && <button type="button" className="howl-link" onClick={event=>{
              event.currentTarget.focus({preventScroll:true})
              setShowExternal(true)
            }}>External conversations</button>}
            <button type="button" className="howl-link" onClick={()=>{setShowDeck(true);setShowCleared(false)}}>Clear the deck</button>
          </>}/>
        {showExternal && externalForwardAttempts && <ExternalConversations attempts={externalForwardAttempts} close={()=>setShowExternal(false)}/>}
        {showPeople && <PeopleDirectory close={()=>{setShowPeople(false);void reload.current()}}/>}
      </> : <>
      <header className="command-center-header">
        <div className="command-center-title">
          <span className="command-center-icon"><CommandCenterIcon size={32} /></span>
          <h1 id="command-center-title">Command Center</h1>
        </div>
        {canUseChief && <button className="command-center-primary" disabled={!data || settingUpChief} onClick={()=>void chief()}>
          <MessagesSquare size={17} aria-hidden="true"/>
          {settingUpChief?'Setting up…':data?.chief?'Chat with Chief':'Set up Chief'}
        </button>}
      </header>
      {error && <p className="command-center-error" role="alert">{error} <button onClick={()=>void reload.current()}>Retry</button></p>}
      {!data && !error && <p role="status">Loading Command Center…</p>}
      {data && <>
        <div className="command-center-actions">
          <button type="button" className="command-center-deck" onClick={()=>{setShowDeck(true);setShowCleared(false)}}>
            <span className="command-center-icon"><Layers size={24} aria-hidden="true"/></span>
            <span><strong>Clear the deck</strong><small>{queue.length ? `${queue.length} need you` : 'You’re caught up'}</small></span>
            <ArrowUpRight size={18} aria-hidden="true"/>
          </button>
          {canUseChief && data.peoplePending !== undefined && <button type="button" className="command-center-deck" onClick={()=>setShowPeople(true)}>
            <span className="command-center-icon"><UserRound size={24} aria-hidden="true"/></span>
            <span><strong>People</strong><small>{data.peoplePending ? `${data.peoplePending} to review` : 'Contacts and Pack access'}</small></span>
            <ArrowUpRight size={18} aria-hidden="true"/>
          </button>}
          {canUseChief && data.externalConversations && <button type="button" className="command-center-deck" onClick={event=>{
            // macOS pointer activation may not focus the button. Give Dialog the actual opener.
            event.currentTarget.focus({preventScroll:true})
            setShowExternal(true)
          }}>
            <span className="command-center-icon"><Inbox size={24} aria-hidden="true"/></span>
            <span><strong>External conversations</strong><small>Read-only</small></span>
            <ArrowUpRight size={18} aria-hidden="true"/>
          </button>}
        </div>
        {showExternal && canUseChief && externalForwardAttempts && <ExternalConversations attempts={externalForwardAttempts} close={()=>setShowExternal(false)}/>}
        {showPeople && <PeopleDirectory close={()=>{setShowPeople(false);void reload.current()}}/>}
        {canUseChief && <CommandCenterCost openChat={openChat}/>}
        <section className="command-center-packs" aria-labelledby="command-center-packs">
          <h2 id="command-center-packs">Packs</h2>
          {data.packs.length ? <ul>{data.packs.map(pack=><li key={pack.id}>
            <button type="button" onClick={()=>openPack(pack.id)} title={pack.name}>
              <span className="command-center-pack-icon"><PackIcon name={pack.icon ?? undefined} size={36}/></span>
              <span>{pack.name}</span>
            </button>
          </li>)}</ul> : <p className="command-center-empty">No project Packs yet.</p>}
        </section>
        <section className="command-center-work" aria-labelledby="command-center-work">
          <h2 id="command-center-work">Active work</h2>
          {data.work.length ? <ul>{data.work.map(row=><li key={row.pack+'/'+row.id}>
            <button type="button" onClick={()=>openChat(row)}>
              <span><strong>{row.summary ?? row.title}</strong><small>{row.packName} · {row.agent}</small></span>
              <small className="command-center-work-state" data-state={row.state}>{row.state==='queued' ? 'Queued' : 'Running'}</small>
              <ArrowUpRight size={16} aria-hidden="true"/>
            </button>
          </li>)}</ul> : <p className="command-center-empty">No work running or queued.</p>}
        </section>
      </>}
      </>}
      {showDeck && <Dialog label="Clear the deck" close={()=>{if(!deckBusy)setShowDeck(false)}}>
        <div className="modal command-center-deck-dialog">
          <h2>Clear the deck</h2>
          {deckError && <p role="alert">{deckError}</p>}
          {undo && <Button disabled={deckBusy} onClick={()=>void resolve('deckRestore',undo)}>Undo drop</Button>}
          {showCleared ? (data?.deck?.cleared ?? []).map(row=><div className="command-center-cleared" key={row.pack+'/'+row.root}>
            <div><small>{row.packName}</small><strong>{row.ask || 'Cleared work'}</strong></div>
            <Button disabled={deckBusy} onClick={()=>void resolve('deckRestore',{pack:row.pack,root:row.root})}>Restore</Button>
          </div>) : item ? <>
            <small>{item.packName} · {item.agent.name} · {queue.length} remaining</small>
            <h3>{item.ask || 'Review this task'}</h3>
            <p>{item.reason}</p>
            {item.said && <p className="command-center-meta">{item.said}</p>}
            {!!item.unconfirmed?.length && <p>Unconfirmed tool calls · {item.unconfirmed.map(call=>`${call.tool} × ${call.count}`).join(', ')}</p>}
            {item.canResume===false && !item.question && <p>Open the chat to check the pending action.</p>}
            {item.question && <label>{item.question.text}<textarea value={answer} maxLength={2000} disabled={deckBusy}
              onChange={event=>setAnswer(event.target.value)} rows={3}/></label>}
            <div className="actions">
              <Button disabled={deckBusy} onClick={()=>void resolve('deckClear',{pack:item.pack,root:item.root},item)}>Drop</Button>
              <Button disabled={deckBusy} onClick={()=>{setShowDeck(false);openChat(item)}}>Open chat</Button>
              {item.question ? <Button variant="default" disabled={deckBusy||!answer.trim()} onClick={()=>void resolve('answerInput',{
                pack:item.pack,id:item.question!.card,version:item.question!.version,answer:answer.trim(),typed:true,
              })}>Send answer</Button> : item.canResume!==false &&
                <Button variant="default" disabled={deckBusy} onClick={()=>void resolve('deckResume',{pack:item.pack,root:item.root})}>Resume</Button>}
            </div>
          </> : <p>You’re caught up.</p>}
          <div className="actions">
            {((data?.deck?.cleared.length ?? 0)>0 || showCleared) && <Button disabled={deckBusy} onClick={()=>setShowCleared(value=>!value)}>
              {showCleared ? 'Back to deck' : 'Recently cleared'}
            </Button>}
            <Button disabled={deckBusy} onClick={()=>setShowDeck(false)}>Close</Button>
          </div>
        </div>
      </Dialog>}
    </section>
  )
}
