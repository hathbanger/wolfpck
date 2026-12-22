import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { useState } from 'react'
import { ModelPicker, type ModelSelection, sourceName } from './ModelPicker'
import { Button } from './Button'
import type { Row } from './cards'

type Surface = 'chat' | 'work'
type Policy = { primary: ModelSelection; chat: ModelSelection[]; work: ModelSelection[] }
const included = ['vercel-token-pass','codex-account','claude-code','antigravity','ollama','codex-local']
function matches(a: ModelSelection, b: ModelSelection) {
  return a.provider===b.provider && a.model===b.model && a.effort===b.effort
}

export function SubscriptionRecoverySetting({pack,agent,current,data,act}:{pack:string;agent:Row;current:ModelSelection;data:PackSnapshotView;act:(action:string,args:Row)=>Promise<any>}) {
  const stored = data.subscriptionRecovery?.[agent.id] as Policy | undefined
  const policy = stored && matches(stored.primary,current) ? stored : {primary:current,chat:[],work:[]}
  const [choosing,setChoosing]=useState<Surface>()
  const [error,setError]=useState('')
  const [saving,setSaving]=useState(false)
  const grants = data.grants ?? []
  const available = (surface:Surface) => included.filter(provider=>provider!==current.provider &&
    !policy[surface].some(binding=>binding.provider===provider) &&
    (surface==='work' || provider!=='antigravity') &&
    (provider!=='vercel-token-pass' || grants.some((grant:Row)=>grant.member===agent.id && grant.scope===provider && grant.enabled)))
  async function save(next: Policy | null) {
    setSaving(true)
    setError('')
    try {
      if (await act('subscriptionRecoverySet',{pack,member:agent.id,policy:next}) === false) throw Error('Could not save the recovery order. Check the current connection.')
    } catch (e) {
      setError((e as Error).message)
      throw e
    } finally { setSaving(false) }
  }
  if(!included.includes(current.provider)) return null
  return <section className="pack-management-card">
    <details>
      <summary>Quota recovery {policy.chat.length+policy.work.length>0 ? '· On' : '· Off'}</summary>
      <p>Choose qualified subscription or local models in order of preference. Wolfpack uses the next available model when the selected subscription runs out.</p>
      {stored && !matches(stored.primary,current) && <p>The previous recovery order applies to {stored.primary.model}. Choose an order for the current model.</p>}
      {(['chat','work'] as const).map(surface=><section key={surface}>
        <h4>{surface==='chat'?'Chat replies':'Tracked work'}</h4>
        {policy[surface].map((binding,index)=><div key={binding.provider} className="details-link">
          <span>{index+1}. {sourceName(binding.provider)} · {binding.model}</span>
          <button aria-label={'Remove '+binding.model+' from '+surface+' recovery'} disabled={saving} onClick={()=>{
            const next={...policy,[surface]:policy[surface].filter(candidate=>candidate.provider!==binding.provider)}
            void save(next).catch(()=>{})
          }}>Remove</button>
        </div>)}
        <Button disabled={saving || !available(surface).length} onClick={()=>setChoosing(surface)}>Add fallback</Button>
      </section>)}
      <p>Tracked work with prior operations retains its existing recovery checkpoint. Provider billing settings still apply.</p>
      {stored && <Button disabled={saving} onClick={()=>void save(null).catch(()=>{})}>Turn off recovery</Button>}
      {error && <p role="alert">{error}</p>}
    </details>
    {choosing && <ModelPicker pack={pack} agent={agent} active={current}
      initial={{provider:available(choosing)[0],model:''}}
      allowedProviders={available(choosing)} purpose={choosing==='chat'?'Choose a chat fallback':'Choose a work fallback'}
      grants={grants} close={()=>setChoosing(undefined)}
      connect={async()=>{throw Error('Connect this subscription for the agent first.')}}
      apply={async binding=>{await save({...policy,[choosing]:[...policy[choosing],binding]});setChoosing(undefined)}}/>}
  </section>
}
