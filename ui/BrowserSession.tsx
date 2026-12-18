import { useEffect, useState } from 'react'
import { Monitor, X } from 'lucide-react'
import { api } from './api'
import { Button } from './Button'
import { Dialog } from './Chrome'
import { startVisibleInterval } from './visible-interval'
import './browser-session.css'

type Session = { id:string; account?:string; existing?:boolean; ownerControl:boolean; native?:boolean }
type Frame = Session & { frame?:string }

export function BrowserSession({ pack, thread }: { pack:string; thread:string }) {
  const [sessions, setSessions] = useState<Session[]>([])
  const [selected, select] = useState('')
  const [preview, setPreview] = useState<Frame|null>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const session = sessions.find(item=>item.id===selected)
  const hasSession = Boolean(session)
  const native = session?.native === true

  useEffect(()=>{
    let active = true
    const refresh = () => {
      void api.command('browserSessions',{pack,thread}).then((items:Session[])=>{
        if (active) setSessions(items)
      }).catch(()=>{})
    }
    refresh()
    const stop = startVisibleInterval(refresh,1_000,{pack,refreshOnWake:true})
    return ()=>{active=false;stop()}
  },[pack,thread])

  useEffect(()=>{
    if (!selected || busy || !hasSession) return
    let active = true
    let timer:number|undefined
    const refresh = async () => {
      if (!document.hidden) {
        const frame:Frame|null = await api.command('browserFrame',{pack,thread,id:selected,native}).catch(()=>null)
        if (active) setPreview(frame)
      }
      if (active) timer=window.setTimeout(()=>void refresh(),800)
    }
    void refresh()
    return ()=>{active=false;window.clearTimeout(timer)}
  },[pack,thread,selected,busy,native,hasSession])

  function choose(id:string) {
    setPreview(undefined)
    setError('')
    select(id)
  }
  async function transfer() {
    if (!session || busy) return
    setBusy(true)
    setPreview(undefined)
    setError('')
    try {
      const current:Session|null = await api.command(session.ownerControl ? 'browserHandBack' : 'browserTakeover',{pack,thread,id:session.id,native})
      if (!current) throw Error('This browser session was closed.')
      setSessions(items=>items.map(item=>item.id===current.id ? current : item))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Browser control could not be transferred.')
    } finally { setBusy(false) }
  }

  async function revoke() {
    if (!session?.native || busy) return
    setBusy(true)
    try {
      if (!await api.command('browserRevoke',{pack,thread,id:session.id})) throw Error('This browser session was closed.')
      setSessions(items=>items.filter(item=>item.id!==session.id))
      choose('')
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Chrome access could not be revoked.') }
    finally { setBusy(false) }
  }
  const label = (item:Session) => item.native ? 'Native Chrome · shared tab' : `@${item.account} · ${item.existing ? 'Shared tab' : 'Pack browser'}`
  if (!sessions.length && !selected) return null
  const ownerControl = (preview ?? session)?.ownerControl
  return <>
    {!!sessions.length && <Button variant="ghost" aria-label="Watch agent browser" title="Watch agent browser" onClick={()=>choose(sessions[0].id)}>
      <Monitor size={16}/>
    </Button>}
    {selected && <Dialog label="Agent browser" close={()=>choose('')}>
      <section className="preview-dialog browser-session">
        <header>
          <div>
            <h2>Agent browser</h2>
            {sessions.length>1 ? <select aria-label="Browser session" value={selected} onChange={event=>choose(event.target.value)} disabled={busy}>
              {sessions.map(item=><option key={item.id} value={item.id}>{label(item)}</option>)}
            </select> : session && <small>{label(session)}</small>}
          </div>
          <Button variant="ghost" aria-label="Close browser view" onClick={()=>choose('')}><X size={16}/></Button>
        </header>
        <div className="browser-session-frame">
          {!busy && !ownerControl && preview?.frame
            ? <img src={'data:image/jpeg;base64,'+preview.frame} alt={native ? 'Last approved Chrome observation' : 'Live tab preview'} />
            : <p>{busy ? 'Transferring control…' : ownerControl ? (native ? 'The agent’s Chrome input is paused. Switch to the approved tab in Chrome to act.' : 'You’re in control in Chrome. The agent is paused.')
              : preview===null || !session ? 'The browser session has closed.' : preview ? (native ? 'Waiting for a fresh observation. Watch the live page in Chrome.' : 'Preview is paused on this page.') : 'Opening live view…'}</p>}
        </div>
        {error && <p role="alert">{error}</p>}
        {native && <p>The preview is the last approved observation. Watch the live page in Chrome.</p>}
        <footer>
          {native && <Button variant="ghost" disabled={busy || !session} onClick={()=>void revoke()}>Revoke Chrome access</Button>}
          <Button variant="default" disabled={busy || !session || preview===null} onClick={()=>void transfer()}>
            {ownerControl ? 'Hand back to agent' : native ? 'Pause agent and take over' : 'Take over in Chrome'}
          </Button>
        </footer>
      </section>
    </Dialog>}
  </>
}
